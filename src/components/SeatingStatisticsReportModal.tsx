import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  AlertTriangle,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  FileSpreadsheet,
  FileText,
  FileType2,
  RefreshCw,
  Save,
  Settings,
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
} from '../utils/seatingStatisticsReport';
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
  onOpenAdvancedSettings?: () => void;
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
  onOpenAdvancedSettings,
  onNotify,
  onExportLogged,
}) => {
  const [selectedMonth, setSelectedMonth] = useState<number>(initialMonth);
  const [selectedYear, setSelectedYear] = useState<number>(initialYear);
  const [semester, setSemester] = useState<string>(institutionalSettings.semester);
  const [schoolYear, setSchoolYear] = useState<string>(institutionalSettings.schoolYear);

  // Signatories (Prepared By Name automatically locked to logged-in Librarian)
  const [preparedByPosition, setPreparedByPosition] = useState<string>(
    institutionalSettings.defaultPreparedByPosition
  );
  const [notedByName, setNotedByName] = useState<string>(institutionalSettings.notedByName);
  const [notedByPosition, setNotedByPosition] = useState<string>(
    institutionalSettings.notedByPosition
  );

  // Inline quick-config for missing population settings
  const [quickStudentPop, setQuickStudentPop] = useState<string>(
    institutionalSettings.totalStudentPopulation > 0
      ? String(institutionalSettings.totalStudentPopulation)
      : ''
  );
  const [quickFacultyPop, setQuickFacultyPop] = useState<string>(
    institutionalSettings.totalFacultyPopulation > 0
      ? String(institutionalSettings.totalFacultyPopulation)
      : ''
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
    }
  }, [isOpen, initialMonth, initialYear]);

  useEffect(() => {
    setSemester(institutionalSettings.semester);
    setSchoolYear(institutionalSettings.schoolYear);
    setPreparedByPosition(institutionalSettings.defaultPreparedByPosition);
    setNotedByName(institutionalSettings.notedByName);
    setNotedByPosition(institutionalSettings.notedByPosition);
    setQuickStudentPop(
      institutionalSettings.totalStudentPopulation > 0
        ? String(institutionalSettings.totalStudentPopulation)
        : ''
    );
    setQuickFacultyPop(
      institutionalSettings.totalFacultyPopulation > 0
        ? String(institutionalSettings.totalFacultyPopulation)
        : ''
    );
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
      totalStudentPopulation: institutionalSettings.totalStudentPopulation,
      totalFacultyPopulation: institutionalSettings.totalFacultyPopulation,
      preparedByName: profile.full_name,
      preparedByPosition,
      notedByName,
      notedByPosition,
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
  ]);

  const handleSaveQuickPopulationSettings = async () => {
    const stuPop = Math.max(0, Math.round(Number(quickStudentPop) || 0));
    const facPop = Math.max(0, Math.round(Number(quickFacultyPop) || 0));
    if (stuPop <= 0) {
      onNotify('error', 'Please enter a valid Total Student Population greater than 0.');
      return;
    }
    setSavingSettings(true);
    try {
      const updated = await saveInstitutionalSettings(
        supabase,
        {
          totalStudentPopulation: stuPop,
          totalFacultyPopulation: facPop,
          semester,
          schoolYear,
          defaultPreparedByPosition: preparedByPosition,
          notedByName,
          notedByPosition,
        },
        profile
      );
      onInstitutionalSettingsUpdated(updated);
      onNotify('success', 'Population & institutional settings saved to System Settings.');
    } catch (err: any) {
      onNotify('error', `Failed to save settings: ${err?.message || 'Error occurred'}`);
    } finally {
      setSavingSettings(false);
    }
  };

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
        onNotify('success', `Exported ${reportData.monthLabel} LIRC Seating Statistics Report (PDF).`);
      } else if (format === 'DOCX') {
        await exportSeatingStatisticsToWord(reportData);
        onNotify('success', `Exported ${reportData.monthLabel} LIRC Seating Statistics Report (Word).`);
      } else {
        exportSeatingStatisticsToExcel(reportData);
        onNotify('success', `Exported ${reportData.monthLabel} LIRC Seating Statistics Report (Excel).`);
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
                LIRC Seating Statistics Report
              </h2>
              <p className="text-xs text-[#6E665E] dark:text-[#A6998C] truncate">
                Official monthly seating statistics by section — automated calculations &amp; print-ready export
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

          {/* 2. Missing System Settings / Validation Alerts */}
          {(institutionalSettings.totalStudentPopulation <= 0 ||
            institutionalSettings.totalFacultyPopulation <= 0) && (
            <div className="p-4 rounded-2xl bg-[#FEF9EC] dark:bg-[#2A2112] border border-[#E7B84B] space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5 text-xs text-[#7D5B06] dark:text-[#F5D075]">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold">
                      Population Figures Needed in System Settings
                    </p>
                    <p className="mt-0.5 leading-relaxed">
                      Total Student Population and/or Total Faculty Population are not yet saved in System Settings. Enter them once below to save directly to System Settings — future reports will retrieve them automatically.
                    </p>
                  </div>
                </div>
                {onOpenAdvancedSettings && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenAdvancedSettings();
                    }}
                    className="shrink-0 px-2.5 py-1.5 rounded-lg border border-[#E7B84B] bg-white dark:bg-[#1E1914] text-[#7D5B06] dark:text-[#F5D075] text-[11px] font-semibold inline-flex items-center gap-1 hover:bg-[#FAF5EE] cursor-pointer transition"
                  >
                    <Settings className="w-3 h-3" />
                    <span>System Settings</span>
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-end gap-3 pt-1">
                <div>
                  <label className="block text-[11px] font-semibold text-[#7D5B06] dark:text-[#F5D075] mb-1">
                    Total Student Population *
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={quickStudentPop}
                    onChange={(e) => setQuickStudentPop(e.target.value)}
                    placeholder="e.g. 4634"
                    className="w-40 px-3 py-1.5 rounded-xl bg-white dark:bg-[#1E1914] border border-[#E7B84B] text-xs font-stat font-bold text-[#332F2B] dark:text-[#F0E8DE]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#7D5B06] dark:text-[#F5D075] mb-1">
                    Total Faculty Population
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={quickFacultyPop}
                    onChange={(e) => setQuickFacultyPop(e.target.value)}
                    placeholder="e.g. 109"
                    className="w-40 px-3 py-1.5 rounded-xl bg-white dark:bg-[#1E1914] border border-[#E7B84B] text-xs font-stat font-bold text-[#332F2B] dark:text-[#F0E8DE]"
                  />
                </div>
                <button
                  type="button"
                  disabled={savingSettings}
                  onClick={handleSaveQuickPopulationSettings}
                  className="px-4 py-1.5 rounded-xl bg-[#A83232] hover:bg-[#8E2828] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition disabled:opacity-50"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{savingSettings ? 'Saving...' : 'Save to System Settings'}</span>
                </button>
              </div>
            </div>
          )}

          {reportData.validationErrors.length > 0 &&
            institutionalSettings.totalStudentPopulation > 0 && (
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
            <div className="px-4 py-2 bg-[#332F2B] text-[#FAF5EE] text-[11px] font-semibold flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-[#E7B84B]" />
                Official Document Preview — {reportData.monthLabel}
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
              <div className="p-5 sm:p-8 space-y-6">
                {/* A. Institutional Header */}
                <div className="relative flex flex-col items-center text-center pb-5 border-b-2 border-[#A83232]/25">
                  <div className="flex items-center justify-center gap-3 sm:gap-4">
                    <img
                      src="/logo.png"
                      alt="Institution Logo"
                      className="w-12 h-9 sm:w-16 sm:h-11 object-contain shrink-0"
                    />
                    <div className="text-center">
                      <h3 className="text-base sm:text-xl font-heading font-extrabold tracking-wide text-[#A83232] uppercase">
                        {reportData.institutionName}
                      </h3>
                      <p className="text-xs sm:text-sm font-semibold text-[#332F2B] uppercase tracking-wider">
                        {reportData.departmentName}
                      </p>
                    </div>
                  </div>

                  <div className="mt-3 space-y-0.5">
                    <h4 className="text-sm sm:text-base font-heading font-bold text-[#1E1B18] tracking-wide uppercase">
                      {reportData.reportTitle}
                    </h4>
                    <p className="text-xs text-[#5C544E] font-medium">
                      {reportData.semester}, SY: {reportData.schoolYear}
                    </p>
                    <div className="inline-block mt-1 px-3 py-0.5 rounded-full bg-[#FAF5EE] border border-[#E6D7C3] text-xs font-bold text-[#A83232]">
                      {reportData.monthLabel}
                    </div>
                  </div>
                </div>

                {/* B. General Population & Schedule Info */}
                <div className="rounded-xl bg-[#FAF5EE] border border-[#E6D7C3] p-4">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#A83232] mb-2.5 flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5" />
                    General Population &amp; Library Schedule
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-2 text-xs">
                    <div className="flex items-center justify-between border-b border-dashed border-[#D6C3A9] pb-1">
                      <span className="text-[#5C544E]">Total Student Population</span>
                      <span className="font-stat font-bold text-sm text-[#1E1B18]">
                        {reportData.totalStudentPopulation > 0
                          ? reportData.totalStudentPopulation.toLocaleString()
                          : 'Not Set'}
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

                {/* D. Consolidated Summary Table */}
                <div className="overflow-x-auto rounded-xl border border-[#E6D7C3]">
                  <table className="w-full text-left text-xs min-w-[520px]">
                    <thead className="bg-[#A83232] text-white">
                      <tr>
                        <th className="py-2.5 px-3.5 font-semibold">Library Section</th>
                        <th className="py-2.5 px-3.5 font-semibold text-right">Total Users</th>
                        <th className="py-2.5 px-3.5 font-semibold text-right">Avg / Day</th>
                        <th className="py-2.5 px-3.5 font-semibold text-right">Avg / Hour</th>
                        <th className="py-2.5 px-3.5 font-semibold text-right">% of Students / Day</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E6D7C3]/70">
                      {reportData.sections.map((s) => (
                        <tr key={s.key} className="hover:bg-[#FAF5EE]/60">
                          <td className="py-2 px-3.5 font-semibold text-[#332F2B]">
                            {s.proseName}
                            {s.subtitle && (
                              <span className="text-[10px] font-normal text-[#6E665E] ml-1.5">
                                (Circulation &amp; Periodicals)
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-3.5 text-right font-stat font-semibold">
                            {s.totalUsers.toLocaleString()}
                          </td>
                          <td className="py-2 px-3.5 text-right font-stat">
                            {formatStatDecimal(s.averageUsersPerDay)}
                          </td>
                          <td className="py-2 px-3.5 text-right font-stat">
                            {formatStatDecimal(s.averageUsersPerHour)}
                          </td>
                          <td className="py-2 px-3.5 text-right font-stat font-bold text-[#455436]">
                            {formatStatDecimal(s.studentUsagePercentage)}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="bg-[#F5EBDD] font-bold text-[#1E1B18]">
                        <td className="py-2.5 px-3.5">OVERALL TOTAL (ALL 5 SECTIONS)</td>
                        <td className="py-2.5 px-3.5 text-right font-stat">
                          {reportData.grandTotalUsers.toLocaleString()}
                        </td>
                        <td className="py-2.5 px-3.5 text-right font-stat">
                          {formatStatDecimal(reportData.grandAverageUsersPerDay)}
                        </td>
                        <td className="py-2.5 px-3.5 text-right font-stat">
                          {formatStatDecimal(reportData.grandAverageUsersPerHour)}
                        </td>
                        <td className="py-2.5 px-3.5 text-right font-stat text-[#A83232]">
                          {formatStatDecimal(reportData.grandStudentUsagePercentage)}%
                        </td>
                      </tr>
                    </tfoot>
                  </table>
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
