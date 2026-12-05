import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  ArrowUpDown,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  FileSpreadsheet,
  FileText,
  FileType2,
  Filter,
  RefreshCw,
  Users,
  X,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import {
  LibraryArea,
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
import { getMonthDateRange, MONTH_NAMES } from '../utils/statistics';
import {
  computeSeatingStatisticsReport,
  formatLibraryHours,
  formatStatDecimal,
  OFFICIAL_SECTION_COLORS,
  OFFICIAL_SECTIONS_META,
  OfficialSeatingSectionKey,
  SeatingSectionSortOrder,
} from '../utils/seatingStatisticsReport';

const ALL_SECTION_KEYS: OfficialSeatingSectionKey[] = OFFICIAL_SECTIONS_META.map((s) => s.key);

const SECTION_FILTER_LABELS: Record<OfficialSeatingSectionKey, { label: string; hint?: string }> = {
  filipiniana: { label: 'Filipiniana' },
  reading_areas: { label: 'Reading Areas', hint: 'Circulation & Periodicals' },
  learning_commons: { label: 'Learning Commons' },
  discussion_rooms: { label: 'Discussion Rooms' },
  reference: { label: 'Reference' },
};
import {
  exportSeatingStatisticsToExcel,
  exportSeatingStatisticsToPDF,
  exportSeatingStatisticsToWord,
} from '../utils/seatingStatisticsExporters';

interface SeatingStatisticsReportModalProps {
  isOpen: boolean;
  onClose: () => void;
  profile: UserProfile;
  areas: LibraryArea[];
  initialMonth: number;
  initialYear: number;
  calendarActivities: CalendarActivity[];
  closedDaysOfWeek: number[];
  temporaryHourClosures: TemporaryHourClosure[];
  timeSlots: TimeSlotDefinition[];
  institutionalSettings: InstitutionalSettings;
  onInstitutionalSettingsUpdated: (next: InstitutionalSettings) => void;
  onNotify: (type: 'success' | 'error', message: string) => void;
  onExportLogged?: (format: 'PDF' | 'DOCX' | 'XLSX', monthLabel: string, grandTotal: number, schoolDays: number) => void;
}

export const SeatingStatisticsReportModal: React.FC<SeatingStatisticsReportModalProps> = ({
  isOpen,
  onClose,
  profile,
  areas,
  initialMonth,
  initialYear,
  calendarActivities,
  closedDaysOfWeek,
  temporaryHourClosures,
  timeSlots,
  institutionalSettings,
  onInstitutionalSettingsUpdated,
  onNotify,
  onExportLogged,
}) => {
  const [selectedMonth, setSelectedMonth] = useState<number>(initialMonth);
  const [selectedYear, setSelectedYear] = useState<number>(initialYear);
  const [semester, setSemester] = useState<string>(institutionalSettings.semester);
  const [schoolYear, setSchoolYear] = useState<string>(institutionalSettings.schoolYear);
  const [selectedSectionKeys, setSelectedSectionKeys] = useState<OfficialSeatingSectionKey[]>(ALL_SECTION_KEYS);
  const [sortBy, setSortBy] = useState<SeatingSectionSortOrder>('default');

  // Signatories (Prepared By Name automatically locked to logged-in Librarian)
  const [preparedByPosition, setPreparedByPosition] = useState<string>(
    institutionalSettings.defaultPreparedByPosition
  );
  const [notedByName, setNotedByName] = useState<string>(institutionalSettings.notedByName);
  const [notedByPosition, setNotedByPosition] = useState<string>(
    institutionalSettings.notedByPosition
  );
  const [savingSettings, setSavingSettings] = useState<boolean>(false);

  // Records for the selected month & year
  const [monthRecords, setMonthRecords] = useState<OccupancyRecord[]>([]);
  const [loadingRecords, setLoadingRecords] = useState<boolean>(false);
  const [exportingFormat, setExportingFormat] = useState<'PDF' | 'DOCX' | 'XLSX' | null>(null);

  // Sync defaults when modal opens or institutional settings update
  useEffect(() => {
    if (isOpen) {
      setSelectedMonth(initialMonth);
      setSelectedYear(initialYear);
      setSelectedSectionKeys(ALL_SECTION_KEYS);
      setSortBy('default');
    }
  }, [isOpen, initialMonth, initialYear]);

  useEffect(() => {
    setSemester(institutionalSettings.semester);
    setSchoolYear(institutionalSettings.schoolYear);
    setPreparedByPosition(institutionalSettings.defaultPreparedByPosition);
    setNotedByName(institutionalSettings.notedByName);
    setNotedByPosition(institutionalSettings.notedByPosition);
  }, [institutionalSettings]);

  // Fetch all occupancy records covering the entire selected reporting month & year
  const loadMonthRecords = useCallback(async () => {
    if (!isOpen) return;
    setLoadingRecords(true);
    try {
      const { startDate, endDate } = getMonthDateRange(selectedYear, selectedMonth);
      const { data, error } = await supabase.rpc('get_occupancy_records_range', {
        p_start_date: startDate,
        p_end_date: endDate,
        p_area_id: null,
      });

      if (!error && Array.isArray(data)) {
        setMonthRecords(data as OccupancyRecord[]);
      } else {
        // Fallback direct table select if RPC unavailable
        const { data: directData } = await supabase
          .from('occupancy_records')
          .select('*')
          .gte('record_date', startDate)
          .lte('record_date', endDate);
        setMonthRecords(Array.isArray(directData) ? (directData as OccupancyRecord[]) : []);
      }
    } catch (err: any) {
      console.error('Failed to fetch monthly seating records:', err);
      onNotify('error', `Could not load records for selected month: ${err?.message || 'Network error'}`);
      setMonthRecords([]);
    } finally {
      setLoadingRecords(false);
    }
  }, [isOpen, selectedYear, selectedMonth, onNotify]);

  useEffect(() => {
    if (isOpen) {
      loadMonthRecords();
    }
  }, [isOpen, loadMonthRecords]);

  const handleToggleSection = (key: OfficialSeatingSectionKey) => {
    setSelectedSectionKeys((prev) => {
      if (prev.includes(key)) {
        if (prev.length === 1) {
          onNotify('error', 'At least one library area must remain selected.');
          return prev;
        }
        return prev.filter((k) => k !== key);
      }
      return [...prev, key];
    });
  };

  // Compute automated statistical report reactively
  const reportData = useMemo(() => {
    return computeSeatingStatisticsReport({
      month: selectedMonth,
      year: selectedYear,
      areas,
      records: monthRecords,
      calendarActivities,
      closedDaysOfWeek,
      hourClosures: temporaryHourClosures,
      timeSlots,
      institutionName: institutionalSettings.institutionName,
      departmentName: institutionalSettings.departmentName,
      semester,
      schoolYear,
      preparedByName: profile.full_name,
      preparedByPosition,
      notedByName,
      notedByPosition,
      selectedSectionKeys,
      sortBy,
    });
  }, [
    selectedMonth,
    selectedYear,
    areas,
    monthRecords,
    calendarActivities,
    closedDaysOfWeek,
    temporaryHourClosures,
    timeSlots,
    institutionalSettings,
    semester,
    schoolYear,
    profile.full_name,
    preparedByPosition,
    notedByName,
    notedByPosition,
    selectedSectionKeys,
    sortBy,
  ]);

  const handleSaveSignatoryDefaults = async () => {
    setSavingSettings(true);
    try {
      const updated = await saveInstitutionalSettings(
        supabase,
        {
          semester,
          schoolYear,
          defaultPreparedByPosition: preparedByPosition,
          notedByName,
          notedByPosition,
        },
        profile
      );
      onInstitutionalSettingsUpdated(updated);
      onNotify('success', 'Saved signatory and term defaults to System Settings.');
    } catch (err: any) {
      onNotify('error', `Could not save defaults: ${err?.message || 'Error occurred'}`);
    } finally {
      setSavingSettings(false);
    }
  };

  const canExport = !loadingRecords && reportData.validationErrors.length === 0 && !exportingFormat;

  const handleExport = async (format: 'PDF' | 'DOCX' | 'XLSX') => {
    if (!canExport) return;
    setExportingFormat(format);
    try {
      if (format === 'PDF') {
        await exportSeatingStatisticsToPDF(reportData);
        onNotify('success', `Exported ${reportData.monthLabel} LIRC Seating Statistics Report by Area (PDF).`);
      } else if (format === 'DOCX') {
        await exportSeatingStatisticsToWord(reportData);
        onNotify('success', `Exported ${reportData.monthLabel} LIRC Seating Statistics Report by Area (Word).`);
      } else {
        exportSeatingStatisticsToExcel(reportData);
        onNotify('success', `Exported ${reportData.monthLabel} LIRC Seating Statistics Report by Area (Excel).`);
      }
      onExportLogged?.(
        format,
        reportData.monthLabel,
        reportData.grandTotalUsers,
        reportData.totalSchoolDays
      );
    } catch (err: any) {
      onNotify('error', `Export failed: ${err?.message || 'Error occurred'}`);
    } finally {
      setExportingFormat(null);
    }
  };

  if (!isOpen) return null;

  const currentYear = new Date().getFullYear();
  const yearChoices = Array.from(
    new Set([currentYear - 1, currentYear, currentYear + 1, 2025, 2026, 2027])
  ).sort();

  const hoursLabel = formatLibraryHours(reportData.averageLibraryHoursPerDay);

  return createPortal(
    <div className="fixed inset-0 z-[9999] bg-[#332F2B]/70 dark:bg-black/80 backdrop-blur-[2px] flex items-center justify-center p-2 sm:p-4 animate-literary-fade">
      <div className="literary-card shadow-2xl max-w-5xl w-full max-h-[94vh] flex flex-col relative overflow-hidden bg-white dark:bg-[#1C1814] border border-[#E6D7C3] dark:border-[#383028]">
        {/* Top Institutional Accent Bar */}
        <div className="h-1.5 w-full bg-gradient-to-r from-[#A83232] via-[#E7B84B] to-[#71865A] shrink-0" />

        {/* Modal Header */}
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-[#E6D7C3] dark:border-[#383028] flex items-center justify-between gap-3 shrink-0 bg-[#FAF5EE]/70 dark:bg-[#241E18]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-[#FDF3F3] dark:bg-[#331717] border border-[#E8BDBD] flex items-center justify-center text-[#A83232] dark:text-[#E25D5D] shrink-0">
              <Building2 className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-heading font-bold text-[#332F2B] dark:text-[#F0E8DE] truncate">
                LIRC Seating Statistics Report by Area
              </h2>
              <p className="text-xs text-[#6E665E] dark:text-[#A6998C] truncate">
                Official monthly seating statistics by area — automated calculations &amp; print-ready export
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
          {/* 1. Reporting Period & Term Controls */}
          <div className="p-4 rounded-2xl bg-white dark:bg-[#1E1914] border border-[#E6D7C3] dark:border-[#383028] shadow-2xs space-y-3">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-[#6E665E] dark:text-[#A6998C] mb-1">
                    Reporting Month *
                  </label>
                  <select
                    value={selectedMonth}
                    onChange={(e) => setSelectedMonth(Number(e.target.value))}
                    className="px-3 py-2 rounded-xl bg-[#FAF5EE] dark:bg-[#25201A] border border-[#D6C3A9] dark:border-[#383028] text-xs font-semibold text-[#332F2B] dark:text-[#F0E8DE] focus:outline-none focus:border-[#A83232]"
                  >
                    {MONTH_NAMES.map((mName, idx) => (
                      <option key={mName} value={idx + 1}>
                        {mName}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-[#6E665E] dark:text-[#A6998C] mb-1">
                    Reporting Year *
                  </label>
                  <select
                    value={selectedYear}
                    onChange={(e) => setSelectedYear(Number(e.target.value))}
                    className="px-3 py-2 rounded-xl bg-[#FAF5EE] dark:bg-[#25201A] border border-[#D6C3A9] dark:border-[#383028] text-xs font-stat font-semibold text-[#332F2B] dark:text-[#F0E8DE] focus:outline-none focus:border-[#A83232]"
                  >
                    {yearChoices.map((yr) => (
                      <option key={yr} value={yr}>
                        {yr}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-[#6E665E] dark:text-[#A6998C] mb-1">
                    Semester
                  </label>
                  <select
                    value={semester}
                    onChange={(e) => setSemester(e.target.value)}
                    className="px-3 py-2 rounded-xl bg-[#FAF5EE] dark:bg-[#25201A] border border-[#D6C3A9] dark:border-[#383028] text-xs font-semibold text-[#332F2B] dark:text-[#F0E8DE] focus:outline-none focus:border-[#A83232]"
                  >
                    <option value="First Semester">First Semester</option>
                    <option value="Second Semester">Second Semester</option>
                    <option value="Summer Term">Summer Term</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-[#6E665E] dark:text-[#A6998C] mb-1">
                    School Year
                  </label>
                  <input
                    type="text"
                    value={schoolYear}
                    onChange={(e) => setSchoolYear(e.target.value)}
                    placeholder="e.g. 2026-2027"
                    className="w-28 px-3 py-2 rounded-xl bg-[#FAF5EE] dark:bg-[#25201A] border border-[#D6C3A9] dark:border-[#383028] text-xs font-stat font-semibold text-[#332F2B] dark:text-[#F0E8DE] focus:outline-none focus:border-[#A83232]"
                  />
                </div>
              </div>

              <button
                type="button"
                onClick={loadMonthRecords}
                disabled={loadingRecords}
                className="px-4 py-2 rounded-xl bg-[#A83232] hover:bg-[#8E2828] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition shadow-2xs disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingRecords ? 'animate-spin' : ''}`} />
                <span>{loadingRecords ? 'Calculating...' : 'Recalculate Report'}</span>
              </button>
            </div>

            {/* Area Filtering & Sorting Controls */}
            <div className="pt-3 border-t border-[#E6D7C3]/60 dark:border-[#383028] space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#332F2B] dark:text-[#F0E8DE]">
                    <Filter className="w-3.5 h-3.5 text-[#A83232]" />
                    Library Area Filter
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                      !reportData.isAreaFiltered
                        ? 'bg-[#F2F6EE] dark:bg-[#1E2618] text-[#455436] dark:text-[#A5C38A] border-[#C9D8B8] dark:border-[#3D4E2E]'
                        : 'bg-[#FDF3F3] dark:bg-[#331717] text-[#A83232] dark:text-[#F5A3A3] border-[#E8BDBD] dark:border-[#5C2424]'
                    }`}
                  >
                    {!reportData.isAreaFiltered
                      ? 'All Areas (Default · 5 Sections)'
                      : selectedSectionKeys.length === 1
                      ? `Single Area · ${reportData.areaFilterLabel}`
                      : `Multiple Areas · ${selectedSectionKeys.length} of ${ALL_SECTION_KEYS.length} Selected`}
                  </span>
                  <span className="text-[10px] text-[#6E665E] dark:text-[#A6998C]">
                    (Baggage excluded)
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedSectionKeys(ALL_SECTION_KEYS)}
                    disabled={!reportData.isAreaFiltered}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition cursor-pointer disabled:cursor-default ${
                      !reportData.isAreaFiltered
                        ? 'bg-[#71865A] text-white border-[#71865A]'
                        : 'bg-[#FAF5EE] dark:bg-[#25201A] hover:bg-[#F5EBDD] text-[#332F2B] dark:text-[#F0E8DE] border-[#D6C3A9] dark:border-[#383028]'
                    }`}
                  >
                    All Areas
                  </button>

                  <div className="inline-flex items-center gap-1.5">
                    <ArrowUpDown className="w-3.5 h-3.5 text-[#6E665E] dark:text-[#A6998C]" />
                    <select
                      aria-label="Sort library areas"
                      value={sortBy}
                      onChange={(e) => setSortBy(e.target.value as SeatingSectionSortOrder)}
                      className="px-2.5 py-1 rounded-lg bg-[#FAF5EE] dark:bg-[#25201A] border border-[#D6C3A9] dark:border-[#383028] text-[11px] font-semibold text-[#332F2B] dark:text-[#F0E8DE] focus:outline-none focus:border-[#A83232]"
                    >
                      <option value="default">Sort: Standard Order</option>
                      <option value="name_asc">Sort: Area Name (A–Z)</option>
                      <option value="users_desc">Sort: Highest Users First</option>
                      <option value="users_asc">Sort: Lowest Users First</option>
                    </select>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                {OFFICIAL_SECTIONS_META.map((meta) => {
                  const isChecked = selectedSectionKeys.includes(meta.key);
                  const isSoleSelected = isChecked && selectedSectionKeys.length === 1;
                  const metaLabel = SECTION_FILTER_LABELS[meta.key];
                  const accent = OFFICIAL_SECTION_COLORS[meta.key];

                  return (
                    <div
                      key={meta.key}
                      className={`group inline-flex items-center rounded-xl border transition ${
                        isChecked
                          ? 'bg-[#FFFDF9] dark:bg-[#28211B] border-[#A83232]/50 shadow-2xs'
                          : 'bg-[#FAF5EE]/50 dark:bg-[#191512] border-[#E6D7C3] dark:border-[#383028] opacity-70 hover:opacity-100'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleToggleSection(meta.key)}
                        aria-pressed={isChecked}
                        className="px-2.5 py-1.5 inline-flex items-center gap-2 text-left cursor-pointer"
                      >
                        <span
                          className={`w-4 h-4 rounded-md border flex items-center justify-center shrink-0 transition ${
                            isChecked
                              ? 'bg-[#A83232] border-[#A83232] text-white'
                              : 'bg-white dark:bg-[#1C1814] border-[#D6C3A9] dark:border-[#4A4036]'
                          }`}
                        >
                          {isChecked && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                        </span>
                        <span
                          className="w-2.5 h-2.5 rounded-xs shrink-0"
                          style={{ backgroundColor: accent }}
                        />
                        <span className="text-xs font-semibold text-[#332F2B] dark:text-[#F0E8DE]">
                          {metaLabel.label}
                          {metaLabel.hint && (
                            <span className="text-[10px] font-normal text-[#6E665E] dark:text-[#A6998C] ml-1">
                              ({metaLabel.hint})
                            </span>
                          )}
                        </span>
                      </button>

                      {!isSoleSelected && (
                        <button
                          type="button"
                          onClick={() => setSelectedSectionKeys([meta.key])}
                          title={`Show only ${metaLabel.label}`}
                          className="mr-1.5 px-1.5 py-0.5 rounded-md text-[10px] font-semibold text-[#A83232] dark:text-[#F5A3A3] hover:bg-[#FDF3F3] dark:hover:bg-[#331717] transition cursor-pointer"
                        >
                          Only
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Automated Schedule & Exclusion Audit Strip */}
            <div className="pt-3 border-t border-[#E6D7C3]/60 dark:border-[#383028] flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-[#6E665E] dark:text-[#A6998C]">
              <span className="inline-flex items-center gap-1 font-medium text-[#332F2B] dark:text-[#F0E8DE]">
                <Calendar className="w-3.5 h-3.5 text-[#A83232]" />
                <strong>{reportData.totalSchoolDays}</strong> eligible school days
              </span>
              <span className="inline-flex items-center gap-1 font-medium text-[#332F2B] dark:text-[#F0E8DE]">
                <Clock className="w-3.5 h-3.5 text-[#71865A]" />
                <strong>{hoursLabel}</strong> hrs/day avg ({reportData.totalEligibleHours.toFixed(1)} total hrs)
              </span>
              <span>
                Excluded full days: <strong>{reportData.excludedWholeDays.length}</strong>
              </span>
              {reportData.excludedPartialHoursTotal > 0 && (
                <span>
                  Partial closures subtracted: <strong>{reportData.excludedPartialHoursTotal.toFixed(1)} hrs</strong>
                </span>
              )}
              <span>
                Records included: <strong>{reportData.totalEligibleRecordsProcessed.toLocaleString()}</strong>
                {reportData.totalExcludedRecordsOmitted > 0 && (
                  <> ({reportData.totalExcludedRecordsOmitted} excluded-slot omitted)</>
                )}
              </span>
              <span className="text-[#71865A] font-semibold">✓ Baggage Excluded</span>
            </div>
          </div>

          {/* 2. Validation Alerts */}
          {reportData.validationErrors.length > 0 && (
            <div className="p-3.5 rounded-xl bg-[#FDF3F3] dark:bg-[#331717] border border-[#E8BDBD] text-xs text-[#A83232] dark:text-[#F5A3A3] flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <ul className="list-disc pl-4 space-y-0.5">
                {reportData.validationErrors.map((err, i) => (
                  <li key={i}>{err}</li>
                ))}
              </ul>
            </div>
          )}

          {reportData.validationWarnings.length > 0 &&
            reportData.validationErrors.length === 0 && (
              <div className="p-3 rounded-xl bg-[#FAF5EE] dark:bg-[#25201A] border border-[#D6C3A9] dark:border-[#383028] text-xs text-[#6E665E] dark:text-[#A6998C] flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#B88412]" />
                <div className="space-y-0.5">
                  {reportData.validationWarnings.map((w, i) => (
                    <div key={i}>{w}</div>
                  ))}
                </div>
              </div>
            )}

          {/* 3. Signatories Editor (Prepared By auto-populated; Noted By editable) */}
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
              {/* Prepared By */}
              <div className="p-3 rounded-xl bg-[#FAF5EE]/70 dark:bg-[#25201A] border border-[#E6D7C3] dark:border-[#383028] space-y-2">
                <div className="text-[11px] font-bold text-[#6E665E] uppercase tracking-wider flex items-center justify-between">
                  <span>Prepared By (Logged-in Librarian)</span>
                  <span className="text-[10px] font-semibold text-[#71865A] normal-case">Auto-retrieved</span>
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

              {/* Noted By */}
              <div className="p-3 rounded-xl bg-[#FAF5EE]/70 dark:bg-[#25201A] border border-[#E6D7C3] dark:border-[#383028] space-y-2">
                <div className="text-[11px] font-bold text-[#6E665E] uppercase tracking-wider flex items-center justify-between">
                  <span>Noted By (LIRC Director)</span>
                  <span className="text-[10px] font-semibold text-[#A83232] normal-case">Editable</span>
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

          {/* 4. OFFICIAL PRINT-READY DOCUMENT PREVIEW */}
          <div className="rounded-2xl border-2 border-[#D6C3A9] dark:border-[#383028] bg-white text-[#332F2B] shadow-md overflow-hidden">
            {/* Preview Banner Strip */}
            <div className="px-4 py-2 bg-[#332F2B] text-[#FAF5EE] text-[11px] font-semibold flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-[#E7B84B]" />
                Official Document Preview — {reportData.monthLabel}
                {reportData.isAreaFiltered
                  ? ` · ${reportData.sections.length === 1 ? reportData.sections[0].proseName : `${reportData.sections.length} Selected Areas`}`
                  : ''}
              </span>
              <span className="text-[#D6C3A9] font-stat">
                Matches PDF, Word &amp; Excel exports
              </span>
            </div>

            {loadingRecords ? (
              <div className="p-12 text-center text-xs text-[#6E665E]">
                <RefreshCw className="w-6 h-6 animate-spin text-[#A83232] mx-auto mb-2" />
                Loading recorded occupancy entries and computing statistics for {reportData.monthLabel}...
              </div>
            ) : (
              <div>
                {/* A. Full-Bleed Official Institutional Header Banner */}
                <div className="w-full overflow-hidden">
                  <img
                    src="/cjc-header.jpg"
                    alt="Cor Jesu College, Inc. Official Header"
                    className="w-full h-auto block object-cover"
                  />
                </div>

                <div className="px-5 sm:px-8 pt-4 pb-6 sm:pb-8 space-y-6">
                  <div className="flex flex-col items-center text-center pb-5 border-b-2 border-[#A83232]/25">
                    <div className="space-y-0.5">
                      <p className="text-sm sm:text-base font-heading font-bold text-[#1E1B18] tracking-wide uppercase">
                        {reportData.departmentName}
                      </p>
                      <h4 className="text-sm sm:text-base font-heading font-bold text-[#1E1B18] tracking-wide uppercase">
                        {reportData.reportTitle}
                      </h4>
                      <p className="text-xs text-[#5C544E] font-medium">
                        {reportData.semester}, SY: {reportData.schoolYear}
                      </p>
                      <div className="inline-block mt-1 px-3 py-0.5 rounded-full bg-[#FAF5EE] border border-[#E6D7C3] text-xs font-bold text-[#A83232]">
                        {reportData.monthLabel}
                      </div>
                      {reportData.isAreaFiltered && (
                        <p className="text-[11px] font-semibold text-[#5C544E] pt-1">
                          Areas Included: {reportData.areaFilterLabel}
                        </p>
                      )}
                    </div>
                  </div>

                {/* B. General Population & Schedule Info */}
                <div className="rounded-xl bg-[#FAF5EE] border border-[#E6D7C3] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-[#A83232] flex items-center gap-1.5">
                      <Users className="w-3.5 h-3.5" />
                      General Population &amp; Library Schedule Summary
                    </div>
                    <span className="text-[10px] font-semibold text-[#71865A]">
                      Auto-computed for {reportData.monthLabel}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-2 text-xs">
                    <div className="flex items-center justify-between border-b border-dashed border-[#D6C3A9] pb-1">
                      <span className="text-[#5C544E]">Total Student Population</span>
                      <span className="font-stat font-bold text-sm text-[#1E1B18]">
                        {reportData.totalStudentPopulation.toLocaleString()}
                      </span>
                    </div>
                    <div className="flex items-center justify-between border-b border-dashed border-[#D6C3A9] pb-1">
                      <span className="text-[#5C544E]">Total Number of School Days</span>
                      <span className="font-stat font-bold text-sm text-[#1E1B18]">
                        {reportData.totalSchoolDays}
                      </span>
                    </div>
                    <div className="flex items-center justify-between border-b border-dashed border-[#D6C3A9] pb-1">
                      <span className="text-[#5C544E]">Total Faculty Population</span>
                      <span className="font-stat font-bold text-sm text-[#1E1B18]">
                        {reportData.totalFacultyPopulation.toLocaleString()}
                      </span>
                    </div>
                    <div className="flex items-center justify-between border-b border-dashed border-[#D6C3A9] pb-1">
                      <span className="text-[#5C544E]">Total Library Hours per Day</span>
                      <span className="font-stat font-bold text-sm text-[#1E1B18]">
                        {hoursLabel}
                      </span>
                    </div>
                  </div>
                </div>

                {/* C. Individual Statistical Report Per Library Section (Reference Format) */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {reportData.sections.map((sec, idx) => {
                    const avgDayStr = formatStatDecimal(sec.averageUsersPerDay);
                    const avgHrStr = formatStatDecimal(sec.averageUsersPerHour);
                    const pctStr = `${formatStatDecimal(sec.studentUsagePercentage)}%`;
                    const isLastOdd =
                      idx === reportData.sections.length - 1 &&
                      reportData.sections.length % 2 === 1;

                    return (
                      <div
                        key={sec.key}
                        className={`rounded-xl border border-[#D6C3A9] overflow-hidden bg-white shadow-2xs ${
                          isLastOdd ? 'md:col-span-2' : ''
                        }`}
                      >
                        <div className="px-4 py-2.5 bg-[#F5EBDD] border-b border-[#E6D7C3] flex items-center justify-between gap-2">
                          <div>
                            <h5 className="text-xs sm:text-sm font-heading font-bold text-[#A83232] tracking-wide">
                              {sec.title}
                            </h5>
                            {sec.subtitle && (
                              <div className="text-[10px] font-semibold text-[#5C544E]">
                                {sec.subtitle}
                              </div>
                            )}
                          </div>
                          <div className="text-right">
                            <div className="text-[10px] text-[#6E665E] uppercase font-semibold">
                              Total No. of Users
                            </div>
                            <div className="text-sm sm:text-base font-stat font-bold text-[#1E1B18]">
                              {sec.totalUsers.toLocaleString()}
                            </div>
                          </div>
                        </div>

                        <div className="p-4 space-y-3 text-xs">
                          {/* Formula 1: Average Users per Day */}
                          <div className="flex items-center gap-3">
                            <div className="w-16 text-center font-stat shrink-0">
                              <div className="font-bold text-[#1E1B18] border-b border-[#6E665E] pb-0.5 text-[11px]">
                                {sec.totalUsers.toLocaleString()}
                              </div>
                              <div className="text-[#5C544E] pt-0.5 text-[11px]">
                                {reportData.totalSchoolDays}
                              </div>
                            </div>
                            <div className="flex-1 leading-snug">
                              <span className="font-stat font-bold text-[#A83232] text-sm mr-1.5">
                                = {avgDayStr}
                              </span>
                              <span className="text-[#5C544E]">
                                average no. of users in the {sec.proseName} per day
                              </span>
                            </div>
                          </div>

                          {/* Formula 2: Average Users per Hour */}
                          <div className="flex items-center gap-3">
                            <div className="w-16 text-center font-stat shrink-0">
                              <div className="font-bold text-[#1E1B18] border-b border-[#6E665E] pb-0.5 text-[11px]">
                                {avgDayStr}
                              </div>
                              <div className="text-[#5C544E] pt-0.5 text-[11px]">
                                {hoursLabel}
                              </div>
                            </div>
                            <div className="flex-1 leading-snug">
                              <span className="font-stat font-bold text-[#A83232] text-sm mr-1.5">
                                = {avgHrStr}
                              </span>
                              <span className="text-[#5C544E]">
                                average no. of users in the {sec.proseName} per hour
                              </span>
                            </div>
                          </div>

                          {/* Formula 3: Percentage of Students Using Section per Day */}
                          <div className="flex items-center gap-3">
                            <div className="w-16 text-center font-stat shrink-0">
                              <div className="font-bold text-[#1E1B18] border-b border-[#6E665E] pb-0.5 text-[11px]">
                                {avgDayStr}
                              </div>
                              <div className="text-[#5C544E] pt-0.5 text-[11px]">
                                {reportData.totalStudentPopulation.toLocaleString()}
                              </div>
                            </div>
                            <div className="flex-1 leading-snug">
                              <span className="font-stat font-bold text-[#455436] text-sm mr-1.5">
                                = {pctStr}
                              </span>
                              <span className="text-[#5C544E]">
                                of students were using the {sec.proseName} per day
                              </span>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* D. Consolidated Section Summary — Pie Graph */}
                <div className="rounded-xl border border-[#D6C3A9] bg-white overflow-hidden shadow-2xs">
                  <div className="px-4 py-2.5 bg-[#FAF5EE] border-b border-[#E6D7C3] flex flex-wrap items-center justify-between gap-2">
                    <h5 className="text-xs sm:text-sm font-heading font-bold text-[#A83232] uppercase tracking-wide">
                      Consolidated Section Summary — Distribution by Library Section
                    </h5>
                    <span className="text-xs font-stat font-semibold text-[#5C544E]">
                      Total Users: {reportData.grandTotalUsers.toLocaleString()}
                    </span>
                  </div>

                  <div className="p-4 sm:p-5 grid grid-cols-1 md:grid-cols-12 gap-5 items-center">
                    {/* SVG Pie Chart */}
                    <div className="md:col-span-5 flex items-center justify-center">
                      {(() => {
                        const total = reportData.grandTotalUsers;
                        const nonZero = reportData.sections.filter((s) => s.totalUsers > 0);
                        const cx = 110;
                        const cy = 110;
                        const r = 102;

                        if (total <= 0) {
                          return (
                            <svg viewBox="0 0 220 220" className="w-56 h-56 sm:w-64 sm:h-64">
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
                          );
                        }

                        let cumulativeAngle = -Math.PI / 2;

                        return (
                          <svg
                            viewBox="0 0 220 220"
                            className="w-56 h-56 sm:w-64 sm:h-64 drop-shadow-xs"
                            role="img"
                            aria-label="Consolidated Section Summary Pie Chart"
                          >
                            {nonZero.map((sec) => {
                              const share = sec.totalUsers / total;
                              const sweep = share * Math.PI * 2;
                              const color = OFFICIAL_SECTION_COLORS[sec.key] || '#A83232';
                              const startAngle = cumulativeAngle;
                              const endAngle = startAngle + sweep;
                              cumulativeAngle = endAngle;

                              if (nonZero.length === 1) {
                                return (
                                  <g key={sec.key}>
                                    <circle cx={cx} cy={cy} r={r} fill={color}>
                                      <title>
                                        {sec.proseName}: {sec.totalUsers.toLocaleString()} (100.0%)
                                      </title>
                                    </circle>
                                    <text
                                      x={cx}
                                      y={cy + 5}
                                      textAnchor="middle"
                                      fill={sec.key === 'reference' ? '#1E1B18' : '#FFFFFF'}
                                      fontSize="14"
                                      fontWeight="700"
                                    >
                                      100.0%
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
                              const lx = cx + r * 0.62 * Math.cos(midAngle);
                              const ly = cy + r * 0.62 * Math.sin(midAngle);

                              return (
                                <g key={sec.key}>
                                  <path
                                    d={d}
                                    fill={color}
                                    stroke="#FFFFFF"
                                    strokeWidth="2.5"
                                  >
                                    <title>
                                      {sec.proseName}: {sec.totalUsers.toLocaleString()} ({(share * 100).toFixed(1)}%)
                                    </title>
                                  </path>
                                  {share >= 0.06 && (
                                    <text
                                      x={lx}
                                      y={ly + 4}
                                      textAnchor="middle"
                                      fill={sec.key === 'reference' ? '#1E1B18' : '#FFFFFF'}
                                      fontSize="11.5"
                                      fontWeight="700"
                                    >
                                      {(share * 100).toFixed(1)}%
                                    </text>
                                  )}
                                </g>
                              );
                            })}
                          </svg>
                        );
                      })()}
                    </div>

                    {/* Color-Coded Section Legend & Summary */}
                    <div className="md:col-span-7 space-y-2">
                      {reportData.sections.map((s) => {
                        const color = OFFICIAL_SECTION_COLORS[s.key] || '#A83232';
                        const sharePct =
                          reportData.grandTotalUsers > 0
                            ? (s.totalUsers / reportData.grandTotalUsers) * 100
                            : 0;
                        return (
                          <div
                            key={s.key}
                            className="p-2.5 rounded-lg bg-[#FAF5EE]/80 border border-[#E6D7C3] flex items-center justify-between gap-3 text-xs"
                          >
                            <div className="flex items-start gap-2.5 min-w-0">
                              <span
                                className="w-3 h-3 rounded-xs shrink-0 mt-0.5"
                                style={{ backgroundColor: color }}
                              />
                              <div className="min-w-0">
                                <div className="font-semibold text-[#1E1B18] truncate">
                                  {s.proseName}
                                  {s.subtitle && (
                                    <span className="text-[10px] font-normal text-[#6E665E] ml-1">
                                      (Circulation &amp; Periodicals)
                                    </span>
                                  )}
                                </div>
                                <div className="text-[10px] text-[#5C544E] font-stat">
                                  Avg/Day: {formatStatDecimal(s.averageUsersPerDay)} · Avg/Hr:{' '}
                                  {formatStatDecimal(s.averageUsersPerHour)} ·{' '}
                                  {formatStatDecimal(s.studentUsagePercentage)}% of students/day
                                </div>
                              </div>
                            </div>
                            <div className="text-right font-stat shrink-0">
                              <div className="font-bold text-[#A83232]">
                                {s.totalUsers.toLocaleString()}
                              </div>
                              <div className="text-[10px] font-semibold text-[#5C544E]">
                                {sharePct.toFixed(1)}%
                              </div>
                            </div>
                          </div>
                        );
                      })}

                      <div className="px-3 py-2 rounded-lg bg-[#F5EBDD] border border-[#D6C3A9] flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-[#1E1B18]">
                        <span>
                          {reportData.isAreaFiltered
                            ? `SELECTED ${reportData.sections.length === 1 ? 'SECTION' : `SECTIONS (${reportData.sections.length})`} TOTAL`
                            : 'OVERALL TOTAL (ALL 5 SECTIONS)'}
                        </span>
                        <span className="font-stat text-[#A83232]">
                          {reportData.grandTotalUsers.toLocaleString()} users ·{' '}
                          {formatStatDecimal(reportData.grandAverageUsersPerDay)}/day ·{' '}
                          {formatStatDecimal(reportData.grandAverageUsersPerHour)}/hr
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* E. Prepared By & Noted By Signatories */}
                <div className="pt-6 grid grid-cols-1 sm:grid-cols-2 gap-8 border-t border-[#E6D7C3]">
                  <div>
                    <div className="text-xs text-[#6E665E] mb-6">Prepared by:</div>
                    <div className="font-heading font-bold text-sm text-[#1E1B18] uppercase border-b border-[#6E665E] pb-1 inline-block min-w-[220px]">
                      {reportData.preparedByName}
                    </div>
                    <div className="text-xs text-[#5C544E] mt-1">
                      {reportData.preparedByPosition}
                    </div>
                  </div>

                  <div>
                    <div className="text-xs text-[#6E665E] mb-6">Noted by:</div>
                    <div className="font-heading font-bold text-sm text-[#1E1B18] uppercase border-b border-[#6E665E] pb-1 inline-block min-w-[220px]">
                      {reportData.notedByName || '____________________________'}
                    </div>
                    <div className="text-xs text-[#5C544E] mt-1">
                      {reportData.notedByPosition}
                    </div>
                  </div>
                </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Fixed Modal Footer — 3 Official Export Buttons */}
        <div className="px-4 sm:px-6 py-3.5 border-t border-[#E6D7C3] dark:border-[#383028] bg-[#FAF5EE] dark:bg-[#241E18] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="text-xs text-[#6E665E] dark:text-[#A6998C]">
            {reportData.validationErrors.length > 0 ? (
              <span className="text-[#A83232] dark:text-[#F5A3A3] font-semibold">
                Resolve required validation items above to enable export.
              </span>
            ) : (
              <span>
                All calculations verified for <strong>{reportData.monthLabel}</strong>. Ready to export.
              </span>
            )}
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
