import {
  LibraryArea,
  OccupancyRecord,
  TimeSlotDefinition,
} from '../types/lirc';
import {
  CalendarActivity,
  getClosedDaysOfWeekFromCache,
  getTemporaryHourClosuresFromCache,
  isDateWholeDaySuspended,
  isSlotExcludedByCalendar,
  TemporaryHourClosure,
} from './calendarActivities';
import { getMonthDateRange, getRecordFacultyCount, MONTH_NAMES } from './statistics';
import { getTimeSlotsFromCache } from './timeSlots';
import { formatLibraryHours, formatStatDecimal } from './seatingStatisticsReport';

export type AnnualSectionKey =
  | 'circulation'
  | 'periodical'
  | 'reference'
  | 'filipiniana'
  | 'learning_commons'
  | 'discussion_rooms';

export const ANNUAL_SECTIONS_META: Array<{
  key: AnnualSectionKey;
  label: string;
  shortLabel: string;
  color: string;
}> = [
  {
    key: 'circulation',
    label: 'Circulation Section',
    shortLabel: 'Circulation',
    color: '#4572A7',
  },
  {
    key: 'periodical',
    label: 'Periodical Section',
    shortLabel: 'Periodical',
    color: '#AA4643',
  },
  {
    key: 'reference',
    label: 'Reference Section',
    shortLabel: 'Reference',
    color: '#89A54E',
  },
  {
    key: 'filipiniana',
    label: 'Filipiniana Section',
    shortLabel: 'Filipiniana',
    color: '#71588F',
  },
  {
    key: 'learning_commons',
    label: 'Learning Commons',
    shortLabel: 'Learning Commons',
    color: '#4198AF',
  },
  {
    key: 'discussion_rooms',
    label: 'Discussion Rooms',
    shortLabel: 'Discussion Rooms',
    color: '#DB843D',
  },
];

export type AnnualReportSectionId =
  | 'students_annual'
  | 'students_first_sem'
  | 'students_second_sem'
  | 'faculty_annual'
  | 'faculty_first_sem'
  | 'faculty_second_sem';

export interface AnnualNarrativeEntry {
  findingsAnalysis: string;
  recommendation: string;
}

export type AnnualNarrativesMap = Record<AnnualReportSectionId, AnnualNarrativeEntry>;

export function createEmptyAnnualNarratives(): AnnualNarrativesMap {
  return {
    students_annual: { findingsAnalysis: '', recommendation: '' },
    students_first_sem: { findingsAnalysis: '', recommendation: '' },
    students_second_sem: { findingsAnalysis: '', recommendation: '' },
    faculty_annual: { findingsAnalysis: '', recommendation: '' },
    faculty_first_sem: { findingsAnalysis: '', recommendation: '' },
    faculty_second_sem: { findingsAnalysis: '', recommendation: '' },
  };
}

export interface AnnualDraftStorage {
  narratives: AnnualNarrativesMap;
  firstSemStudentPopulation: string;
  secondSemStudentPopulation: string;
  facultyFTE: string;
}

const DRAFT_STORAGE_PREFIX = 'lirc_annual_seating_draft_v1_';

export function loadAnnualReportDraft(schoolYear: string): AnnualDraftStorage {
  const empty: AnnualDraftStorage = {
    narratives: createEmptyAnnualNarratives(),
    firstSemStudentPopulation: '',
    secondSemStudentPopulation: '',
    facultyFTE: '',
  };
  try {
    const raw = localStorage.getItem(`${DRAFT_STORAGE_PREFIX}${schoolYear}`);
    if (!raw) return empty;
    const parsed = JSON.parse(raw);
    const mergedNarratives = createEmptyAnnualNarratives();
    if (parsed?.narratives && typeof parsed.narratives === 'object') {
      (Object.keys(mergedNarratives) as AnnualReportSectionId[]).forEach((key) => {
        if (parsed.narratives[key]) {
          mergedNarratives[key] = {
            findingsAnalysis: String(parsed.narratives[key].findingsAnalysis || ''),
            recommendation: String(parsed.narratives[key].recommendation || ''),
          };
        }
      });
    }
    return {
      narratives: mergedNarratives,
      firstSemStudentPopulation: String(parsed?.firstSemStudentPopulation || ''),
      secondSemStudentPopulation: String(parsed?.secondSemStudentPopulation || ''),
      facultyFTE: String(parsed?.facultyFTE || ''),
    };
  } catch {
    return empty;
  }
}

export function saveAnnualReportDraft(schoolYear: string, draft: AnnualDraftStorage): void {
  try {
    localStorage.setItem(`${DRAFT_STORAGE_PREFIX}${schoolYear}`, JSON.stringify(draft));
  } catch {
    // non-fatal if storage full/unavailable
  }
}

/**
 * Maps a database LibraryArea to one of the 6 sections used in the Annual Summary Report.
 * Always excludes Baggage and non-statistical service stations.
 */
export function classifyAreaToAnnualSection(
  area: Pick<LibraryArea, 'id' | 'code' | 'slug' | 'name'>
): AnnualSectionKey | null {
  const code = (area.code || '').trim().toUpperCase();
  const slug = (area.slug || '').trim().toLowerCase();
  const name = (area.name || '').trim().toLowerCase();

  // Strictly exclude Baggage and non-statistical duty stations
  if (
    area.id < 0 ||
    code === 'BAG' ||
    name.includes('baggage') ||
    slug.includes('baggage') ||
    name.includes('shelver') ||
    name.includes('technical') ||
    name.includes('entrance') ||
    name.includes('exit')
  ) {
    return null;
  }

  if (code === 'PER' || name.includes('periodical') || slug.includes('periodical')) {
    return 'periodical';
  }

  if (
    code === 'CIR' ||
    code === 'READ' ||
    code === 'REA' ||
    name.includes('circulation') ||
    name.includes('reading area') ||
    slug.includes('circulation') ||
    slug.includes('reading-area')
  ) {
    return 'circulation';
  }

  if (code === 'REF' || name.includes('reference') || slug.includes('reference')) {
    return 'reference';
  }

  if (code === 'FIL' || name.includes('filipiniana') || slug.includes('filipiniana')) {
    return 'filipiniana';
  }

  if (code === 'LC' || name.includes('learning commons') || slug.includes('learning-commons')) {
    return 'learning_commons';
  }

  if (code === 'DR' || name.includes('discussion') || slug.includes('discussion')) {
    return 'discussion_rooms';
  }

  return null;
}

export interface AnnualMonthStudentRow {
  month: number; // 1..12
  year: number;
  monthLabel: string; // e.g. "August 2025"
  semester: 1 | 2;
  circulation: number;
  periodical: number;
  reference: number;
  filipiniana: number;
  learning_commons: number;
  discussion_rooms: number;
  totalUsers: number;
  schoolDays: number;
  totalStudents: number;
  aveDailyUse: number;
  libraryHoursPerDay: number;
  aveUsersPerHour: number;
  totalEligibleHours: number;
}

export interface AnnualSectionShare {
  key: AnnualSectionKey;
  label: string;
  shortLabel: string;
  color: string;
  total: number;
  percentage: number;
}

export interface AnnualStudentTableSummary {
  sectionId: 'students_annual' | 'students_first_sem' | 'students_second_sem';
  reportTitle: string;
  periodSubtitle: string;
  audienceLabel: string; // "COLLEGE STUDENTS"
  rows: AnnualMonthStudentRow[];
  totals: {
    circulation: number;
    periodical: number;
    reference: number;
    filipiniana: number;
    learning_commons: number;
    discussion_rooms: number;
    totalUsers: number;
    schoolDays: number;
    totalStudents: number;
    aveDailyUse: number;
    libraryHoursPerDay: number;
    aveUsersPerHour: number;
  };
  sectionShares: AnnualSectionShare[];
}

export interface AnnualMonthFacultyRow {
  month: number;
  year: number;
  monthLabel: string;
  semester: 1 | 2;
  schoolDays: number;
  totalUsers: number;
  facultyFTE: number;
  aveDailyUse: number;
  libraryHoursPerDay: number;
  aveUsersPerHour: number;
  totalEligibleHours: number;
}

export interface AnnualFacultyTableSummary {
  sectionId: 'faculty_annual' | 'faculty_first_sem' | 'faculty_second_sem';
  reportTitle: string;
  periodSubtitle: string;
  audienceLabel: string; // "FACULTY"
  rows: AnnualMonthFacultyRow[];
  totals: {
    schoolDays: number;
    totalUsers: number;
    facultyFTE: number;
    aveDailyUse: number;
    libraryHoursPerDay: number;
    aveUsersPerHour: number;
  };
}

export interface AnnualSeatingReportData {
  institutionName: string;
  departmentName: string;
  schoolYear: string; // e.g. "2025-2026"
  startYear: number;
  endYear: number;
  startDate: string; // YYYY-08-01
  endDate: string; // (YYYY+1)-05-31
  generatedAt: string;

  // All 6 official sub-reports matching the uploaded institutional format
  studentsAnnual: AnnualStudentTableSummary;
  studentsFirstSem: AnnualStudentTableSummary;
  studentsSecondSem: AnnualStudentTableSummary;
  facultyAnnual: AnnualFacultyTableSummary;
  facultyFirstSem: AnnualFacultyTableSummary;
  facultySecondSem: AnnualFacultyTableSummary;

  // Librarian-authored narratives (editable by librarian)
  narratives: AnnualNarrativesMap;

  // Audit totals
  totalEligibleRecordsProcessed: number;
  totalExcludedRecordsOmitted: number;

  // Signatories
  preparedByName: string;
  preparedByPosition: string;
  notedByName: string;
  notedByPosition: string;
}

export interface ComputeAnnualSeatingParams {
  startYear: number; // e.g. 2025 => SY: 2025-2026 (Aug 2025 – May 2026)
  areas: LibraryArea[];
  records: OccupancyRecord[];
  calendarActivities: CalendarActivity[];
  closedDaysOfWeek?: number[];
  hourClosures?: TemporaryHourClosure[];
  timeSlots?: TimeSlotDefinition[];
  institutionName: string;
  departmentName: string;
  firstSemStudentPopulation?: number | null;
  secondSemStudentPopulation?: number | null;
  facultyFTE?: number | null;
  narratives: AnnualNarrativesMap;
  preparedByName: string;
  preparedByPosition: string;
  notedByName: string;
  notedByPosition: string;
}

/**
 * Parses a "YYYY-YYYY" school year string into its starting year (e.g. "2025-2026" -> 2025).
 */
export function parseSchoolYearStart(schoolYear: string, fallbackYear?: number): number {
  const match = (schoolYear || '').match(/(\d{4})/);
  if (match) {
    const parsed = Number(match[1]);
    if (parsed >= 2020 && parsed <= 2040) return parsed;
  }
  const now = new Date();
  if (fallbackYear) return fallbackYear;
  return now.getMonth() + 1 >= 8 ? now.getFullYear() : now.getFullYear() - 1;
}

/**
 * Returns the 10-month academic calendar sequence for SY startYear-(startYear+1):
 * First Semester: August–December (startYear)
 * Second Semester: January–May (startYear + 1)
 */
export function getSchoolYearMonths(startYear: number): Array<{
  month: number;
  year: number;
  monthLabel: string;
  semester: 1 | 2;
  startDate: string;
  endDate: string;
}> {
  const sequence: Array<{ month: number; year: number; semester: 1 | 2 }> = [
    { month: 8, year: startYear, semester: 1 },
    { month: 9, year: startYear, semester: 1 },
    { month: 10, year: startYear, semester: 1 },
    { month: 11, year: startYear, semester: 1 },
    { month: 12, year: startYear, semester: 1 },
    { month: 1, year: startYear + 1, semester: 2 },
    { month: 2, year: startYear + 1, semester: 2 },
    { month: 3, year: startYear + 1, semester: 2 },
    { month: 4, year: startYear + 1, semester: 2 },
    { month: 5, year: startYear + 1, semester: 2 },
  ];

  return sequence.map((item) => {
    const { startDate, endDate } = getMonthDateRange(item.year, item.month);
    return {
      ...item,
      monthLabel: `${MONTH_NAMES[item.month - 1]} ${item.year}`,
      startDate,
      endDate,
    };
  });
}

function enumerateMonthDates(year: number, month: number): string[] {
  const daysInMonth = new Date(year, month, 0).getDate();
  const out: string[] = [];
  for (let d = 1; d <= daysInMonth; d++) {
    out.push(`${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
  }
  return out;
}

function summarizeStudentRows(
  sectionId: 'students_annual' | 'students_first_sem' | 'students_second_sem',
  reportTitle: string,
  periodSubtitle: string,
  rows: AnnualMonthStudentRow[],
  summaryTotalStudentsOverride?: number | null
): AnnualStudentTableSummary {
  const circulation = rows.reduce((s, r) => s + r.circulation, 0);
  const periodical = rows.reduce((s, r) => s + r.periodical, 0);
  const reference = rows.reduce((s, r) => s + r.reference, 0);
  const filipiniana = rows.reduce((s, r) => s + r.filipiniana, 0);
  const learning_commons = rows.reduce((s, r) => s + r.learning_commons, 0);
  const discussion_rooms = rows.reduce((s, r) => s + r.discussion_rooms, 0);
  const totalUsers = rows.reduce((s, r) => s + r.totalUsers, 0);
  const schoolDays = rows.reduce((s, r) => s + r.schoolDays, 0);
  const totalEligibleHours = rows.reduce((s, r) => s + r.totalEligibleHours, 0);

  const aveDailyUse = schoolDays > 0 ? totalUsers / schoolDays : 0;
  const libraryHoursPerDay = schoolDays > 0 ? totalEligibleHours / schoolDays : 0;
  const aveUsersPerHour = libraryHoursPerDay > 0 ? aveDailyUse / libraryHoursPerDay : 0;

  const totalStudents =
    summaryTotalStudentsOverride && summaryTotalStudentsOverride > 0
      ? summaryTotalStudentsOverride
      : totalUsers;

  const totalsMap: Record<AnnualSectionKey, number> = {
    circulation,
    periodical,
    reference,
    filipiniana,
    learning_commons,
    discussion_rooms,
  };

  const sectionShares: AnnualSectionShare[] = ANNUAL_SECTIONS_META.map((meta) => {
    const val = totalsMap[meta.key];
    return {
      key: meta.key,
      label: meta.label,
      shortLabel: meta.shortLabel,
      color: meta.color,
      total: val,
      percentage: totalUsers > 0 ? (val / totalUsers) * 100 : 0,
    };
  });

  return {
    sectionId,
    reportTitle,
    periodSubtitle,
    audienceLabel: 'COLLEGE STUDENTS',
    rows,
    totals: {
      circulation,
      periodical,
      reference,
      filipiniana,
      learning_commons,
      discussion_rooms,
      totalUsers,
      schoolDays,
      totalStudents,
      aveDailyUse,
      libraryHoursPerDay,
      aveUsersPerHour,
    },
    sectionShares,
  };
}

function summarizeFacultyRows(
  sectionId: 'faculty_annual' | 'faculty_first_sem' | 'faculty_second_sem',
  reportTitle: string,
  periodSubtitle: string,
  rows: AnnualMonthFacultyRow[],
  summaryFteOverride?: number | null
): AnnualFacultyTableSummary {
  const schoolDays = rows.reduce((s, r) => s + r.schoolDays, 0);
  const totalUsers = rows.reduce((s, r) => s + r.totalUsers, 0);
  const totalEligibleHours = rows.reduce((s, r) => s + r.totalEligibleHours, 0);

  const aveDailyUse = schoolDays > 0 ? totalUsers / schoolDays : 0;
  const libraryHoursPerDay = schoolDays > 0 ? totalEligibleHours / schoolDays : 0;
  const aveUsersPerHour = libraryHoursPerDay > 0 ? aveDailyUse / libraryHoursPerDay : 0;

  const facultyFTE =
    summaryFteOverride && summaryFteOverride > 0 ? summaryFteOverride : totalUsers;

  return {
    sectionId,
    reportTitle,
    periodSubtitle,
    audienceLabel: 'FACULTY',
    rows,
    totals: {
      schoolDays,
      totalUsers,
      facultyFTE,
      aveDailyUse,
      libraryHoursPerDay,
      aveUsersPerHour,
    },
  };
}

/**
 * Computes the complete Annual Summary + 1st Semester + 2nd Semester
 * Seating Statistics Report for both College Students and Faculty.
 */
export function computeAnnualSeatingReport(
  params: ComputeAnnualSeatingParams
): AnnualSeatingReportData {
  const {
    startYear,
    areas,
    records,
    calendarActivities,
    closedDaysOfWeek = getClosedDaysOfWeekFromCache(),
    hourClosures = getTemporaryHourClosuresFromCache(),
    timeSlots = getTimeSlotsFromCache(),
    institutionName,
    departmentName,
    firstSemStudentPopulation,
    secondSemStudentPopulation,
    facultyFTE,
    narratives,
    preparedByName,
    preparedByPosition,
    notedByName,
    notedByPosition,
  } = params;

  const endYear = startYear + 1;
  const schoolYear = `${startYear}-${endYear}`;
  const syMonths = getSchoolYearMonths(startYear);
  const startDate = syMonths[0].startDate;
  const endDate = syMonths[syMonths.length - 1].endDate;

  // Deduplicate active operating 30-minute intervals by slot value ('HH:mm')
  const rawSlots = timeSlots && timeSlots.length > 0 ? timeSlots : getTimeSlotsFromCache();
  const uniqueSlotValues: string[] = Array.from(
    new Set(rawSlots.map((s) => s.value).filter(Boolean))
  ).sort();

  // Map each DB area to its Annual 6-section key (excluding Baggage/service stations)
  const areaIdToAnnualKey = new Map<number, AnnualSectionKey>();
  areas.forEach((area) => {
    const key = classifyAreaToAnnualSection(area);
    if (key) {
      areaIdToAnnualKey.set(area.id, key);
    }
  });

  // Group records by YYYY-MM for fast O(1) lookup per month
  const recordsByYearMonth = new Map<string, OccupancyRecord[]>();
  records.forEach((rec) => {
    const ym = (rec.record_date || '').slice(0, 7);
    if (!ym) return;
    const list = recordsByYearMonth.get(ym);
    if (list) {
      list.push(rec);
    } else {
      recordsByYearMonth.set(ym, [rec]);
    }
  });

  let totalEligibleRecordsProcessed = 0;
  let totalExcludedRecordsOmitted = 0;

  const allStudentRows: AnnualMonthStudentRow[] = [];
  const allFacultyRows: AnnualMonthFacultyRow[] = [];

  const validFirstPop =
    firstSemStudentPopulation && firstSemStudentPopulation > 0
      ? Math.round(firstSemStudentPopulation)
      : null;
  const validSecondPop =
    secondSemStudentPopulation && secondSemStudentPopulation > 0
      ? Math.round(secondSemStudentPopulation)
      : null;
  const validFacultyFte =
    facultyFTE && facultyFTE > 0 ? Math.round(facultyFTE) : null;

  syMonths.forEach((mInfo) => {
    const ymKey = `${mInfo.year}-${String(mInfo.month).padStart(2, '0')}`;
    const allDates = enumerateMonthDates(mInfo.year, mInfo.month);
    const eligibleDateSet = new Set<string>();
    let monthEligibleHours = 0;

    allDates.forEach((dateStr, idx) => {
      const dow = new Date(mInfo.year, mInfo.month - 1, idx + 1).getDay();
      if (dow === 0) return; // Sundays are non-operating / non-school days

      const wholeDayCheck = isDateWholeDaySuspended(
        dateStr,
        calendarActivities,
        closedDaysOfWeek
      );
      if (wholeDayCheck.isSuspended) return;

      let eligibleSlotsToday = 0;
      uniqueSlotValues.forEach((slotVal) => {
        const slotExcl = isSlotExcludedByCalendar(
          dateStr,
          slotVal,
          calendarActivities,
          closedDaysOfWeek,
          hourClosures
        );
        if (!slotExcl.isExcluded) {
          eligibleSlotsToday += 1;
        }
      });

      if (eligibleSlotsToday <= 0) return;

      eligibleDateSet.add(dateStr);
      monthEligibleHours += eligibleSlotsToday * 0.5;
    });

    const schoolDays = eligibleDateSet.size;
    const libraryHoursPerDay = schoolDays > 0 ? monthEligibleHours / schoolDays : 0;

    const sectionTotals: Record<AnnualSectionKey, number> = {
      circulation: 0,
      periodical: 0,
      reference: 0,
      filipiniana: 0,
      learning_commons: 0,
      discussion_rooms: 0,
    };
    let monthFacultyUsers = 0;

    const monthRecords = recordsByYearMonth.get(ymKey) || [];
    monthRecords.forEach((rec) => {
      const sectionKey = areaIdToAnnualKey.get(rec.area_id);
      if (!sectionKey) return; // Excludes Baggage & non-statistical stations

      if (!eligibleDateSet.has(rec.record_date)) {
        totalExcludedRecordsOmitted += 1;
        return;
      }

      const slotExcl = isSlotExcludedByCalendar(
        rec.record_date,
        rec.time_slot,
        calendarActivities,
        closedDaysOfWeek,
        hourClosures
      );
      if (slotExcl.isExcluded) {
        totalExcludedRecordsOmitted += 1;
        return;
      }

      totalEligibleRecordsProcessed += 1;
      const studentCount = Math.max(0, Number(rec.occupancy_count) || 0);
      const facCount = Math.max(0, getRecordFacultyCount(rec));

      sectionTotals[sectionKey] += studentCount;
      monthFacultyUsers += facCount;
    });

    const monthStudentTotal =
      sectionTotals.circulation +
      sectionTotals.periodical +
      sectionTotals.reference +
      sectionTotals.filipiniana +
      sectionTotals.learning_commons +
      sectionTotals.discussion_rooms;

    const studentAveDaily = schoolDays > 0 ? monthStudentTotal / schoolDays : 0;
    const studentAveHourly = libraryHoursPerDay > 0 ? studentAveDaily / libraryHoursPerDay : 0;

    const semPopOverride = mInfo.semester === 1 ? validFirstPop : validSecondPop;

    allStudentRows.push({
      month: mInfo.month,
      year: mInfo.year,
      monthLabel: mInfo.monthLabel,
      semester: mInfo.semester,
      circulation: sectionTotals.circulation,
      periodical: sectionTotals.periodical,
      reference: sectionTotals.reference,
      filipiniana: sectionTotals.filipiniana,
      learning_commons: sectionTotals.learning_commons,
      discussion_rooms: sectionTotals.discussion_rooms,
      totalUsers: monthStudentTotal,
      schoolDays,
      totalStudents: semPopOverride ?? monthStudentTotal,
      aveDailyUse: studentAveDaily,
      libraryHoursPerDay,
      aveUsersPerHour: studentAveHourly,
      totalEligibleHours: monthEligibleHours,
    });

    const facultyAveDaily = schoolDays > 0 ? monthFacultyUsers / schoolDays : 0;
    const facultyAveHourly = libraryHoursPerDay > 0 ? facultyAveDaily / libraryHoursPerDay : 0;

    allFacultyRows.push({
      month: mInfo.month,
      year: mInfo.year,
      monthLabel: mInfo.monthLabel,
      semester: mInfo.semester,
      schoolDays,
      totalUsers: monthFacultyUsers,
      facultyFTE: validFacultyFte ?? monthFacultyUsers,
      aveDailyUse: facultyAveDaily,
      libraryHoursPerDay,
      aveUsersPerHour: facultyAveHourly,
      totalEligibleHours: monthEligibleHours,
    });
  });

  const firstSemStudentRows = allStudentRows.filter((r) => r.semester === 1);
  const secondSemStudentRows = allStudentRows.filter((r) => r.semester === 2);
  const firstSemFacultyRows = allFacultyRows.filter((r) => r.semester === 1);
  const secondSemFacultyRows = allFacultyRows.filter((r) => r.semester === 2);

  // Annual student reference population matches reference doc (uses 2nd sem if set, else 1st sem, else total)
  const annualStudentPopSummary = validSecondPop ?? validFirstPop ?? null;
  const annualFacultyFteSummary = validFacultyFte ?? null;

  const studentsAnnual = summarizeStudentRows(
    'students_annual',
    "ANNUAL SUMMARY OF LIBRARY USER'S SEATING STATISTICS",
    `SY: ${schoolYear}`,
    allStudentRows,
    annualStudentPopSummary
  );

  const studentsFirstSem = summarizeStudentRows(
    'students_first_sem',
    "LIBRARY USER'S SEATING STATISTICS",
    `First Semester, SY: ${schoolYear}`,
    firstSemStudentRows,
    validFirstPop
  );

  const studentsSecondSem = summarizeStudentRows(
    'students_second_sem',
    "LIBRARY USER'S SEATING STATISTICS",
    `Second Semester, SY: ${schoolYear}`,
    secondSemStudentRows,
    validSecondPop
  );

  const facultyAnnual = summarizeFacultyRows(
    'faculty_annual',
    "ANNUAL SUMMARY OF LIBRARY USER'S SEATING STATISTICS",
    `SY: ${schoolYear}`,
    allFacultyRows,
    annualFacultyFteSummary
  );

  const facultyFirstSem = summarizeFacultyRows(
    'faculty_first_sem',
    "LIBRARY USER'S SEATING STATISTICS",
    `First Semester, SY: ${schoolYear}`,
    firstSemFacultyRows,
    validFacultyFte
  );

  const facultySecondSem = summarizeFacultyRows(
    'faculty_second_sem',
    "LIBRARY USER'S SEATING STATISTICS",
    `Second Semester, SY: ${schoolYear}`,
    secondSemFacultyRows,
    validFacultyFte
  );

  return {
    institutionName: institutionName.trim() || 'COR JESU COLLEGE, INC.',
    departmentName: departmentName.trim() || 'Learning and Information Resource Center',
    schoolYear,
    startYear,
    endYear,
    startDate,
    endDate,
    generatedAt: new Date().toLocaleString('en-US', {
      timeZone: 'Asia/Manila',
      dateStyle: 'medium',
      timeStyle: 'short',
    }),
    studentsAnnual,
    studentsFirstSem,
    studentsSecondSem,
    facultyAnnual,
    facultyFirstSem,
    facultySecondSem,
    narratives,
    totalEligibleRecordsProcessed,
    totalExcludedRecordsOmitted,
    preparedByName: preparedByName.trim() || 'Librarian',
    preparedByPosition: preparedByPosition.trim() || "Readers' Services Librarian",
    notedByName: notedByName.trim(),
    notedByPosition: notedByPosition.trim() || 'LIRC Director',
  };
}

export { formatLibraryHours, formatStatDecimal };
