import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BookOpen,
  Calendar,
  Check,
  CheckCircle2,
  Edit3,
  FileSpreadsheet,
  FileText,
  FileType2,
  RefreshCw,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import {
  LibraryArea,
  OCCUPANCY_RECORD_COLUMNS,
  OccupancyRecord,
  TimeSlotDefinition,
  UserProfile,
} from '../types/lirc';
import {
  CalendarActivity,
  TemporaryHourClosure,
} from '../utils/calendarActivities';
import {
  InstitutionalSettings,
  saveInstitutionalSettings,
} from '../utils/institutionalSettings';
import {
  AnnualFacultyTableSummary,
  AnnualNarrativesMap,
  AnnualReportSectionId,
  AnnualStudentTableSummary,
  computeAnnualSeatingReport,
  formatLibraryHours,
  formatStatDecimal,
  getSchoolYearMonths,
  loadAnnualReportDraft,
  parseSchoolYearStart,
  saveAnnualReportDraft,
} from '../utils/annualSeatingReport';
import {
  exportAnnualSeatingToExcel,
  exportAnnualSeatingToPDF,
  exportAnnualSeatingToWord,
} from '../utils/annualSeatingExporters';

interface AnnualSeatingReportModalProps {
  isOpen: boolean;
  onClose: () => void;
  profile: UserProfile;
  areas: LibraryArea[];
  calendarActivities: CalendarActivity[];
  closedDaysOfWeek: number[];
  temporaryHourClosures: TemporaryHourClosure[];
  timeSlots: TimeSlotDefinition[];
  institutionalSettings: InstitutionalSettings;
  onInstitutionalSettingsUpdated: (next: InstitutionalSettings) => void;
  onNotify: (type: 'success' | 'error', message: string) => void;
  onExportLogged?: (
    format: 'PDF' | 'DOCX' | 'XLSX',
    periodLabel: string,
    grandTotal: number,
    schoolDays: number
  ) => void;
}

type ViewTab = AnnualReportSectionId | 'all';

const SECTION_TABS: Array<{ id: AnnualReportSectionId; shortLabel: string; group: 'Students' | 'Faculty' }> = [
  { id: 'students_annual', shortLabel: 'Annual — Students', group: 'Students' },
  { id: 'students_first_sem', shortLabel: '1st Sem — Students', group: 'Students' },
  { id: 'students_second_sem', shortLabel: '2nd Sem — Students', group: 'Students' },
  { id: 'faculty_annual', shortLabel: 'Annual — Faculty', group: 'Faculty' },
  { id: 'faculty_first_sem', shortLabel: '1st Sem — Faculty', group: 'Faculty' },
  { id: 'faculty_second_sem', shortLabel: '2nd Sem — Faculty', group: 'Faculty' },
];

export const AnnualSeatingReportModal: React.FC<AnnualSeatingReportModalProps> = ({
  isOpen,
  onClose,
  profile,
  areas,
  calendarActivities,
  closedDaysOfWeek,
  temporaryHourClosures,
  timeSlots,
  institutionalSettings,
  onInstitutionalSettingsUpdated,
  onNotify,
  onExportLogged,
}) => {
  const [startYear, setStartYear] = useState<number>(() =>
    parseSchoolYearStart(institutionalSettings.schoolYear)
  );
  const schoolYearLabel = `${startYear}-${startYear + 1}`;

  const [activeTab, setActiveTab] = useState<ViewTab>('students_annual');

  // Librarian-authored Findings & Analysis + Recommendation (loaded/auto-saved per SY)
  const [narratives, setNarratives] = useState<AnnualNarrativesMap>(
    () => loadAnnualReportDraft(`${startYear}-${startYear + 1}`).narratives
  );
  const [firstSemPopInput, setFirstSemPopInput] = useState<string>(
    () => loadAnnualReportDraft(`${startYear}-${startYear + 1}`).firstSemStudentPopulation
  );
  const [secondSemPopInput, setSecondSemPopInput] = useState<string>(
    () => loadAnnualReportDraft(`${startYear}-${startYear + 1}`).secondSemStudentPopulation
  );
  const [facultyFteInput, setFacultyFteInput] = useState<string>(
    () => loadAnnualReportDraft(`${startYear}-${startYear + 1}`).facultyFTE
  );

  // Signatories
  const [preparedByPosition, setPreparedByPosition] = useState<string>(
    institutionalSettings.defaultPreparedByPosition
  );
  const [notedByName, setNotedByName] = useState<string>(institutionalSettings.notedByName);
  const [notedByPosition, setNotedByPosition] = useState<string>(
    institutionalSettings.notedByPosition
  );
  const [savingSettings, setSavingSettings] = useState<boolean>(false);

  // Full-year occupancy records (Aug–May)
  const [yearRecords, setYearRecords] = useState<OccupancyRecord[]>([]);
  const [loadingRecords, setLoadingRecords] = useState<boolean>(false);
  const [exportingFormat, setExportingFormat] = useState<'PDF' | 'DOCX' | 'XLSX' | null>(null);

  // Sync defaults when institutionalSettings updates
  useEffect(() => {
    setPreparedByPosition(institutionalSettings.defaultPreparedByPosition);
    setNotedByName(institutionalSettings.notedByName);
    setNotedByPosition(institutionalSettings.notedByPosition);
  }, [institutionalSettings]);

  // Load saved librarian draft whenever School Year changes
  useEffect(() => {
    const draft = loadAnnualReportDraft(schoolYearLabel);
    setNarratives(draft.narratives);
    setFirstSemPopInput(draft.firstSemStudentPopulation);
    setSecondSemPopInput(draft.secondSemStudentPopulation);
    setFacultyFteInput(draft.facultyFTE);
  }, [schoolYearLabel]);

  // Persist librarian draft automatically on edits
  useEffect(() => {
    saveAnnualReportDraft(schoolYearLabel, {
      narratives,
      firstSemStudentPopulation: firstSemPopInput,
      secondSemStudentPopulation: secondSemPopInput,
      facultyFTE: facultyFteInput,
    });
  }, [schoolYearLabel, narratives, firstSemPopInput, secondSemPopInput, facultyFteInput]);

  // Fetch all 10 months of the selected school year (per-month parallel queries avoid 1,000-row cap)
  const loadSchoolYearRecords = useCallback(async () => {
    if (!isOpen) return;
    setLoadingRecords(true);
    try {
      const syMonths = getSchoolYearMonths(startYear);
      const monthResults = await Promise.all(
        syMonths.map(async (m) => {
          const { data, error } = await supabase.rpc('get_occupancy_records_range', {
            p_start_date: m.startDate,
            p_end_date: m.endDate,
            p_area_id: null,
          });
          if (!error && Array.isArray(data)) {
            return data as OccupancyRecord[];
          }
          const { data: directData } = await supabase
            .from('occupancy_records')
            .select(OCCUPANCY_RECORD_COLUMNS)
            .gte('record_date', m.startDate)
            .lte('record_date', m.endDate);
          return Array.isArray(directData) ? (directData as OccupancyRecord[]) : [];
        })
      );

      const combined = monthResults.flat();
      setYearRecords(combined);
    } catch (err: any) {
      console.error('Failed to fetch annual seating records:', err);
      onNotify(
        'error',
        `Could not load records for SY ${startYear}-${startYear + 1}: ${err?.message || 'Network error'}`
      );
      setYearRecords([]);
    } finally {
      setLoadingRecords(false);
    }
  }, [isOpen, startYear, onNotify]);

  useEffect(() => {
    if (isOpen) {
      loadSchoolYearRecords();
    }
  }, [isOpen, loadSchoolYearRecords]);

  const parseOptionalPositiveInt = (val: string): number | null => {
    const cleaned = val.replace(/[^0-9]/g, '');
    if (!cleaned) return null;
    const num = Number(cleaned);
    return Number.isFinite(num) && num > 0 ? num : null;
  };

  // Compute full 6-section annual report reactively
  const reportData = useMemo(() => {
    return computeAnnualSeatingReport({
      startYear,
      areas,
      records: yearRecords,
      calendarActivities,
      closedDaysOfWeek,
      hourClosures: temporaryHourClosures,
      timeSlots,
      institutionName: institutionalSettings.institutionName,
      departmentName: institutionalSettings.departmentName,
      firstSemStudentPopulation: parseOptionalPositiveInt(firstSemPopInput),
      secondSemStudentPopulation: parseOptionalPositiveInt(secondSemPopInput),
      facultyFTE: parseOptionalPositiveInt(facultyFteInput),
      narratives,
      preparedByName: profile.full_name,
      preparedByPosition,
      notedByName,
      notedByPosition,
    });
  }, [
    startYear,
    areas,
    yearRecords,
    calendarActivities,
    closedDaysOfWeek,
    temporaryHourClosures,
    timeSlots,
    institutionalSettings,
    firstSemPopInput,
    secondSemPopInput,
    facultyFteInput,
    narratives,
    profile.full_name,
    preparedByPosition,
    notedByName,
    notedByPosition,
  ]);

  const updateNarrativeField = (
    sectionId: AnnualReportSectionId,
    field: 'findingsAnalysis' | 'recommendation',
    value: string
  ) => {
    setNarratives((prev) => ({
      ...prev,
      [sectionId]: {
        ...prev[sectionId],
        [field]: value,
      },
    }));
  };

  const clearNarrativeSection = (sectionId: AnnualReportSectionId) => {
    setNarratives((prev) => ({
      ...prev,
      [sectionId]: { findingsAnalysis: '', recommendation: '' },
    }));
  };

  const handleSaveSignatoryDefaults = async () => {
    setSavingSettings(true);
    try {
      const updated = await saveInstitutionalSettings(
        supabase,
        {
          schoolYear: schoolYearLabel,
          defaultPreparedByPosition: preparedByPosition,
          notedByName,
          notedByPosition,
        },
        profile
      );
      onInstitutionalSettingsUpdated(updated);
      onNotify('success', 'Saved signatory and School Year defaults to System Settings.');
    } catch (err: any) {
      onNotify('error', `Could not save defaults: ${err?.message || 'Error occurred'}`);
    } finally {
      setSavingSettings(false);
    }
  };

  const canExport = !loadingRecords && !exportingFormat;

  const handleExport = async (format: 'PDF' | 'DOCX' | 'XLSX') => {
    if (!canExport) return;
    setExportingFormat(format);
    try {
      if (format === 'PDF') {
        await exportAnnualSeatingToPDF(reportData);
        onNotify('success', `Exported SY ${schoolYearLabel} Annual Seating Statistics Report (PDF).`);
      } else if (format === 'DOCX') {
        await exportAnnualSeatingToWord(reportData);
        onNotify('success', `Exported SY ${schoolYearLabel} Annual Seating Statistics Report (Word).`);
      } else {
        exportAnnualSeatingToExcel(reportData);
        onNotify('success', `Exported SY ${schoolYearLabel} Annual Seating Statistics Report (Excel).`);
      }
      onExportLogged?.(
        format,
        `SY ${schoolYearLabel}`,
        reportData.studentsAnnual.totals.totalUsers + reportData.facultyAnnual.totals.totalUsers,
        reportData.studentsAnnual.totals.schoolDays
      );
    } catch (err: any) {
      onNotify('error', `Export failed: ${err?.message || 'Error occurred'}`);
    } finally {
      setExportingFormat(null);
    }
  };

  if (!isOpen) return null;

  const currentYr = new Date().getFullYear();
  const syStartChoices = Array.from(
    new Set([currentYr - 2, currentYr - 1, currentYr, currentYr + 1, 2024, 2025, 2026])
  ).sort();

  const renderNarrativeEditor = (sectionId: AnnualReportSectionId, sectionTitle: string) => {
    const entry = narratives[sectionId];
    const hasContent = Boolean(entry.findingsAnalysis.trim() || entry.recommendation.trim());

    return (
      <div className="rounded-xl border border-[#D6C3A9] bg-[#FAF5EE]/90 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#A83232]">
            <Edit3 className="w-3.5 h-3.5" />
            <span>Librarian Findings &amp; Analysis / Recommendation — {sectionTitle}</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-semibold text-[#71865A]">
              Auto-saved for SY {schoolYearLabel}
            </span>
            {hasContent && (
              <button
                type="button"
                onClick={() => clearNarrativeSection(sectionId)}
                className="px-2 py-0.5 rounded-md border border-[#D6C3A9] bg-white hover:bg-[#FDF3F3] text-[10px] font-semibold text-[#A83232] inline-flex items-center gap-1 cursor-pointer transition"
                title="Clear text for this section"
              >
                <Trash2 className="w-3 h-3" />
                <span>Clear</span>
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-bold text-[#A83232] mb-1">
              Findings &amp; Analysis:
            </label>
            <textarea
              rows={5}
              value={entry.findingsAnalysis}
              onChange={(e) => updateNarrativeField(sectionId, 'findingsAnalysis', e.target.value)}
              placeholder="Write your Findings & Analysis here (e.g., utilization trends, top-utilized library sections, peak months, daily averages)..."
              className="w-full px-3 py-2 rounded-xl bg-white border border-[#D6C3A9] text-xs text-[#1E1B18] leading-relaxed placeholder:text-[#9A8F85] focus:outline-none focus:border-[#A83232] resize-y"
            />
          </div>
          <div>
            <label className="block text-[11px] font-bold text-[#2E5A44] mb-1">
              Recommendation:
            </label>
            <textarea
              rows={5}
              value={entry.recommendation}
              onChange={(e) => updateNarrativeField(sectionId, 'recommendation', e.target.value)}
              placeholder="Write your Recommendations here (e.g., seating capacity expansion, space reconfiguration, monitoring improvements)..."
              className="w-full px-3 py-2 rounded-xl bg-white border border-[#D6C3A9] text-xs text-[#1E1B18] leading-relaxed placeholder:text-[#9A8F85] focus:outline-none focus:border-[#2E5A44] resize-y"
            />
          </div>
        </div>
      </div>
    );
  };

  const renderStudentSectionCard = (tbl: AnnualStudentTableSummary) => {
    const nonZero = tbl.sectionShares.filter((s) => s.total > 0);
    const total = tbl.totals.totalUsers;
    const cx = 110;
    const cy = 110;
    const r = 102;
    let cumulativeAngle = -Math.PI / 2;

    return (
      <div
        key={tbl.sectionId}
        className="rounded-2xl border-2 border-[#D6C3A9] bg-white text-[#332F2B] shadow-md overflow-hidden"
      >
        {/* Full-Bleed Official Header Banner */}
        <div className="w-full overflow-hidden">
          <img
            src="/cjc-header.jpg"
            alt="Cor Jesu College, Inc. Official Header"
            className="w-full h-14 sm:h-[72px] block object-fill"
          />
        </div>

        <div className="px-4 sm:px-6 pt-4 pb-6 space-y-5">
          {/* Institutional Titles */}
          <div className="flex flex-col items-center text-center pb-3 border-b-2 border-[#A83232]/25 space-y-0.5">
            <p className="text-sm sm:text-base font-heading font-bold text-[#1E1B18] tracking-wide uppercase">
              {reportData.departmentName}
            </p>
            <h4 className="text-sm sm:text-base font-heading font-bold text-[#1E1B18] tracking-wide uppercase">
              {tbl.reportTitle}
            </h4>
            <p className="text-xs text-[#5C544E] font-medium">{tbl.periodSubtitle}</p>
            <div className="inline-block mt-1 px-3 py-0.5 rounded-full bg-[#FAF5EE] border border-[#E6D7C3] text-xs font-bold text-[#A83232] uppercase tracking-wider">
              {tbl.audienceLabel}
            </div>
          </div>

          {/* 13-Column College Students Data Table */}
          <div className="overflow-x-auto rounded-xl border border-[#D6C3A9]">
            <table className="w-full text-[11px] border-collapse">
              <thead>
                <tr className="bg-[#A83232] text-white text-[10px]">
                  <th className="px-2 py-2 text-left font-bold border-r border-white/20 whitespace-nowrap">
                    MONTH
                  </th>
                  <th className="px-2 py-2 text-right font-bold border-r border-white/20">
                    Circulation Section
                  </th>
                  <th className="px-2 py-2 text-right font-bold border-r border-white/20">
                    Periodical Section
                  </th>
                  <th className="px-2 py-2 text-right font-bold border-r border-white/20">
                    Reference Section
                  </th>
                  <th className="px-2 py-2 text-right font-bold border-r border-white/20">
                    Filipiniana Section
                  </th>
                  <th className="px-2 py-2 text-right font-bold border-r border-white/20">
                    Learning Commons
                  </th>
                  <th className="px-2 py-2 text-right font-bold border-r border-white/20">
                    Discussion Rooms
                  </th>
                  <th className="px-2 py-2 text-right font-bold border-r border-white/20">
                    Total Users
                  </th>
                  <th className="px-2 py-2 text-right font-bold border-r border-white/20">
                    No. of School Days
                  </th>
                  <th className="px-2 py-2 text-right font-bold border-r border-white/20">
                    Total No. of Students
                  </th>
                  <th className="px-2 py-2 text-right font-bold border-r border-white/20">
                    Ave. Daily Use
                  </th>
                  <th className="px-2 py-2 text-right font-bold border-r border-white/20">
                    No. of Library Hour/day
                  </th>
                  <th className="px-2 py-2 text-right font-bold">
                    Ave. No. of Users/Hour
                  </th>
                </tr>
              </thead>
              <tbody>
                {tbl.rows.map((row, idx) => (
                  <tr
                    key={row.monthLabel}
                    className={idx % 2 === 0 ? 'bg-white' : 'bg-[#FAF5EE]/50'}
                  >
                    <td className="px-2 py-1.5 font-semibold text-[#1E1B18] border-t border-r border-[#E6D7C3] whitespace-nowrap">
                      {row.monthLabel}
                    </td>
                    <td className="px-2 py-1.5 text-right font-stat border-t border-r border-[#E6D7C3]">
                      {row.circulation.toLocaleString()}
                    </td>
                    <td className="px-2 py-1.5 text-right font-stat border-t border-r border-[#E6D7C3]">
                      {row.periodical.toLocaleString()}
                    </td>
                    <td className="px-2 py-1.5 text-right font-stat border-t border-r border-[#E6D7C3]">
                      {row.reference.toLocaleString()}
                    </td>
                    <td className="px-2 py-1.5 text-right font-stat border-t border-r border-[#E6D7C3]">
                      {row.filipiniana.toLocaleString()}
                    </td>
                    <td className="px-2 py-1.5 text-right font-stat border-t border-r border-[#E6D7C3]">
                      {row.learning_commons.toLocaleString()}
                    </td>
                    <td className="px-2 py-1.5 text-right font-stat border-t border-r border-[#E6D7C3]">
                      {row.discussion_rooms.toLocaleString()}
                    </td>
                    <td className="px-2 py-1.5 text-right font-stat font-bold text-[#1E1B18] border-t border-r border-[#E6D7C3]">
                      {row.totalUsers.toLocaleString()}
                    </td>
                    <td className="px-2 py-1.5 text-right font-stat border-t border-r border-[#E6D7C3]">
                      {row.schoolDays}
                    </td>
                    <td className="px-2 py-1.5 text-right font-stat border-t border-r border-[#E6D7C3]">
                      {row.totalStudents.toLocaleString()}
                    </td>
                    <td className="px-2 py-1.5 text-right font-stat border-t border-r border-[#E6D7C3]">
                      {formatStatDecimal(row.aveDailyUse)}
                    </td>
                    <td className="px-2 py-1.5 text-right font-stat border-t border-r border-[#E6D7C3]">
                      {formatLibraryHours(row.libraryHoursPerDay)}
                    </td>
                    <td className="px-2 py-1.5 text-right font-stat border-t border-[#E6D7C3]">
                      {formatStatDecimal(row.aveUsersPerHour)}
                    </td>
                  </tr>
                ))}

                {/* TOTAL Row */}
                <tr className="bg-[#F5EBDD] font-bold text-[#A83232]">
                  <td className="px-2 py-2 border-t-2 border-r border-[#D6C3A9]">TOTAL</td>
                  <td className="px-2 py-2 text-right font-stat border-t-2 border-r border-[#D6C3A9]">
                    {tbl.totals.circulation.toLocaleString()}
                  </td>
                  <td className="px-2 py-2 text-right font-stat border-t-2 border-r border-[#D6C3A9]">
                    {tbl.totals.periodical.toLocaleString()}
                  </td>
                  <td className="px-2 py-2 text-right font-stat border-t-2 border-r border-[#D6C3A9]">
                    {tbl.totals.reference.toLocaleString()}
                  </td>
                  <td className="px-2 py-2 text-right font-stat border-t-2 border-r border-[#D6C3A9]">
                    {tbl.totals.filipiniana.toLocaleString()}
                  </td>
                  <td className="px-2 py-2 text-right font-stat border-t-2 border-r border-[#D6C3A9]">
                    {tbl.totals.learning_commons.toLocaleString()}
                  </td>
                  <td className="px-2 py-2 text-right font-stat border-t-2 border-r border-[#D6C3A9]">
                    {tbl.totals.discussion_rooms.toLocaleString()}
                  </td>
                  <td className="px-2 py-2 text-right font-stat border-t-2 border-r border-[#D6C3A9]">
                    {tbl.totals.totalUsers.toLocaleString()}
                  </td>
                  <td className="px-2 py-2 text-right font-stat border-t-2 border-r border-[#D6C3A9]">
                    {tbl.totals.schoolDays}
                  </td>
                  <td className="px-2 py-2 text-right font-stat border-t-2 border-r border-[#D6C3A9]">
                    {tbl.totals.totalStudents.toLocaleString()}
                  </td>
                  <td className="px-2 py-2 text-right font-stat border-t-2 border-r border-[#D6C3A9]">
                    {formatStatDecimal(tbl.totals.aveDailyUse)}
                  </td>
                  <td className="px-2 py-2 text-right font-stat border-t-2 border-r border-[#D6C3A9]">
                    {formatLibraryHours(tbl.totals.libraryHoursPerDay)}
                  </td>
                  <td className="px-2 py-2 text-right font-stat border-t-2 border-[#D6C3A9]">
                    {formatStatDecimal(tbl.totals.aveUsersPerHour)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* Section Distribution Pie Graph */}
          <div className="rounded-xl border border-[#D6C3A9] bg-white overflow-hidden">
            <div className="px-4 py-2 bg-[#FAF5EE] border-b border-[#E6D7C3] flex flex-wrap items-center justify-between gap-2">
              <h5 className="text-xs font-heading font-bold text-[#A83232] uppercase tracking-wide">
                Library Section Utilization Distribution — {tbl.periodSubtitle}
              </h5>
              <span className="text-xs font-stat font-semibold text-[#5C544E]">
                Total Uses: {total.toLocaleString()}
              </span>
            </div>

            <div className="p-4 grid grid-cols-1 md:grid-cols-12 gap-5 items-center">
              <div className="md:col-span-5 flex items-center justify-center">
                {total <= 0 ? (
                  <svg viewBox="0 0 220 220" className="w-52 h-52 sm:w-60 sm:h-60">
                    <circle
                      cx={cx}
                      cy={cy}
                      r={r}
                      fill="#F5EBDD"
                      stroke="#D6C3A9"
                      strokeWidth="2.5"
                    />
                    <text
                      x={cx}
                      y={cy + 4}
                      textAnchor="middle"
                      className="fill-[#6E665E] text-[12px] font-semibold"
                    >
                      No Recorded Data
                    </text>
                  </svg>
                ) : (
                  <svg
                    viewBox="0 0 220 220"
                    className="w-52 h-52 sm:w-60 sm:h-60 drop-shadow-xs"
                    role="img"
                    aria-label={`${tbl.periodSubtitle} College Students Section Pie Chart`}
                  >
                    {nonZero.map((sec) => {
                      const share = sec.total / total;
                      const sweep = share * Math.PI * 2;
                      const startAngle = cumulativeAngle;
                      const endAngle = startAngle + sweep;
                      cumulativeAngle = endAngle;

                      if (nonZero.length === 1) {
                        return (
                          <g key={sec.key}>
                            <circle cx={cx} cy={cy} r={r} fill={sec.color}>
                              <title>
                                {sec.label}: {sec.total.toLocaleString()} (100.00%)
                              </title>
                            </circle>
                            <text
                              x={cx}
                              y={cy + 5}
                              textAnchor="middle"
                              fill="#FFFFFF"
                              fontSize="13"
                              fontWeight="700"
                            >
                              100.00%
                            </text>
                          </g>
                        );
                      }

                      const x1 = cx + r * Math.cos(startAngle);
                      const y1 = cy + r * Math.sin(startAngle);
                      const x2 = cx + r * Math.cos(endAngle);
                      const y2 = cy + r * Math.sin(endAngle);
                      const largeArc = sweep > Math.PI ? 1 : 0;
                      const d = `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2} Z`;
                      const midAngle = startAngle + sweep / 2;
                      const lx = cx + r * 0.64 * Math.cos(midAngle);
                      const ly = cy + r * 0.64 * Math.sin(midAngle);

                      return (
                        <g key={sec.key}>
                          <path d={d} fill={sec.color} stroke="#FFFFFF" strokeWidth="2">
                            <title>
                              {sec.label}: {sec.total.toLocaleString()} ({sec.percentage.toFixed(2)}%)
                            </title>
                          </path>
                          {share >= 0.06 && (
                            <text
                              x={lx}
                              y={ly + 4}
                              textAnchor="middle"
                              fill="#FFFFFF"
                              fontSize="10.5"
                              fontWeight="700"
                            >
                              {sec.percentage.toFixed(1)}%
                            </text>
                          )}
                        </g>
                      );
                    })}
                  </svg>
                )}
              </div>

              <div className="md:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-2">
                {tbl.sectionShares.map((s) => (
                  <div
                    key={s.key}
                    className="p-2.5 rounded-lg bg-[#FAF5EE]/80 border border-[#E6D7C3] flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-3 h-3 rounded-xs shrink-0"
                        style={{ backgroundColor: s.color }}
                      />
                      <span className="font-semibold text-[#1E1B18] truncate">{s.label}</span>
                    </div>
                    <div className="text-right font-stat shrink-0">
                      <div className="font-bold text-[#1E1B18]">{s.total.toLocaleString()}</div>
                      <div className="text-[10px] font-bold" style={{ color: s.color }}>
                        {s.percentage.toFixed(2)}%
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Librarian-Editable Findings & Analysis + Recommendation */}
          {renderNarrativeEditor(tbl.sectionId, `${tbl.periodSubtitle} (College Students)`)}
        </div>
      </div>
    );
  };

  const renderFacultySectionCard = (tbl: AnnualFacultyTableSummary) => {
    return (
      <div
        key={tbl.sectionId}
        className="rounded-2xl border-2 border-[#D6C3A9] bg-white text-[#332F2B] shadow-md overflow-hidden"
      >
        {/* Full-Bleed Official Header Banner */}
        <div className="w-full overflow-hidden">
          <img
            src="/cjc-header.jpg"
            alt="Cor Jesu College, Inc. Official Header"
            className="w-full h-14 sm:h-[72px] block object-fill"
          />
        </div>

        <div className="px-4 sm:px-6 pt-4 pb-6 space-y-5">
          {/* Institutional Titles */}
          <div className="flex flex-col items-center text-center pb-3 border-b-2 border-[#2E5A44]/25 space-y-0.5">
            <p className="text-sm sm:text-base font-heading font-bold text-[#1E1B18] tracking-wide uppercase">
              {reportData.departmentName}
            </p>
            <h4 className="text-sm sm:text-base font-heading font-bold text-[#1E1B18] tracking-wide uppercase">
              {tbl.reportTitle}
            </h4>
            <p className="text-xs text-[#5C544E] font-medium">{tbl.periodSubtitle}</p>
            <div className="inline-block mt-1 px-3 py-0.5 rounded-full bg-[#EEF5F0] border border-[#C6DBC9] text-xs font-bold text-[#2E5A44] uppercase tracking-wider">
              {tbl.audienceLabel}
            </div>
          </div>

          {/* 7-Column Faculty Data Table */}
          <div className="overflow-x-auto rounded-xl border border-[#D6C3A9]">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-[#2E5A44] text-white text-[11px]">
                  <th className="px-3 py-2 text-left font-bold border-r border-white/20 whitespace-nowrap">
                    MONTH
                  </th>
                  <th className="px-3 py-2 text-right font-bold border-r border-white/20">
                    No. of School Days
                  </th>
                  <th className="px-3 py-2 text-right font-bold border-r border-white/20">
                    TOTAL USERS
                  </th>
                  <th className="px-3 py-2 text-right font-bold border-r border-white/20">
                    No. of Faculty (FTE)
                  </th>
                  <th className="px-3 py-2 text-right font-bold border-r border-white/20">
                    Average Daily Use
                  </th>
                  <th className="px-3 py-2 text-right font-bold border-r border-white/20">
                    No. of Library Hour/day
                  </th>
                  <th className="px-3 py-2 text-right font-bold">
                    Ave. No. of Users/Hour
                  </th>
                </tr>
              </thead>
              <tbody>
                {tbl.rows.map((row, idx) => (
                  <tr
                    key={row.monthLabel}
                    className={idx % 2 === 0 ? 'bg-white' : 'bg-[#FAF5EE]/50'}
                  >
                    <td className="px-3 py-2 font-semibold text-[#1E1B18] border-t border-r border-[#E6D7C3] whitespace-nowrap">
                      {row.monthLabel}
                    </td>
                    <td className="px-3 py-2 text-right font-stat border-t border-r border-[#E6D7C3]">
                      {row.schoolDays}
                    </td>
                    <td className="px-3 py-2 text-right font-stat font-bold text-[#1E1B18] border-t border-r border-[#E6D7C3]">
                      {row.totalUsers.toLocaleString()}
                    </td>
                    <td className="px-3 py-2 text-right font-stat border-t border-r border-[#E6D7C3]">
                      {row.facultyFTE.toLocaleString()}
                    </td>
                    <td className="px-3 py-2 text-right font-stat border-t border-r border-[#E6D7C3]">
                      {formatStatDecimal(row.aveDailyUse)}
                    </td>
                    <td className="px-3 py-2 text-right font-stat border-t border-r border-[#E6D7C3]">
                      {formatLibraryHours(row.libraryHoursPerDay)}
                    </td>
                    <td className="px-3 py-2 text-right font-stat border-t border-[#E6D7C3]">
                      {formatStatDecimal(row.aveUsersPerHour)}
                    </td>
                  </tr>
                ))}

                {/* TOTAL Row */}
                <tr className="bg-[#F5EBDD] font-bold text-[#2E5A44]">
                  <td className="px-3 py-2.5 border-t-2 border-r border-[#D6C3A9]">TOTAL</td>
                  <td className="px-3 py-2.5 text-right font-stat border-t-2 border-r border-[#D6C3A9]">
                    {tbl.totals.schoolDays}
                  </td>
                  <td className="px-3 py-2.5 text-right font-stat border-t-2 border-r border-[#D6C3A9]">
                    {tbl.totals.totalUsers.toLocaleString()}
                  </td>
                  <td className="px-3 py-2.5 text-right font-stat border-t-2 border-r border-[#D6C3A9]">
                    {tbl.totals.facultyFTE.toLocaleString()}
                  </td>
                  <td className="px-3 py-2.5 text-right font-stat border-t-2 border-r border-[#D6C3A9]">
                    {formatStatDecimal(tbl.totals.aveDailyUse)}
                  </td>
                  <td className="px-3 py-2.5 text-right font-stat border-t-2 border-r border-[#D6C3A9]">
                    {formatLibraryHours(tbl.totals.libraryHoursPerDay)}
                  </td>
                  <td className="px-3 py-2.5 text-right font-stat border-t-2 border-[#D6C3A9]">
                    {formatStatDecimal(tbl.totals.aveUsersPerHour)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* Librarian-Editable Findings & Analysis + Recommendation */}
          {renderNarrativeEditor(tbl.sectionId, `${tbl.periodSubtitle} (Faculty)`)}
        </div>
      </div>
    );
  };

  return createPortal(
    <div className="fixed inset-0 z-[9999] bg-[#332F2B]/70 dark:bg-black/80 backdrop-blur-[2px] flex items-center justify-center p-2 sm:p-4 animate-literary-fade">
      <div className="literary-card shadow-2xl max-w-6xl w-full max-h-[94vh] flex flex-col relative overflow-hidden bg-white dark:bg-[#1C1814] border border-[#E6D7C3] dark:border-[#383028]">
        {/* Top Institutional Accent Bar */}
        <div className="h-1.5 w-full bg-gradient-to-r from-[#4572A7] via-[#A83232] to-[#2E5A44] shrink-0" />

        {/* Modal Header */}
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-[#E6D7C3] dark:border-[#383028] flex items-center justify-between gap-3 shrink-0 bg-[#FAF5EE]/70 dark:bg-[#241E18]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[#EEF3FA] dark:bg-[#1B2533] border border-[#C7D7EB] flex items-center justify-center text-[#3B6EA5] shrink-0">
              <BookOpen className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-heading font-bold text-[#332F2B] dark:text-[#F0E8DE] truncate">
                Annual Seating Statistics Report
              </h2>
              <p className="text-xs text-[#6E665E] dark:text-[#A6998C] truncate">
                Annual &amp; Semester Summary (College Students &amp; Faculty) with librarian-authored Findings &amp; Analysis
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-[#E6D7C3]/60 dark:hover:bg-[#383028] text-[#6E665E] dark:text-[#A6998C] cursor-pointer transition shrink-0"
            title="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="p-4 sm:p-6 overflow-y-auto flex-1 space-y-5 bg-[#FAF5EE]/30 dark:bg-[#171310]">
          {/* 1. School Year & Optional Enrollment / FTE Controls */}
          <div className="p-4 rounded-2xl bg-white dark:bg-[#1E1914] border border-[#E6D7C3] dark:border-[#383028] shadow-2xs space-y-3">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-[#6E665E] dark:text-[#A6998C] mb-1">
                    School Year (Aug – May) *
                  </label>
                  <select
                    value={startYear}
                    onChange={(e) => setStartYear(Number(e.target.value))}
                    className="px-3 py-2 rounded-xl bg-[#FAF5EE] dark:bg-[#25201A] border border-[#D6C3A9] dark:border-[#383028] text-xs font-stat font-semibold text-[#332F2B] dark:text-[#F0E8DE] focus:outline-none focus:border-[#A83232]"
                  >
                    {syStartChoices.map((yr) => (
                      <option key={yr} value={yr}>
                        SY: {yr}-{yr + 1}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-[#6E665E] dark:text-[#A6998C] mb-1">
                    1st Sem Students (Optional)
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={firstSemPopInput}
                    onChange={(e) => setFirstSemPopInput(e.target.value.replace(/[^0-9,]/g, ''))}
                    placeholder="Auto if blank"
                    className="w-32 px-3 py-2 rounded-xl bg-[#FAF5EE] dark:bg-[#25201A] border border-[#D6C3A9] dark:border-[#383028] text-xs font-stat font-semibold text-[#332F2B] dark:text-[#F0E8DE] focus:outline-none focus:border-[#A83232]"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-[#6E665E] dark:text-[#A6998C] mb-1">
                    2nd Sem Students (Optional)
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={secondSemPopInput}
                    onChange={(e) => setSecondSemPopInput(e.target.value.replace(/[^0-9,]/g, ''))}
                    placeholder="Auto if blank"
                    className="w-32 px-3 py-2 rounded-xl bg-[#FAF5EE] dark:bg-[#25201A] border border-[#D6C3A9] dark:border-[#383028] text-xs font-stat font-semibold text-[#332F2B] dark:text-[#F0E8DE] focus:outline-none focus:border-[#A83232]"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-[#6E665E] dark:text-[#A6998C] mb-1">
                    Faculty FTE (Optional)
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={facultyFteInput}
                    onChange={(e) => setFacultyFteInput(e.target.value.replace(/[^0-9,]/g, ''))}
                    placeholder="Auto if blank"
                    className="w-28 px-3 py-2 rounded-xl bg-[#FAF5EE] dark:bg-[#25201A] border border-[#D6C3A9] dark:border-[#383028] text-xs font-stat font-semibold text-[#332F2B] dark:text-[#F0E8DE] focus:outline-none focus:border-[#2E5A44]"
                  />
                </div>
              </div>

              <button
                type="button"
                onClick={loadSchoolYearRecords}
                disabled={loadingRecords}
                className="px-4 py-2 rounded-xl bg-[#A83232] hover:bg-[#8E2828] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition shadow-2xs disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingRecords ? 'animate-spin' : ''}`} />
                <span>{loadingRecords ? 'Loading SY Data...' : 'Recalculate Annual'}</span>
              </button>
            </div>

            {/* Audit Strip */}
            <div className="pt-3 border-t border-[#E6D7C3]/60 dark:border-[#383028] flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-[#6E665E] dark:text-[#A6998C]">
              <span className="inline-flex items-center gap-1 font-medium text-[#332F2B] dark:text-[#F0E8DE]">
                <Calendar className="w-3.5 h-3.5 text-[#A83232]" />
                <strong>{reportData.studentsAnnual.totals.schoolDays}</strong> annual school days (Aug {startYear} – May {startYear + 1})
              </span>
              <span className="inline-flex items-center gap-1 font-medium text-[#332F2B] dark:text-[#F0E8DE]">
                <Users className="w-3.5 h-3.5 text-[#3B6EA5]" />
                Students: <strong>{reportData.studentsAnnual.totals.totalUsers.toLocaleString()}</strong> · Faculty:{' '}
                <strong>{reportData.facultyAnnual.totals.totalUsers.toLocaleString()}</strong>
              </span>
              <span>
                Eligible records: <strong>{reportData.totalEligibleRecordsProcessed.toLocaleString()}</strong>
                {reportData.totalExcludedRecordsOmitted > 0 && (
                  <> ({reportData.totalExcludedRecordsOmitted} excluded-slot omitted)</>
                )}
              </span>
              <span className="text-[#71865A] font-semibold">✓ Baggage Excluded</span>
            </div>
          </div>

          {/* 2. Signatories Verification */}
          <div className="p-4 rounded-2xl bg-white dark:bg-[#1E1914] border border-[#E6D7C3] dark:border-[#383028] shadow-2xs space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-[#A83232]">
                Signatories Verification (Included in Exported Report)
              </span>
              <button
                type="button"
                disabled={savingSettings}
                onClick={handleSaveSignatoryDefaults}
                className="px-2.5 py-1 rounded-lg border border-[#D6C3A9] dark:border-[#383028] bg-[#FAF5EE] dark:bg-[#25201A] hover:bg-[#F5EBDD] text-[11px] font-semibold text-[#332F2B] dark:text-[#F0E8DE] inline-flex items-center gap-1 cursor-pointer transition disabled:opacity-50"
              >
                <Check className="w-3 h-3 text-[#71865A]" />
                <span>Save as Defaults</span>
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-3 rounded-xl bg-[#FAF5EE]/70 dark:bg-[#25201A] border border-[#E6D7C3] dark:border-[#383028] space-y-2">
                <div className="text-[11px] font-bold text-[#6E665E] uppercase tracking-wider flex items-center justify-between">
                  <span>Prepared By (Logged-in Librarian)</span>
                  <span className="text-[10px] font-semibold text-[#71865A] normal-case">
                    Auto-retrieved
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[10px] font-semibold text-[#6E665E] mb-0.5">
                      Full Name
                    </label>
                    <input
                      type="text"
                      value={profile.full_name}
                      readOnly
                      className="w-full px-2.5 py-1.5 rounded-lg bg-[#F5EBDD]/60 dark:bg-[#1C1814] border border-[#D6C3A9] dark:border-[#383028] text-xs font-semibold text-[#332F2B] dark:text-[#F0E8DE] cursor-not-allowed"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold text-[#6E665E] mb-0.5">
                      Position / Designation
                    </label>
                    <input
                      type="text"
                      value={preparedByPosition}
                      onChange={(e) => setPreparedByPosition(e.target.value)}
                      placeholder="e.g. Readers' Services Librarian"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#1E1914] border border-[#D6C3A9] dark:border-[#383028] text-xs text-[#332F2B] dark:text-[#F0E8DE] focus:outline-none focus:border-[#A83232]"
                    />
                  </div>
                </div>
              </div>

              <div className="p-3 rounded-xl bg-[#FAF5EE]/70 dark:bg-[#25201A] border border-[#E6D7C3] dark:border-[#383028] space-y-2">
                <div className="text-[11px] font-bold text-[#6E665E] uppercase tracking-wider flex items-center justify-between">
                  <span>Noted By (LIRC Director)</span>
                  <span className="text-[10px] font-semibold text-[#A83232] normal-case">
                    Editable
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[10px] font-semibold text-[#6E665E] mb-0.5">
                      Full Name
                    </label>
                    <input
                      type="text"
                      value={notedByName}
                      onChange={(e) => setNotedByName(e.target.value)}
                      placeholder="e.g. MARIA LORENA M. ABANGAN, Ph.D."
                      className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#1E1914] border border-[#D6C3A9] dark:border-[#383028] text-xs text-[#332F2B] dark:text-[#F0E8DE] focus:outline-none focus:border-[#A83232]"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold text-[#6E665E] mb-0.5">
                      Position / Designation
                    </label>
                    <input
                      type="text"
                      value={notedByPosition}
                      onChange={(e) => setNotedByPosition(e.target.value)}
                      placeholder="e.g. LIRC Director"
                      className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#1E1914] border border-[#D6C3A9] dark:border-[#383028] text-xs text-[#332F2B] dark:text-[#F0E8DE] focus:outline-none focus:border-[#A83232]"
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* 3. Section Selector Tabs */}
          <div className="flex flex-wrap items-center gap-1.5 p-2 rounded-2xl bg-white dark:bg-[#1E1914] border border-[#E6D7C3] dark:border-[#383028]">
            {SECTION_TABS.map((tab) => {
              const isSelected = activeTab === tab.id;
              const entry = narratives[tab.id];
              const hasNarrative = Boolean(
                entry.findingsAnalysis.trim() || entry.recommendation.trim()
              );
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition inline-flex items-center gap-1.5 cursor-pointer ${
                    isSelected
                      ? tab.group === 'Students'
                        ? 'bg-[#A83232] text-white shadow-2xs'
                        : 'bg-[#2E5A44] text-white shadow-2xs'
                      : 'bg-[#FAF5EE] dark:bg-[#25201A] text-[#5C544E] dark:text-[#A6998C] hover:bg-[#F5EBDD]'
                  }`}
                >
                  <span>{tab.shortLabel}</span>
                  {hasNarrative && (
                    <span
                      className={`w-2 h-2 rounded-full ${
                        isSelected ? 'bg-[#E7B84B]' : 'bg-[#71865A]'
                      }`}
                      title="Findings & Analysis / Recommendation entered"
                    />
                  )}
                </button>
              );
            })}

            <button
              type="button"
              onClick={() => setActiveTab('all')}
              className={`ml-auto px-3 py-1.5 rounded-xl text-xs font-semibold transition cursor-pointer ${
                activeTab === 'all'
                  ? 'bg-[#332F2B] text-white shadow-2xs'
                  : 'bg-[#FAF5EE] dark:bg-[#25201A] text-[#332F2B] dark:text-[#F0E8DE] hover:bg-[#F5EBDD]'
              }`}
            >
              View All 6 Sections
            </button>
          </div>

          {/* 4. Official Document Preview + Inline Editable Findings & Analysis */}
          {loadingRecords ? (
            <div className="rounded-2xl border-2 border-[#D6C3A9] bg-white p-12 text-center text-xs text-[#6E665E]">
              <RefreshCw className="w-6 h-6 animate-spin text-[#A83232] mx-auto mb-2" />
              Loading all 10 months of recorded occupancy data for SY {schoolYearLabel}...
            </div>
          ) : (
            <div className="space-y-6">
              {(activeTab === 'all' || activeTab === 'students_annual') &&
                renderStudentSectionCard(reportData.studentsAnnual)}
              {(activeTab === 'all' || activeTab === 'students_first_sem') &&
                renderStudentSectionCard(reportData.studentsFirstSem)}
              {(activeTab === 'all' || activeTab === 'students_second_sem') &&
                renderStudentSectionCard(reportData.studentsSecondSem)}
              {(activeTab === 'all' || activeTab === 'faculty_annual') &&
                renderFacultySectionCard(reportData.facultyAnnual)}
              {(activeTab === 'all' || activeTab === 'faculty_first_sem') &&
                renderFacultySectionCard(reportData.facultyFirstSem)}
              {(activeTab === 'all' || activeTab === 'faculty_second_sem') &&
                renderFacultySectionCard(reportData.facultySecondSem)}

              {/* Signatories Preview Card */}
              <div className="rounded-2xl border border-[#D6C3A9] bg-white p-5 sm:px-8 grid grid-cols-1 sm:grid-cols-2 gap-8 text-[#332F2B]">
                <div>
                  <div className="text-xs text-[#6E665E] mb-6">Prepared by:</div>
                  <div className="font-heading font-bold text-sm text-[#1E1B18] uppercase border-b border-[#6E665E] pb-1 inline-block min-w-[220px]">
                    {reportData.preparedByName}
                  </div>
                  <div className="text-xs text-[#5C544E] mt-1">{reportData.preparedByPosition}</div>
                </div>
                <div>
                  <div className="text-xs text-[#6E665E] mb-6">Noted by:</div>
                  <div className="font-heading font-bold text-sm text-[#1E1B18] uppercase border-b border-[#6E665E] pb-1 inline-block min-w-[220px]">
                    {reportData.notedByName || '____________________________'}
                  </div>
                  <div className="text-xs text-[#5C544E] mt-1">{reportData.notedByPosition}</div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Fixed Modal Footer — 3 Official Export Buttons */}
        <div className="px-4 sm:px-6 py-3.5 border-t border-[#E6D7C3] dark:border-[#383028] bg-[#FAF5EE] dark:bg-[#241E18] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="text-xs text-[#6E665E] dark:text-[#A6998C] inline-flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-[#71865A] shrink-0" />
            <span>
              Exports all 6 sections (Annual, 1st Sem &amp; 2nd Sem for Students &amp; Faculty) with your Findings &amp; Analysis for <strong>SY {schoolYearLabel}</strong>.
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!canExport}
              onClick={() => handleExport('PDF')}
              className="px-3.5 py-2 rounded-xl bg-[#A83232] hover:bg-[#8E2828] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition shadow-2xs disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <FileType2 className="w-3.5 h-3.5" />
              <span>{exportingFormat === 'PDF' ? 'Building PDF...' : 'Export PDF'}</span>
            </button>

            <button
              type="button"
              disabled={!canExport}
              onClick={() => handleExport('DOCX')}
              className="px-3.5 py-2 rounded-xl bg-[#332F2B] hover:bg-[#1E1B18] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition shadow-2xs disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>{exportingFormat === 'DOCX' ? 'Building Word...' : 'Export Word'}</span>
            </button>

            <button
              type="button"
              disabled={!canExport}
              onClick={() => handleExport('XLSX')}
              className="px-3.5 py-2 rounded-xl bg-[#71865A] hover:bg-[#5E704A] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition shadow-2xs disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>{exportingFormat === 'XLSX' ? 'Building Excel...' : 'Export Excel'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
