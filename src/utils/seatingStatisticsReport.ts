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

export type OfficialSeatingSectionKey =
  | 'filipiniana'
  | 'reading_areas'
  | 'learning_commons'
  | 'discussion_rooms'
  | 'reference';

export type SeatingSectionSortOrder =
  | 'default'
  | 'name_asc'
  | 'users_desc'
  | 'users_asc';

export const OFFICIAL_SECTION_COLORS: Record<OfficialSeatingSectionKey, string> = {
  filipiniana: '#A83232',
  reading_areas: '#2E5A44',
  learning_commons: '#332F2B',
  discussion_rooms: '#C96C32',
  reference: '#E7B84B',
};

export interface OfficialSeatingSectionStats {
  key: OfficialSeatingSectionKey;
  title: string;
  subtitle?: string;
  proseName: string; // e.g. "Filipiniana Section", "Reading Areas"
  matchedAreaIds: number[];
  matchedAreaNames: string[];
  totalUsers: number;
  recordedSlotsCount: number;
  averageUsersPerDay: number;
  averageUsersPerHour: number;
  studentUsagePercentage: number;
}

export interface ExcludedDayDetail {
  date: string;
  reason: string;
}

export interface SeatingStatisticsReportData {
  // Institutional header metadata
  institutionName: string;
  departmentName: string;
  reportTitle: string;
  semester: string;
  schoolYear: string;
  month: number; // 1..12
  year: number;
  monthLabel: string; // e.g. "October 2026"
  startDate: string; // YYYY-MM-01
  endDate: string; // YYYY-MM-DD
  generatedAt: string;

  // General population & schedule metadata
  totalStudentPopulation: number;
  totalFacultyPopulation: number;
  totalSchoolDays: number;
  eligibleSchoolDates: string[];
  totalEligibleHours: number;
  averageLibraryHoursPerDay: number;
  baseDailyOperatingHours: number;
  excludedWholeDays: ExcludedDayDetail[];
  excludedPartialHoursTotal: number;
  daysWithPartialClosures: number;

  // Per-section statistics (filtered/sorted official sections)
  sections: OfficialSeatingSectionStats[];
  selectedSectionKeys: OfficialSeatingSectionKey[];
  isAreaFiltered: boolean;
  areaFilterLabel: string;
  sortBy: SeatingSectionSortOrder;

  // Consolidated grand totals across displayed official sections
  grandTotalUsers: number;
  grandAverageUsersPerDay: number;
  grandAverageUsersPerHour: number;
  grandStudentUsagePercentage: number;
  totalEligibleRecordsProcessed: number;
  totalExcludedRecordsOmitted: number;

  // Signatories
  preparedByName: string;
  preparedByPosition: string;
  notedByName: string;
  notedByPosition: string;

  // Pre-export validation
  validationErrors: string[];
  validationWarnings: string[];
}

export interface ComputeSeatingStatisticsParams {
  month: number;
  year: number;
  areas: LibraryArea[];
  records: OccupancyRecord[];
  calendarActivities: CalendarActivity[];
  closedDaysOfWeek?: number[];
  hourClosures?: TemporaryHourClosure[];
  timeSlots?: TimeSlotDefinition[];
  institutionName: string;
  departmentName: string;
  semester: string;
  schoolYear: string;
  preparedByName: string;
  preparedByPosition: string;
  notedByName: string;
  notedByPosition: string;
  selectedSectionKeys?: OfficialSeatingSectionKey[];
  sortBy?: SeatingSectionSortOrder;
}

export const OFFICIAL_SECTIONS_META: Array<{
  key: OfficialSeatingSectionKey;
  title: string;
  subtitle?: string;
  proseName: string;
}> = [
  {
    key: 'filipiniana',
    title: 'FILIPINIANA SECTION',
    proseName: 'Filipiniana Section',
  },
  {
    key: 'reading_areas',
    title: 'READING AREAS',
    subtitle: '(CIRCULATION & PERIODICALS SECTIONS)',
    proseName: 'Reading Areas',
  },
  {
    key: 'learning_commons',
    title: 'LEARNING COMMONS',
    proseName: 'Learning Commons',
  },
  {
    key: 'discussion_rooms',
    title: 'DISCUSSION ROOMS',
    proseName: 'Discussion Rooms',
  },
  {
    key: 'reference',
    title: 'REFERENCE SECTION',
    proseName: 'Reference Section',
  },
];

/**
 * Maps a database LibraryArea to one of the 5 official seating statistics sections.
 * Always returns null for Baggage and non-statistical service stations.
 * Combines Circulation / Reading Area + Periodicals into 'reading_areas'.
 */
export function classifyAreaToOfficialSection(
  area: Pick<LibraryArea, 'id' | 'code' | 'slug' | 'name'>
): OfficialSeatingSectionKey | null {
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

  if (code === 'FIL' || name.includes('filipiniana') || slug.includes('filipiniana')) {
    return 'filipiniana';
  }

  if (
    code === 'READ' ||
    code === 'REA' ||
    code === 'CIR' ||
    code === 'PER' ||
    name.includes('reading area') ||
    name.includes('circulation') ||
    name.includes('periodical') ||
    slug.includes('reading-area') ||
    slug.includes('circulation') ||
    slug.includes('periodical')
  ) {
    return 'reading_areas';
  }

  if (code === 'LC' || name.includes('learning commons') || slug.includes('learning-commons')) {
    return 'learning_commons';
  }

  if (code === 'DR' || name.includes('discussion') || slug.includes('discussion')) {
    return 'discussion_rooms';
  }

  if (code === 'REF' || name.includes('reference') || slug.includes('reference')) {
    return 'reference';
  }

  return null;
}

/**
 * Formats a number with 2 decimal places and thousands separators (e.g. 1,234.56).
 */
export function formatStatDecimal(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  return safe.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/**
 * Formats library hours cleanly (e.g. 10 if exact integer, or 9.65 if fractional).
 */
export function formatLibraryHours(hours: number): string {
  const safe = Number.isFinite(hours) ? hours : 0;
  const rounded = Math.round(safe * 100) / 100;
  if (Number.isInteger(rounded)) return String(rounded);
  return rounded.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/**
 * Automated Official LIRC Seating Statistics Calculation Engine.
 * Respects all Calendar of Activities exclusions, Weekly Day Closures,
 * Temporary Hour Closures, and configured Library Operating Time Intervals
 * without double-counting overlapping closure periods.
 */
export function computeSeatingStatisticsReport(
  params: ComputeSeatingStatisticsParams
): SeatingStatisticsReportData {
  const {
    month,
    year,
    areas,
    records,
    calendarActivities,
    closedDaysOfWeek = getClosedDaysOfWeekFromCache(),
    hourClosures = getTemporaryHourClosuresFromCache(),
    timeSlots,
    institutionName,
    departmentName,
    semester,
    schoolYear,
    preparedByName,
    preparedByPosition,
    notedByName,
    notedByPosition,
    selectedSectionKeys: requestedSectionKeys,
    sortBy = 'default',
  } = params;

  const { startDate, endDate } = getMonthDateRange(year, month);
  const monthName = MONTH_NAMES[(month || 1) - 1] || 'Month';
  const monthLabel = `${monthName} ${year}`;

  // Deduplicate active operating 30-minute intervals by slot value ('HH:mm')
  const rawSlots = timeSlots && timeSlots.length > 0 ? timeSlots : getTimeSlotsFromCache();
  const uniqueSlotValues: string[] = Array.from(
    new Set(rawSlots.map((s) => s.value).filter(Boolean))
  ).sort();
  const baseDailyOperatingHours = uniqueSlotValues.length * 0.5;

  // 1. Automatically compute eligible school days & library operating hours for the entire selected month
  const lastDayOfMonth = new Date(year, month, 0).getDate();
  const eligibleSchoolDates: string[] = [];
  const eligibleDateSet = new Set<string>();
  const excludedWholeDays: ExcludedDayDetail[] = [];
  let totalEligibleHours = 0;
  let excludedPartialHoursTotal = 0;
  let daysWithPartialClosures = 0;

  for (let day = 1; day <= lastDayOfMonth; day++) {
    const mm = String(month).padStart(2, '0');
    const dd = String(day).padStart(2, '0');
    const dateStr = `${year}-${mm}-${dd}`;
    const dow = new Date(year, month - 1, day).getDay();

    // Sundays are non-operating / non-school days
    if (dow === 0) {
      continue;
    }

    // Check full-day suspension (Calendar of Activities "No Classes" or Weekly Day Closure)
    const wholeDayCheck = isDateWholeDaySuspended(dateStr, calendarActivities, closedDaysOfWeek);
    if (wholeDayCheck.isSuspended) {
      excludedWholeDays.push({
        date: dateStr,
        reason: wholeDayCheck.activity?.title || 'Library Closed / No Classes',
      });
      continue;
    }

    // Evaluate each distinct 30-minute slot once — guarantees zero double-counting of overlapping closures
    let eligibleSlotsToday = 0;
    let excludedSlotsToday = 0;

    for (const slotVal of uniqueSlotValues) {
      const slotExclusion = isSlotExcludedByCalendar(
        dateStr,
        slotVal,
        calendarActivities,
        closedDaysOfWeek,
        hourClosures
      );
      if (slotExclusion.isExcluded) {
        excludedSlotsToday++;
      } else {
        eligibleSlotsToday++;
      }
    }

    // If all operating slots for the day were excluded by partial closures, treat as full-day exclusion
    if (eligibleSlotsToday === 0) {
      excludedWholeDays.push({
        date: dateStr,
        reason: 'All operating hours excluded by configured closures',
      });
      continue;
    }

    eligibleSchoolDates.push(dateStr);
    eligibleDateSet.add(dateStr);
    totalEligibleHours += eligibleSlotsToday * 0.5;

    if (excludedSlotsToday > 0) {
      daysWithPartialClosures++;
      excludedPartialHoursTotal += excludedSlotsToday * 0.5;
    }
  }

  const totalSchoolDays = eligibleSchoolDates.length;
  const averageLibraryHoursPerDay =
    totalSchoolDays > 0 ? totalEligibleHours / totalSchoolDays : 0;

  // 2. Map active library areas into the 5 official sections (excluding Baggage)
  const areaIdToSection = new Map<number, OfficialSeatingSectionKey>();
  const sectionAccum = new Map<
    OfficialSeatingSectionKey,
    {
      matchedAreaIds: number[];
      matchedAreaNames: string[];
      totalUsers: number;
      recordedSlotsCount: number;
    }
  >();

  for (const meta of OFFICIAL_SECTIONS_META) {
    sectionAccum.set(meta.key, {
      matchedAreaIds: [],
      matchedAreaNames: [],
      totalUsers: 0,
      recordedSlotsCount: 0,
    });
  }

  for (const area of areas) {
    const sectionKey = classifyAreaToOfficialSection(area);
    if (!sectionKey) continue;
    areaIdToSection.set(area.id, sectionKey);
    const acc = sectionAccum.get(sectionKey)!;
    acc.matchedAreaIds.push(area.id);
    if (!acc.matchedAreaNames.includes(area.name)) {
      acc.matchedAreaNames.push(area.name);
    }
  }

  // 3. Aggregate eligible 30-minute occupancy records for the selected month & year
  let totalEligibleRecordsProcessed = 0;
  let totalExcludedRecordsOmitted = 0;
  let monthlyStudentTotal = 0;
  let monthlyFacultyTotal = 0;

  for (const rec of records) {
    if (rec.record_date < startDate || rec.record_date > endDate) {
      continue;
    }

    const sectionKey = areaIdToSection.get(rec.area_id);
    if (!sectionKey) {
      // Excluded area (e.g. Baggage or non-statistical station)
      continue;
    }

    // Respect all full-day and hour-level exclusions without deleting/modifying records
    const slotExclusion = isSlotExcludedByCalendar(
      rec.record_date,
      rec.time_slot,
      calendarActivities,
      closedDaysOfWeek,
      hourClosures
    );
    if (!eligibleDateSet.has(rec.record_date) || slotExclusion.isExcluded) {
      totalExcludedRecordsOmitted++;
      continue;
    }

    const studentCount = Math.max(0, Number(rec.occupancy_count) || 0);
    const facultyCount = getRecordFacultyCount(rec);
    const acc = sectionAccum.get(sectionKey)!;
    acc.totalUsers += studentCount;
    acc.recordedSlotsCount += 1;
    monthlyStudentTotal += studentCount;
    monthlyFacultyTotal += facultyCount;
    totalEligibleRecordsProcessed++;
  }

  // 4. Compute exact formulas per section
  // Student & Faculty population are automatically summarized from all eligible records in this month
  const safeStudentPop = monthlyStudentTotal;
  const safeFacultyPop = monthlyFacultyTotal;

  const allSections: OfficialSeatingSectionStats[] = OFFICIAL_SECTIONS_META.map((meta) => {
    const acc = sectionAccum.get(meta.key)!;
    const totalUsers = acc.totalUsers;
    const averageUsersPerDay = totalSchoolDays > 0 ? totalUsers / totalSchoolDays : 0;
    const averageUsersPerHour =
      averageLibraryHoursPerDay > 0 ? averageUsersPerDay / averageLibraryHoursPerDay : 0;
    const studentUsagePercentage =
      safeStudentPop > 0 ? (averageUsersPerDay / safeStudentPop) * 100 : 0;

    return {
      key: meta.key,
      title: meta.title,
      subtitle: meta.subtitle,
      proseName: meta.proseName,
      matchedAreaIds: acc.matchedAreaIds,
      matchedAreaNames: acc.matchedAreaNames,
      totalUsers,
      recordedSlotsCount: acc.recordedSlotsCount,
      averageUsersPerDay,
      averageUsersPerHour,
      studentUsagePercentage,
    };
  });

  // 5. Apply optional area filter and sort order without altering underlying statistical calculations
  const allValidKeys = OFFICIAL_SECTIONS_META.map((m) => m.key);
  const requestedSet =
    requestedSectionKeys && requestedSectionKeys.length > 0
      ? new Set(requestedSectionKeys.filter((k) => allValidKeys.includes(k)))
      : new Set(allValidKeys);
  const activeKeySet = requestedSet.size > 0 ? requestedSet : new Set(allValidKeys);
  const normalizedSelectedKeys = allValidKeys.filter((k) => activeKeySet.has(k));
  const isAreaFiltered = normalizedSelectedKeys.length < OFFICIAL_SECTIONS_META.length;

  const filteredSections = allSections.filter((s) => activeKeySet.has(s.key));
  const sections = [...filteredSections];
  if (sortBy === 'name_asc') {
    sections.sort((a, b) => a.proseName.localeCompare(b.proseName));
  } else if (sortBy === 'users_desc') {
    sections.sort((a, b) => b.totalUsers - a.totalUsers);
  } else if (sortBy === 'users_asc') {
    sections.sort((a, b) => a.totalUsers - b.totalUsers);
  }

  const areaFilterLabel = isAreaFiltered
    ? sections.map((s) => s.proseName).join(', ')
    : 'All Areas';

  const grandTotalUsers = sections.reduce((sum, s) => sum + s.totalUsers, 0);
  const grandAverageUsersPerDay =
    totalSchoolDays > 0 ? grandTotalUsers / totalSchoolDays : 0;
  const grandAverageUsersPerHour =
    averageLibraryHoursPerDay > 0 ? grandAverageUsersPerDay / averageLibraryHoursPerDay : 0;
  const grandStudentUsagePercentage =
    safeStudentPop > 0 ? (grandAverageUsersPerDay / safeStudentPop) * 100 : 0;

  // 6. Pre-export validation checks
  const validationErrors: string[] = [];
  const validationWarnings: string[] = [];

  if (totalSchoolDays <= 0) {
    validationErrors.push(
      `No eligible school days were found in ${monthLabel} after applying configured exclusions.`
    );
  }
  if (averageLibraryHoursPerDay <= 0) {
    validationErrors.push(
      `No eligible library operating hours were found for ${monthLabel}. Check Time Intervals and Closure settings.`
    );
  }

  if (grandTotalUsers === 0) {
    validationWarnings.push(
      isAreaFiltered && safeStudentPop > 0
        ? `No eligible student occupancy records were found for the selected area(s) in ${monthLabel}.`
        : `No eligible student occupancy records were found in the database for ${monthLabel}.`
    );
  }
  if (!notedByName.trim()) {
    validationWarnings.push(
      'Noted By (LIRC Director) name is blank. You may enter it below before exporting.'
    );
  }

  return {
    institutionName: institutionName.trim() || 'COR JESU COLLEGE, INC.',
    departmentName: departmentName.trim() || 'Learning and Information Resource Center',
    reportTitle: 'LIRC SEATING STATISTICS BY SECTION',
    semester: semester.trim() || 'First Semester',
    schoolYear: schoolYear.trim() || `${year}-${year + 1}`,
    month,
    year,
    monthLabel,
    startDate,
    endDate,
    generatedAt: new Date().toLocaleString('en-US', {
      timeZone: 'Asia/Manila',
      dateStyle: 'medium',
      timeStyle: 'short',
    }),
    totalStudentPopulation: safeStudentPop,
    totalFacultyPopulation: safeFacultyPop,
    totalSchoolDays,
    eligibleSchoolDates,
    totalEligibleHours,
    averageLibraryHoursPerDay,
    baseDailyOperatingHours,
    excludedWholeDays,
    excludedPartialHoursTotal,
    daysWithPartialClosures,
    sections,
    selectedSectionKeys: normalizedSelectedKeys,
    isAreaFiltered,
    areaFilterLabel,
    sortBy,
    grandTotalUsers,
    grandAverageUsersPerDay,
    grandAverageUsersPerHour,
    grandStudentUsagePercentage,
    totalEligibleRecordsProcessed,
    totalExcludedRecordsOmitted,
    preparedByName: preparedByName.trim() || 'Librarian',
    preparedByPosition: preparedByPosition.trim() || "Readers' Services Librarian",
    notedByName: notedByName.trim(),
    notedByPosition: notedByPosition.trim() || 'LIRC Director',
    validationErrors,
    validationWarnings,
  };
}

export type OfficialUserGroupKey = 'students' | 'faculty';

export const OFFICIAL_USER_GROUP_COLORS: Record<OfficialUserGroupKey, string> = {
  students: '#A83232', // Burgundy Crimson
  faculty: '#2E5A44',  // Forest Sage
};

export interface UserGroupSeatingStats {
  key: OfficialUserGroupKey;
  title: string; // 'STUDENTS' | 'FACULTY'
  proseLabel: string; // 'students' | 'faculty'
  population: number;
  totalUsers: number;
  averageUsersPerDay: number;
  averageUsersPerHour: number;
  dailyUsagePercentage: number;  // (avgUsersPerDay / population) * 100
  hourlyUsagePercentage: number; // (avgUsersPerHour / population) * 100
}

export interface SeatingStatisticsByUserReportData {
  institutionName: string;
  departmentName: string;
  reportTitle: string; // 'LIRC SEATING STATISTICS REPORT'
  semester: string;
  schoolYear: string;
  month: number;
  year: number;
  monthLabel: string;
  startDate: string;
  endDate: string;
  generatedAt: string;

  // General population & schedule metadata (auto-computed monthly summary)
  totalStudentPopulation: number;
  totalFacultyPopulation: number;
  totalSchoolDays: number;
  eligibleSchoolDates: string[];
  totalEligibleHours: number;
  averageLibraryHoursPerDay: number;
  baseDailyOperatingHours: number;
  excludedWholeDays: ExcludedDayDetail[];
  excludedPartialHoursTotal: number;
  daysWithPartialClosures: number;

  // Consolidated Students & Faculty statistics only
  students: UserGroupSeatingStats;
  faculty: UserGroupSeatingStats;
  combinedTotalUsers: number;
  combinedAverageUsersPerDay: number;
  combinedAverageUsersPerHour: number;
  totalEligibleRecordsProcessed: number;
  totalExcludedRecordsOmitted: number;

  // Signatories
  preparedByName: string;
  preparedByPosition: string;
  notedByName: string;
  notedByPosition: string;

  // Validation
  validationErrors: string[];
  validationWarnings: string[];
}

/**
 * Automated Official LIRC Seating Statistics Report by User (Students & Faculty Consolidated).
 * Reuses the exact same Calendar of Activities, Weekly Day Closure, Temporary Hour Closure,
 * and Baggage exclusion rules as the By-Area report.
 */
export function computeSeatingStatisticsByUserReport(
  params: ComputeSeatingStatisticsParams
): SeatingStatisticsByUserReportData {
  const base = computeSeatingStatisticsReport(params);

  const days = base.totalSchoolDays;
  const hours = base.averageLibraryHoursPerDay;

  const studentTotal = base.totalStudentPopulation;
  const studentPop = base.totalStudentPopulation;
  const studentAvgDay = days > 0 ? studentTotal / days : 0;
  const studentAvgHr = hours > 0 ? studentAvgDay / hours : 0;
  const studentPctDay = studentPop > 0 ? (studentAvgDay / studentPop) * 100 : 0;
  const studentPctHr = studentPop > 0 ? (studentAvgHr / studentPop) * 100 : 0;

  const facultyTotal = base.totalFacultyPopulation;
  const facultyPop = base.totalFacultyPopulation;
  const facultyAvgDay = days > 0 ? facultyTotal / days : 0;
  const facultyAvgHr = hours > 0 ? facultyAvgDay / hours : 0;
  const facultyPctDay = facultyPop > 0 ? (facultyAvgDay / facultyPop) * 100 : 0;
  const facultyPctHr = facultyPop > 0 ? (facultyAvgHr / facultyPop) * 100 : 0;

  const students: UserGroupSeatingStats = {
    key: 'students',
    title: 'STUDENTS',
    proseLabel: 'students',
    population: studentPop,
    totalUsers: studentTotal,
    averageUsersPerDay: studentAvgDay,
    averageUsersPerHour: studentAvgHr,
    dailyUsagePercentage: studentPctDay,
    hourlyUsagePercentage: studentPctHr,
  };

  const faculty: UserGroupSeatingStats = {
    key: 'faculty',
    title: 'FACULTY',
    proseLabel: 'faculty',
    population: facultyPop,
    totalUsers: facultyTotal,
    averageUsersPerDay: facultyAvgDay,
    averageUsersPerHour: facultyAvgHr,
    dailyUsagePercentage: facultyPctDay,
    hourlyUsagePercentage: facultyPctHr,
  };

  const combinedTotalUsers = studentTotal + facultyTotal;
  const combinedAverageUsersPerDay = days > 0 ? combinedTotalUsers / days : 0;
  const combinedAverageUsersPerHour = hours > 0 ? combinedAverageUsersPerDay / hours : 0;

  const validationWarnings: string[] = [];
  if (combinedTotalUsers === 0) {
    validationWarnings.push(
      `No eligible student or faculty occupancy records were found in the database for ${base.monthLabel}.`
    );
  }
  if (!base.notedByName.trim()) {
    validationWarnings.push(
      'Noted By (LIRC Director) name is blank. You may enter it below before exporting.'
    );
  }

  return {
    institutionName: base.institutionName,
    departmentName: base.departmentName,
    reportTitle: 'LIRC SEATING STATISTICS REPORT',
    semester: base.semester,
    schoolYear: base.schoolYear,
    month: base.month,
    year: base.year,
    monthLabel: base.monthLabel,
    startDate: base.startDate,
    endDate: base.endDate,
    generatedAt: base.generatedAt,
    totalStudentPopulation: studentPop,
    totalFacultyPopulation: facultyPop,
    totalSchoolDays: base.totalSchoolDays,
    eligibleSchoolDates: base.eligibleSchoolDates,
    totalEligibleHours: base.totalEligibleHours,
    averageLibraryHoursPerDay: base.averageLibraryHoursPerDay,
    baseDailyOperatingHours: base.baseDailyOperatingHours,
    excludedWholeDays: base.excludedWholeDays,
    excludedPartialHoursTotal: base.excludedPartialHoursTotal,
    daysWithPartialClosures: base.daysWithPartialClosures,
    students,
    faculty,
    combinedTotalUsers,
    combinedAverageUsersPerDay,
    combinedAverageUsersPerHour,
    totalEligibleRecordsProcessed: base.totalEligibleRecordsProcessed,
    totalExcludedRecordsOmitted: base.totalExcludedRecordsOmitted,
    preparedByName: base.preparedByName,
    preparedByPosition: base.preparedByPosition,
    notedByName: base.notedByName,
    notedByPosition: base.notedByPosition,
    validationErrors: base.validationErrors,
    validationWarnings,
  };
}
