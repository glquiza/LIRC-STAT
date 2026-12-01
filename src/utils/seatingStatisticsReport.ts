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
import { getMonthDateRange, MONTH_NAMES } from './statistics';
import { getTimeSlotsFromCache } from './timeSlots';

export type OfficialSeatingSectionKey =
  | 'filipiniana'
  | 'reading_areas'
  | 'learning_commons'
  | 'discussion_rooms'
  | 'reference';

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

  // Per-section statistics (5 official sections)
  sections: OfficialSeatingSectionStats[];

  // Consolidated grand totals across all 5 official sections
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
  totalStudentPopulation: number;
  totalFacultyPopulation: number;
  preparedByName: string;
  preparedByPosition: string;
  notedByName: string;
  notedByPosition: string;
}

const OFFICIAL_SECTIONS_META: Array<{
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
    totalStudentPopulation,
    totalFacultyPopulation,
    preparedByName,
    preparedByPosition,
    notedByName,
    notedByPosition,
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
    const acc = sectionAccum.get(sectionKey)!;
    acc.totalUsers += studentCount;
    acc.recordedSlotsCount += 1;
    totalEligibleRecordsProcessed++;
  }

  // 4. Compute exact formulas per section
  const safeStudentPop = Math.max(0, Math.round(Number(totalStudentPopulation) || 0));
  const safeFacultyPop = Math.max(0, Math.round(Number(totalFacultyPopulation) || 0));

  const sections: OfficialSeatingSectionStats[] = OFFICIAL_SECTIONS_META.map((meta) => {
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

  const grandTotalUsers = sections.reduce((sum, s) => sum + s.totalUsers, 0);
  const grandAverageUsersPerDay =
    totalSchoolDays > 0 ? grandTotalUsers / totalSchoolDays : 0;
  const grandAverageUsersPerHour =
    averageLibraryHoursPerDay > 0 ? grandAverageUsersPerDay / averageLibraryHoursPerDay : 0;
  const grandStudentUsagePercentage =
    safeStudentPop > 0 ? (grandAverageUsersPerDay / safeStudentPop) * 100 : 0;

  // 5. Pre-export validation checks
  const validationErrors: string[] = [];
  const validationWarnings: string[] = [];

  if (safeStudentPop <= 0) {
    validationErrors.push(
      'Total Student Population is not configured in System Settings. Please set it before exporting so student usage percentages can be calculated.'
    );
  }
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

  if (safeFacultyPop <= 0) {
    validationWarnings.push(
      'Total Faculty Population is currently 0 or not yet set in System Settings.'
    );
  }
  if (!notedByName.trim()) {
    validationWarnings.push(
      'Noted By (LIRC Director) name is blank. You may enter it below before exporting.'
    );
  }
  if (grandTotalUsers === 0) {
    validationWarnings.push(
      `No eligible occupancy records were found in the database for ${monthLabel}.`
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
