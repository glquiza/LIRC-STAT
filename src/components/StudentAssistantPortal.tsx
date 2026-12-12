import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Bell,
  Building2,
  Calendar,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Edit3,
  History,
  Lock,
  Minus,
  Plus,
  PlusCircle,
  Radio,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Users,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { gsapFadeIn, gsapStaggerIn, gsapPopIn, gsapButtonPress } from '../utils/animations';
import {
  ActivityLog,
  LibraryArea,
  MonitoringSession,
  OccupancyRecord,
  ServerClock,
  TimeSlotDefinition,
  UserProfile,
} from '../types/lirc';
import {
  fetchTimeSlots,
  getOperatingHoursWindow,
  getSlotEndTime24,
  getTimeSlotsFromCache,
  parseTime24ToMinutes,
  subscribeToTimeSlotChanges,
} from '../utils/timeSlots';
import {
  encodeRecordNotesWithFaculty,
  formatShortDate,
  formatSlotLabel,
  formatSlotRangeLabel,
  formatTimestampPHT,
  getCleanRecordNotes,
  getDayOfWeekName,
  getExpectedSlotsForDate,
  getLiteraryAreaColor,
  getPastDatePHT,
  getRecordFacultyCount,
  getTodayPHT,
  getSlotEndTimeLabel,
  isSlotCompleted,
  getLatestCompletedSlot,
  getCompletedSlotsUpTo,
} from '../utils/statistics';
import { AcademicLayout, NavItem, NotificationItem } from './AcademicLayout';
import { topProgressBar } from './TopProgressBar';
import {
  CalendarActivity,
  fetchCalendarActivities,
  fetchClosedDaysOfWeek,
  fetchTemporaryHourClosures,
  formatActivityTimeRange,
  getCalendarActivitiesFromCache,
  getClosedDaysOfWeekFromCache,
  getTemporaryHourClosuresFromCache,
  isDateWholeDaySuspended,
  isSlotExcludedByCalendar,
  isSundayDate,
  subscribeToCalendarChanges,
  TemporaryHourClosure,
} from '../utils/calendarActivities';
import { CalendarActivitiesModal } from './CalendarActivitiesModal';
import { ViolatorsLogbook } from './ViolatorsLogbook';
import { WormSnakeGameModal } from './WormSnakeGameModal';
import { getActiveViolationsCount, subscribeToViolations } from '../utils/violatorsLogbook';
import {
  BAGGAGE_AREA_ID,
  BAGGAGE_DUTY_AREA,
  CIRCULATION_AREA_ID,
  CIRCULATION_DUTY_AREA,
  DayGroup,
  DAY_GROUP_LABELS,
  DAY_GROUPS,
  doesAreaRequireStatistics,
  DutyScheduleAssignment,
  EXEMPT_DUTY_AREAS,
  formatTimeSlotLabel,
  getDayNameForDate,
  isNonStatisticalArea,
  isScheduleMatchingDay,
  parseDutySchedulesFromProfile,
  resolveStudentAssistantDutyStatus,
  SHELVER_AREA_ID,
  SHELVER_DUTY_AREA,
  TECHNICAL_AREA_ID,
  TECHNICAL_DUTY_AREA,
  ENTRANCE_EXIT_AREA_ID,
  ENTRANCE_EXIT_DUTY_AREA,
} from '../utils/invitationWorkflow';
import {
  trackStationDuty,
  untrackStationDuty,
} from '../utils/stationDutyTracking';
import {
  mergeMonitoringSessions,
  subscribeToActiveMonitoringSessions,
  trackAreaMonitoring,
  untrackAreaMonitoring,
} from '../utils/monitoringSessionSync';
import {
  createLocalOfflineMonitoringSession,
  enqueueOccupancyCreate,
  enqueueOccupancyUpdate,
  enqueueSessionExit,
  getOccupancyQueue,
  getOfflineSyncStatus,
  isBrowserOnline,
  isNetworkError,
  isRecordPendingSync,
  loadSAOfflineSnapshot,
  mergePendingOccupancyIntoRecords,
  OfflineSyncStatusSnapshot,
  QueuedOccupancyMutation,
  removeQueuedOccupancyByClientId,
  resolveOccupancyConflict,
  saveSAOfflineSnapshot,
  subscribeToOfflineSync,
  syncAllOfflineQueues,
} from '../utils/offlineSync';

interface StudentAssistantPortalProps {
  profile: UserProfile;
  allAreas: LibraryArea[];
  onSignOut: () => void;
  onRefreshAreas?: () => void;
}

const PAGE_SIZE = 15;
const LOCAL_RECORD_OVERRIDES_KEY = 'lirc_student_count_overrides_v1';

interface LocalRecordOverride {
  count: number;
  notes?: string;
  updatedAt: string;
}

function getLocalRecordOverrides(): Record<number, LocalRecordOverride> {
  try {
    const raw = localStorage.getItem(LOCAL_RECORD_OVERRIDES_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveLocalRecordOverride(id: number, count: number, notes?: string): void {
  try {
    const map = getLocalRecordOverrides();
    map[id] = { count, notes, updatedAt: new Date().toISOString() };
    localStorage.setItem(LOCAL_RECORD_OVERRIDES_KEY, JSON.stringify(map));
  } catch (err) {
    console.error('Failed to save local record override:', err);
  }
}

function removeLocalRecordOverride(id: number): void {
  try {
    const map = getLocalRecordOverrides();
    if (map[id]) {
      delete map[id];
      localStorage.setItem(LOCAL_RECORD_OVERRIDES_KEY, JSON.stringify(map));
    }
  } catch (err) {
    console.error('Failed to remove local record override:', err);
  }
}

function mergeRecordOverrides(records: OccupancyRecord[]): OccupancyRecord[] {
  const overrides = getLocalRecordOverrides();
  if (Object.keys(overrides).length === 0) return records;
  return records.map((rec) => {
    const ov = overrides[rec.id];
    if (ov) {
      return {
        ...rec,
        occupancy_count: ov.count,
        notes: ov.notes !== undefined ? ov.notes : rec.notes,
        is_corrected: true,
        last_corrected_at: ov.updatedAt,
      };
    }
    return rec;
  });
}

function playGentleChime(): void {
  try {
    const AudioContextClass =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) return;
    const ctx = new AudioContextClass();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, ctx.currentTime); // D5 note
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.15); // A5 note
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.45);
  } catch {
    // safely ignore if audio permission is not yet granted
  }
}

const DAY_CARD_BEIGE_STYLE = {
  dot: 'bg-[#9E876D]',
  bar: 'bg-[#CBB69C]',
  cardBase:
    'bg-[#E6D7C3]/45 dark:bg-[#262019] border-[#E6D7C3] dark:border-[#4D4032] hover:border-[#B59E82]',
  cardSelected:
    'bg-[#E6D7C3]/45 dark:bg-[#262019] border-[#8C7255] dark:border-[#CBB69C] ring-2 ring-[#8C7255]/35 dark:ring-[#CBB69C]/35 shadow-sm',
  titleSelected: 'text-[#332F2B] dark:text-[#F0E8DE]',
  badgeFilled:
    'bg-[#FAF5EE] dark:bg-[#332B22] text-[#5C4E3F] dark:text-[#E6D7C3] border border-[#D4C1A9] dark:border-[#5C4E3F]',
  summaryBanner:
    'bg-gradient-to-r from-[#E6D7C3]/60 to-[#FAF5EE] dark:from-[#262019] dark:to-[#221D18] border-[#E6D7C3] dark:border-[#4D4032]',
};

const DAY_GROUP_COLOR_STYLES: Record<DayGroup, typeof DAY_CARD_BEIGE_STYLE> = {
  Monday: DAY_CARD_BEIGE_STYLE,
  Tuesday: DAY_CARD_BEIGE_STYLE,
  Wednesday: DAY_CARD_BEIGE_STYLE,
  Thursday: DAY_CARD_BEIGE_STYLE,
  Friday: DAY_CARD_BEIGE_STYLE,
  Saturday: DAY_CARD_BEIGE_STYLE,
  MWF: DAY_CARD_BEIGE_STYLE,
  TTh: DAY_CARD_BEIGE_STYLE,
};

export const StudentAssistantPortal: React.FC<StudentAssistantPortalProps> = ({
  profile,
  allAreas,
  onSignOut,
  onRefreshAreas,
}) => {
  const sortedAreas = useMemo(
    () =>
      [...allAreas]
        .filter((a) => !isNonStatisticalArea(a.name) && a.id !== CIRCULATION_AREA_ID)
        .sort((a, b) => a.display_order - b.display_order)
        .map((a) => ({ ...a, color_hex: getLiteraryAreaColor(a.code, a.color_hex) })),
    [allAreas]
  );

  const assignableDutyAreas = useMemo<LibraryArea[]>(
    () => [...sortedAreas, ...EXEMPT_DUTY_AREAS],
    [sortedAreas]
  );

  // Restore last offline snapshot immediately for zero-latency offline startup
  const initialOfflineSnapshotRef = useRef(loadSAOfflineSnapshot(profile.id));
  const initialSnap = initialOfflineSnapshotRef.current;

  // Server-synchronized clock
  const [serverClock, setServerClock] = useState<ServerClock | null>(() => initialSnap?.serverClock || null);
  const [liveTimeOffsetMs, setLiveTimeOffsetMs] = useState<number>(0);
  const [nowTick, setNowTick] = useState<number>(Date.now());

  const [viewMode, setViewMode] = useState<'areas' | 'schedule' | 'session' | 'history' | 'violators'>('areas');
  const [activeViolatorsCount, setActiveViolatorsCount] = useState<number>(() => getActiveViolationsCount());
  const [areaFilterType, setAreaFilterType] = useState<'ALL' | 'STATISTICAL' | 'STATIONS'>('ALL');
  const isInitialSessionCheckRef = useRef<boolean>(true);
  const sessionTransitionTokenRef = useRef<number>(0);

  const [activeSessions, setActiveSessions] = useState<MonitoringSession[]>(() => initialSnap?.activeSessions || []);
  const [myActiveSession, setMyActiveSession] = useState<MonitoringSession | null>(
    () => initialSnap?.myActiveSession || null
  );
  const [startingAreaId, setStartingAreaId] = useState<number | null>(null);
  const [exitingSession, setExitingSession] = useState<boolean>(false);

  const [todayRecords, setTodayRecords] = useState<OccupancyRecord[]>(() => {
    const baseDate = initialSnap?.todayDate || getTodayPHT();
    const baseRecs = initialSnap?.todayDate === baseDate ? initialSnap.todayRecords : [];
    return mergePendingOccupancyIntoRecords(mergeRecordOverrides(baseRecs), profile.id, {
      startDate: baseDate,
      endDate: baseDate,
    });
  });
  const [myTotalSubmissions, setMyTotalSubmissions] = useState<number>(() => initialSnap?.myTotalSubmissions || 0);
  const [myActivityLogs, setMyActivityLogs] = useState<ActivityLog[]>(() => initialSnap?.myActivityLogs || []);
  const [loadingDashboard, setLoadingDashboard] = useState<boolean>(() => !initialSnap);
  const [myDutySchedules, setMyDutySchedules] = useState<DutyScheduleAssignment[]>(() =>
    initialSnap?.myDutySchedules && initialSnap.myDutySchedules.length > 0
      ? initialSnap.myDutySchedules
      : parseDutySchedulesFromProfile(profile)
  );
  const [syncStatus, setSyncStatus] = useState<OfflineSyncStatusSnapshot>(() =>
    getOfflineSyncStatus(profile.id)
  );
  const [syncConflicts, setSyncConflicts] = useState<QueuedOccupancyMutation[]>(() =>
    getOccupancyQueue(profile.id).filter((i) => i.status === 'conflict')
  );
  const [showDutyScheduleModal, setShowDutyScheduleModal] = useState<boolean>(false);
  const [dutyScheduleTab, setDutyScheduleTab] = useState<DayGroup>('Monday');
  const [lastNotifiedScheduleKey, setLastNotifiedScheduleKey] = useState<string>('');
  const [calendarActivities, setCalendarActivities] = useState<CalendarActivity[]>(() =>
    getCalendarActivitiesFromCache()
  );
  const [closedDaysOfWeek, setClosedDaysOfWeek] = useState<number[]>(() => getClosedDaysOfWeekFromCache());
  const [temporaryHourClosures, setTemporaryHourClosures] = useState<TemporaryHourClosure[]>(() =>
    getTemporaryHourClosuresFromCache()
  );
  const [showCalendarModal, setShowCalendarModal] = useState<boolean>(false);

  // Active recording form
  const [studentCount, setStudentCount] = useState<number>(15);
  const [facultyCount, setFacultyCount] = useState<number>(0);
  const [notes, setNotes] = useState<string>('');
  const [fallbackSlot, setFallbackSlot] = useState<string>('17:00');
  const [submitting, setSubmitting] = useState<boolean>(false);

  // Edit Existing Occupancy Record Modal state
  const [editingRecord, setEditingRecord] = useState<OccupancyRecord | null>(null);
  const [editCount, setEditCount] = useState<number>(0);
  const [editFacultyCount, setEditFacultyCount] = useState<number>(0);
  const [editReason, setEditReason] = useState<string>('Updated occupancy count');
  const [editNotes, setEditNotes] = useState<string>('');
  const [savingEdit, setSavingEdit] = useState<boolean>(false);

  // Fill Missing Past Slot Modal state
  const [fillingSlot, setFillingSlot] = useState<{ area: LibraryArea; slot: string; date: string } | null>(null);
  const [fillCount, setFillCount] = useState<number>(0);
  const [fillFacultyCount, setFillFacultyCount] = useState<number>(0);
  const [fillReason, setFillReason] = useState<string>('Recorded missed interval');
  const [fillNotes, setFillNotes] = useState<string>('');
  const [savingFill, setSavingFill] = useState<boolean>(false);
  const [showSnakeGameModal, setShowSnakeGameModal] = useState<boolean>(false);

  // Selected completed interval for submission in active area
  const [selectedCompletedSlot, setSelectedCompletedSlot] = useState<string | null>(null);

  // History filters & pagination
  const [historyStartDate, setHistoryStartDate] = useState<string>(() => getPastDatePHT(14));
  const [historyEndDate, setHistoryEndDate] = useState<string>(getTodayPHT());
  const [historyAreaFilter, setHistoryAreaFilter] = useState<number | 'ALL'>('ALL');
  const [historyOnlyMine, setHistoryOnlyMine] = useState<boolean>(true);
  const [historySearch, setHistorySearch] = useState<string>('');
  const [historyRecords, setHistoryRecords] = useState<OccupancyRecord[]>(() =>
    mergePendingOccupancyIntoRecords(
      mergeRecordOverrides(initialSnap?.historyRecords || []),
      profile.id
    )
  );
  const [loadingHistory, setLoadingHistory] = useState<boolean>(false);
  const [historyPage, setHistoryPage] = useState<number>(1);

  // Direct Inline editing state for Student Assistant
  const [inlineEditId, setInlineEditId] = useState<number | null>(null);
  const [inlineEditCount, setInlineEditCount] = useState<number>(0);
  const [savingInline, setSavingInline] = useState<boolean>(false);

  const [toast, setToast] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const showToast = (type: 'success' | 'error', message: string) => {
    setToast({ type, message });
    setTimeout(() => {
      setToast((prev) => (prev?.message === message ? null : prev));
    }, 4500);
  };

  // GSAP animation refs
  const areasGridRef = useRef<HTMLDivElement | null>(null);
  const dutyHeroRef = useRef<HTMLDivElement | null>(null);
  const editModalRef = useRef<HTMLDivElement | null>(null);
  const fillModalRef = useRef<HTMLDivElement | null>(null);
  const scheduleModalRef = useRef<HTMLDivElement | null>(null);

  // GSAP: Stagger in area cards
  useEffect(() => {
    if (viewMode === 'areas' && areasGridRef.current) {
      const cards = areasGridRef.current.querySelectorAll('.sa-area-card');
      if (cards.length > 0) {
        gsapStaggerIn(cards, { stagger: 0.05, y: 14 });
      }
    }
  }, [viewMode, assignableDutyAreas.length, areaFilterType]);

  // GSAP: Modals pop-in
  useEffect(() => {
    if (editingRecord && editModalRef.current) {
      gsapPopIn(editModalRef.current);
    }
  }, [editingRecord]);

  useEffect(() => {
    if (fillingSlot && fillModalRef.current) {
      gsapPopIn(fillModalRef.current);
    }
  }, [fillingSlot]);

  useEffect(() => {
    if (showDutyScheduleModal && scheduleModalRef.current) {
      gsapPopIn(scheduleModalRef.current);
    }
  }, [showDutyScheduleModal]);

  const syncServerClock = useCallback(async () => {
    if (!isBrowserOnline()) return;
    try {
      const reqStart = Date.now();
      const { data, error } = await supabase.rpc('get_server_clock');
      if (!error && data) {
        const clk = data as ServerClock;
        setServerClock(clk);
        const serverMs = new Date(clk.server_utc).getTime();
        if (!Number.isNaN(serverMs)) {
          setLiveTimeOffsetMs(serverMs - reqStart);
        }
        setHistoryEndDate(clk.record_date);
      }
    } catch {
      // Offline / unreachable: preserve cached clock & device local clock fallback cleanly
    }
  }, []);

  useEffect(() => {
    syncServerClock();
    const syncTimer = setInterval(syncServerClock, 30000);
    const tickTimer = setInterval(() => setNowTick(Date.now()), 1000);
  return () => {
      clearInterval(syncTimer);
      clearInterval(tickTimer);
    };
  }, [syncServerClock]);

  const [timeSlots, setTimeSlots] = useState<TimeSlotDefinition[]>(() => getTimeSlotsFromCache());

  useEffect(() => {
    let mounted = true;
    fetchTimeSlots(supabase).then((fresh) => {
      if (mounted && fresh.length > 0) setTimeSlots(fresh);
    });
    const unsub = subscribeToTimeSlotChanges(supabase, (fresh) => {
      if (mounted && fresh.length > 0) setTimeSlots(fresh);
    });
    return () => {
      mounted = false;
      unsub();
    };
  }, []);

  const operatingWindow = useMemo(() => getOperatingHoursWindow(timeSlots), [timeSlots]);

  const syncedDisplayTime = useMemo(() => {
    const dt = new Date(nowTick + liveTimeOffsetMs);
    return dt.toLocaleTimeString('en-US', {
      timeZone: 'Asia/Manila',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    });
  }, [nowTick, liveTimeOffsetMs]);

  // Live 30-minute interval countdown calculation (synced with PHT server clock)
  const intervalCountdown = useMemo(() => {
    const dt = new Date(nowTick + liveTimeOffsetMs);
    const manilaParts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Manila',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      hour12: false,
    }).formatToParts(dt);

    const hour = Number(manilaParts.find((p) => p.type === 'hour')?.value ?? dt.getHours());
    const minute = Number(manilaParts.find((p) => p.type === 'minute')?.value ?? dt.getMinutes());
    const second = Number(manilaParts.find((p) => p.type === 'second')?.value ?? dt.getSeconds());

    const totalMinutes = hour * 60 + minute;
    const sortedSlots = [...timeSlots].sort((a, b) => a.value.localeCompare(b.value));
    const isOperatingHours =
      totalMinutes >= operatingWindow.startMinutes && totalMinutes < operatingWindow.endMinutes;
    const hasAnyIntervalCompleted = totalMinutes >= operatingWindow.firstSlotEndMinutes;

    // Find slot currently underway using active configured slots
    const activeSlotObj = sortedSlots.find((s) => {
      const sStart = parseTime24ToMinutes(s.value);
      const sEnd = parseTime24ToMinutes(getSlotEndTime24(s));
      return totalMinutes >= sStart && totalMinutes < sEnd;
    });
    const underwaySlot = activeSlotObj
      ? activeSlotObj.value
      : totalMinutes < operatingWindow.startMinutes
      ? operatingWindow.startTime
      : sortedSlots[sortedSlots.length - 1]?.value || operatingWindow.startTime;

    // Latest completed interval (the one that concluded and unlocked)
    const latestCompletedSlot = hasAnyIntervalCompleted
      ? getLatestCompletedSlot(totalMinutes, sortedSlots)
      : null;

    let totalSpanSecs = 1800;
    let secondsIntoInterval = (minute % 30) * 60 + second;
    let secondsRemaining = 1800 - secondsIntoInterval;
    let nextBoundaryMins = (Math.floor(totalMinutes / 30) + 1) * 30;

    if (activeSlotObj) {
      const sStart = parseTime24ToMinutes(activeSlotObj.value);
      const sEnd = parseTime24ToMinutes(getSlotEndTime24(activeSlotObj));
      totalSpanSecs = Math.max(60, (sEnd - sStart) * 60);
      secondsIntoInterval = Math.max(0, (totalMinutes - sStart) * 60 + second);
      secondsRemaining = Math.max(0, totalSpanSecs - secondsIntoInterval);
      nextBoundaryMins = sEnd;
    }

    const minsLeft = Math.floor(secondsRemaining / 60);
    const secsLeft = secondsRemaining % 60;
    const progressPercent = Math.min(100, Math.max(0, Math.round((secondsIntoInterval / totalSpanSecs) * 100)));

    // Next completion boundary time
    const bH = Math.floor(nextBoundaryMins / 60) % 24;
    const bM = nextBoundaryMins % 60;
    const bAmpm = bH >= 12 ? 'PM' : 'AM';
    const bH12 = bH % 12 || 12;
    const nextUnlockTimeFormatted = `${bH12}:${String(bM).padStart(2, '0')} ${bAmpm}`;

    const isDueSoon = isOperatingHours && minsLeft < 5;
    const isFreshSlot = isOperatingHours && minsLeft >= Math.max(5, Math.floor(totalSpanSecs / 60) - 5);

    const slotMin = minute < 30 ? '00' : '30';
    const currentSlotKey = `${hour < 10 ? '0' : ''}${hour}:${slotMin}`;

    return {
      hour,
      minute,
      second,
      totalMinutes,
      isOperatingHours,
      hasAnyIntervalCompleted,
      underwaySlot,
      latestCompletedSlot,
      nextUnlockTimeFormatted,
      secondsRemaining,
      minsLeft,
      secsLeft,
      progressPercent,
      isDueSoon,
      isFreshSlot,
      currentSlotKey,
      formattedTimeRemaining: `${minsLeft}m ${secsLeft < 10 ? '0' : ''}${secsLeft}s`,
    };
  }, [nowTick, liveTimeOffsetMs, timeSlots, operatingWindow]);


  const todayDate = serverClock?.record_date || getTodayPHT();

  const getSlotCalendarRestriction = useCallback(
    (dateStr: string, slotVal?: string) => {
      if (isSundayDate(dateStr)) {
        return {
          isBlocked: true,
          reasonTitle: 'Sunday — Library Closed',
          reasonMessage: 'Library operations and statistics entry are closed on Sundays.',
        };
      }
      const wholeDay = isDateWholeDaySuspended(dateStr, calendarActivities, closedDaysOfWeek);
      if (wholeDay.isSuspended) {
        const title = wholeDay.activity?.title || 'Whole-Day Suspension';
        return {
          isBlocked: true,
          reasonTitle: title,
          reasonMessage:
            wholeDay.activity?.description ||
            `Statistics entry is disabled for ${formatShortDate(dateStr)} (${title}).`,
        };
      }
      if (slotVal) {
        const slotExcl = isSlotExcludedByCalendar(
          dateStr,
          slotVal,
          calendarActivities,
          closedDaysOfWeek,
          temporaryHourClosures
        );
        if (slotExcl.isExcluded) {
          const title = slotExcl.activity?.title || 'Suspended / Closed Period';
          const rangeText = slotExcl.activity
            ? formatActivityTimeRange(slotExcl.activity)
            : formatSlotRangeLabel(slotVal, timeSlots);
          return {
            isBlocked: true,
            reasonTitle: title,
            reasonMessage: `Statistics entry is disabled during "${title}" (${rangeText}).`,
          };
        }
      }
      return {
        isBlocked: false,
        reasonTitle: '',
        reasonMessage: '',
      };
    },
    [calendarActivities, closedDaysOfWeek, temporaryHourClosures, timeSlots]
  );

  const todayWholeDaySuspension = useMemo(() => {
    const dayCheck = getSlotCalendarRestriction(todayDate);
    if (dayCheck.isBlocked) return dayCheck;
    if (
      timeSlots.length > 0 &&
      timeSlots.every((s) => getSlotCalendarRestriction(todayDate, s.value).isBlocked)
    ) {
      return {
        isBlocked: true,
        reasonTitle: 'All Operating Hours Suspended / Closed',
        reasonMessage: `All time intervals on ${formatShortDate(todayDate)} are suspended or closed in the Calendar of Activities.`,
      };
    }
    return dayCheck;
  }, [getSlotCalendarRestriction, todayDate, timeSlots]);

  const openMissingSlotModal = (area: LibraryArea, slot: string, date?: string) => {
    const targetDate = date || todayDate;
    const restriction = getSlotCalendarRestriction(targetDate, slot);
    if (restriction.isBlocked) {
      showToast('error', restriction.reasonMessage);
      return;
    }
    setFillingSlot({ area, slot, date: targetDate });
    setFillCount(0);
    setFillFacultyCount(0);
    setFillReason('Recorded missed interval');
    setFillNotes('');
  };

  // Track shifts where the Student Assistant has clicked "Enter Area" for today
  const [enteredShiftIds, setEnteredShiftIds] = useState<Set<string>>(() => {
    if (typeof window === 'undefined') return new Set();
    try {
      const key = `lirc_entered_shifts_${profile.id}_${todayDate}`;
      const saved = localStorage.getItem(key);
      if (saved) {
        return new Set(JSON.parse(saved));
      }
    } catch {
      // ignore
    }
    return new Set();
  });

  // Track active station duty area (e.g. Baggage, Circulation, Shelver, Technical, Entrance/Exit) where statistics are exempt
  const [activeStationDutyAreaId, setActiveStationDutyAreaId] = useState<number | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      const key = `lirc_active_station_${profile.id}_${todayDate}`;
      const saved = localStorage.getItem(key);
      return saved !== null && saved !== '' ? Number(saved) : null;
    } catch {
      return null;
    }
  });

  // Re-track station duty on initial mount/reload and on network reconnect if active
  useEffect(() => {
    if (activeStationDutyAreaId === null || myActiveSession) return;
    const station = assignableDutyAreas.find((a) => a.id === activeStationDutyAreaId);
    if (!station) return;

    const pushPresence = () => {
      void trackStationDuty(supabase, {
        userId: profile.id,
        userName: profile.full_name,
        staffCode: profile.staff_code,
        areaId: station.id,
        areaName: station.name,
        startedAt: new Date().toISOString(),
      });
    };

    pushPresence();
    window.addEventListener('online', pushPresence);
    return () => {
      window.removeEventListener('online', pushPresence);
    };
  }, [activeStationDutyAreaId, myActiveSession, assignableDutyAreas, profile.id, profile.full_name, profile.staff_code]);

  const myActiveSessionRef = useRef<MonitoringSession | null>(myActiveSession);
  myActiveSessionRef.current = myActiveSession;

  // Keep active statistical area monitoring announced across tabs, reconnects, and Librarian dashboard
  useEffect(() => {
    if (!myActiveSession) return;
    const syncPresence = () => {
      void trackAreaMonitoring(supabase, myActiveSession);
    };
    syncPresence();
    window.addEventListener('online', syncPresence);
    return () => {
      window.removeEventListener('online', syncPresence);
    };
  }, [myActiveSession]);

  // Subscribe to real-time active monitoring sessions across portals/tabs
  useEffect(() => {
    const unsubscribe = subscribeToActiveMonitoringSessions(supabase, (liveSessions) => {
      const currentMine = myActiveSessionRef.current;
      setActiveSessions(
        mergeMonitoringSessions(liveSessions, currentMine ? [currentMine] : [])
      );
    });
    return () => {
      unsubscribe();
    };
  }, []);

  const markShiftEntered = useCallback(
    (shiftId: string) => {
      setEnteredShiftIds((prev) => {
        const next = new Set(prev);
        next.add(shiftId);
        try {
          const key = `lirc_entered_shifts_${profile.id}_${todayDate}`;
          localStorage.setItem(key, JSON.stringify(Array.from(next)));
        } catch {
          // ignore
        }
        return next;
      });
    },
    [profile.id, todayDate]
  );

  const unmarkShiftEntered = useCallback(
    (shiftIds: string[]) => {
      setEnteredShiftIds((prev) => {
        const next = new Set(prev);
        shiftIds.forEach((id) => next.delete(id));
        try {
          const key = `lirc_entered_shifts_${profile.id}_${todayDate}`;
          localStorage.setItem(key, JSON.stringify(Array.from(next)));
        } catch {
          // ignore
        }
        return next;
      });
    },
    [profile.id, todayDate]
  );

  const loadDashboardData = useCallback(async (silent = false) => {
    const tokenAtStart = sessionTransitionTokenRef.current;
    if (!isBrowserOnline()) {
      setTodayRecords((prev) =>
        mergePendingOccupancyIntoRecords(mergeRecordOverrides(prev), profile.id, {
          startDate: todayDate,
          endDate: todayDate,
        })
      );
      if (!silent) setLoadingDashboard(false);
      return;
    }

    if (!silent) setLoadingDashboard(true);
    try {
      const [sessionsRes, todayRecsRes, myCountRes, logsRes, profileRes, calList, closedList, hoursList] = await Promise.all([
        supabase
          .from('monitoring_sessions')
          .select('*')
          .eq('status', 'active')
          .order('started_at', { ascending: false }),
        supabase
          .from('occupancy_records')
          .select('*')
          .eq('record_date', todayDate)
          .order('time_slot', { ascending: true }),
        supabase
          .from('occupancy_records')
          .select('id', { count: 'exact', head: true })
          .eq('recorded_by', profile.id),
        supabase
          .from('activity_logs')
          .select('*')
          .eq('actor_id', profile.id)
          .order('created_at', { ascending: false })
          .limit(12),
        supabase
          .from('user_profiles')
          .select('*')
          .eq('id', profile.id)
          .maybeSingle(),
        fetchCalendarActivities(supabase),
        fetchClosedDaysOfWeek(supabase),
        fetchTemporaryHourClosures(supabase),
      ]);

      if (calList) {
        setCalendarActivities(calList);
      }
      if (closedList) {
        setClosedDaysOfWeek(closedList);
      }
      if (hoursList) {
        setTemporaryHourClosures(hoursList);
      }

      if (!profileRes.error && profileRes.data) {
        setMyDutySchedules(parseDutySchedulesFromProfile(profileRes.data as UserProfile));
      }

      if (!sessionsRes.error && sessionsRes.data && sessionTransitionTokenRef.current === tokenAtStart) {
        const sessList = sessionsRes.data as MonitoringSession[];
        setActiveSessions((prev) =>
          mergeMonitoringSessions(
            sessList,
            prev.filter((s) => s.id < 0 && s.user_id === profile.id)
          )
        );
        const mine = sessList.find((s) => s.user_id === profile.id) || null;
        setMyActiveSession((prev) => {
          // Preserve a local optimistic/offline session until backend upgrade or explicit exit
          if (!mine && prev && prev.id < 0) return prev;
          return mine;
        });
        if (isInitialSessionCheckRef.current) {
          isInitialSessionCheckRef.current = false;
          if (mine) {
            setViewMode('session');
          }
        } else if (!mine) {
          const currentMine = myActiveSessionRef.current;
          setViewMode((prev) =>
            prev === 'session' && currentMine && currentMine.id < 0 ? prev : prev === 'session' ? 'areas' : prev
          );
        }
      }
      if (!todayRecsRes.error && todayRecsRes.data) {
        setTodayRecords(
          mergePendingOccupancyIntoRecords(
            mergeRecordOverrides(todayRecsRes.data as OccupancyRecord[]),
            profile.id,
            { startDate: todayDate, endDate: todayDate }
          )
        );
      } else {
        setTodayRecords((prev) =>
          mergePendingOccupancyIntoRecords(mergeRecordOverrides(prev), profile.id, {
            startDate: todayDate,
            endDate: todayDate,
          })
        );
      }
      if (!myCountRes.error && typeof myCountRes.count === 'number') {
        setMyTotalSubmissions(myCountRes.count);
      }
      if (!logsRes.error && logsRes.data) {
        setMyActivityLogs(logsRes.data as ActivityLog[]);
      }
    } catch {
      // Offline / network error fallback: preserve cached records & queued items cleanly
      setTodayRecords((prev) =>
        mergePendingOccupancyIntoRecords(mergeRecordOverrides(prev), profile.id, {
          startDate: todayDate,
          endDate: todayDate,
        })
      );
    } finally {
      if (!silent) setLoadingDashboard(false);
    }
  }, [profile.id, todayDate]);

  // Persist offline snapshot whenever key portal data changes
  useEffect(() => {
    saveSAOfflineSnapshot({
      userId: profile.id,
      todayDate,
      todayRecords,
      historyRecords,
      myTotalSubmissions,
      myDutySchedules,
      myActivityLogs,
      activeSessions,
      myActiveSession,
      serverClock,
      savedAt: new Date().toISOString(),
    });
  }, [
    profile.id,
    todayDate,
    todayRecords,
    historyRecords,
    myTotalSubmissions,
    myDutySchedules,
    myActivityLogs,
    activeSessions,
    myActiveSession,
    serverClock,
  ]);

  const loadDashboardDataRef = useRef(loadDashboardData);
  loadDashboardDataRef.current = loadDashboardData;
  const loadHistoryRecordsRef = useRef<() => Promise<void>>(async () => {});

  const runAutoSync = useCallback(
    async (showSuccessToast = false) => {
      if (!isBrowserOnline()) {
        setSyncStatus(getOfflineSyncStatus(profile.id));
        return;
      }
      const beforePending = getOfflineSyncStatus(profile.id).totalPendingCount;
      const res = await syncAllOfflineQueues(supabase);
      setSyncStatus(getOfflineSyncStatus(profile.id));
      setSyncConflicts(getOccupancyQueue(profile.id).filter((i) => i.status === 'conflict'));

      if (Object.keys(res.syncedTempIdMap).length > 0) {
        setTodayRecords((prev) =>
          prev.map((r) => (r.id < 0 && res.syncedTempIdMap[r.id] ? res.syncedTempIdMap[r.id] : r))
        );
        setHistoryRecords((prev) =>
          prev.map((r) => (r.id < 0 && res.syncedTempIdMap[r.id] ? res.syncedTempIdMap[r.id] : r))
        );
      }

      const syncedTotal =
        res.syncedOccupancyCount + res.syncedViolationsCount + res.syncedExitsCount;
      if (syncedTotal > 0) {
        if (showSuccessToast || beforePending > 0) {
          showToast(
            'success',
            `Synchronized ${syncedTotal} offline item${syncedTotal === 1 ? '' : 's'} with central database.`
          );
        }
        await loadDashboardDataRef.current(true);
        await loadHistoryRecordsRef.current();
      } else if (res.conflictOccupancyCount > 0) {
        showToast(
          'error',
          `${res.conflictOccupancyCount} queued occupancy entry matched an existing server record. Review the sync conflict notice above.`
        );
      }
    },
    [profile.id]
  );

  useEffect(() => {
    const syncState = () => {
      setSyncStatus(getOfflineSyncStatus(profile.id));
      setSyncConflicts(getOccupancyQueue(profile.id).filter((i) => i.status === 'conflict'));
    };

    const unsub = subscribeToOfflineSync(syncState);

    const handleOnline = () => {
      syncState();
      showToast('success', 'Back online! Synchronizing locally saved records...');
      void syncServerClock();
      void runAutoSync(true);
    };

    const handleOffline = () => {
      syncState();
      showToast(
        'error',
        'No internet connection. You can keep monitoring areas & logging counts offline — changes will sync automatically when reconnected.'
      );
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && isBrowserOnline()) {
        if (getOfflineSyncStatus(profile.id).totalPendingCount > 0) {
          void runAutoSync(false);
        }
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisibility);

    // Initial auto-sync check on mount + periodic retry every 15s when items are waiting
    if (isBrowserOnline() && getOfflineSyncStatus(profile.id).totalPendingCount > 0) {
      void runAutoSync(false);
    }

    const retryTimer = setInterval(() => {
      if (isBrowserOnline() && getOfflineSyncStatus(profile.id).totalPendingCount > 0) {
        void runAutoSync(false);
      }
    }, 15000);

    return () => {
      unsub();
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibility);
      clearInterval(retryTimer);
    };
  }, [profile.id, runAutoSync, syncServerClock]);

  useEffect(() => {
    loadDashboardData();
    const pollTimer = setInterval(loadDashboardData, 30000);
    return () => clearInterval(pollTimer);
  }, [loadDashboardData]);

  // Automatic gentle chime and alert when a 30-minute interval completes and unlocks
  const lastChimedCompletedSlotRef = useRef<string | null>(null);
  useEffect(() => {
    if (!intervalCountdown.isOperatingHours) return;
    const completedSlot = intervalCountdown.latestCompletedSlot;
    if (lastChimedCompletedSlotRef.current === null) {
      lastChimedCompletedSlotRef.current = completedSlot || 'none';
      return;
    }
    if (completedSlot && completedSlot !== lastChimedCompletedSlotRef.current) {
      lastChimedCompletedSlotRef.current = completedSlot;
      playGentleChime();
      setToast({
        type: 'success',
        message: `⏱ 30-minute interval completed (${formatSlotRangeLabel(completedSlot)})! Headcount entry is now unlocked.`,
      });
      syncServerClock();
      loadDashboardData();
    }
  }, [
    intervalCountdown.latestCompletedSlot,
    intervalCountdown.isOperatingHours,
    syncServerClock,
    loadDashboardData,
  ]);

  // Real-time synchronization of calendar suspensions & activities for the Student Assistant
  useEffect(() => {
    const unsubscribe = subscribeToCalendarChanges(supabase, (fresh, freshClosed, freshHours) => {
      setCalendarActivities(fresh);
      if (freshClosed) setClosedDaysOfWeek(freshClosed);
      if (freshHours) setTemporaryHourClosures(freshHours);
    });

    const unsubViolations = subscribeToViolations(supabase, () => {
      setActiveViolatorsCount(getActiveViolationsCount());
    });

    return () => {
      unsubscribe();
      unsubViolations();
    };
  }, []);

  const currentClockHHMM = useMemo(() => {
    if (serverClock?.manila_timestamp) {
      try {
        const dt = new Date(serverClock.manila_timestamp);
        const h = String(dt.getHours()).padStart(2, '0');
        const m = String(dt.getMinutes()).padStart(2, '0');
        return `${h}:${m}`;
      } catch {
        // fallback
      }
    }
    return serverClock?.detected_slot || null;
  }, [serverClock?.manila_timestamp, serverClock?.detected_slot]);

  const dutyStatus = useMemo(
    () =>
      resolveStudentAssistantDutyStatus(
        myDutySchedules,
        todayDate,
        currentClockHHMM,
        enteredShiftIds
      ),
    [myDutySchedules, todayDate, currentClockHHMM, enteredShiftIds]
  );

  // If there is an active monitoring session, automatically ensure this shift is marked entered
  useEffect(() => {
    if (myActiveSession && dutyStatus.currentShift) {
      if (dutyStatus.currentShift.areaId === myActiveSession.area_id) {
        markShiftEntered(dutyStatus.currentShift.id);
      }
    }
  }, [myActiveSession?.area_id, dutyStatus.currentShift?.id, markShiftEntered]);

  // GSAP: Animate Duty Hero Banner on mount / duty change
  useEffect(() => {
    if (dutyHeroRef.current) {
      gsapFadeIn(dutyHeroRef.current, { y: 12, duration: 0.4 });
    }
  }, [
    dutyStatus.currentShiftOccurrence?.statusLabel,
    dutyStatus.upcomingShiftOccurrence?.statusLabel,
    dutyStatus.currentShift?.id,
    viewMode,
  ]);

  // Notify the Student Assistant when they have a next assigned duty or when the Librarian updates it
  useEffect(() => {
    const nextOcc = dutyStatus.nextShiftOccurrence;
    if (!nextOcc) return;
    const sched = nextOcc.assignment;
    const key = `${sched.id}|${sched.areaId}|${nextOcc.dayGroup}|${nextOcc.date}|${sched.startTime}|${sched.endTime}|${sched.updatedAt}`;
    if (key !== lastNotifiedScheduleKey) {
      setLastNotifiedScheduleKey(key);
      const dayLabel = nextOcc.isTomorrow
        ? `Tomorrow (${nextOcc.dayName})`
        : `${DAY_GROUP_LABELS[nextOcc.dayGroup].label} · ${nextOcc.dayName}`;
      showToast(
        'success',
        `Next Assigned Duty: Report to ${sched.areaName} (${dayLabel}) from ${formatTimeSlotLabel(
          sched.startTime
        )} to ${formatTimeSlotLabel(sched.endTime)}.`
      );
    }
  }, [dutyStatus.nextShiftOccurrence, lastNotifiedScheduleKey]);

  const loadHistoryRecords = useCallback(async () => {
    const buildOfflineFilteredHistory = (baseList: OccupancyRecord[]) => {
      const merged = mergePendingOccupancyIntoRecords(
        mergeRecordOverrides(baseList),
        profile.id,
        {
          startDate: historyStartDate,
          endDate: historyEndDate,
          areaId: historyAreaFilter,
        }
      );
      merged.sort((a, b) => {
        if (a.record_date !== b.record_date) return b.record_date.localeCompare(a.record_date);
        return b.time_slot.localeCompare(a.time_slot);
      });
      return merged;
    };

    if (!isBrowserOnline()) {
      const snap = loadSAOfflineSnapshot(profile.id);
      const basePool = [
        ...(snap?.historyRecords || []),
        ...todayRecords,
      ];
      const deduped = Array.from(new Map(basePool.map((r) => [`${r.record_date}|${r.time_slot}|${r.area_id}`, r])).values());
      setHistoryRecords(buildOfflineFilteredHistory(deduped));
      setHistoryPage(1);
      setLoadingHistory(false);
      return;
    }

    setLoadingHistory(true);
    try {
      const { data, error } = await supabase.rpc('get_occupancy_records_range', {
        p_start_date: historyStartDate,
        p_end_date: historyEndDate,
        p_area_id: historyAreaFilter === 'ALL' ? null : historyAreaFilter,
      });
      if (error) {
        if (isNetworkError(error)) {
          const snap = loadSAOfflineSnapshot(profile.id);
          setHistoryRecords(buildOfflineFilteredHistory(snap?.historyRecords || todayRecords));
          setHistoryPage(1);
          setLoadingHistory(false);
          return;
        }
        showToast('error', `Could not load records: ${error.message}`);
        setLoadingHistory(false);
        return;
      }
      const list = Array.isArray(data) ? (data as OccupancyRecord[]) : [];
      setHistoryRecords(buildOfflineFilteredHistory(list));
      setHistoryPage(1);
    } catch {
      const snap = loadSAOfflineSnapshot(profile.id);
      setHistoryRecords(buildOfflineFilteredHistory(snap?.historyRecords || todayRecords));
    } finally {
      setLoadingHistory(false);
    }
  }, [historyStartDate, historyEndDate, historyAreaFilter, profile.id, todayRecords]);

  loadHistoryRecordsRef.current = loadHistoryRecords;

  useEffect(() => {
    if (viewMode === 'history') {
      loadHistoryRecords();
    }
  }, [viewMode, loadHistoryRecords]);

  const activeArea = useMemo(
    () => (myActiveSession ? sortedAreas.find((a) => a.id === myActiveSession.area_id) || null : null),
    [myActiveSession, sortedAreas]
  );

  const expectedTodaySlots = useMemo(() => {
    const wholeDayCheck = isDateWholeDaySuspended(
      todayDate,
      calendarActivities,
      closedDaysOfWeek
    );
    if (wholeDayCheck.isSuspended) {
      return [];
    }
    const raw = getExpectedSlotsForDate(
      todayDate,
      todayDate,
      serverClock?.completed_slot || intervalCountdown.latestCompletedSlot || null,
      intervalCountdown.isOperatingHours,
      timeSlots
    );
    return raw.filter(
      (slotVal) =>
        !isSlotExcludedByCalendar(
          todayDate,
          slotVal,
          calendarActivities,
          closedDaysOfWeek,
          temporaryHourClosures
        ).isExcluded
    );
  }, [
    todayDate,
    serverClock?.completed_slot,
    intervalCountdown.latestCompletedSlot,
    intervalCountdown.isOperatingHours,
    timeSlots,
    calendarActivities,
    closedDaysOfWeek,
    temporaryHourClosures,
  ]);

  const todayLookup = useMemo(() => {
    const byAreaSlot = new Map<string, OccupancyRecord>();
    const byAreaList = new Map<number, OccupancyRecord[]>();
    for (const a of sortedAreas) byAreaList.set(a.id, []);
    for (const r of todayRecords) {
      byAreaSlot.set(`${r.area_id}|${r.time_slot}`, r);
      const arr = byAreaList.get(r.area_id);
      if (arr) arr.push(r);
    }
    return { byAreaSlot, byAreaList };
  }, [todayRecords, sortedAreas]);

  useEffect(() => {
    if (!activeArea) return;
    const firstOpen = timeSlots.find(
      (s) =>
        !todayLookup.byAreaSlot.has(`${activeArea.id}|${s.value}`) &&
        !getSlotCalendarRestriction(todayDate, s.value).isBlocked
    );
    const anyOpen = timeSlots.find((s) => !getSlotCalendarRestriction(todayDate, s.value).isBlocked);
    setFallbackSlot(
      firstOpen
        ? firstOpen.value
        : anyOpen
        ? anyOpen.value
        : timeSlots[timeSlots.length - 1]?.value || '17:30'
    );
  }, [activeArea, todayLookup, timeSlots, getSlotCalendarRestriction, todayDate]);

  const todayMissingList = useMemo(() => {
    const missing: Array<{ area: LibraryArea; slot: string; slotLabel: string }> = [];
    for (const area of sortedAreas) {
      for (const slot of expectedTodaySlots) {
        if (!todayLookup.byAreaSlot.has(`${area.id}|${slot}`)) {
          missing.push({ area, slot, slotLabel: formatSlotRangeLabel(slot, timeSlots) });
        }
      }
    }
    return missing;
  }, [sortedAreas, expectedTodaySlots, todayLookup, timeSlots]);

  const myTodayCount = useMemo(
    () => todayRecords.filter((r) => r.recorded_by === profile.id).length,
    [todayRecords, profile.id]
  );

  const currentEnteredAreaName = useMemo(() => {
    if (myActiveSession) return myActiveSession.area_name;
    if (activeStationDutyAreaId !== null) {
      return (
        assignableDutyAreas.find((a) => a.id === activeStationDutyAreaId)?.name ||
        'your current area'
      );
    }
    return null;
  }, [myActiveSession, activeStationDutyAreaId, assignableDutyAreas]);

  const isLockedByAnotherArea = useCallback(
    (targetAreaId: number) => {
      if (myActiveSession && myActiveSession.area_id !== targetAreaId) return true;
      if (activeStationDutyAreaId !== null && activeStationDutyAreaId !== targetAreaId) return true;
      return false;
    },
    [myActiveSession, activeStationDutyAreaId]
  );

  const handleEnterStationArea = useCallback(
    (area: LibraryArea) => {
      // Enforce strictly one active area/station at a time
      if (myActiveSession && myActiveSession.area_id !== area.id) {
        showToast(
          'error',
          `You can only enter one area at a time. Please exit ${myActiveSession.area_name} before entering ${area.name}.`
        );
        return;
      }
      if (activeStationDutyAreaId !== null && activeStationDutyAreaId !== area.id) {
        const currentStationName =
          assignableDutyAreas.find((a) => a.id === activeStationDutyAreaId)?.name ||
          'your current station';
        showToast(
          'error',
          `You can only enter one area at a time. Please leave ${currentStationName} before entering ${area.name}.`
        );
        return;
      }
      if (activeStationDutyAreaId === area.id) {
        showToast('success', `You are already monitoring ${area.name}.`);
        return;
      }

      // 1. Find any matching duty shift for today to mark as entered
      const matchingTodayShift =
        dutyStatus.currentShift?.areaId === area.id
          ? dutyStatus.currentShift
          : dutyStatus.todayShifts.find((s) => s.areaId === area.id && !enteredShiftIds.has(s.id)) ||
            dutyStatus.todayShifts.find((s) => s.areaId === area.id);

      if (matchingTodayShift) {
        markShiftEntered(matchingTodayShift.id);
      }

      // 2. Mark station as actively entered
      setActiveStationDutyAreaId(area.id);
      try {
        const key = `lirc_active_station_${profile.id}_${todayDate}`;
        localStorage.setItem(key, String(area.id));
      } catch {
        // ignore
      }

      // 3. Broadcast & track live presence across network and tabs
      trackStationDuty(supabase, {
        userId: profile.id,
        userName: profile.full_name,
        staffCode: profile.staff_code,
        areaId: area.id,
        areaName: area.name,
        startedAt: new Date().toISOString(),
      });

      showToast(
        'success',
        `Entered ${area.name} station. ${
          matchingTodayShift ? 'Area assignment marked as entered.' : 'Now active on station duty.'
        }`
      );
    },
    [
      activeStationDutyAreaId,
      assignableDutyAreas,
      dutyStatus.currentShift,
      dutyStatus.todayShifts,
      enteredShiftIds,
      markShiftEntered,
      myActiveSession,
      profile.id,
      profile.full_name,
      profile.staff_code,
      todayDate,
    ]
  );

  const handleLeaveStationArea = useCallback(
    (area: LibraryArea) => {
      setActiveStationDutyAreaId(null);
      try {
        const key = `lirc_active_station_${profile.id}_${todayDate}`;
        localStorage.removeItem(key);
      } catch {
        // ignore
      }

      // Untrack live station duty presence across network & tabs
      untrackStationDuty(
        supabase,
        profile.id,
        area.id,
        profile.full_name,
        profile.staff_code,
        area.name
      );

      // Also unmark any entered shifts for this station so it cleanly switches back to "Enter Area"
      const matchingShifts = dutyStatus.todayShifts.filter((s) => s.areaId === area.id);
      if (matchingShifts.length > 0) {
        unmarkShiftEntered(matchingShifts.map((s) => s.id));
      }
      showToast('success', `Exited ${area.name} station duty.`);
    },
    [dutyStatus.todayShifts, profile.id, profile.full_name, profile.staff_code, todayDate, unmarkShiftEntered]
  );

  const handleSelectArea = async (area: LibraryArea) => {
    // If this is a non-statistical station, handle station entry instead of starting headcount session
    if (isNonStatisticalArea(area.id) || !doesAreaRequireStatistics(area.id, area.name)) {
      handleEnterStationArea(area);
      return;
    }

    if (!myActiveSession && todayWholeDaySuspension.isBlocked) {
      showToast('error', todayWholeDaySuspension.reasonMessage);
      return;
    }

    // Resolve target area ID: map any legacy/mock IDs (>= 9000) to actual database IDs
    let targetAreaId = Number(area.id);
    if (isNaN(targetAreaId) || targetAreaId >= 9000 || targetAreaId <= 0) {
      const codeMap: Record<string, number> = {
        FIL: 1,
        READ: 2,
        PER: 3,
        LC: 4,
        DR: 5,
        REF: 6,
        GEN: 6,
        GRAD: 5,
        INTERNET: 4,
      };
      targetAreaId = codeMap[area.code?.toUpperCase()] || codeMap[area.slug?.toUpperCase()] || 2;
    }

    // Enforce strictly one active area/station at a time
    if (myActiveSession) {
      if (myActiveSession.area_id === targetAreaId || myActiveSession.area_id === area.id) {
        setViewMode('session');
        return;
      }
      showToast(
        'error',
        `You can only enter one area at a time. Please exit ${myActiveSession.area_name} before entering ${area.name}.`
      );
      return;
    }

    if (activeStationDutyAreaId !== null) {
      const activeStationName =
        assignableDutyAreas.find((a) => a.id === activeStationDutyAreaId)?.name ||
        'your current station';
      showToast(
        'error',
        `You can only enter one area at a time. Please leave ${activeStationName} before entering ${area.name}.`
      );
      return;
    }

    // If entering an assigned duty area for today, mark the schedule as entered
    if (dutyStatus.currentShift && dutyStatus.currentShift.areaId === area.id) {
      markShiftEntered(dutyStatus.currentShift.id);
    }
    const matchingTodayShift = dutyStatus.todayShifts.find((s) => s.areaId === area.id);
    if (matchingTodayShift) {
      markShiftEntered(matchingTodayShift.id);
    }

    // 1. Instant 0ms Optimistic Entry (eliminates network round-trip freeze on "Opening...")
    const transitionToken = ++sessionTransitionTokenRef.current;
    const optimisticSession = createLocalOfflineMonitoringSession(
      profile.id,
      profile.full_name || 'Staff',
      profile.staff_code || '',
      {
        ...area,
        id: targetAreaId,
      }
    );

    setActiveStationDutyAreaId(null);
    try {
      localStorage.removeItem(`lirc_active_station_${profile.id}_${todayDate}`);
    } catch {
      // ignore
    }

    myActiveSessionRef.current = optimisticSession;
    setMyActiveSession(optimisticSession);
    setActiveSessions((prev) => [
      optimisticSession,
      ...prev.filter((s) => s.user_id !== profile.id),
    ]);
    setStudentCount(Math.min(area.capacity, 15));
    setFacultyCount(0);
    setNotes('');
    setViewMode('session');
    void trackAreaMonitoring(supabase, optimisticSession);

    if (!isBrowserOnline()) {
      showToast(
        'success',
        `Offline Mode: Monitoring ${area.name}. Entered counts will save locally and auto-sync once connected.`
      );
      return;
    }

    showToast('success', `Now monitoring ${area.name}. Click "Exit Area" when finished.`);

    // 2. Asynchronously synchronize monitoring_sessions with Supabase without blocking navigation
    (async () => {
      let data: unknown = null;
      let error: any = null;
      try {
        const res = await supabase.rpc('start_monitoring_session', {
          p_area_id: targetAreaId,
        });
        data = res.data;
        error = res.error;
      } catch (caught) {
        error = caught;
      }

      // Auto-recovery: if error is "not found or inactive", query active areas and retry
      let resolvedAreaId = targetAreaId;
      let resolvedAreaName = area.name;
      if (error && error.message?.includes('not found')) {
        try {
          const { data: dbAreas } = await supabase
            .from('library_areas')
            .select('id, code, slug, name')
            .eq('is_active', true);
          if (Array.isArray(dbAreas) && dbAreas.length > 0) {
            const match =
              dbAreas.find(
                (a) =>
                  a.code === area.code ||
                  a.slug === area.slug ||
                  a.name?.toLowerCase() === area.name?.toLowerCase()
              ) || dbAreas[0];
            if (match) {
              resolvedAreaId = match.id;
              resolvedAreaName = match.name || area.name;
              const retryRes = await supabase.rpc('start_monitoring_session', {
                p_area_id: match.id,
              });
              if (!retryRes.error && retryRes.data) {
                data = retryRes.data;
                error = null;
              }
            }
          }
        } catch {
          // ignore retry failure
        }
      }

      // Direct table insert fallback if RPC failed for a non-network reason
      if ((error || !data) && !isNetworkError(error)) {
        try {
          await supabase
            .from('monitoring_sessions')
            .update({ status: 'completed', ended_at: new Date().toISOString() })
            .eq('user_id', profile.id)
            .eq('status', 'active');
          const insertRes = await supabase
            .from('monitoring_sessions')
            .insert({
              user_id: profile.id,
              user_name: profile.full_name || 'Staff',
              staff_code: profile.staff_code || '',
              area_id: resolvedAreaId,
              area_name: resolvedAreaName,
              status: 'active',
              started_at: optimisticSession.started_at,
              records_submitted: 0,
            })
            .select('*')
            .single();
          if (!insertRes.error && insertRes.data) {
            data = insertRes.data;
            error = null;
          }
        } catch {
          // keep original error if direct fallback also fails
        }
      }

      const persistedSession = data as MonitoringSession | null;

      // If the user already exited or switched while this request was in-flight, close the stale DB session cleanly
      if (sessionTransitionTokenRef.current !== transitionToken) {
        if (persistedSession && persistedSession.id > 0) {
          try {
            await supabase.rpc('exit_monitoring_session', { p_session_id: persistedSession.id });
          } catch {
            enqueueSessionExit({
              sessionId: persistedSession.id,
              userId: profile.id,
              areaId: persistedSession.area_id,
              areaName: persistedSession.area_name,
              exitedAt: new Date().toISOString(),
            });
          }
        }
        return;
      }

      if (error) {
        if (isNetworkError(error)) {
          // Seamless offline fallback — keep optimistic local session intact
          return;
        }
        // Revert optimistic entry only on a genuine server-side validation failure
        myActiveSessionRef.current = null;
        void untrackAreaMonitoring(supabase, profile.id, targetAreaId);
        setMyActiveSession(null);
        setActiveSessions((prev) => prev.filter((s) => s.id !== optimisticSession.id));
        setViewMode('areas');
        showToast('error', `Could not enter area: ${error.message}`);
        return;
      }

      if (persistedSession) {
        myActiveSessionRef.current = persistedSession;
        setMyActiveSession(persistedSession);
        setActiveSessions((prev) => [
          persistedSession,
          ...prev.filter((s) => s.user_id !== profile.id && s.id !== optimisticSession.id),
        ]);
        void trackAreaMonitoring(supabase, persistedSession);
      }

      onRefreshAreas?.();
      void loadDashboardDataRef.current(true);
    })();
  };

  const handleExitArea = async () => {
    sessionTransitionTokenRef.current += 1;

    if (!myActiveSession) {
      setViewMode('areas');
      return;
    }
    const areaName = myActiveSession.area_name;
    const exitedAreaId = myActiveSession.area_id;
    const sessionId = myActiveSession.id;

    // 1. Instant 0ms UI Exit
    myActiveSessionRef.current = null;
    setMyActiveSession(null);
    setActiveSessions((prev) => prev.filter((s) => s.user_id !== profile.id && s.id !== sessionId));
    setViewMode('areas');
    void untrackAreaMonitoring(
      supabase,
      profile.id,
      exitedAreaId,
      profile.full_name,
      profile.staff_code,
      areaName
    );
    const matchingShifts = dutyStatus.todayShifts.filter((s) => s.areaId === exitedAreaId);
    if (matchingShifts.length > 0) {
      unmarkShiftEntered(matchingShifts.map((s) => s.id));
    }

    const offlineOnly = sessionId < 0 || !isBrowserOnline();
    showToast(
      'success',
      offlineOnly
        ? `Exited ${areaName} offline. All locally stored counts remain safe and will sync automatically.`
        : `Exited ${areaName}. All submitted counts remain saved.`
    );

    if (sessionId < 0) {
      return;
    }

    if (!isBrowserOnline()) {
      enqueueSessionExit({
        sessionId,
        userId: profile.id,
        areaId: exitedAreaId,
        areaName,
        exitedAt: new Date().toISOString(),
      });
      return;
    }

    // 2. Asynchronously close monitoring session in Supabase without blocking UI
    (async () => {
      try {
        const { error } = await supabase.rpc('exit_monitoring_session', {
          p_session_id: sessionId,
        });
        if (error) {
          if (isNetworkError(error)) {
            enqueueSessionExit({
              sessionId,
              userId: profile.id,
              areaId: exitedAreaId,
              areaName,
              exitedAt: new Date().toISOString(),
            });
          } else {
            await supabase
              .from('monitoring_sessions')
              .update({ status: 'completed', ended_at: new Date().toISOString() })
              .eq('id', sessionId)
              .eq('user_id', profile.id);
          }
        }
      } catch (caught) {
        if (isNetworkError(caught)) {
          enqueueSessionExit({
            sessionId,
            userId: profile.id,
            areaId: exitedAreaId,
            areaName,
            exitedAt: new Date().toISOString(),
          });
        }
      } finally {
        if (isBrowserOnline()) {
          void loadDashboardDataRef.current(true);
        }
      }
    })();
  };

  // 30-Minute Schedule Interval Logic:
  // Student Assistants can only enter headcount once the 30-minute interval has completed,
  // and never during suspended/closed dates or time periods.
  const completedSlotsToday = useMemo(() => {
    if (todayWholeDaySuspension.isBlocked) {
      return [];
    }
    const rawCompleted = !intervalCountdown.isOperatingHours
      ? timeSlots.map((s) => s.value)
      : !intervalCountdown.hasAnyIntervalCompleted
      ? []
      : getCompletedSlotsUpTo(intervalCountdown.latestCompletedSlot, timeSlots);
    return rawCompleted.filter((slotVal) => !getSlotCalendarRestriction(todayDate, slotVal).isBlocked);
  }, [
    todayWholeDaySuspension.isBlocked,
    intervalCountdown.isOperatingHours,
    intervalCountdown.hasAnyIntervalCompleted,
    intervalCountdown.latestCompletedSlot,
    timeSlots,
    getSlotCalendarRestriction,
    todayDate,
  ]);

  const areaRecordedCompletedSlots = useMemo(() => {
    if (!activeArea) return [];
    return completedSlotsToday.filter((slot) =>
      todayLookup.byAreaSlot.has(`${activeArea.id}|${slot}`)
    );
  }, [activeArea, completedSlotsToday, todayLookup]);

  const areaPendingCompletedSlots = useMemo(() => {
    if (!activeArea) return [];
    return completedSlotsToday.filter(
      (slot) => !todayLookup.byAreaSlot.has(`${activeArea.id}|${slot}`)
    );
  }, [activeArea, completedSlotsToday, todayLookup]);

  // Target interval to display and record:
  const effectiveTargetSlot = useMemo(() => {
    if (!intervalCountdown.isOperatingHours) {
      return fallbackSlot;
    }
    // Before 8:30 AM: first operating interval (08:00) is underway, so display 08:00
    if (!intervalCountdown.hasAnyIntervalCompleted) {
      return intervalCountdown.underwaySlot || '08:00';
    }
    // If the assistant selected a specific completed slot to submit
    if (
      selectedCompletedSlot &&
      (completedSlotsToday.includes(selectedCompletedSlot) ||
        isSlotCompleted(selectedCompletedSlot, intervalCountdown.totalMinutes, timeSlots))
    ) {
      return selectedCompletedSlot;
    }
    // If there are pending completed slots, default to the latest completed pending slot
    if (areaPendingCompletedSlots.length > 0) {
      return areaPendingCompletedSlots[areaPendingCompletedSlots.length - 1];
    }
    // If all completed slots are recorded, show the latest completed slot
    return intervalCountdown.latestCompletedSlot || intervalCountdown.underwaySlot || operatingWindow.startTime;
  }, [
    intervalCountdown.isOperatingHours,
    intervalCountdown.hasAnyIntervalCompleted,
    intervalCountdown.underwaySlot,
    intervalCountdown.latestCompletedSlot,
    intervalCountdown.totalMinutes,
    fallbackSlot,
    selectedCompletedSlot,
    completedSlotsToday,
    areaPendingCompletedSlots,
    timeSlots,
    operatingWindow.startTime,
  ]);

  const existingRecordForTargetSlot = activeArea
    ? todayLookup.byAreaSlot.get(`${activeArea.id}|${effectiveTargetSlot}`) || null
    : null;

  // Whether headcount entry is locked because the interval is underway or suspended/closed in Calendar
  const isSubmissionLocked = useMemo(() => {
    if (todayWholeDaySuspension.isBlocked) return true;
    const targetedSlot = intervalCountdown.isOperatingHours ? effectiveTargetSlot : fallbackSlot;
    if (getSlotCalendarRestriction(todayDate, targetedSlot).isBlocked) return true;
    if (!intervalCountdown.isOperatingHours) return false;
    // Before first interval completes: interval is still running
    if (!intervalCountdown.hasAnyIntervalCompleted) return true;
    // If the currently targeted slot has not concluded yet
    if (!isSlotCompleted(effectiveTargetSlot, intervalCountdown.totalMinutes, timeSlots)) return true;
    // If all completed intervals for this area are already recorded and none selected, lock until next interval completes
    if (!selectedCompletedSlot && areaPendingCompletedSlots.length === 0) return true;
    return false;
  }, [
    todayWholeDaySuspension.isBlocked,
    getSlotCalendarRestriction,
    todayDate,
    fallbackSlot,
    intervalCountdown.isOperatingHours,
    intervalCountdown.hasAnyIntervalCompleted,
    intervalCountdown.totalMinutes,
    effectiveTargetSlot,
    selectedCompletedSlot,
    areaPendingCompletedSlots.length,
    timeSlots,
  ]);

  const handleSubmitOccupancy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeArea || !myActiveSession) return;
    const targetSlotToSubmit = intervalCountdown.isOperatingHours
      ? effectiveTargetSlot
      : fallbackSlot;
    const slotRestriction = getSlotCalendarRestriction(todayDate, targetSlotToSubmit);
    if (todayWholeDaySuspension.isBlocked || slotRestriction.isBlocked) {
      showToast(
        'error',
        slotRestriction.isBlocked
          ? slotRestriction.reasonMessage
          : todayWholeDaySuspension.reasonMessage
      );
      return;
    }
    if (isSubmissionLocked) {
      showToast('error', 'Headcount entry is locked until the 30-minute interval has concluded.');
      return;
    }
    if (Number.isNaN(studentCount) || studentCount < 0 || studentCount > 2000) {
      showToast('error', 'Please enter a valid student headcount between 0 and 2,000.');
      return;
    }
    if (Number.isNaN(facultyCount) || facultyCount < 0 || facultyCount > 2000) {
      showToast('error', 'Please enter a valid faculty headcount between 0 and 2,000.');
      return;
    }

    const cleanCount = Math.max(0, Math.round(studentCount));
    const cleanFacultyCount = Math.max(0, Math.round(facultyCount));
    const cleanNotes = encodeRecordNotesWithFaculty(notes.trim(), cleanFacultyCount);

    const nowIso = new Date().toISOString();
    const validSessionId = myActiveSession?.id && myActiveSession.id > 0 ? myActiveSession.id : null;

    // 1. Instant Optimistic Record + Persistent Offline Queue (0ms UI + Zero Loss Guarantee)
    const tempId = -Date.now();
    const optimisticRecord: OccupancyRecord = {
      id: tempId,
      record_date: todayDate,
      time_slot: targetSlotToSubmit,
      area_id: activeArea.id,
      occupancy_count: cleanCount,
      faculty_count: cleanFacultyCount,
      recorded_by: profile.id,
      recorded_by_name: profile.full_name || 'Staff',
      session_id: validSessionId,
      notes: cleanNotes,
      recorded_at: nowIso,
      is_off_hours_entry: !intervalCountdown.isOperatingHours,
      is_corrected: false,
      correction_count: 0,
      last_corrected_by: null,
      last_corrected_by_name: null,
      last_corrected_at: null,
      correction_reason: null,
      created_at: nowIso,
      updated_at: nowIso,
    };

    const queuedItem = enqueueOccupancyCreate({
      userId: profile.id,
      tempId,
      record: {
        record_date: todayDate,
        time_slot: targetSlotToSubmit,
        area_id: activeArea.id,
        area_name: activeArea.name,
        occupancy_count: cleanCount,
        faculty_count: cleanFacultyCount,
        recorded_by: profile.id,
        recorded_by_name: profile.full_name || 'Staff',
        session_id: validSessionId,
        notes: cleanNotes,
        recorded_at: nowIso,
        is_off_hours_entry: !intervalCountdown.isOperatingHours,
        created_at: nowIso,
        updated_at: nowIso,
      },
    });

    // 2. Instantly update UI state so cards and counts reflect immediately (0ms)
    setTodayRecords((prev) => {
      const idx = prev.findIndex(
        (r) => r.area_id === activeArea.id && r.time_slot === targetSlotToSubmit && r.record_date === todayDate
      );
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = optimisticRecord;
        return copy;
      }
      return [...prev, optimisticRecord];
    });
    setHistoryRecords((prev) => [optimisticRecord, ...prev.filter((r) => r.id !== tempId)]);

    // 3. Clear inputs & display status immediately
    setFacultyCount(0);
    setNotes('');
    setSelectedCompletedSlot(null);
    setSubmitting(false);

    if (!isBrowserOnline()) {
      showToast(
        'success',
        cleanFacultyCount > 0
          ? `Saved locally offline (${cleanCount} students & ${cleanFacultyCount} faculty for ${activeArea.name}). Will auto-sync when connected.`
          : `Saved locally offline (${cleanCount} students for ${activeArea.name}). Will auto-sync when connected.`
      );
      return;
    }

    showToast(
      'success',
      cleanFacultyCount > 0
        ? `Saved ${cleanCount} students & ${cleanFacultyCount} faculty for ${activeArea.name} (${formatSlotRangeLabel(targetSlotToSubmit)}).`
        : `Saved ${cleanCount} students for ${activeArea.name} (${formatSlotRangeLabel(targetSlotToSubmit)}).`
    );

    // 4. Asynchronously send network request to Supabase without blocking UI (retains queue on network drop)
    (async () => {
      try {
        const { data, error } = await supabase.rpc('submit_occupancy_record', {
          p_area_id: activeArea.id,
          p_occupancy_count: cleanCount,
          p_notes: cleanNotes,
          p_session_id: validSessionId,
          p_fallback_slot: targetSlotToSubmit,
        });

        let savedRecord: OccupancyRecord | null = data as OccupancyRecord;

        if (error) {
          if (isNetworkError(error)) {
            showToast('error', 'Connection lost during sync — record stays safely saved offline and will sync automatically.');
            return;
          }

          let backfillErrMsg = '';
          if (profile.role === 'librarian') {
            const { data: backfillData, error: backfillErr } = await supabase.rpc(
              'admin_backfill_missing_record',
              {
                p_record_date: todayDate,
                p_time_slot: targetSlotToSubmit,
                p_area_id: activeArea.id,
                p_occupancy_count: cleanCount,
                p_reason: 'Recorded missing interval',
                p_notes: cleanNotes,
              }
            );
            if (!backfillErr && backfillData) {
              savedRecord = backfillData as OccupancyRecord;
            } else {
              backfillErrMsg = backfillErr?.message || '';
            }
          }

          if (!savedRecord) {
            const { data: directData, error: directErr } = await supabase
              .from('occupancy_records')
              .insert({
                record_date: todayDate,
                time_slot: targetSlotToSubmit,
                area_id: activeArea.id,
                occupancy_count: cleanCount,
                recorded_by: profile.id,
                recorded_by_name: profile.full_name,
                session_id: validSessionId,
                notes: cleanNotes,
                recorded_at: nowIso,
                is_off_hours_entry: !intervalCountdown.isOperatingHours,
                created_at: nowIso,
                updated_at: nowIso,
              })
              .select()
              .single();

            if (directErr) {
              if (isNetworkError(directErr)) {
                showToast('error', 'Connection lost during sync — record stays safely saved offline and will sync automatically.');
                return;
              }
              if (directErr.code === '23505' || /duplicate/i.test(error.message || '')) {
                // Delegate duplicate conflict detection cleanly to sync engine so zero data is overwritten
                await runAutoSync(false);
                return;
              }
              console.error('Failed to submit occupancy record:', error, directErr);
              removeQueuedOccupancyByClientId(queuedItem.clientId);
              setTodayRecords((prev) => prev.filter((r) => r.id !== tempId));
              setHistoryRecords((prev) => prev.filter((r) => r.id !== tempId));
              const fallbackMsg =
                error.message && !/librarian|backfill/i.test(error.message)
                  ? error.message
                  : directErr.message || backfillErrMsg || 'Unable to save interval count.';
              showToast('error', fallbackMsg);
              return;
            }
            savedRecord = directData as OccupancyRecord;
          }
        }

        if (savedRecord) {
          removeQueuedOccupancyByClientId(queuedItem.clientId);
          setTodayRecords((prev) => prev.map((r) => (r.id === tempId ? savedRecord! : r)));
          setHistoryRecords((prev) => prev.map((r) => (r.id === tempId ? savedRecord! : r)));
        }
      } catch (err: any) {
        if (isNetworkError(err)) {
          showToast('error', 'Connection dropped — record stays queued locally and will auto-sync on reconnect.');
        } else {
          console.error('Error during submit occupancy:', err);
        }
      } finally {
        if (isBrowserOnline()) {
          loadDashboardData(true);
          syncServerClock();
        }
      }
    })();
  };

  const handleSaveInlineCount = async (recordId: number, countToSave: number) => {
    const existingTarget =
      todayRecords.find((r) => r.id === recordId) ||
      historyRecords.find((r) => r.id === recordId);
    if (existingTarget) {
      const restriction = getSlotCalendarRestriction(
        existingTarget.record_date,
        existingTarget.time_slot
      );
      if (restriction.isBlocked) {
        setInlineEditId(null);
        showToast('error', restriction.reasonMessage);
        return;
      }
    }
    if (Number.isNaN(countToSave) || countToSave < 0) {
      showToast('error', 'Please enter a valid count (0 or greater).');
      return;
    }
    setSavingInline(true);
    const cleanCount = Math.max(0, Math.round(countToSave));
    const cleanReason = 'Direct count update by Student Assistant';
    const nowIso = new Date().toISOString();

    // Immediate optimistic update in state and persistent offline storage
    setTodayRecords((prev) =>
      prev.map((r) =>
        r.id === recordId
          ? {
              ...r,
              occupancy_count: cleanCount,
              is_corrected: true,
              last_corrected_at: nowIso,
            }
          : r
      )
    );
    setHistoryRecords((prev) =>
      prev.map((r) =>
        r.id === recordId
          ? {
              ...r,
              occupancy_count: cleanCount,
              is_corrected: true,
              last_corrected_at: nowIso,
            }
          : r
      )
    );
    if (recordId > 0) {
      saveLocalRecordOverride(recordId, cleanCount);
    }

    const queuedEdit = enqueueOccupancyUpdate({
      userId: profile.id,
      targetRecordId: recordId,
      record: {
        record_date: existingTarget?.record_date || todayDate,
        time_slot: existingTarget?.time_slot || '08:00',
        area_id: existingTarget?.area_id || 1,
        area_name: areaById.get(existingTarget?.area_id || 0)?.name || 'Library Area',
        occupancy_count: cleanCount,
        faculty_count: existingTarget ? getRecordFacultyCount(existingTarget) : 0,
        recorded_by: existingTarget?.recorded_by || profile.id,
        recorded_by_name: existingTarget?.recorded_by_name || profile.full_name,
        session_id: existingTarget?.session_id ?? null,
        notes: existingTarget?.notes || '',
        recorded_at: existingTarget?.recorded_at || nowIso,
        is_off_hours_entry: Boolean(existingTarget?.is_off_hours_entry),
        created_at: existingTarget?.created_at || nowIso,
        updated_at: nowIso,
        correction_reason: cleanReason,
      },
    });

    if (!isBrowserOnline()) {
      setSavingInline(false);
      setInlineEditId(null);
      showToast('success', `Updated locally to ${cleanCount}. Waiting to sync once connected.`);
      return;
    }

    if (recordId < 0) {
      await runAutoSync(false);
      setSavingInline(false);
      setInlineEditId(null);
      showToast('success', `Student count updated to ${cleanCount}.`);
      return;
    }

    try {
      const { error } = await supabase.rpc('correct_occupancy_record', {
        p_record_id: recordId,
        p_new_count: cleanCount,
        p_reason: cleanReason,
      });

      if (error) {
        if (!isNetworkError(error)) {
          const { data: updatedRows, error: directErr } = await supabase
            .from('occupancy_records')
            .update({
              occupancy_count: cleanCount,
              is_corrected: true,
              last_corrected_by: profile.id,
              last_corrected_by_name: profile.full_name,
              last_corrected_at: nowIso,
              correction_reason: cleanReason,
              updated_at: nowIso,
            })
            .eq('id', recordId)
            .select();

          if (!directErr && updatedRows && updatedRows.length > 0) {
            removeLocalRecordOverride(recordId);
            removeQueuedOccupancyByClientId(queuedEdit.clientId);
          }
        }
      } else {
        removeLocalRecordOverride(recordId);
        removeQueuedOccupancyByClientId(queuedEdit.clientId);
      }
    } catch {
      // Network issue: stays safely queued for automatic sync
    }

    setSavingInline(false);
    setInlineEditId(null);
    showToast(
      'success',
      isBrowserOnline()
        ? `Student count updated to ${cleanCount}.`
        : `Updated locally to ${cleanCount}. Waiting to sync once connected.`
    );
  };

  const openEditRecordModal = (rec: OccupancyRecord) => {
    const restriction = getSlotCalendarRestriction(rec.record_date, rec.time_slot);
    if (restriction.isBlocked) {
      showToast('error', restriction.reasonMessage);
      return;
    }
    setEditingRecord(rec);
    setEditCount(rec.occupancy_count);
    setEditFacultyCount(getRecordFacultyCount(rec));
    setEditReason(rec.correction_reason || 'Updated occupancy count');
    setEditNotes(getCleanRecordNotes(rec.notes));
  };

  const handleSaveEditedRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRecord) return;
    const restriction = getSlotCalendarRestriction(editingRecord.record_date, editingRecord.time_slot);
    if (restriction.isBlocked) {
      setEditingRecord(null);
      showToast('error', restriction.reasonMessage);
      return;
    }
    if (Number.isNaN(editCount) || editCount < 0) {
      showToast('error', 'Please enter a valid student count (0 or greater).');
      return;
    }
    if (Number.isNaN(editFacultyCount) || editFacultyCount < 0 || editFacultyCount > 2000) {
      showToast('error', 'Please enter a valid faculty count (0 to 2,000).');
      return;
    }

    setSavingEdit(true);
    const cleanCount = Math.max(0, Math.round(editCount));
    const cleanFacultyCount = Math.max(0, Math.round(editFacultyCount));
    const cleanNotes = encodeRecordNotesWithFaculty(editNotes.trim(), cleanFacultyCount);
    const cleanReason = editReason.trim() || 'Direct count update by Student Assistant';
    const nowIso = new Date().toISOString();

    // Immediate optimistic update in state and local storage
    setTodayRecords((prev) =>
      prev.map((r) =>
        r.id === editingRecord.id
          ? {
              ...r,
              occupancy_count: cleanCount,
              faculty_count: cleanFacultyCount,
              notes: cleanNotes,
              is_corrected: true,
              last_corrected_at: nowIso,
            }
          : r
      )
    );
    setHistoryRecords((prev) =>
      prev.map((r) =>
        r.id === editingRecord.id
          ? {
              ...r,
              occupancy_count: cleanCount,
              faculty_count: cleanFacultyCount,
              notes: cleanNotes,
              is_corrected: true,
              last_corrected_at: nowIso,
            }
          : r
      )
    );
    if (editingRecord.id > 0) {
      saveLocalRecordOverride(editingRecord.id, cleanCount, cleanNotes);
    }

    const queuedEdit = enqueueOccupancyUpdate({
      userId: profile.id,
      targetRecordId: editingRecord.id,
      record: {
        record_date: editingRecord.record_date,
        time_slot: editingRecord.time_slot,
        area_id: editingRecord.area_id,
        area_name: areaById.get(editingRecord.area_id)?.name || 'Library Area',
        occupancy_count: cleanCount,
        faculty_count: cleanFacultyCount,
        recorded_by: editingRecord.recorded_by || profile.id,
        recorded_by_name: editingRecord.recorded_by_name || profile.full_name,
        session_id: editingRecord.session_id ?? null,
        notes: cleanNotes,
        recorded_at: editingRecord.recorded_at,
        is_off_hours_entry: Boolean(editingRecord.is_off_hours_entry),
        created_at: editingRecord.created_at,
        updated_at: nowIso,
        correction_reason: cleanReason,
      },
    });

    let syncedImmediately = false;
    if (isBrowserOnline()) {
      if (editingRecord.id < 0) {
        await runAutoSync(false);
        syncedImmediately = true;
      } else {
        try {
          const { error } = await supabase.rpc('correct_occupancy_record', {
            p_record_id: editingRecord.id,
            p_new_count: cleanCount,
            p_reason: cleanReason,
            p_notes: cleanNotes,
          });

          if (error) {
            if (!isNetworkError(error)) {
              const { data: updatedRows, error: directErr } = await supabase
                .from('occupancy_records')
                .update({
                  occupancy_count: cleanCount,
                  notes: cleanNotes,
                  is_corrected: true,
                  correction_count: (editingRecord.correction_count || 0) + 1,
                  last_corrected_by: profile.id,
                  last_corrected_by_name: profile.full_name,
                  last_corrected_at: nowIso,
                  correction_reason: cleanReason,
                  updated_at: nowIso,
                })
                .eq('id', editingRecord.id)
                .select();

              if (!directErr && updatedRows && updatedRows.length > 0) {
                removeLocalRecordOverride(editingRecord.id);
                removeQueuedOccupancyByClientId(queuedEdit.clientId);
                syncedImmediately = true;
              }
            }
          } else {
            removeLocalRecordOverride(editingRecord.id);
            removeQueuedOccupancyByClientId(queuedEdit.clientId);
            syncedImmediately = true;
          }
        } catch {
          // Network dropped -> remains safely queued
        }
      }
    }

    setSavingEdit(false);
    const targetAreaName = areaById.get(editingRecord.area_id)?.name || 'Area';
    showToast(
      'success',
      syncedImmediately
        ? cleanFacultyCount > 0
          ? `Updated ${targetAreaName} (${formatSlotRangeLabel(editingRecord.time_slot)}) to ${cleanCount} students & ${cleanFacultyCount} faculty.`
          : `Updated ${targetAreaName} (${formatSlotRangeLabel(editingRecord.time_slot)}) to ${cleanCount} students.`
        : `Updated locally offline for ${targetAreaName} (${formatSlotRangeLabel(editingRecord.time_slot)}). Will sync automatically once connected.`
    );
    setEditingRecord(null);
    if (isBrowserOnline()) {
      await loadDashboardData(true);
      if (viewMode === 'history') {
        await loadHistoryRecords();
      }
    }
  };

  const handleSaveMissingSlot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fillingSlot) return;
    const restriction = getSlotCalendarRestriction(fillingSlot.date, fillingSlot.slot);
    if (restriction.isBlocked) {
      setFillingSlot(null);
      showToast('error', restriction.reasonMessage);
      return;
    }
    if (Number.isNaN(fillCount) || fillCount < 0 || fillCount > 2000) {
      showToast('error', 'Please enter a valid student headcount between 0 and 2,000.');
      return;
    }
    if (Number.isNaN(fillFacultyCount) || fillFacultyCount < 0 || fillFacultyCount > 2000) {
      showToast('error', 'Please enter a valid faculty headcount between 0 and 2,000.');
      return;
    }

    const cleanCount = Math.max(0, Math.round(fillCount));
    const cleanFacultyCount = Math.max(0, Math.round(fillFacultyCount));
    const cleanReason = fillReason.trim() || 'Recorded missed interval';
    const rawUserNotes = fillNotes.trim();
    const encodedNotes = encodeRecordNotesWithFaculty(rawUserNotes, cleanFacultyCount);
    const encodedFallbackNotes = encodeRecordNotesWithFaculty(rawUserNotes || cleanReason, cleanFacultyCount);
    const targetArea = fillingSlot.area;
    const targetSlot = fillingSlot.slot;
    const targetDate = fillingSlot.date;

    const nowIso = new Date().toISOString();
    const validSessionId = myActiveSession?.id && myActiveSession.id > 0 ? myActiveSession.id : null;

    // 1. Instant Optimistic Record + Persistent Offline Queue (0ms UI Update)
    const tempId = -Date.now();
    const optimisticRecord: OccupancyRecord = {
      id: tempId,
      record_date: targetDate,
      time_slot: targetSlot,
      area_id: targetArea.id,
      occupancy_count: cleanCount,
      faculty_count: cleanFacultyCount,
      recorded_by: profile.id,
      recorded_by_name: profile.full_name || 'Staff',
      session_id: validSessionId,
      notes: encodedFallbackNotes,
      recorded_at: nowIso,
      is_off_hours_entry: !intervalCountdown.isOperatingHours,
      is_corrected: false,
      correction_count: 0,
      last_corrected_by: null,
      last_corrected_by_name: null,
      last_corrected_at: null,
      correction_reason: null,
      created_at: nowIso,
      updated_at: nowIso,
    };

    const queuedItem = enqueueOccupancyCreate({
      userId: profile.id,
      tempId,
      record: {
        record_date: targetDate,
        time_slot: targetSlot,
        area_id: targetArea.id,
        area_name: targetArea.name,
        occupancy_count: cleanCount,
        faculty_count: cleanFacultyCount,
        recorded_by: profile.id,
        recorded_by_name: profile.full_name || 'Staff',
        session_id: validSessionId,
        notes: encodedFallbackNotes,
        recorded_at: nowIso,
        is_off_hours_entry: !intervalCountdown.isOperatingHours,
        created_at: nowIso,
        updated_at: nowIso,
      },
    });

    // 2. Instantly update UI state so card reflects entry immediately (0ms)
    setTodayRecords((prev) => {
      const idx = prev.findIndex(
        (r) => r.area_id === targetArea.id && r.time_slot === targetSlot && r.record_date === targetDate
      );
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = optimisticRecord;
        return copy;
      }
      return [...prev, optimisticRecord];
    });

    setHistoryRecords((prev) => [optimisticRecord, ...prev.filter((r) => r.id !== tempId)]);

    // 3. Immediately close modal & show success toast
    setFillingSlot(null);
    setSelectedCompletedSlot(null);
    setSavingFill(false);

    if (!isBrowserOnline()) {
      showToast(
        'success',
        cleanFacultyCount > 0
          ? `Saved locally offline (${cleanCount} students & ${cleanFacultyCount} faculty for ${targetArea.name}). Will auto-sync when connected.`
          : `Saved locally offline (${cleanCount} students for ${targetArea.name}). Will auto-sync when connected.`
      );
      return;
    }

    showToast(
      'success',
      cleanFacultyCount > 0
        ? `Recorded ${cleanCount} students & ${cleanFacultyCount} faculty for ${targetArea.name} (${formatSlotRangeLabel(targetSlot)}).`
        : `Recorded ${cleanCount} students for ${targetArea.name} (${formatSlotRangeLabel(targetSlot)}).`
    );

    // 4. Asynchronously send network request to Supabase without blocking UI
    (async () => {
      try {
        let savedRecord: OccupancyRecord | null = null;
        let primaryErrMsg = '';

        // Student Assistants & Librarians use submit_occupancy_record with p_fallback_slot for today's completed intervals
        if (targetDate === todayDate) {
          const { data: submitData, error: submitErr } = await supabase.rpc(
            'submit_occupancy_record',
            {
              p_area_id: targetArea.id,
              p_occupancy_count: cleanCount,
              p_notes: encodedFallbackNotes,
              p_session_id: validSessionId,
              p_fallback_slot: targetSlot,
            }
          );
          if (!submitErr && submitData) {
            savedRecord = submitData as OccupancyRecord;
          } else if (submitErr) {
            if (isNetworkError(submitErr)) {
              showToast('error', 'Connection lost — saved locally offline and will sync automatically on reconnect.');
              return;
            }
            primaryErrMsg = submitErr.message || '';
          }
        }

        // Direct insert into occupancy_records (preserves original date, timestamp, and Student Assistant info)
        if (!savedRecord) {
          const { data: directData, error: directErr } = await supabase
            .from('occupancy_records')
            .insert({
              record_date: targetDate,
              time_slot: targetSlot,
              area_id: targetArea.id,
              occupancy_count: cleanCount,
              recorded_by: profile.id,
              recorded_by_name: profile.full_name,
              session_id: validSessionId,
              notes: encodedFallbackNotes,
              recorded_at: nowIso,
              is_off_hours_entry: !intervalCountdown.isOperatingHours,
              created_at: nowIso,
              updated_at: nowIso,
            })
            .select()
            .single();

          if (!directErr && directData) {
            savedRecord = directData as OccupancyRecord;
          } else {
            if (directErr && isNetworkError(directErr)) {
              showToast('error', 'Connection lost — saved locally offline and will sync automatically on reconnect.');
              return;
            }
            // Optional Librarian-only backfill fallback (never invoke or surface Librarian-only error for SAs)
            if (profile.role === 'librarian') {
              const { data: backfillData, error: backfillErr } = await supabase.rpc(
                'admin_backfill_missing_record',
                {
                  p_record_date: targetDate,
                  p_time_slot: targetSlot,
                  p_area_id: targetArea.id,
                  p_occupancy_count: cleanCount,
                  p_reason: cleanReason,
                  p_notes: encodedNotes,
                }
              );
              if (!backfillErr && backfillData) {
                savedRecord = backfillData as OccupancyRecord;
              }
            }

            // If record already exists on server (duplicate slot), evaluate safely without overwriting
            if (!savedRecord) {
              if (directErr?.code === '23505') {
                await runAutoSync(false);
                return;
              }
              const { data: existingRow } = await supabase
                .from('occupancy_records')
                .select('*')
                .eq('record_date', targetDate)
                .eq('time_slot', targetSlot)
                .eq('area_id', targetArea.id)
                .maybeSingle();

              if (existingRow) {
                const srv = existingRow as OccupancyRecord;
                if (
                  srv.recorded_by === profile.id &&
                  Number(srv.occupancy_count) === cleanCount &&
                  (srv.notes || '').trim() === encodedFallbackNotes.trim()
                ) {
                  savedRecord = srv;
                } else {
                  await runAutoSync(false);
                  return;
                }
              } else if (directErr) {
                console.error('Failed to record interval:', directErr, primaryErrMsg);
                removeQueuedOccupancyByClientId(queuedItem.clientId);
                setTodayRecords((prev) => prev.filter((r) => r.id !== tempId));
                setHistoryRecords((prev) => prev.filter((r) => r.id !== tempId));
                const rawErr = directErr.message || primaryErrMsg || 'Unable to save interval count.';
                const safeErr = /only\s+(the\s+)?librarian.*backfill/i.test(rawErr)
                  ? 'Unable to save interval count right now. Please try again.'
                  : rawErr;
                showToast('error', `Failed to save: ${safeErr}`);
                return;
              }
            }
          }
        }

        if (savedRecord) {
          removeQueuedOccupancyByClientId(queuedItem.clientId);
          setTodayRecords((prev) => prev.map((r) => (r.id === tempId ? savedRecord! : r)));
          setHistoryRecords((prev) => prev.map((r) => (r.id === tempId ? savedRecord! : r)));
        }
      } catch (err: any) {
        if (isNetworkError(err)) {
          showToast('error', 'Connection dropped — saved locally offline and will auto-sync on reconnect.');
        } else {
          console.error('Error during interval logging:', err);
        }
      } finally {
        if (isBrowserOnline()) {
          loadDashboardData(true);
          if (viewMode === 'history') {
            loadHistoryRecords();
          }
        }
      }
    })();
  };

  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return historyRecords.filter((r) => {
      if (historyOnlyMine && r.recorded_by !== profile.id) return false;
      if (!q) return true;
      const areaName = sortedAreas.find((a) => a.id === r.area_id)?.name || '';
    return (
        r.record_date.includes(q) ||
        areaName.toLowerCase().includes(q) ||
        formatSlotLabel(r.time_slot).toLowerCase().includes(q) ||
        (r.notes || '').toLowerCase().includes(q)
      );
    });
  }, [historyRecords, historyOnlyMine, historySearch, profile.id, sortedAreas]);

  const totalHistoryPages = Math.max(1, Math.ceil(filteredHistory.length / PAGE_SIZE));
  const pagedHistory = useMemo(
    () =>
      filteredHistory.slice((historyPage - 1) * PAGE_SIZE, historyPage * PAGE_SIZE),
    [filteredHistory, historyPage]
  );

  const areaById = useMemo(() => {
    const map = new Map<number, LibraryArea>();
    assignableDutyAreas.forEach((a) => map.set(a.id, a));
    return map;
  }, [assignableDutyAreas]);

  // Sidebar items
  const navItems = useMemo<NavItem[]>(() => {
    const list: NavItem[] = [
      {
        id: 'areas',
        label: 'Library Areas',
        group: 'Monitoring & Duty',
        icon: Building2,
        badge: assignableDutyAreas.length,
        badgeTone: 'sage',
      },
      {
        id: 'schedule',
        label: 'My Duty Schedule',
        group: 'Monitoring & Duty',
        icon: CalendarClock,
        badge: myDutySchedules.length > 0 ? myDutySchedules.length : undefined,
        badgeTone: 'burgundy',
      },
      {
        id: 'calendar_activities',
        label: 'Calendar of Activities',
        group: 'Monitoring & Duty',
        icon: Calendar,
        badge: calendarActivities.length > 0 ? calendarActivities.length : undefined,
        badgeTone: 'mustard',
      },
    ];
    if (myActiveSession && activeArea) {
      list.push({
        id: 'session',
        label: `Active: ${activeArea.name}`,
        group: 'Monitoring & Duty',
        icon: Radio,
        badge: 'Live',
        badgeTone: 'sage',
      });
    }
    list.push({
      id: 'history',
      label: 'My Records',
      group: 'Records & Archive',
      icon: History,
      badge: todayMissingList.length > 0 ? `${todayMissingList.length} missing` : undefined,
      badgeTone: 'mustard',
    });
    list.push({
      id: 'violators',
      label: 'Violators Logbook',
      group: 'Records & Archive',
      icon: ShieldAlert,
      badge: activeViolatorsCount > 0 ? `${activeViolatorsCount} active` : undefined,
      badgeTone: 'burgundy',
    });
    return list;
  }, [myActiveSession, activeArea, todayMissingList.length, myDutySchedules.length, calendarActivities.length, activeViolatorsCount]);

  const notifications = useMemo<NotificationItem[]>(() => {
    const list: NotificationItem[] = [];
    if (dutyStatus.currentShiftOccurrence) {
      const currOcc = dutyStatus.currentShiftOccurrence;
      const sched = currOcc.assignment;
      list.push({
        id: `current-duty-${sched.id}`,
        title: `Active Duty: ${sched.areaName}`,
        description: `${currOcc.dayName} • ${formatTimeSlotLabel(sched.startTime)} – ${formatTimeSlotLabel(sched.endTime)}`,
        tone: 'mustard',
        onClick: () => {
          setDutyScheduleTab(sched.dayGroup);
          setShowDutyScheduleModal(true);
        },
      });
    }
    if (dutyStatus.upcomingShiftOccurrence) {
      const nextOcc = dutyStatus.upcomingShiftOccurrence;
      const sched = nextOcc.assignment;
      const dayLabel = nextOcc.isToday
        ? 'Today'
        : nextOcc.isTomorrow
        ? 'Tomorrow'
        : nextOcc.dayName;
      list.push({
        id: `next-duty-${sched.id}-${nextOcc.date}`,
        title: `Next Duty: ${sched.areaName}`,
        description: `${dayLabel} • ${formatTimeSlotLabel(sched.startTime)} – ${formatTimeSlotLabel(sched.endTime)}`,
        tone: dutyStatus.currentShiftOccurrence ? 'sage' : 'mustard',
        onClick: () => {
          setDutyScheduleTab(sched.dayGroup);
          setShowDutyScheduleModal(true);
        },
      });
    }
    if (myActiveSession && activeArea) {
      list.push({
        id: 'active-session',
        title: `Monitoring: ${activeArea.name}`,
        description: `${myActiveSession.records_submitted} count(s) submitted`,
        tone: 'sage',
        onClick: () => setViewMode('session'),
      });
    }
    if (todayMissingList.length > 0) {
      list.push({
        id: 'missing-today',
        title: `${todayMissingList.length} Missing Interval${todayMissingList.length === 1 ? '' : 's'} Today`,
        description: 'View unrecorded 30-minute intervals.',
        tone: 'mustard',
        onClick: () => setViewMode('history'),
      });
    }
    return list;
  }, [dutyStatus, myActiveSession, activeArea, todayMissingList.length]);

  const pageTitle =
    viewMode === 'session' && activeArea
      ? `${activeArea.name} — Active Monitoring`
      : viewMode === 'history'
      ? 'Submitted Occupancy Records'
      : viewMode === 'schedule'
      ? 'My Assigned Duty Schedule'
      : viewMode === 'violators'
      ? 'Violators Logbook'
      : 'Library Areas & Duty Stations';

  const breadcrumbs = [
    'LIRC MANAGEMENT SYSTEM',
    'Student Assistant',
    viewMode === 'session' && activeArea
      ? activeArea.name
      : viewMode === 'history'
      ? 'My Records'
      : viewMode === 'schedule'
      ? 'Duty Schedule'
      : viewMode === 'violators'
      ? 'Violators Logbook'
      : 'Library Areas',
  ];

  const renderAssignedScheduleContent = () => {
    const activeTabShifts = myDutySchedules
      .filter((s) => isScheduleMatchingDay(s.dayGroup, dutyScheduleTab))
      .sort((a, b) => a.startTime.localeCompare(b.startTime));

    const totalTabMinutes = activeTabShifts.reduce((acc, s) => {
      const diff = parseTime24ToMinutes(s.endTime) - parseTime24ToMinutes(s.startTime);
      return acc + Math.max(0, diff);
    }, 0);
    const totalHoursRounded = Math.round((totalTabMinutes / 60) * 10) / 10;
    const isViewingTodayTab = isScheduleMatchingDay(dutyStatus.todayGroup, dutyScheduleTab);

    return (
      <div className="space-y-4">
        {/* Day Tabs (Mon–Sat) */}
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
          {DAY_GROUPS.map((group) => {
            const isSelected = dutyScheduleTab === group;
            const groupShifts = myDutySchedules.filter((s) => isScheduleMatchingDay(s.dayGroup, group));
            const isTodayGroup = isScheduleMatchingDay(dutyStatus.todayGroup, group);
            const dayStyle = DAY_GROUP_COLOR_STYLES[group] || DAY_GROUP_COLOR_STYLES.Monday;

            return (
              <button
                key={group}
                type="button"
                onClick={() => setDutyScheduleTab(group)}
                className={`relative overflow-hidden p-2.5 sm:p-3 rounded-xl border text-left transition cursor-pointer flex flex-col justify-between gap-1.5 ${
                  isSelected ? dayStyle.cardSelected : dayStyle.cardBase
                }`}
              >
                <span className={`h-1 w-full absolute top-0 left-0 ${dayStyle.bar}`} />
                <div className="flex items-center justify-between gap-1 pt-0.5">
                  <div
                    className={`text-xs font-bold flex items-center gap-1.5 min-w-0 ${
                      isSelected ? dayStyle.titleSelected : 'text-[#332F2B] dark:text-[#F0E8DE]'
                    }`}
                  >
                    <span className={`w-2 h-2 rounded-full shrink-0 ${dayStyle.dot}`} />
                    <span className="sm:hidden truncate">{DAY_GROUP_LABELS[group].shortDays}</span>
                    <span className="hidden sm:inline truncate">{group}</span>
                  </div>
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold font-stat shrink-0 ${
                      groupShifts.length > 0
                        ? dayStyle.badgeFilled
                        : 'bg-white/80 dark:bg-[#25201A] text-[#6E665E] dark:text-[#A6998C] border border-[#E6D7C3] dark:border-[#383028]'
                    }`}
                  >
                    {groupShifts.length}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[10px] font-stat text-[#6E665E] dark:text-[#A6998C]">
                    {groupShifts.length === 0
                      ? 'Off Duty'
                      : `${groupShifts.length} ${groupShifts.length === 1 ? 'shift' : 'shifts'}`}
                  </span>
                  {isTodayGroup && (
                    <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wide bg-[#A83232] text-white shrink-0">
                      Today
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>

        {/* Selected Day Summary Strip */}
        <div
          className={`px-3.5 py-2.5 rounded-xl border flex flex-wrap items-center justify-between gap-2 text-xs ${
            (DAY_GROUP_COLOR_STYLES[dutyScheduleTab] || DAY_GROUP_COLOR_STYLES.Monday).summaryBanner
          }`}
        >
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-heading font-bold text-[#332F2B] dark:text-[#F0E8DE]">
              {DAY_GROUP_LABELS[dutyScheduleTab].label}
            </span>
            {isViewingTodayTab && (
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#A83232]/10 text-[#A83232] dark:text-[#F5A3A3] border border-[#A83232]/30">
                Active Day
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 text-[11px] font-stat text-[#6E665E] dark:text-[#A6998C]">
            <span>
              <strong className="text-[#332F2B] dark:text-[#F0E8DE]">{activeTabShifts.length}</strong>{' '}
              {activeTabShifts.length === 1 ? 'Shift' : 'Shifts'}
            </span>
            <span>·</span>
            <span>
              <strong className="text-[#332F2B] dark:text-[#F0E8DE]">{totalHoursRounded}</strong> hrs total
            </span>
          </div>
        </div>

        {/* Chronological Shift Timeline */}
        {activeTabShifts.length === 0 ? (
          <div className="p-8 rounded-xl border border-[#E6D7C3] dark:border-[#383028] bg-[#FAF5EE] dark:bg-[#1E1914] text-center space-y-1.5">
            <div className="text-sm font-heading font-bold text-[#332F2B] dark:text-[#F0E8DE]">
              No Duty Shifts on {dutyScheduleTab}
            </div>
            <p className="text-xs text-[#6E665E] dark:text-[#A6998C]">
              You have no library area or service station rotations scheduled for {DAY_GROUP_LABELS[dutyScheduleTab].subLabel.toLowerCase()}.
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {activeTabShifts.map((sched, idx) => {
              const areaObj =
                assignableDutyAreas.find((a) => a.id === sched.areaId) || BAGGAGE_DUTY_AREA;
              const isCurrentActive =
                isViewingTodayTab &&
                dutyStatus.currentShift?.id === sched.id;
              const isNextUpcoming =
                isViewingTodayTab &&
                !isCurrentActive &&
                dutyStatus.upcomingShiftOccurrence?.assignment.id === sched.id &&
                dutyStatus.upcomingShiftOccurrence?.isToday;

              const durationMins = Math.max(
                0,
                parseTime24ToMinutes(sched.endTime) - parseTime24ToMinutes(sched.startTime)
              );
              const durationHrs = Math.round((durationMins / 60) * 10) / 10;

              return (
                <div
                  key={sched.id}
                  className={`p-3.5 sm:p-4 rounded-xl border transition flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                    isCurrentActive
                      ? 'bg-[#FEF9EC] dark:bg-[#2A2212] border-[#E7B84B] shadow-xs ring-1 ring-[#E7B84B]/50'
                      : 'bg-white dark:bg-[#1B1714] border-[#E6D7C3] dark:border-[#383028] hover:border-[#D6C3A9]'
                  }`}
                >
                  {/* Time Block Pill + Details */}
                  <div className="flex flex-col sm:flex-row sm:items-center gap-3 min-w-0 flex-1">
                    {/* Time Block */}
                    <div className="sm:w-44 shrink-0 flex sm:flex-col items-center sm:items-start justify-between gap-1 px-3 py-2 rounded-xl bg-[#FAF5EE] dark:bg-[#241E18] border border-[#E6D7C3] dark:border-[#383028]">
                      <span className="text-xs font-stat font-bold text-[#332F2B] dark:text-[#F0E8DE] whitespace-nowrap">
                        {formatTimeSlotLabel(sched.startTime)} – {formatTimeSlotLabel(sched.endTime)}
                      </span>
                      <span className="text-[10px] font-stat font-semibold text-[#6E665E] dark:text-[#A6998C]">
                        {durationHrs} {durationHrs === 1 ? 'hr' : 'hrs'}
                      </span>
                    </div>

                    {/* Area + Badges + Attribution */}
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-stat font-bold text-xs text-[#6E665E] dark:text-[#A6998C]">
                          #{idx + 1}
                        </span>
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{
                            backgroundColor: areaObj.color_hex || '#A83232',
                          }}
                        />
                        <span className="font-heading font-bold text-sm sm:text-base text-[#332F2B] dark:text-[#F0E8DE] truncate">
                          {sched.areaName}
                        </span>

                        {sched.requiresStatistics ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#F1F5EE] dark:bg-[#182414] text-[#455436] dark:text-[#B2D898] border border-[#C5D3B8] dark:border-[#3A4D2F]">
                            <CheckCircle2 className="w-3 h-3 text-[#71865A]" />
                            Stats Required
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#FEF9EC] dark:bg-[#2A2212] text-[#7D5B06] dark:text-[#F5D075] border border-[#E7B84B]/60">
                            Service Station · No Stats
                          </span>
                        )}

                        {isCurrentActive && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#A83232] text-white">
                            <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                            Active Now
                          </span>
                        )}
                        {isNextUpcoming && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#7D5B06] text-white">
                            Up Next
                          </span>
                        )}
                      </div>

                      {sched.notes && (
                        <p className="text-xs text-[#332F2B] dark:text-[#DCD5C9] leading-snug">
                          <strong>Note:</strong> {sched.notes}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Action only on Today's Shifts */}
                  {isViewingTodayTab && areaObj.id > 0 && (
                    <div className="shrink-0 flex justify-end">
                      {(sched.requiresStatistics && myActiveSession?.area_id === areaObj.id) ? (
                        <button
                          type="button"
                          onClick={() => setViewMode('session')}
                          className="px-3.5 py-2 rounded-xl bg-[#71865A] hover:bg-[#5E704A] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition shadow-2xs whitespace-nowrap"
                        >
                          <span>Continue Session</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      ) : (!sched.requiresStatistics && activeStationDutyAreaId === areaObj.id) ? (
                        <span className="px-3.5 py-2 rounded-xl bg-[#F1F5EE] dark:bg-[#182414] border border-[#71865A]/40 text-[#455436] dark:text-[#B2D898] text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap">
                          <Radio className="w-3.5 h-3.5 text-[#71865A] animate-pulse" />
                          <span>Active Now</span>
                        </span>
                      ) : isLockedByAnotherArea(areaObj.id) ? (
                        <button
                          type="button"
                          disabled
                          title={`Exit ${currentEnteredAreaName} before entering ${areaObj.name}`}
                          className="px-3.5 py-2 rounded-xl bg-[#FAF5EE] dark:bg-[#25201B] border border-[#E6D7C3] dark:border-[#383028] text-[#8C7F72] dark:text-[#8E8275] text-xs font-semibold inline-flex items-center gap-1.5 cursor-not-allowed whitespace-nowrap opacity-80"
                        >
                          <Lock className="w-3.5 h-3.5 shrink-0" />
                          <span>Exit {currentEnteredAreaName} First</span>
                        </button>
                      ) : sched.requiresStatistics && todayWholeDaySuspension.isBlocked ? (
                        <button
                          type="button"
                          disabled
                          title={todayWholeDaySuspension.reasonMessage}
                          className="px-3.5 py-2 rounded-xl bg-[#FAF5EE] dark:bg-[#25201B] border border-[#E6D7C3] dark:border-[#383028] text-[#8C7F72] dark:text-[#8E8275] text-xs font-semibold inline-flex items-center gap-1.5 cursor-not-allowed whitespace-nowrap opacity-80"
                        >
                          <Lock className="w-3.5 h-3.5 shrink-0" />
                          <span>Suspended Today</span>
                        </button>
                      ) : sched.requiresStatistics ? (
                        <button
                          type="button"
                          onClick={() => handleSelectArea(areaObj)}
                          className="px-3.5 py-2 rounded-xl bg-[#A83232] hover:bg-[#8E2828] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition shadow-2xs whitespace-nowrap"
                        >
                          <span>Report to {areaObj.name}</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleEnterStationArea(areaObj)}
                          className="px-3.5 py-2 rounded-xl bg-[#71865A] hover:bg-[#5E704A] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition shadow-2xs whitespace-nowrap"
                        >
                          <span>Enter Station</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <div className="px-3.5 py-2.5 rounded-xl bg-[#FAF5EE] dark:bg-[#221D18] border border-[#E6D7C3] dark:border-[#383028] flex items-center gap-2 text-xs text-[#6E665E] dark:text-[#A6998C]">
          <Lock className="w-3.5 h-3.5 text-[#A83232] dark:text-[#E25D5D] shrink-0" />
          <span>Schedules are managed by the Librarian.</span>
        </div>
      </div>
    );
  };

  return (
    <AcademicLayout
      profile={profile}
      roleLabel="Student Assistant"
      pageTitle={pageTitle}
      breadcrumbs={breadcrumbs}
      navItems={navItems}
      activeNavId={showCalendarModal ? 'calendar_activities' : viewMode}
      isLoading={loadingDashboard}
      onSelectNav={(id) => {
        if (id === 'calendar_activities') {
          setShowCalendarModal(true);
          return;
        }
        topProgressBar.pulse(380);
        if (id === 'duty_schedule_modal') {
          setShowDutyScheduleModal(true);
          return;
        }
        setViewMode(id as 'areas' | 'schedule' | 'session' | 'history' | 'violators');
      }}
      onSignOut={onSignOut}
      clockDateLabel={formatShortDate(todayDate)}
      clockTimeLabel={syncedDisplayTime}
      isOperatingHours={intervalCountdown.isOperatingHours}
      operatingWindowLabel={operatingWindow.windowLabel}
      notifications={notifications}
      searchValue={viewMode === 'history' ? historySearch : undefined}
      searchPlaceholder="Search area, time, note..."
      onSearchChange={
        viewMode === 'history'
          ? (val) => {
              setHistorySearch(val);
              setHistoryPage(1);
            }
          : undefined
      }
      headerActions={
        <div className="flex items-center gap-1.5 sm:gap-2">
          {/* Live Offline & Synchronization Status Pill */}
          {!syncStatus.isOnline ? (
            <span
              className="px-2.5 py-1.5 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-[#F3CE75] text-[11px] font-bold inline-flex items-center gap-1.5 shrink-0"
              title="Working offline — data is stored locally on your device and will auto-sync upon reconnect."
            >
              <WifiOff className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">Offline</span>
              {syncStatus.totalPendingCount > 0 && (
                <span className="px-1.5 py-0.2 rounded-full bg-amber-600 text-white text-[10px] font-stat">
                  {syncStatus.totalPendingCount}
                </span>
              )}
            </span>
          ) : syncStatus.isSyncing ? (
            <span className="px-2.5 py-1.5 rounded-xl border border-[#E7B84B] bg-[#FEF9EC] dark:bg-[#2A2212] text-[#7D5B06] dark:text-[#F5D075] text-[11px] font-bold inline-flex items-center gap-1.5 shrink-0">
              <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
              <span className="hidden sm:inline">Syncing...</span>
            </span>
          ) : syncStatus.totalPendingCount > 0 ? (
            <button
              type="button"
              onClick={() => void runAutoSync(true)}
              className="px-2.5 py-1.5 rounded-xl border border-[#A83232]/40 bg-[#FDF3F3] dark:bg-[#331717] hover:bg-[#A83232] hover:text-white text-[#A83232] dark:text-[#F5A3A3] text-[11px] font-bold inline-flex items-center gap-1.5 cursor-pointer transition shrink-0"
              title="Click to synchronize queued local changes now"
            >
              <Wifi className="w-3.5 h-3.5 shrink-0" />
              <span>{syncStatus.totalPendingCount} Pending</span>
            </button>
          ) : (
            <span
              className="hidden sm:inline-flex px-2.5 py-1.5 rounded-xl border border-[#71865A]/35 bg-[#F1F5EE] dark:bg-[#182414] text-[#455436] dark:text-[#B2D898] text-[11px] font-semibold items-center gap-1.5 shrink-0"
              title={
                syncStatus.lastSyncedAt
                  ? `All records synced (last sync ${formatTimestampPHT(syncStatus.lastSyncedAt)})`
                  : 'Connected & synchronized'
              }
            >
              <CheckCircle2 className="w-3.5 h-3.5 text-[#71865A] shrink-0" />
              <span>Synced</span>
            </span>
          )}

          <button
            type="button"
            onClick={() => {
              if (isBrowserOnline()) {
                void runAutoSync(false);
              }
              loadDashboardData();
              syncServerClock();
            }}
            className="p-1.5 sm:p-2 rounded-xl border border-[#E6D7C3] dark:border-[#383028] bg-[#FFFFFF] dark:bg-[#1E1914] hover:bg-[#F5EBDD] dark:hover:bg-[#2A231C] text-[#332F2B] dark:text-[#F0E8DE] transition cursor-pointer shrink-0"
            title="Refresh & sync data"
          >
            <RefreshCw className={`w-3.5 h-3.5 sm:w-4 sm:h-4 ${loadingDashboard ? 'animate-spin' : ''}`} />
          </button>
        </div>
      }
    >
      {/* Toast */}
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 max-w-sm animate-literary-fade">
          <div
            className={`px-4 py-3 rounded-xl shadow-lg border flex items-start gap-2.5 text-xs font-medium ${
              toast.type === 'success'
                ? 'bg-[#F1F5EE] text-[#455436] border-[#71865A]/40'
                : 'bg-[#FDF3F3] text-[#A83232] border-[#A83232]/30'
            }`}
          >
            {toast.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-[#71865A] shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-4 h-4 text-[#A83232] shrink-0 mt-0.5" />
            )}
            <span>{toast.message}</span>
          </div>
        </div>
      )}

      {/* Non-destructive Conflict Resolution Cards (never overwrites silently) */}
      {syncConflicts.length > 0 && (
        <div className="mb-4 space-y-2.5 animate-literary-fade">
          {syncConflicts.map((conflict) => (
            <div
              key={conflict.clientId}
              className="p-3.5 rounded-2xl bg-[#FDF3F3] dark:bg-[#2D1616] border border-[#A83232]/40 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs"
            >
              <div className="space-y-1 min-w-0">
                <div className="font-bold text-[#A83232] dark:text-[#F5A3A3] flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>
                    Sync Conflict Preserved: {conflict.record.area_name} ·{' '}
                    {formatShortDate(conflict.record.record_date)} (
                    {formatSlotRangeLabel(conflict.record.time_slot)})
                  </span>
                </div>
                <p className="text-[11px] text-[#332F2B] dark:text-[#E8DDD0]">
                  Your offline entry: <strong>{conflict.record.occupancy_count} students</strong>{' '}
                  vs. Server record:{' '}
                  <strong>{conflict.conflictRecord?.occupancy_count ?? '—'} students</strong> (by{' '}
                  {conflict.conflictRecord?.recorded_by_name || 'Staff'}).
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={async () => {
                    const res = await resolveOccupancyConflict(
                      conflict.clientId,
                      'keep_server',
                      supabase,
                      profile
                    );
                    setSyncConflicts(getOccupancyQueue(profile.id).filter((i) => i.status === 'conflict'));
                    setSyncStatus(getOfflineSyncStatus(profile.id));
                    if (res.ok) {
                      showToast('success', 'Kept server record and cleared conflict.');
                      await loadDashboardData(true);
                    }
                  }}
                  className="px-3 py-1.5 rounded-xl bg-white dark:bg-[#1E1914] border border-[#E6D7C3] dark:border-[#383028] text-[#332F2B] dark:text-[#F0E8DE] font-semibold cursor-pointer hover:bg-[#FAF5EE]"
                >
                  Keep Server
                </button>
                <button
                  type="button"
                  disabled={!syncStatus.isOnline}
                  onClick={async () => {
                    const res = await resolveOccupancyConflict(
                      conflict.clientId,
                      'overwrite_with_local',
                      supabase,
                      profile
                    );
                    setSyncConflicts(getOccupancyQueue(profile.id).filter((i) => i.status === 'conflict'));
                    setSyncStatus(getOfflineSyncStatus(profile.id));
                    if (res.ok) {
                      showToast('success', 'Updated server with your offline entry.');
                      await loadDashboardData(true);
                    } else if (res.error) {
                      showToast('error', res.error);
                    }
                  }}
                  className="px-3 py-1.5 rounded-xl bg-[#A83232] hover:bg-[#8E2828] text-white font-semibold cursor-pointer disabled:opacity-50"
                >
                  Use My Offline Count
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* ===================================================================
          VIEW 1: DASHBOARD & 6 LIBRARY AREAS
      =================================================================== */}
      {viewMode === 'areas' && (
        <div className="space-y-6">
          {/* Next Assigned Library Area Notification Card (Shown in Library Areas view) */}
          {/* Assigned Duty Area Overview (Showing Current Duty Area and Next Duty Area) */}
          {dutyStatus.currentShiftOccurrence || dutyStatus.upcomingShiftOccurrence ? (
            <div
              ref={dutyHeroRef}
              className="literary-card p-4 sm:p-5 bg-gradient-to-r from-[#FFFDF8] via-[#FEF9EC] to-[#FDF3DE] dark:from-[#261F12] dark:via-[#20190D] dark:to-[#1A1409] border-[#E7B84B] dark:border-[#E7B84B]/40 shadow-sm space-y-4"
            >
              {/* Header row */}
              <div className="flex items-center justify-between gap-2.5 pb-2.5 border-b border-[#E7B84B]/35 dark:border-[#E7B84B]/20">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-[#A83232] via-[#942727] to-[#701E1E] text-white flex items-center justify-center shrink-0 shadow-sm shadow-[#A83232]/25">
                    <CalendarClock className="w-4 h-4" />
                  </div>
                  <div>
                    <h2 className="text-sm font-heading font-bold text-[#332F2B] dark:text-[#F5EFEB] flex items-center gap-2">
                      Duty Schedule Overview
                    </h2>
                    <p className="text-[11px] font-stat text-[#7C6E5F] dark:text-[#A89C8F]">
                      Today: <strong>{dutyStatus.todayDayName || getDayNameForDate(todayDate)}</strong>
                      {dutyStatus.todayGroup && (
                        <span> · {DAY_GROUP_LABELS[dutyStatus.todayGroup].label}</span>
                      )}
                    </p>
                  </div>
                </div>
              </div>

              {/* Two Information Cards: 1. Current Duty Area & Time, 2. Next Duty Area & Time */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 sm:gap-4">
                {/* 1. CURRENT DUTY AREA & TIME */}
                <div className="bg-white/95 dark:bg-[#1C1814]/90 rounded-xl p-3.5 sm:p-4 border border-[#E8DCCB] dark:border-[#3D3328] shadow-2xs flex flex-col justify-between gap-3 relative overflow-hidden">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-[#7C6E5F] dark:text-[#A89C8F] flex items-center gap-1.5">
                        <span
                          className={`w-2 h-2 rounded-full ${
                            dutyStatus.currentShiftOccurrence ? 'bg-[#71865A] animate-pulse' : 'bg-stone-300'
                          }`}
                        />
                        Current Duty Area
                      </span>
                      {dutyStatus.currentShiftOccurrence ? (
                        (() => {
                          const isCurrentlyEnteredInCurrentArea =
                            (myActiveSession && myActiveSession.area_id === dutyStatus.currentShiftOccurrence.assignment.areaId) ||
                            activeStationDutyAreaId === dutyStatus.currentShiftOccurrence.assignment.areaId;

                          return isCurrentlyEnteredInCurrentArea ? (
                            <span className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full text-white bg-[#71865A] shadow-2xs font-stat flex items-center gap-1">
                              <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                              Active Monitoring
                            </span>
                          ) : (
                            <span className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full text-white bg-gradient-to-r from-[#A83232] to-[#8E2828] shadow-2xs font-stat">
                              {dutyStatus.currentShiftOccurrence.statusLabel}
                            </span>
                          );
                        })()
                      ) : (
                        <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full text-[#6E665E] bg-[#FAF5EE] border border-[#E6D7C3]">
                          {dutyStatus.isTodayCompleted ? 'Completed Today' : 'Off Duty'}
                        </span>
                      )}
                    </div>

                    {dutyStatus.currentShiftOccurrence ? (
                      <>
                        <div className="text-base sm:text-lg font-heading font-bold text-[#332F2B] dark:text-[#F2EFE9]">
                          <span className="text-[#A83232] dark:text-[#E25C5C] underline decoration-[#E7B84B] decoration-2 underline-offset-4">
                            {dutyStatus.currentShiftOccurrence.assignment.areaName}
                          </span>
                        </div>
                        <div className="text-xs font-stat text-[#332F2B] dark:text-[#DCD5C9] flex items-center gap-1.5">
                          <Clock className="w-3.5 h-3.5 text-[#A83232] shrink-0" />
                          <span>
                            <strong>Time:</strong>{' '}
                            {formatTimeSlotLabel(dutyStatus.currentShiftOccurrence.assignment.startTime)} –{' '}
                            {formatTimeSlotLabel(dutyStatus.currentShiftOccurrence.assignment.endTime)}
                          </span>
                        </div>
                        {!dutyStatus.currentShiftOccurrence.assignment.requiresStatistics ? (
                          <div className="text-[11px] text-[#7D5B06] dark:text-[#E7B84B] bg-[#FAF5EE] dark:bg-[#2A2318] px-2.5 py-1 rounded-md border border-[#E6D7C3] dark:border-[#4D3E2A] font-medium leading-relaxed">
                            <strong>{dutyStatus.currentShiftOccurrence.assignment.areaName}:</strong> Station duty · Statistics not required
                          </div>
                        ) : dutyStatus.currentShiftOccurrence.assignment.notes ? (
                          <div className="text-[11px] text-[#6E665E] dark:text-[#A89C8F] line-clamp-1 leading-relaxed">
                            <strong>Note:</strong> {dutyStatus.currentShiftOccurrence.assignment.notes}
                          </div>
                        ) : null}
                      </>
                    ) : (
                      <>
                        <div className="text-sm sm:text-base font-heading font-semibold text-[#6E665E] dark:text-[#A89C8F]">
                          No Active Duty Right Now
                        </div>
                        <p className="text-xs text-[#6E665E] dark:text-[#A89C8F]">
                          {dutyStatus.isTodayCompleted
                            ? 'All scheduled duty shifts for today have been completed.'
                            : 'No duty schedule is active for the current time.'}
                        </p>
                      </>
                    )}
                  </div>
                </div>

                {/* 2. NEXT DUTY AREA & TIME */}
                <div className="bg-white/95 dark:bg-[#1C1814]/90 rounded-xl p-3.5 sm:p-4 border border-[#E8DCCB] dark:border-[#3D3328] shadow-2xs flex flex-col justify-between gap-3 relative overflow-hidden">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-[#7C6E5F] dark:text-[#A89C8F] flex items-center gap-1.5">
                        <ArrowRight className="w-3.5 h-3.5 text-[#E7B84B]" />
                        Next Duty Area
                      </span>
                      {dutyStatus.upcomingShiftOccurrence ? (
                        dutyStatus.upcomingShiftOccurrence.isTomorrow ? (
                          <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full text-white bg-gradient-to-r from-[#A83232] via-[#942727] to-[#701E1E] ring-1 ring-[#E7B84B]/60 shadow-2xs font-stat">
                            TOMORROW
                          </span>
                        ) : dutyStatus.upcomingShiftOccurrence.isToday ? (
                          <span className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full text-white bg-[#7D5B06] shadow-2xs font-stat">
                            {dutyStatus.upcomingShiftOccurrence.statusLabel}
                          </span>
                        ) : (
                          <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full text-[#7D5B06] bg-[#FAF5EE] border border-[#E6D7C3] font-stat">
                            {dutyStatus.upcomingShiftOccurrence.statusLabel}
                          </span>
                        )
                      ) : (
                        <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full text-[#6E665E] bg-[#FAF5EE] border border-[#E6D7C3]">
                          None Scheduled
                        </span>
                      )}
                    </div>

                    {dutyStatus.upcomingShiftOccurrence ? (
                      <>
                        <div className="text-base sm:text-lg font-heading font-bold text-[#332F2B] dark:text-[#F2EFE9] flex items-baseline gap-2">
                          <span className="text-[#332F2B] dark:text-[#F2EFE9]">
                            {dutyStatus.upcomingShiftOccurrence.assignment.areaName}
                          </span>
                          {!dutyStatus.upcomingShiftOccurrence.isToday && (
                            <span className="text-xs font-normal font-sans text-[#7C6E5F] dark:text-[#A89C8F]">
                              ({dutyStatus.upcomingShiftOccurrence.dayName})
                            </span>
                          )}
                        </div>
                        <div className="text-xs font-stat text-[#332F2B] dark:text-[#DCD5C9] flex items-center gap-1.5">
                          <Clock className="w-3.5 h-3.5 text-[#7C6E5F] shrink-0" />
                          <span>
                            <strong>Time:</strong>{' '}
                            {formatTimeSlotLabel(dutyStatus.upcomingShiftOccurrence.assignment.startTime)} –{' '}
                            {formatTimeSlotLabel(dutyStatus.upcomingShiftOccurrence.assignment.endTime)}
                          </span>
                        </div>
                        {!dutyStatus.upcomingShiftOccurrence.assignment.requiresStatistics ? (
                          <div className="text-[11px] text-[#7D5B06] dark:text-[#E7B84B] bg-[#FAF5EE] dark:bg-[#2A2318] px-2.5 py-1 rounded-md border border-[#E6D7C3] dark:border-[#4D3E2A] font-medium leading-relaxed">
                            <strong>{dutyStatus.upcomingShiftOccurrence.assignment.areaName}:</strong> Station duty · Statistics not required
                          </div>
                        ) : dutyStatus.upcomingShiftOccurrence.assignment.notes ? (
                          <div className="text-[11px] text-[#6E665E] dark:text-[#A89C8F] line-clamp-1 leading-relaxed">
                            <strong>Note:</strong> {dutyStatus.upcomingShiftOccurrence.assignment.notes}
                          </div>
                        ) : null}
                      </>
                    ) : (
                      <>
                        <div className="text-sm sm:text-base font-heading font-semibold text-[#6E665E] dark:text-[#A89C8F]">
                          No Next Duty Scheduled
                        </div>
                        <p className="text-xs text-[#6E665E] dark:text-[#A89C8F]">
                          You have no further duty rotations scheduled for this period.
                        </p>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="literary-card p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[#FFFFFF]">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-[#FAF5EE] border border-[#E6D7C3] flex items-center justify-center text-[#6E665E] shrink-0">
                  <CalendarClock className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-sm font-heading font-bold text-[#332F2B]">
                    Duty Notifications
                  </h2>
                  <p className="text-xs text-[#6E665E] mt-0.5">
                    No duty schedule assigned yet. Your schedule will appear here.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Active Session Notice */}
          {myActiveSession && activeArea && (
            <div className="active-session-banner bg-gradient-to-r from-[#F8FAF7] via-[#F1F5EE] to-[#E3EEDC] dark:from-[#182615] dark:via-[#142011] dark:to-[#0F190D] border border-[#71865A]/45 dark:border-[#71865A]/60 rounded-2xl p-4 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors">
              <div className="flex items-center gap-2.5 text-sm text-[#332F2B] dark:text-[#D1E7CA]">
                <span className="w-2.5 h-2.5 rounded-full bg-[#71865A] dark:bg-[#86A870] animate-pulse shrink-0" />
                <span>
                  Active monitoring session in <strong className="text-[#332F2B] dark:text-[#FFFFFF]">{activeArea.name}</strong> (
                  <span className="font-stat font-bold text-[#332F2B] dark:text-[#FFFFFF]">{myActiveSession.records_submitted}</span>{' '}
                  count(s) submitted).
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setViewMode('session')}
                  className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-[#A83232] via-[#942727] to-[#7C1E1E] hover:from-[#942727] hover:to-[#6E1A1A] text-[#FFFFFF] text-xs font-semibold shadow-sm shadow-[#A83232]/25 cursor-pointer transition"
                >
                  Open {activeArea.name}
                </button>
                <button
                  type="button"
                  disabled={exitingSession}
                  onClick={handleExitArea}
                  className="px-3.5 py-2 rounded-xl bg-[#FFFFFF] dark:bg-[#241F1B] border border-[#E6D7C3] dark:border-[#383028] hover:bg-[#FDF3F3] dark:hover:bg-[#332020] hover:text-[#A83232] dark:hover:text-[#E25D5D] text-[#332F2B] dark:text-[#F0E8DE] text-xs font-semibold cursor-pointer transition"
                >
                  Exit Area
                </button>
              </div>
            </div>
          )}



          {/* Active Station Notice (for Service Duty Stations like Baggage, Circulation, etc.) */}
          {activeStationDutyAreaId !== null && !myActiveSession && (() => {
            const stationObj = assignableDutyAreas.find((a) => a.id === activeStationDutyAreaId) || BAGGAGE_DUTY_AREA;
            const matchingShift = dutyStatus.todayShifts.find((s) => s.areaId === stationObj.id);
            return (
              <div className="active-station-banner bg-gradient-to-r from-[#F8FAF7] via-[#F1F5EE] to-[#E3EEDC] dark:from-[#182615] dark:via-[#142011] dark:to-[#0F190D] border border-[#71865A]/45 dark:border-[#71865A]/60 rounded-2xl p-4 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors">
                <div className="flex items-center gap-2.5 text-sm text-[#332F2B] dark:text-[#D1E7CA]">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#71865A] dark:bg-[#86A870] animate-pulse shrink-0" />
                  <span>
                    Active monitoring at <strong className="text-[#332F2B] dark:text-[#FFFFFF]">{stationObj.name}</strong> (
                    {matchingShift ? `${formatTimeSlotLabel(matchingShift.startTime)} – ${formatTimeSlotLabel(matchingShift.endTime)} · ` : ''}
                    Service station duty active).
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="px-3 py-1.5 rounded-xl bg-white dark:bg-[#1A1613] text-[#455436] dark:text-[#B2D898] border border-[#71865A]/30 text-xs font-semibold inline-flex items-center gap-1.5">
                    <Radio className="w-3.5 h-3.5 text-[#71865A] animate-pulse" />
                    Active Monitoring
                  </span>
                  <button
                    type="button"
                    onClick={() => handleLeaveStationArea(stationObj)}
                    className="px-3 py-1.5 rounded-xl bg-[#FFFFFF] dark:bg-[#241F1B] border border-[#E6D7C3] dark:border-[#383028] hover:bg-[#FDF3F3] dark:hover:bg-[#332020] hover:text-[#A83232] dark:hover:text-[#E25D5D] text-[#332F2B] dark:text-[#F0E8DE] text-xs font-semibold cursor-pointer transition"
                  >
                    Leave Station
                  </button>
                </div>
              </div>
            );
          })()}

          {/* 30-Minute Interval Status & Visual Progress Widget */}
          {(() => {
            const activeSlotCheck = todayWholeDaySuspension.isBlocked
              ? todayWholeDaySuspension
              : getSlotCalendarRestriction(
                  todayDate,
                  !isSubmissionLocked
                    ? effectiveTargetSlot
                    : intervalCountdown.underwaySlot || fallbackSlot
                );
            const isPeriodBlocked = activeSlotCheck.isBlocked;

            return (
              <div className="relative overflow-hidden rounded-2xl p-3.5 sm:p-4 bg-white dark:bg-[#1E1914] border border-[#E6D7C3] dark:border-[#383028] shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-3 sm:gap-4 transition-all">
                {/* Left side: Visual Icon + Clean Interval Range + Status Pill */}
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    className={`w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 shadow-2xs transition-colors ${
                      isPeriodBlocked
                        ? 'bg-[#FDF3F3] dark:bg-[#331717] text-[#A83232] dark:text-[#F5A3A3] border border-[#E8BDBD] dark:border-[#6B2A2A]'
                        : !isSubmissionLocked
                        ? 'bg-[#F1F5EE] dark:bg-[#1A2616] text-[#455436] dark:text-[#90D26D] border border-[#71865A]/40'
                        : intervalCountdown.isDueSoon
                        ? 'bg-[#FEF9EC] dark:bg-[#2F210C] text-[#A83232] dark:text-[#F5A3A3] border border-[#A83232]/40'
                        : 'bg-[#FAF5EE] dark:bg-[#25201A] text-[#8C6514] dark:text-[#E7B84B] border border-[#D6C3A9] dark:border-[#42382F]'
                    }`}
                  >
                    {isPeriodBlocked ? (
                      <Lock className="w-5 h-5 text-[#A83232] dark:text-[#F5A3A3]" />
                    ) : !isSubmissionLocked ? (
                      <CheckCircle2 className="w-5 h-5 text-[#455436] dark:text-[#90D26D]" />
                    ) : (
                      <Clock className={`w-5 h-5 ${intervalCountdown.isDueSoon ? 'animate-pulse text-[#A83232] dark:text-[#F5A3A3]' : 'text-[#8C6514] dark:text-[#E7B84B]'}`} />
                    )}
                  </div>

                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-heading font-extrabold text-sm sm:text-base text-[#332F2B] dark:text-[#FFFFFF] tracking-tight">
                        {todayWholeDaySuspension.isBlocked
                          ? formatShortDate(todayDate)
                          : !isSubmissionLocked
                          ? formatSlotRangeLabel(effectiveTargetSlot)
                          : formatSlotRangeLabel(intervalCountdown.underwaySlot)}
                      </span>
                      {isPeriodBlocked ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#FDF3F3] dark:bg-[#331717] text-[#A83232] dark:text-[#F5A3A3] border border-[#E8BDBD]/80 dark:border-[#6B2A2A]">
                          <Lock className="w-3 h-3" />
                          Statistics Suspended
                        </span>
                      ) : !isSubmissionLocked ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#EBF4E5] dark:bg-[#1B2817] text-[#3B6E22] dark:text-[#90D26D] border border-[#71865A]/30">
                          <span className="w-1.5 h-1.5 rounded-full bg-[#3B6E22] dark:bg-[#90D26D] animate-ping" />
                          Ready for Entry
                        </span>
                      ) : intervalCountdown.isDueSoon ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#FDF3F3] dark:bg-[#331717] text-[#A83232] dark:text-[#F5A3A3] border border-[#E8BDBD]/60 animate-pulse">
                          <span className="w-1.5 h-1.5 rounded-full bg-[#A83232] dark:bg-[#F5A3A3]" />
                          Unlocking Soon
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#FEF9EC] dark:bg-[#2A2012] text-[#8C6514] dark:text-[#F5D075] border border-[#E7B84B]/40">
                          <span className="w-1.5 h-1.5 rounded-full bg-[#E7B84B]" />
                          In Progress
                        </span>
                      )}
                    </div>

                    <div className="text-xs text-[#7D7063] dark:text-[#A89C8F] font-medium mt-0.5 flex items-center gap-2">
                      {isPeriodBlocked ? (
                        <span className="text-[#A83232] dark:text-[#F5A3A3] font-semibold">
                          {activeSlotCheck.reasonTitle} · Entry disabled
                        </span>
                      ) : !isSubmissionLocked ? (
                        <span className="text-[#455436] dark:text-[#90D26D] font-semibold">Headcount entry unlocked</span>
                      ) : (
                        <span>Unlocks at <strong className="font-stat text-[#332F2B] dark:text-[#FFFFFF]">{intervalCountdown.nextUnlockTimeFormatted}</strong></span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Right side: Visual Progress & Prominent Countdown Box */}
                <div className="flex items-center gap-3 sm:gap-4 md:w-80 shrink-0">
                  {/* Progress Bar with Percentage */}
                  <div className="flex-1 space-y-1">
                    <div className="flex items-center justify-between text-[11px] font-stat text-[#7D7063] dark:text-[#A89C8F]">
                      <span className="font-medium">Progress</span>
                      <span className="font-bold text-[#332F2B] dark:text-[#FFFFFF]">{intervalCountdown.progressPercent}%</span>
                    </div>
                    <div className="relative w-full h-2.5 pr-1">
                      <div className="w-full h-full rounded-full bg-[#EFE6D8] dark:bg-[#2C241E] overflow-hidden p-0.5">
                        <div
                          className={`h-full rounded-full transition-all duration-1000 ${
                            isPeriodBlocked
                              ? 'bg-[#C98E8E]'
                              : !isSubmissionLocked
                              ? 'bg-gradient-to-r from-[#71865A] to-[#455436]'
                              : intervalCountdown.isDueSoon
                              ? 'bg-gradient-to-r from-[#E7B84B] to-[#A83232]'
                              : 'bg-gradient-to-r from-[#8C6514] via-[#B88728] to-[#71865A]'
                          }`}
                          style={{ width: `${intervalCountdown.progressPercent}%` }}
                        />
                      </div>
                      {/* Small cave background opening at the right end of the bar */}
                      <div
                        className="pointer-events-none absolute right-[-3px] top-1/2 -translate-y-1/2 z-[5]"
                        aria-hidden="true"
                      >
                        <svg width="24" height="18" viewBox="0 0 24 18" fill="none" className="overflow-visible">
                          {/* Dark cozy cave interior facing left */}
                          <path
                            d="M7 15 C6 9 8.5 4.5 14 4.5 C19.5 4.5 22 9 21 15 Z"
                            fill="#2A211B"
                          />
                          <ellipse cx="11.5" cy="11.5" rx="4.8" ry="4.2" fill="#17110D" />
                        </svg>
                      </div>
                      {/* Animated crawling worm tip heading into the cave (click to play Snake) */}
                      <button
                        type="button"
                        onClick={() => setShowSnakeGameModal(true)}
                        title="Click to play Worm Snake Game"
                        aria-label="Play Worm Snake Game"
                        className="pointer-events-auto cursor-pointer absolute top-1/2 py-2.5 transition-all duration-1000 z-10 hover:scale-110 focus:outline-none touch-manipulation"
                        style={{
                          left: `clamp(16px, ${intervalCountdown.progressPercent}%, calc(100% - 4px))`,
                          transform: 'translate(calc(-100% + 5px), -50%)',
                        }}
                      >
                        <svg
                          width="24"
                          height="14"
                          viewBox="0 0 24 14"
                          fill="none"
                          className="overflow-visible worm-tip-crawl drop-shadow-[0_1px_1px_rgba(51,47,43,0.22)]"
                        >
                          <circle cx="4.5" cy="7.5" r="2.8" className="worm-seg-1" fill="#B8E638" />
                          <circle cx="9.5" cy="7" r="3.3" className="worm-seg-2" fill="#9ED926" />
                          <circle cx="14.5" cy="7.35" r="3.15" className="worm-seg-3" fill="#84C419" />
                          <g className="worm-head">
                            <ellipse cx="19.2" cy="7.2" rx="3.6" ry="3.2" fill="#6DAE11" />
                            <circle cx="20.6" cy="6.2" r="0.85" fill="#FAF5EE" />
                            <circle cx="20.85" cy="6.2" r="0.4" fill="#1E1914" />
                          </g>
                        </svg>
                      </button>
                      {/* Front stone cave shell & moss cap so the worm crawls inside the opening */}
                      <div
                        className="pointer-events-none absolute right-[-3px] top-1/2 -translate-y-1/2 z-20"
                        aria-hidden="true"
                      >
                        <svg
                          width="24"
                          height="18"
                          viewBox="0 0 24 18"
                          fill="none"
                          className="overflow-visible drop-shadow-[0_1px_1px_rgba(51,47,43,0.2)]"
                        >
                          {/* Rocky cave hood leaving left entrance open */}
                          <path
                            d="M5.5 14.5 C6.5 7 9.8 2.5 15 2.5 C20.4 2.5 23 7.5 22.8 14.5 C22.7 15.6 21.8 16 20.6 16 L16.2 16 C17.8 14.4 18.2 10.2 15.6 8.2 C13.2 6.4 9.5 8 7.5 11.4 C6.8 12.6 6.2 13.7 5.5 14.5 Z"
                            fill="#8C7A66"
                            stroke="#5C4E40"
                            strokeWidth="0.9"
                            strokeLinejoin="round"
                          />
                          {/* Stone highlight & small sage moss cap */}
                          <path
                            d="M10.5 4.2 C12.5 3.1 16 3.1 18.2 4.3"
                            stroke="#B8A690"
                            strokeWidth="1.1"
                            strokeLinecap="round"
                          />
                          <path
                            d="M12.5 2.8 C14 1.6 16.5 1.8 17.8 3 C16.3 3.4 14.2 3.3 12.5 2.8 Z"
                            fill="#71865A"
                          />
                        </svg>
                      </div>
                    </div>
                  </div>

                  {/* Countdown / Status Box */}
                  <div className="shrink-0">
                    {isPeriodBlocked ? (
                      <div className="px-3 py-1.5 rounded-xl bg-[#FDF3F3] dark:bg-[#331717] border border-[#E8BDBD] dark:border-[#6B2A2A] text-[#A83232] dark:text-[#F5A3A3] flex items-center gap-1.5 shadow-2xs">
                        <Lock className="w-4 h-4" />
                        <span className="text-xs font-bold font-stat uppercase tracking-wider">Closed</span>
                      </div>
                    ) : !isSubmissionLocked ? (
                      <div className="px-3 py-1.5 rounded-xl bg-[#EBF4E5] dark:bg-[#1B2817] border border-[#71865A]/40 text-[#3B6E22] dark:text-[#90D26D] flex items-center gap-1.5 shadow-2xs">
                        <CheckCircle2 className="w-4 h-4" />
                        <span className="text-xs font-bold font-stat uppercase tracking-wider">Unlocked</span>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#FAF5EE] dark:bg-[#25201A] border border-[#E6D7C3] dark:border-[#383028] shadow-2xs min-w-[95px]">
                        <Clock className="w-4 h-4 text-[#A83232] dark:text-[#E25D5D] shrink-0" />
                        <div className="flex flex-col text-left">
                          <span className="text-[9px] uppercase font-bold text-[#8C7F72] dark:text-[#8E8275] tracking-wider leading-none">
                            Remaining
                          </span>
                          <span className="font-stat font-extrabold text-sm sm:text-base text-[#A83232] dark:text-[#E25D5D] tracking-tight leading-tight">
                            {intervalCountdown.formattedTimeRemaining}
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Areas Filter Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-1 pb-1">
            <div className="flex items-center gap-1.5 p-1 rounded-xl bg-[#F5EBDD] dark:bg-[#25201B] border border-[#E6D7C3] dark:border-[#383028] overflow-x-auto max-w-full">
              <button
                type="button"
                onClick={() => setAreaFilterType('ALL')}
                className={`px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition flex items-center gap-1.5 shrink-0 ${
                  areaFilterType === 'ALL'
                    ? 'bg-white dark:bg-[#1A1613] text-[#A83232] shadow-xs'
                    : 'text-[#8B7355] dark:text-[#A89887] hover:text-[#332F2B] dark:hover:text-[#F0E8DE]'
                }`}
              >
                <Building2 className="w-3.5 h-3.5" />
                <span><span className="hidden sm:inline">All Areas & Stations</span><span className="sm:hidden">All</span> ({assignableDutyAreas.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setAreaFilterType('STATISTICAL')}
                className={`px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition flex items-center gap-1.5 shrink-0 ${
                  areaFilterType === 'STATISTICAL'
                    ? 'bg-white dark:bg-[#1A1613] text-[#A83232] shadow-xs'
                    : 'text-[#8B7355] dark:text-[#A89887] hover:text-[#332F2B] dark:hover:text-[#F0E8DE]'
                }`}
              >
                <Users className="w-3.5 h-3.5" />
                <span><span className="hidden sm:inline">Reading Areas · Stats Required</span><span className="sm:hidden">Stats Required</span> ({sortedAreas.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setAreaFilterType('STATIONS')}
                className={`px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition flex items-center gap-1.5 shrink-0 ${
                  areaFilterType === 'STATIONS'
                    ? 'bg-white dark:bg-[#1A1613] text-[#A83232] shadow-xs'
                    : 'text-[#8B7355] dark:text-[#A89887] hover:text-[#332F2B] dark:hover:text-[#F0E8DE]'
                }`}
              >
                <CheckCircle2 className="w-3.5 h-3.5 text-[#71865A]" />
                <span><span className="hidden sm:inline">Service Stations · No Stats</span><span className="sm:hidden">Stations</span> ({EXEMPT_DUTY_AREAS.length})</span>
              </button>
            </div>

            <span className="text-xs text-[#8B7355] dark:text-[#A89887] font-stat hidden sm:block">
              Showing{' '}
              <strong className="text-[#332F2B] dark:text-[#F0E8DE]">
                {areaFilterType === 'ALL'
                  ? assignableDutyAreas.length
                  : areaFilterType === 'STATISTICAL'
                  ? sortedAreas.length
                  : EXEMPT_DUTY_AREAS.length}
              </strong>{' '}
              library areas
            </span>
          </div>

          {/* Library Areas Grid Container */}
          <div ref={areasGridRef} className="space-y-6">
            {/* SECTION 1: Monitored Reading Areas (Statistics Required) */}
            {(areaFilterType === 'ALL' || areaFilterType === 'STATISTICAL') && (
              <div className="space-y-3">
                <div className="flex items-center justify-between px-1">
                  <div>
                    <h3 className="text-sm font-bold uppercase tracking-wider text-[#332F2B] dark:text-[#F0E8DE] flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-[#A83232]" />
                      Monitored Reading Areas ({sortedAreas.length})
                    </h3>
                  </div>
                </div>

                {todayWholeDaySuspension.isBlocked && (
                  <div className="p-3.5 rounded-xl bg-[#FDF3F3] dark:bg-[#2D1616] border border-[#E8BDBD] dark:border-[#6B2A2A] flex items-center gap-3 text-xs text-[#A83232] dark:text-[#F5A3A3] shadow-2xs">
                    <Lock className="w-4 h-4 shrink-0" />
                    <div>
                      <strong className="font-semibold">
                        Statistics Entry Disabled Today ({todayWholeDaySuspension.reasonTitle}):
                      </strong>{' '}
                      {todayWholeDaySuspension.reasonMessage}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {sortedAreas.map((area) => {
                    const areaRecsToday = todayLookup.byAreaList.get(area.id) || [];
                    const areaDue = expectedTodaySlots.length;
                    const areaMissing = Math.max(0, areaDue - areaRecsToday.length);
                    const normalizedAreaName = area.name.trim().toLowerCase();
                    const areaMonitors = activeSessions.filter(
                      (s) =>
                        s.area_id === area.id ||
                        (!!s.area_name && s.area_name.trim().toLowerCase() === normalizedAreaName)
                    );
                    const uniqueMonitors = Array.from(
                      new Map(areaMonitors.map((s) => [s.user_id, s])).values()
                    );
                    const hasMonitors = uniqueMonitors.length > 0;
                    const isMine = myActiveSession?.area_id === area.id;
                    const sortedMonitors = [...uniqueMonitors].sort((a, b) => {
                      if (a.user_id === profile.id) return -1;
                      if (b.user_id === profile.id) return 1;
                      return a.user_name.localeCompare(b.user_name);
                    });
                    const latest = areaRecsToday[areaRecsToday.length - 1];
                    const pct = areaDue > 0 ? Math.min(100, Math.round((areaRecsToday.length / areaDue) * 100)) : 100;

                    return (
                      <div
                        key={area.id}
                        className={`sa-area-card literary-card literary-card-hover p-5 flex flex-col justify-between relative overflow-hidden ${
                          isMine ? 'ring-2 ring-[#71865A]' : ''
                        }`}
                      >
                        <div
                          className="h-1.5 w-full absolute top-0 left-0"
                          style={{ backgroundColor: area.color_hex }}
                        />
                        <div>
                          <div className="flex items-start justify-between gap-2 mb-1.5 pt-1">
                            <div className="flex items-center gap-2">
                              <span
                                className="w-3 h-3 rounded-full shrink-0"
                                style={{ backgroundColor: area.color_hex }}
                              />
                              <h2 className="font-heading font-bold text-lg text-[#332F2B] dark:text-[#F0E8DE]">
                                {area.name}
                              </h2>
                            </div>
                          </div>

                          {/* Dedicated Active Monitor Status Strip */}
                          <div className="mb-2.5">
                            {hasMonitors ? (
                              <div
                                className={`flex items-center justify-between text-xs font-medium px-3 py-1.5 rounded-xl border shadow-2xs ${
                                  isMine
                                    ? 'bg-[#F1F5EE] text-[#455436] border-[#71865A]/40'
                                    : 'bg-[#FEF9EC] text-[#7D5B06] border-[#E7B84B]'
                                }`}
                              >
                                <div className="flex items-center gap-2 truncate min-w-0 flex-1 mr-1.5">
                                  <span
                                    className={`w-2 h-2 rounded-full shrink-0 animate-pulse ${
                                      isMine ? 'bg-[#71865A]' : 'bg-[#E7B84B]'
                                    }`}
                                  />
                                  <span
                                    className="truncate"
                                    title={`Actively Monitored by: ${sortedMonitors
                                      .map((m) => (m.user_id === profile.id ? 'You' : m.user_name))
                                      .join(', ')}`}
                                  >
                                    Actively Monitored by{' '}
                                    {sortedMonitors.map((m, idx) => {
                                      const isSelf = m.user_id === profile.id;
                                      return (
                                        <React.Fragment key={m.id || m.user_id}>
                                          {idx > 0 && <span className="text-[#6E665E]">, </span>}
                                          <strong className="text-[#332F2B] font-semibold">
                                            {isSelf ? 'You' : m.user_name}
                                          </strong>
                                        </React.Fragment>
                                      );
                                    })}
                                  </span>
                                </div>
                                <span
                                  className={`text-[10px] uppercase font-bold font-stat shrink-0 ml-1.5 px-1.5 py-0.5 rounded border bg-white ${
                                    isMine
                                      ? 'text-[#71865A] border-[#C5D3B8]'
                                      : 'text-[#7D5B06] border-[#E7B84B]'
                                  }`}
                                >
                                  {sortedMonitors.length > 1 ? `Live (${sortedMonitors.length})` : 'Live'}
                                </span>
                              </div>
                            ) : (
                              <div className="flex items-center justify-between text-xs text-[#6E665E] dark:text-[#A89887] bg-[#FAF5EE] dark:bg-[#25201B] px-3 py-1.5 rounded-xl border border-[#E6D7C3] dark:border-[#383028]">
                                <div className="flex items-center gap-2">
                                  <span className="w-2 h-2 rounded-full bg-[#D6C3A9]" />
                                  <span>No Active Monitor · Available</span>
                                </div>
                                <span className="text-[10px] font-semibold text-[#8C827A] bg-white dark:bg-[#1A1613] px-1.5 py-0.5 rounded border border-[#E6D7C3] dark:border-[#383028]">
                                  Open
                                </span>
                              </div>
                            )}
                          </div>

                          <div className="space-y-1.5 mb-4 pb-3 pt-1 border-t border-[#E6D7C3] dark:border-[#383028]">
                            <div className="flex items-center justify-between text-xs text-[#332F2B] dark:text-[#F0E8DE] font-stat">
                              <span>
                                Today: <strong>{areaRecsToday.length}</strong>/{areaDue}
                                {areaMissing > 0 && (
                                  <span className="text-[#A83232] font-semibold ml-1">
                                    ({areaMissing} missing)
                                  </span>
                                )}
                              </span>
                              <span className="text-[#6E665E] dark:text-[#A89887]">
                                {latest ? `Latest: ${latest.occupancy_count}` : 'No counts yet'}
                              </span>
                            </div>
                            <div className="w-full h-1.5 rounded-full bg-[#F5EBDD] dark:bg-[#25201B] overflow-hidden">
                              <div
                                className="h-full rounded-full transition-all"
                                style={{ width: `${pct}%`, backgroundColor: area.color_hex }}
                              />
                            </div>
                          </div>
                        </div>

                        {isMine ? (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setViewMode('session')}
                              className="flex-1 h-10 px-4 rounded-xl bg-[#71865A] hover:bg-[#5E704A] text-[#FFFFFF] text-xs font-semibold transition flex items-center justify-center gap-1.5 cursor-pointer shadow-sm shadow-[#71865A]/25"
                            >
                              <span>Continue Session</span>
                              <ArrowRight className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={exitingSession}
                              onClick={handleExitArea}
                              className="h-10 px-3.5 rounded-xl bg-white dark:bg-[#1A1613] hover:bg-[#FDF3F3] dark:hover:bg-[#332020] border border-[#E6D7C3] dark:border-[#383028] hover:border-[#A83232]/40 text-[#6E665E] dark:text-[#A89887] hover:text-[#A83232] dark:hover:text-[#E25D5D] text-xs font-semibold transition cursor-pointer"
                              title="Exit and leave this area"
                            >
                              Leave
                            </button>
                          </div>
                        ) : isLockedByAnotherArea(area.id) ? (
                          <button
                            type="button"
                            disabled
                            title={`Only one area can be monitored at a time. Exit ${currentEnteredAreaName} first.`}
                            className="w-full h-10 px-4 rounded-xl bg-[#FAF5EE] dark:bg-[#25201B] border border-[#E6D7C3] dark:border-[#383028] text-[#8C7F72] dark:text-[#8E8275] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-not-allowed opacity-80"
                          >
                            <Lock className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate">Exit {currentEnteredAreaName} First</span>
                          </button>
                        ) : todayWholeDaySuspension.isBlocked ? (
                          <button
                            type="button"
                            disabled
                            title={todayWholeDaySuspension.reasonMessage}
                            className="w-full h-10 px-4 rounded-xl bg-[#FAF5EE] dark:bg-[#25201B] border border-[#E6D7C3] dark:border-[#383028] text-[#8C7F72] dark:text-[#8E8275] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-not-allowed opacity-80"
                          >
                            <Lock className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate">Statistics Disabled Today</span>
                          </button>
                        ) : hasMonitors ? (
                          <button
                            type="button"
                            disabled={startingAreaId === area.id}
                            onClick={() => handleSelectArea(area)}
                            className="w-full h-10 px-4 rounded-xl bg-[#A83232] hover:bg-[#8E2828] text-[#FFFFFF] text-xs font-semibold transition flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 shadow-sm shadow-[#A83232]/20"
                          >
                            {startingAreaId === area.id
                              ? 'Opening...'
                              : sortedMonitors.length > 1
                              ? `Enter Area (${sortedMonitors.length} Active Monitors)`
                              : `Enter Area (Active: ${sortedMonitors[0].user_name.split(' ')[0]})`}
                            <ArrowRight className="w-3.5 h-3.5" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={startingAreaId === area.id}
                            onClick={() => handleSelectArea(area)}
                            className="w-full h-10 px-4 rounded-xl bg-[#A83232] hover:bg-[#8E2828] text-[#FFFFFF] text-xs font-semibold transition flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 shadow-sm shadow-[#A83232]/20"
                          >
                            {startingAreaId === area.id ? 'Opening...' : 'Enter Area (Start Monitoring)'}
                            <ArrowRight className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* SECTION 2: Service Duty Stations (Statistics Not Required) */}
            {(areaFilterType === 'ALL' || areaFilterType === 'STATIONS') && (
              <div className="space-y-3 pt-2">
                <div className="flex items-center justify-between px-1">
                  <div>
                    <h3 className="text-sm font-bold uppercase tracking-wider text-[#332F2B] dark:text-[#F0E8DE] flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-[#71865A]" />
                      Service Duty Stations ({EXEMPT_DUTY_AREAS.length})
                    </h3>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {EXEMPT_DUTY_AREAS.map((area) => {
                    const matchingShiftsToday = dutyStatus.todayShifts.filter((s) => s.areaId === area.id);
                    const isCurrentShiftForArea = dutyStatus.currentShift?.areaId === area.id;
                    const isStationActive = activeStationDutyAreaId === area.id;
                    const isEntered = isStationActive;

                    return (
                      <div
                        key={`exempt-area-${area.id}`}
                        className={`sa-area-card literary-card literary-card-hover p-5 flex flex-col justify-between ${
                          isEntered
                            ? 'ring-2 ring-[#71865A]'
                            : isCurrentShiftForArea
                            ? 'ring-2 ring-[#E7B84B]'
                            : ''
                        } relative overflow-hidden`}
                      >
                        <div
                          className="h-1.5 w-full absolute top-0 left-0"
                          style={{ backgroundColor: area.color_hex }}
                        />
                        <div>
                          <div className="flex items-start justify-between gap-2 mb-1.5 pt-1">
                            <div className="flex items-center gap-2">
                              <span
                                className="w-3 h-3 rounded-full shrink-0"
                                style={{ backgroundColor: area.color_hex }}
                              />
                              <h2 className="font-heading font-bold text-lg text-[#332F2B] dark:text-[#F0E8DE]">
                                {area.name}
                              </h2>
                            </div>
                          </div>

                          {/* Dedicated Active Station Status Strip */}
                          <div className="mb-2.5">
                            {isEntered ? (
                              <div className="flex items-center justify-between text-xs font-medium px-3 py-1.5 rounded-xl border shadow-2xs bg-[#F1F5EE] dark:bg-[#182414] text-[#455436] dark:text-[#B2D898] border-[#71865A]/40">
                                <div className="flex items-center gap-2 truncate min-w-0 flex-1 mr-1.5">
                                  <span className="w-2 h-2 rounded-full shrink-0 bg-[#71865A] animate-pulse" />
                                  <span className="truncate">
                                    Active Monitoring · <strong>You are on duty</strong>
                                  </span>
                                </div>
                                <span className="text-[10px] uppercase font-bold font-stat shrink-0 ml-1.5 px-1.5 py-0.5 rounded border bg-white dark:bg-[#1A1613] text-[#71865A] border-[#C5D3B8]">
                                  Live
                                </span>
                              </div>
                            ) : isCurrentShiftForArea ? (
                              <div className="flex items-center justify-between text-xs font-medium px-3 py-1.5 rounded-xl border shadow-2xs bg-[#FEF9EC] dark:bg-[#2A2318] text-[#7D5B06] dark:text-[#E7B84B] border-[#E7B84B]">
                                <div className="flex items-center gap-2 truncate min-w-0 flex-1 mr-1.5">
                                  <span className="w-2 h-2 rounded-full shrink-0 bg-[#E7B84B] animate-pulse" />
                                  <span className="truncate font-semibold">
                                    Current Duty Area ({formatTimeSlotLabel(dutyStatus.currentShift!.startTime)} – {formatTimeSlotLabel(dutyStatus.currentShift!.endTime)})
                                  </span>
                                </div>
                                <span className="text-[10px] uppercase font-bold font-stat shrink-0 ml-1.5 px-1.5 py-0.5 rounded border bg-white dark:bg-[#1A1613] text-[#7D5B06] border-[#E7B84B]">
                                  Assigned Now
                                </span>
                              </div>
                            ) : matchingShiftsToday.length > 0 ? (
                              <div className="flex items-center justify-between text-xs text-[#6E665E] dark:text-[#A89887] bg-[#FAF5EE] dark:bg-[#25201B] px-3 py-1.5 rounded-xl border border-[#E6D7C3] dark:border-[#383028]">
                                <div className="flex items-center gap-2 truncate min-w-0 flex-1 mr-1.5">
                                  <Clock className="w-3 h-3 text-[#A83232] shrink-0" />
                                  <span className="truncate">
                                    Scheduled: {matchingShiftsToday.map((s) => `${formatTimeSlotLabel(s.startTime)} – ${formatTimeSlotLabel(s.endTime)}`).join(', ')}
                                  </span>
                                </div>
                                <span className="text-[10px] font-semibold text-[#8C827A] bg-white dark:bg-[#1A1613] px-1.5 py-0.5 rounded border border-[#E6D7C3] dark:border-[#383028]">
                                  Scheduled
                                </span>
                              </div>
                            ) : (
                              <div className="flex items-center justify-between text-xs text-[#6E665E] dark:text-[#A89887] bg-[#FAF5EE] dark:bg-[#25201B] px-3 py-1.5 rounded-xl border border-[#E6D7C3] dark:border-[#383028]">
                                <div className="flex items-center gap-2">
                                  <span className="w-2 h-2 rounded-full bg-[#D6C3A9]" />
                                  <span>Duty Station · Ready for Assignment</span>
                                </div>
                                <span className="text-[10px] font-semibold text-[#8C827A] bg-white dark:bg-[#1A1613] px-1.5 py-0.5 rounded border border-[#E6D7C3] dark:border-[#383028]">
                                  Open
                                </span>
                              </div>
                            )}
                          </div>

                          <div className="space-y-1.5 mb-4 pb-3 pt-1 border-t border-[#E6D7C3] dark:border-[#383028]">
                            <div className="flex items-center justify-between text-xs text-[#332F2B] dark:text-[#F0E8DE] font-stat pt-1">
                              <span className="flex items-center gap-1 text-[#7D5B06] dark:text-[#E7B84B] font-medium">
                                <CheckCircle2 className="w-3.5 h-3.5 text-[#71865A] shrink-0" />
                                Statistics not required
                              </span>
                              <span className="text-[#6E665E] dark:text-[#A89887]">
                                {matchingShiftsToday.length > 0 ? (
                                  <strong className="text-[#332F2B] dark:text-[#F0E8DE]">
                                    {formatTimeSlotLabel(matchingShiftsToday[0].startTime)} – {formatTimeSlotLabel(matchingShiftsToday[0].endTime)}
                                  </strong>
                                ) : (
                                  'Service Desk'
                                )}
                              </span>
                            </div>
                            <div className="w-full h-1.5 rounded-full bg-[#F5EBDD] dark:bg-[#25201B] overflow-hidden">
                              <div
                                className="h-full rounded-full transition-all"
                                style={{
                                  width: isEntered ? '100%' : '0%',
                                  backgroundColor: isEntered ? '#71865A' : area.color_hex,
                                }}
                              />
                            </div>
                          </div>
                        </div>

                        {isEntered ? (
                          <div className="flex items-center gap-2">
                            <div className="flex-1 h-10 px-3 rounded-xl bg-[#F1F5EE] dark:bg-[#182414] border border-[#71865A]/40 text-[#455436] dark:text-[#B2D898] text-xs font-semibold flex items-center justify-center gap-1.5">
                              <Radio className="w-4 h-4 text-[#71865A] animate-pulse" />
                              <span>Active Monitoring · Entered</span>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleLeaveStationArea(area)}
                              className="h-10 px-3.5 rounded-xl bg-white dark:bg-[#1A1613] hover:bg-[#FDF3F3] dark:hover:bg-[#332020] border border-[#E6D7C3] dark:border-[#383028] hover:border-[#A83232]/40 text-[#6E665E] dark:text-[#A89887] hover:text-[#A83232] dark:hover:text-[#E25D5D] text-xs font-semibold transition cursor-pointer"
                              title="Leave this station"
                            >
                              Leave
                            </button>
                          </div>
                        ) : isLockedByAnotherArea(area.id) ? (
                          <button
                            type="button"
                            disabled
                            title={`Only one area can be monitored at a time. Exit ${currentEnteredAreaName} first.`}
                            className="w-full h-10 px-4 rounded-xl bg-[#FAF5EE] dark:bg-[#25201B] border border-[#E6D7C3] dark:border-[#383028] text-[#8C7F72] dark:text-[#8E8275] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-not-allowed opacity-80"
                          >
                            <Lock className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate">Exit {currentEnteredAreaName} First</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleEnterStationArea(area)}
                            className="w-full h-10 px-4 rounded-xl bg-gradient-to-r from-[#71865A] via-[#5E704A] to-[#4B5A3B] hover:from-[#5E704A] hover:to-[#3E4A31] text-white text-xs font-semibold transition flex items-center justify-center gap-1.5 cursor-pointer shadow-sm shadow-[#71865A]/20"
                          >
                            <span>Enter Area {matchingShiftsToday.length > 0 ? '(Mark Assignment)' : ''}</span>
                            <ArrowRight className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Bottom Row: Recent Submissions + Daily Activity */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-7 literary-card p-5">
              <div className="flex items-center justify-between mb-3 pb-2.5 border-b border-[#E6D7C3]">
                <h3 className="text-base font-heading font-bold text-[#332F2B]">
                  Recent Submissions Today
                </h3>
                <button
                  type="button"
                  onClick={() => setViewMode('history')}
                  className="text-xs font-semibold text-[#A83232] hover:underline cursor-pointer"
                >
                  View archive →
                </button>
              </div>

              {todayRecords.length === 0 ? (
                <p className="text-xs text-[#6E665E] py-6 text-center">No submissions today yet.</p>
              ) : (
                <div className="divide-y divide-[#E6D7C3]/60">
                  {[...todayRecords]
                    .sort((a, b) => b.recorded_at.localeCompare(a.recorded_at))
                    .slice(0, 6)
                    .map((r) => {
                      const area = areaById.get(r.area_id);
                    return (
                        <div key={r.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-2 min-w-0 flex-1 truncate">
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: area?.color_hex || '#A83232' }}
                            />
                            <span className="font-semibold text-[#332F2B] truncate">{area?.name}</span>
                            <span className="text-[#6E665E] font-stat text-[11px] shrink-0">
                              {formatSlotRangeLabel(r.time_slot)}
                            </span>
                            {isRecordPendingSync(r, profile.id) && (
                              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300 shrink-0">
                                Pending Sync
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="font-stat font-bold text-[#332F2B] whitespace-nowrap">
                              {r.occupancy_count} students
                            </span>
                            {!getSlotCalendarRestriction(r.record_date, r.time_slot).isBlocked && (
                              <button
                                type="button"
                                onClick={() => openEditRecordModal(r)}
                                className="px-2.5 py-1 rounded-lg border border-[#E6D7C3] bg-[#FFFFFF] hover:bg-[#A83232] hover:border-[#A83232] hover:text-[#FFFFFF] text-[#332F2B] font-semibold inline-flex items-center gap-1 transition cursor-pointer"
                              >
                                <Edit3 className="w-3 h-3" />
                                Edit
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                </div>
              )}
            </div>

            <div className="lg:col-span-5 literary-card p-5">
              <h3 className="text-base font-heading font-bold text-[#332F2B] mb-3 pb-2.5 border-b border-[#E6D7C3]">
                Your Daily Activity
              </h3>
              {myActivityLogs.length === 0 ? (
                <p className="text-xs text-[#6E665E] py-6 text-center">No activity logged yet.</p>
              ) : (
                <div className="space-y-2.5 max-h-60 overflow-y-auto">
                  {myActivityLogs.slice(0, 6).map((log) => (
                    <div
                      key={log.id}
                      className="text-xs pb-2.5 border-b border-[#E6D7C3]/60 last:border-0"
                    >
                      <div className="text-[#332F2B]">{log.description}</div>
                      <div className="text-[11px] text-[#6E665E] mt-0.5 font-stat">
                        {formatTimestampPHT(log.created_at)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================
          VIEW: DEDICATED ASSIGNED DUTY SCHEDULE (CONFIGURED BY LIBRARIANS)
      =================================================================== */}
      {viewMode === 'schedule' && (
        <div className="space-y-6 animate-literary-fade">
          <div className="literary-card p-4 sm:p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-3 border-b border-[#E6D7C3] dark:border-[#383028]">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-[#FDF3F3] dark:bg-[#2D1414] border border-[#E8BDBD] dark:border-[#5C2424] flex items-center justify-center text-[#A83232] dark:text-[#E25D5D] shrink-0 shadow-2xs">
                  <CalendarClock className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-base font-heading font-bold text-[#332F2B] dark:text-[#F0E8DE]">
                      Weekly Area Rotations
                    </h3>
                    <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#FAF5EE] dark:bg-[#2C2210] text-[#7D5B06] dark:text-[#F5D075] border border-[#E7B84B]/60">
                      Librarian Assigned
                    </span>
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="px-3 py-1.5 rounded-xl bg-[#FAF5EE] dark:bg-[#241E18] text-[#332F2B] dark:text-[#F0E8DE] border border-[#D6C3A9] dark:border-[#383028] text-xs font-medium font-stat">
                  Today: <strong>{dutyStatus.todayDayName || getDayNameForDate(todayDate)}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => setViewMode('areas')}
                  className="px-3.5 py-1.5 rounded-xl bg-white dark:bg-[#241E18] hover:bg-[#F5EBDD] dark:hover:bg-[#332B23] border border-[#D6C3A9] dark:border-[#383028] text-[#332F2B] dark:text-[#F0E8DE] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition shrink-0 shadow-2xs"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Back to Library Areas
                </button>
              </div>
            </div>

            {renderAssignedScheduleContent()}
          </div>
        </div>
      )}

      {/* ===================================================================
          VIEW 2: ACTIVE AREA MONITORING SESSION
      =================================================================== */}
      {viewMode === 'session' && myActiveSession && activeArea && (
        <div className="max-w-4xl mx-auto space-y-5 animate-literary-fade">
          {/* Quick Area Header & Exit Bar */}
          <div className="literary-card p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <span
                className="w-3 h-11 rounded-full shrink-0"
                style={{ backgroundColor: activeArea.color_hex }}
              />
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-xl font-heading font-bold text-[#332F2B]">
                    {activeArea.name}
                  </h2>
                  <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-[#F1F5EE] text-[#455436] border border-[#71865A]/40">
                    Active Session
                  </span>
                </div>
                <p className="text-xs text-[#6E665E] font-stat">
                  {myActiveSession.records_submitted} count(s) submitted ·{' '}
                  {(() => {
                    const othersInArea = activeSessions.filter(
                      (s) => s.area_id === activeArea.id && s.user_id !== profile.id
                    );
                    const uniqueOthers = Array.from(
                      new Map(othersInArea.map((s) => [s.user_id, s])).values()
                    );
                    if (uniqueOthers.length > 0) {
                      return (
                        <span>
                          Active Monitors: <strong className="text-[#332F2B] dark:text-[#FFFFFF]">You ({profile.full_name})</strong>
                          {uniqueOthers.map((o) => (
                            <React.Fragment key={o.id || o.user_id}>
                              , <strong className="text-[#332F2B] dark:text-[#FFFFFF]">{o.user_name}</strong>
                            </React.Fragment>
                          ))}
                        </span>
                      );
                    }
                    return (
                      <span>
                        Active Monitor: <strong className="text-[#332F2B] dark:text-[#FFFFFF]">{profile.full_name} (You)</strong>
                      </span>
                    );
                  })()}
                </p>
              </div>
            </div>

            <button
              type="button"
              disabled={exitingSession}
              onClick={handleExitArea}
              className="h-10 px-4 rounded-xl bg-[#A83232] hover:bg-[#8E2828] text-[#FFFFFF] text-xs font-semibold transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <ArrowLeft className="w-4 h-4" />
              {exitingSession ? 'Exiting...' : 'Exit Area'}
            </button>
          </div>

          {/* Today's 30-Min Slots Grid */}
          <div className="literary-card p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-4 pb-3 border-b border-[#E6D7C3] dark:border-[#383028]">
              <div>
                <h3 className="text-base font-heading font-bold text-[#332F2B] dark:text-[#FFFFFF]">
                  Today&apos;s 30-Minute Schedule — {activeArea.name}
                </h3>
                <p className="text-xs text-[#6E665E] dark:text-[#A89C8F]">
                  Click on any completed pending interval to record its student count.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#6E665E] dark:text-[#A89C8F]">
                <span className="flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-[#71865A]" /> Completed & Saved
                </span>
                <span className="flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-amber-500" /> Saved Locally (Pending Sync)
                </span>
                <span className="flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-[#A83232]" /> Completed & Pending
                </span>
                <span className="flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-[#E7B84B]" /> Interval In Progress
                </span>
                <span className="flex items-center gap-1">
                  <Lock className="w-2.5 h-2.5 text-[#A83232]" /> Suspended / Closed
                </span>
              </div>
            </div>

            {todayWholeDaySuspension.isBlocked && (
              <div className="mb-4 p-3.5 rounded-xl bg-[#FDF3F3] dark:bg-[#2D1616] border border-[#E8BDBD] dark:border-[#6B2A2A] flex items-center gap-3 text-xs text-[#A83232] dark:text-[#F5A3A3]">
                <Lock className="w-4 h-4 shrink-0" />
                <div>
                  <strong className="font-semibold">
                    Statistics Entry Disabled Today ({todayWholeDaySuspension.reasonTitle}):
                  </strong>{' '}
                  {todayWholeDaySuspension.reasonMessage}
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5">
              {timeSlots.map((slot) => {
                const rec = todayLookup.byAreaSlot.get(`${activeArea.id}|${slot.value}`);
                const slotRestriction = getSlotCalendarRestriction(todayDate, slot.value);
                const isSlotSuspended = slotRestriction.isBlocked;
                const isUnderway =
                  !isSlotSuspended &&
                  intervalCountdown.isOperatingHours &&
                  slot.value === intervalCountdown.underwaySlot;
                const isCompleted = isSlotCompleted(slot.value, intervalCountdown.totalMinutes, timeSlots);
                const isPendingSubmission = !rec && !isSlotSuspended && isCompleted;
                const isCurrent = !isSlotSuspended && slot.value === effectiveTargetSlot;
                const isSlotPendingSync = rec ? isRecordPendingSync(rec, profile.id) : false;

                return (
                  <div
                    key={slot.value}
                    onClick={() => {
                      if (isSlotSuspended) {
                        showToast('error', slotRestriction.reasonMessage);
                      } else if (rec) {
                        openEditRecordModal(rec);
                      } else if (isPendingSubmission) {
                        setSelectedCompletedSlot(slot.value);
                        openMissingSlotModal(activeArea, slot.value, todayDate);
                      } else if (isUnderway) {
                        showToast('error', `Interval ${slot.rangeLabel || slot.label} is currently underway. Headcount entry automatically unlocks at ${getSlotEndTimeLabel(slot.value, timeSlots)}.`);
                      } else {
                        showToast('error', `Upcoming interval. Headcounts can only be recorded once completed at ${getSlotEndTimeLabel(slot.value, timeSlots)}.`);
                      }
                    }}
                    title={isSlotSuspended ? slotRestriction.reasonMessage : undefined}
                    className={`p-3 rounded-xl border text-xs transition flex flex-col justify-between gap-2 ${
                      isSlotSuspended
                        ? 'bg-stone-100/80 dark:bg-[#191512] border-stone-300/80 dark:border-[#383028] opacity-70 cursor-not-allowed'
                        : rec
                        ? isSlotPendingSync
                          ? 'bg-[#FEF9EC] dark:bg-[#2C2210] border-[#E7B84B] cursor-pointer'
                          : 'bg-[#F1F5EE] dark:bg-[#1E2B1E] border-[#71865A]/40 cursor-pointer'
                        : isPendingSubmission
                        ? isCurrent
                          ? 'bg-[#FDF3F3] dark:bg-[#2D1616] border-[#A83232] ring-2 ring-[#A83232]/30 cursor-pointer'
                          : 'bg-[#FDF3F3] dark:bg-[#2D1616] border-[#A83232]/50 cursor-pointer'
                        : isUnderway
                        ? 'bg-[#FEF9EC] dark:bg-[#251D0F] border-[#E7B84B] cursor-pointer'
                        : 'bg-[#FFFFFF] dark:bg-[#1E1914] border-[#E6D7C3] dark:border-[#383028] opacity-75 cursor-pointer'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-stat font-semibold text-[#332F2B] dark:text-[#FFFFFF]">
                        {formatSlotRangeLabel(slot.value, timeSlots)}
                      </span>
                      {isSlotSuspended ? (
                        <span className="text-[10px] font-bold text-[#A83232] dark:text-[#F5A3A3] font-stat uppercase inline-flex items-center gap-1">
                          <Lock className="w-3 h-3" />
                          Suspended
                        </span>
                      ) : rec ? (
                        isSlotPendingSync ? (
                          <span
                            className="text-[9px] font-bold text-[#7D5B06] dark:text-[#F5D075] bg-white/80 dark:bg-[#1E1914] px-1.5 py-0.5 rounded-full border border-[#E7B84B]/60 inline-flex items-center gap-1"
                            title="Saved locally on device — waiting to synchronize"
                          >
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                            Pending Sync
                          </span>
                        ) : (
                          <span title="Synchronized" className="inline-flex">
                            <CheckCircle2 className="w-3.5 h-3.5 text-[#71865A]" />
                          </span>
                        )
                      ) : isPendingSubmission ? (
                        <span className="text-[10px] font-bold text-[#A83232] font-stat uppercase">
                          Due Now
                        </span>
                      ) : isUnderway ? (
                        <span className="text-[10px] font-bold text-[#7D5B06] dark:text-[#F5D075] font-stat uppercase flex items-center gap-1">
                          <Clock className="w-3 h-3 text-[#E7B84B]" />
                          Underway
                        </span>
                      ) : (
                        <span className="text-[10px] text-[#6E665E] dark:text-[#A89C8F] font-stat">Upcoming</span>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-2 mt-0.5">
                      {rec ? (
                        <span
                          className="font-stat font-bold text-sm text-[#332F2B] dark:text-[#FFFFFF] inline-flex items-center gap-1.5 flex-wrap"
                          title={
                            getRecordFacultyCount(rec) > 0
                              ? `${rec.occupancy_count} students, ${getRecordFacultyCount(rec)} faculty`
                              : `${rec.occupancy_count} students`
                          }
                        >
                          {rec.occupancy_count}
                          <Users className="w-3.5 h-3.5 text-[#6E665E]" />
                          {getRecordFacultyCount(rec) > 0 && (
                            <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-md bg-[#FEF9EC] dark:bg-[#332512] text-[#7D5B06] dark:text-[#F5D075] border border-[#E7B84B]/50">
                              +{getRecordFacultyCount(rec)} fac
                            </span>
                          )}
                        </span>
                      ) : isSlotSuspended ? (
                        <span className="font-stat text-[11px] font-medium text-[#6E665E] dark:text-[#A6998C] truncate">
                          {slotRestriction.reasonTitle}
                        </span>
                      ) : isPendingSubmission ? (
                        <span className="font-stat text-[11px] font-bold text-[#A83232]">
                          Ready to log
                        </span>
                      ) : isUnderway ? (
                        <span className="font-stat text-[11px] font-semibold text-[#7D5B06] dark:text-[#F5D075]">
                          Unlocks {getSlotEndTimeLabel(slot.value, timeSlots)}
                        </span>
                      ) : (
                        <span className="font-stat font-bold text-sm text-[#6E665E]">—</span>
                      )}

                      {rec && !isSlotSuspended ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openEditRecordModal(rec);
                          }}
                          className="px-2 py-1 rounded-lg bg-[#FFFFFF] dark:bg-[#1E1914] border border-[#E6D7C3] dark:border-[#383028] hover:bg-[#A83232] hover:border-[#A83232] hover:text-[#FFFFFF] text-[#332F2B] dark:text-[#F0E8DE] text-[11px] font-semibold inline-flex items-center gap-1 transition cursor-pointer shadow-2xs"
                          title={`Edit ${formatSlotRangeLabel(slot.value, timeSlots)} occupancy count`}
                        >
                          <Edit3 className="w-3 h-3" />
                          Edit Count
                        </button>
                      ) : isPendingSubmission ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedCompletedSlot(slot.value);
                            openMissingSlotModal(activeArea, slot.value, todayDate);
                          }}
                          className="px-2.5 py-1 rounded-md bg-[#A83232] hover:bg-[#8E2828] text-white text-[10px] font-semibold cursor-pointer shadow-2xs transition inline-flex items-center gap-1"
                          title={`Log headcount for ${formatSlotRangeLabel(slot.value, timeSlots)}`}
                        >
                          Log Now
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================
          VIEW 3: MY RECORDS & MISSING INTERVALS
      =================================================================== */}
      {viewMode === 'history' && (
        <div className="space-y-5 animate-literary-fade">
          {/* Missing Intervals Today Banner */}
          {todayMissingList.length > 0 && (
            <div className="p-4 rounded-xl bg-[#FDF3F3] dark:bg-[#2D1616] border border-[#A83232]/40 shadow-2xs">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <div className="flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#A83232] animate-pulse" />
                  <h3 className="font-heading font-bold text-sm text-[#A83232] dark:text-[#F5A3A3]">
                    Missing / Unrecorded Intervals Today ({todayMissingList.length})
                  </h3>
                </div>
                <span className="text-xs text-[#6E665E] dark:text-[#A89C8F]">
                  Click Log Now to record any missed interval
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
                {todayMissingList.map((m) => (
                  <div
                    key={`${m.area.id}|${m.slot}`}
                    className="p-3 rounded-xl border border-[#E6D7C3] dark:border-[#383028] bg-white dark:bg-[#1E1914] flex items-center justify-between gap-2 shadow-2xs"
                  >
                    <div>
                      <span className="text-xs font-bold text-[#332F2B] dark:text-[#FFFFFF] block">
                        {m.area.name}
                      </span>
                      <span className="text-[11px] font-stat text-[#A83232] dark:text-[#E25D5D] font-semibold">
                        {formatSlotRangeLabel(m.slot)}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => openMissingSlotModal(m.area, m.slot, todayDate)}
                      className="px-2.5 py-1 rounded-lg bg-[#A83232] hover:bg-[#8E2828] text-white text-xs font-semibold cursor-pointer shadow-2xs transition shrink-0"
                    >
                      Log Now
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Filter Bar */}
          <div className="literary-card p-4 flex flex-wrap items-end gap-3">
            <div>
              <label className="block text-[11px] font-semibold text-[#6E665E] mb-1">From</label>
              <input
                type="date"
                value={historyStartDate}
                onChange={(e) => setHistoryStartDate(e.target.value)}
                className="h-9 px-3 rounded-xl bg-[#FFFFFF] border border-[#E6D7C3] text-xs font-stat focus:outline-none focus:ring-2 focus:ring-[#A83232]/20 focus:border-[#A83232]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[#6E665E] mb-1">To</label>
              <input
                type="date"
                value={historyEndDate}
                onChange={(e) => setHistoryEndDate(e.target.value)}
                className="h-9 px-3 rounded-xl bg-[#FFFFFF] border border-[#E6D7C3] text-xs font-stat focus:outline-none focus:ring-2 focus:ring-[#A83232]/20 focus:border-[#A83232]"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[#6E665E] mb-1">Area</label>
              <select
                value={historyAreaFilter}
                onChange={(e) =>
                  setHistoryAreaFilter(e.target.value === 'ALL' ? 'ALL' : Number(e.target.value))
                }
                className="h-9 px-3 rounded-xl bg-[#FFFFFF] border border-[#E6D7C3] text-xs focus:outline-none focus:ring-2 focus:ring-[#A83232]/20 focus:border-[#A83232]"
              >
                <option value="ALL">All Areas</option>
                {sortedAreas.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex-1 min-w-[160px]">
              <label className="block text-[11px] font-semibold text-[#6E665E] mb-1">Search</label>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#6E665E] absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={historySearch}
                  onChange={(e) => {
                    setHistorySearch(e.target.value);
                    setHistoryPage(1);
                  }}
                  placeholder="Area, time, note..."
                  className="w-full h-9 pl-8 pr-3 rounded-xl bg-[#FFFFFF] border border-[#E6D7C3] text-xs focus:outline-none focus:ring-2 focus:ring-[#A83232]/20 focus:border-[#A83232]"
                />
              </div>
            </div>
            <label className="inline-flex items-center gap-1.5 text-xs text-[#332F2B] py-2 cursor-pointer">
              <input
                type="checkbox"
                checked={historyOnlyMine}
                onChange={(e) => {
                  setHistoryOnlyMine(e.target.checked);
                  setHistoryPage(1);
                }}
              />
              Only my records
            </label>
            <button
              type="button"
              onClick={loadHistoryRecords}
              className="h-9 px-4 rounded-xl bg-[#A83232] hover:bg-[#8E2828] text-[#FFFFFF] text-xs font-semibold cursor-pointer"
            >
              Filter
            </button>
          </div>

          {/* Table with Pagination */}
          <div className="literary-card overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#E6D7C3] flex items-center justify-between">
              <h2 className="text-base font-heading font-bold text-[#332F2B]">
                Submitted Occupancy Records (<span className="font-stat">{filteredHistory.length}</span>)
              </h2>
              <span className="text-xs text-[#6E665E]">All edits are logged in Activity Logs</span>
            </div>

            {loadingHistory ? (
              <div className="p-10 text-center text-xs text-[#6E665E]">Loading records...</div>
            ) : filteredHistory.length === 0 ? (
              <div className="p-10 text-center text-xs text-[#6E665E]">No records found.</div>
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#FAF5EE] border-b border-[#E6D7C3] text-[#332F2B]">
                      <tr>
                        <th className="py-3 px-4 font-semibold">Date</th>
                        <th className="py-3 px-4 font-semibold">Time Slot</th>
                        <th className="py-3 px-4 font-semibold">Library Area</th>
                        <th className="py-3 px-4 font-semibold">Count</th>
                        <th className="py-3 px-4 font-semibold">Status</th>
                        <th className="py-3 px-4 font-semibold">Recorded By</th>
                        <th className="py-3 px-4 font-semibold">Note</th>
                        <th className="py-3 px-4 font-semibold text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E6D7C3]/60">
                      {pagedHistory.map((rec) => {
                        const area = areaById.get(rec.area_id);
                      return (
                          <tr key={rec.id} className="hover:bg-[#FAF5EE]/70">
                            <td className="py-2.5 px-4 font-stat font-medium text-[#332F2B] whitespace-nowrap">
                              {formatShortDate(rec.record_date)} ({getDayOfWeekName(rec.record_date)})
                            </td>
                            <td className="py-2.5 px-4 font-stat font-semibold text-[#A83232] whitespace-nowrap">
                              {formatSlotRangeLabel(rec.time_slot)}
                            </td>
                            <td className="py-2.5 px-4 whitespace-nowrap">
                              <span className="inline-flex items-center gap-1.5 font-medium text-[#332F2B]">
                                <span
                                  className="w-2 h-2 rounded-full"
                                  style={{ backgroundColor: area?.color_hex || '#A83232' }}
                                />
                                {area?.name}
                              </span>
                            </td>
                            <td className="py-2.5 px-4 font-stat">
                              {inlineEditId === rec.id ? (
                                <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                                  <button
                                    type="button"
                                    onClick={() => setInlineEditCount((c) => Math.max(0, c - 5))}
                                    className="px-1.5 h-7 rounded-lg border border-[#D6C3A9] bg-white hover:bg-[#F5EBDD] text-[#332F2B] font-bold text-[11px] font-stat cursor-pointer shadow-2xs"
                                    title="Subtract 5"
                                  >
                                    -5
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setInlineEditCount((c) => Math.max(0, c - 1))}
                                    className="w-7 h-7 rounded-lg border border-[#D6C3A9] bg-white hover:bg-[#F5EBDD] flex items-center justify-center text-[#332F2B] font-bold text-xs cursor-pointer shadow-2xs"
                                    title="Decrease count"
                                  >
                                    <Minus className="w-3 h-3" />
                                  </button>
                                  <input
                                    type="number"
                                    min={0}
                                    max={2000}
                                    autoFocus
                                    value={inlineEditCount}
                                    onChange={(e) => setInlineEditCount(Math.max(0, Number(e.target.value)))}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') handleSaveInlineCount(rec.id, inlineEditCount);
                                      if (e.key === 'Escape') setInlineEditId(null);
                                    }}
                                    className="w-16 h-7 text-center rounded-lg border-2 border-[#A83232] font-stat font-bold text-sm bg-white text-[#332F2B] focus:outline-none"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => setInlineEditCount((c) => Math.min(2000, c + 1))}
                                    className="w-7 h-7 rounded-lg border border-[#D6C3A9] bg-white hover:bg-[#F5EBDD] flex items-center justify-center text-[#332F2B] font-bold text-xs cursor-pointer shadow-2xs"
                                    title="Increase count"
                                  >
                                    <Plus className="w-3 h-3" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setInlineEditCount((c) => Math.min(2000, c + 5))}
                                    className="px-1.5 h-7 rounded-lg border border-[#D6C3A9] bg-white hover:bg-[#F5EBDD] text-[#A83232] font-bold text-[11px] font-stat cursor-pointer shadow-2xs"
                                    title="Add 5"
                                  >
                                    +5
                                  </button>
                                  <button
                                    type="button"
                                    disabled={savingInline}
                                    onClick={() => handleSaveInlineCount(rec.id, inlineEditCount)}
                                    className="px-2 h-7 rounded-lg bg-[#71865A] hover:bg-[#5E704A] text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer transition shadow-2xs disabled:opacity-50"
                                    title="Save student count"
                                  >
                                    <Check className="w-3.5 h-3.5" />
                                    Save
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setInlineEditId(null)}
                                    className="w-7 h-7 rounded-lg border border-[#D6C3A9] bg-white hover:bg-[#F5EBDD] flex items-center justify-center text-[#6E665E] cursor-pointer"
                                    title="Cancel"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              ) : (
                                <div className="inline-flex items-center gap-1.5 group flex-wrap">
                                  <span className="font-bold text-[#332F2B] text-sm">
                                    {rec.occupancy_count}
                                  </span>
                                  {getRecordFacultyCount(rec) > 0 && (
                                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-md bg-[#FEF9EC] dark:bg-[#332512] text-[#7D5B06] dark:text-[#F5D075] border border-[#E7B84B]/50 whitespace-nowrap">
                                      +{getRecordFacultyCount(rec)} faculty
                                    </span>
                                  )}
                                  {!getSlotCalendarRestriction(rec.record_date, rec.time_slot).isBlocked && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setInlineEditId(rec.id);
                                        setInlineEditCount(rec.occupancy_count);
                                      }}
                                      className="opacity-70 group-hover:opacity-100 p-1 rounded-md text-[#A83232] hover:bg-[#FAF5EE] transition cursor-pointer"
                                      title="Directly edit count inline"
                                    >
                                      <Edit3 className="w-3 h-3" />
                                    </button>
                                  )}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-4 whitespace-nowrap">
                              {isRecordPendingSync(rec, profile.id) ? (
                                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300 inline-flex items-center gap-1">
                                  <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                                  Saved Locally · Pending Sync
                                </span>
                              ) : rec.is_corrected ? (
                                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#FEF9EC] text-[#7D5B06] border border-[#E7B84B]/60 inline-flex items-center gap-1">
                                  Edited · Synced
                                </span>
                              ) : (
                                <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#F1F5EE] text-[#455436] border border-[#71865A]/40 inline-flex items-center gap-1">
                                  Completed · Synced
                                </span>
                              )}
                            </td>
                            <td className="py-2.5 px-4 text-[#332F2B] whitespace-nowrap">{rec.recorded_by_name}</td>
                            <td className="py-2.5 px-4 text-[#6E665E]">{getCleanRecordNotes(rec.notes) || '—'}</td>
                            <td className="py-2.5 px-4 text-right whitespace-nowrap">
                              <div className="inline-flex items-center justify-end gap-1.5">
                                {inlineEditId === rec.id ? (
                                  <button
                                    type="button"
                                    onClick={() => setInlineEditId(null)}
                                    className="px-2.5 py-1 rounded-lg border border-[#E6D7C3] bg-white hover:bg-[#F5EBDD] text-[#6E665E] font-semibold text-xs cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                ) : getSlotCalendarRestriction(rec.record_date, rec.time_slot).isBlocked ? (
                                  <span className="text-[11px] font-semibold text-[#8C7F72] inline-flex items-center gap-1">
                                    <Lock className="w-3 h-3" />
                                    Suspended
                                  </span>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setInlineEditId(rec.id);
                                        setInlineEditCount(rec.occupancy_count);
                                      }}
                                      className="px-2.5 py-1 rounded-lg border border-[#D6C3A9] bg-white hover:bg-[#F5EBDD] text-[#332F2B] font-semibold text-xs inline-flex items-center gap-1 cursor-pointer transition shadow-2xs"
                                    >
                                      <Edit3 className="w-3 h-3 text-[#A83232]" />
                                      Edit Count
                                    </button>
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Pagination Bar */}
                <div className="px-5 py-3 border-t border-[#E6D7C3] bg-[#FAF5EE]/50 flex flex-wrap items-center justify-between gap-2 text-xs text-[#6E665E]">
                  <span className="font-stat">
                    Showing {(historyPage - 1) * PAGE_SIZE + 1}–
                    {Math.min(historyPage * PAGE_SIZE, filteredHistory.length)} of{' '}
                    {filteredHistory.length}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={historyPage <= 1}
                      onClick={() => setHistoryPage((p) => Math.max(1, p - 1))}
                      className="px-2.5 py-1 rounded-lg border border-[#E6D7C3] bg-[#FFFFFF] hover:bg-[#F5EBDD] text-[#332F2B] font-semibold disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                      Prev
                    </button>
                    <span className="px-2 font-stat font-semibold text-[#332F2B]">
                      Page {historyPage} of {totalHistoryPages}
                    </span>
                    <button
                      type="button"
                      disabled={historyPage >= totalHistoryPages}
                      onClick={() => setHistoryPage((p) => Math.min(totalHistoryPages, p + 1))}
                      className="px-2.5 py-1 rounded-lg border border-[#E6D7C3] bg-[#FFFFFF] hover:bg-[#F5EBDD] text-[#332F2B] font-semibold disabled:opacity-40 inline-flex items-center gap-1 cursor-pointer"
                    >
                      Next
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* ===================================================================
          VIOLATORS LOGBOOK & 1-HOUR COUNTDOWN TIMERS
      =================================================================== */}
      {viewMode === 'violators' && (
        <div className="space-y-6 animate-literary-fade">
          <ViolatorsLogbook
            mode="student_assistant"
            profile={profile}
            onRecordCountChange={setActiveViolatorsCount}
          />
        </div>
      )}

      {/* ===================================================================
          MODAL 1: EDIT EXISTING OCCUPANCY RECORD
      =================================================================== */}
      {editingRecord && createPortal(
        <div className="fixed inset-0 z-[9999] bg-[#332F2B]/65 dark:bg-black/80 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-4 animate-literary-fade overflow-y-auto">
          <div ref={editModalRef} className="literary-card shadow-2xl max-w-md w-full p-4 sm:p-6 max-h-[92vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-2 mb-4">
              <div>
                <h3 className="text-base sm:text-lg font-heading font-bold text-[#332F2B]">
                  Edit Occupancy Count
                </h3>
                <p className="text-xs text-[#6E665E] mt-0.5 font-stat">
                  {areaById.get(editingRecord.area_id)?.name} ·{' '}
                  {formatShortDate(editingRecord.record_date)} at{' '}
                  {formatSlotRangeLabel(editingRecord.time_slot)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingRecord(null)}
                className="p-1.5 rounded-lg hover:bg-[#F5EBDD] text-[#6E665E] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveEditedRecord} className="space-y-4">
              <div className="p-3 rounded-xl bg-[#F5EBDD] dark:bg-[#25201A] text-xs text-[#332F2B] dark:text-[#F0E8DE] flex justify-between items-center gap-2">
                <span>Current recorded count:</span>
                <strong className="font-stat text-sm">
                  {editingRecord.occupancy_count} students
                  {getRecordFacultyCount(editingRecord) > 0 &&
                    ` · ${getRecordFacultyCount(editingRecord)} faculty`}
                </strong>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#332F2B] dark:text-[#F0E8DE] mb-1.5">
                  Observed Student Headcount
                </label>
                <div className="flex items-center gap-1 sm:gap-1.5 max-w-full">
                  <button
                    type="button"
                    onClick={() => setEditCount((c) => Math.max(0, c - 5))}
                    className="h-9 sm:h-10 px-2 sm:px-2.5 rounded-xl border border-[#E6D7C3] dark:border-[#383028] bg-[#FFFFFF] dark:bg-[#1E1914] hover:bg-[#F5EBDD] dark:hover:bg-[#2A231C] text-[#332F2B] dark:text-[#F0E8DE] font-bold text-xs font-stat cursor-pointer transition shadow-2xs shrink-0"
                    title="Subtract 5"
                  >
                    -5
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditCount((c) => Math.max(0, c - 1))}
                    className="w-8 sm:w-10 h-9 sm:h-10 rounded-xl border border-[#E6D7C3] dark:border-[#383028] bg-[#FFFFFF] dark:bg-[#1E1914] hover:bg-[#F5EBDD] dark:hover:bg-[#2A231C] flex items-center justify-center text-[#332F2B] dark:text-[#F0E8DE] cursor-pointer transition shadow-2xs shrink-0"
                    title="Subtract 1"
                  >
                    <Minus className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                  </button>
                  <input
                    type="number"
                    min={0}
                    max={2000}
                    required
                    value={editCount}
                    onChange={(e) => setEditCount(Math.max(0, Number(e.target.value)))}
                    className="flex-1 max-w-[80px] sm:max-w-[100px] h-9 sm:h-10 text-center rounded-xl bg-[#FFFFFF] dark:bg-[#1E1914] border border-[#E6D7C3] dark:border-[#383028] text-[#332F2B] dark:text-[#F0E8DE] font-stat font-bold text-lg sm:text-xl focus:outline-none focus:ring-2 focus:ring-[#A83232]/20 focus:border-[#A83232]"
                  />
                  <button
                    type="button"
                    onClick={() => setEditCount((c) => Math.min(2000, c + 1))}
                    className="w-8 sm:w-10 h-9 sm:h-10 rounded-xl border border-[#E6D7C3] dark:border-[#383028] bg-[#FFFFFF] dark:bg-[#1E1914] hover:bg-[#F5EBDD] dark:hover:bg-[#2A231C] flex items-center justify-center text-[#332F2B] dark:text-[#F0E8DE] cursor-pointer transition shadow-2xs shrink-0"
                    title="Add 1"
                  >
                    <Plus className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditCount((c) => Math.min(2000, c + 5))}
                    className="h-9 sm:h-10 px-2 sm:px-2.5 rounded-xl border border-[#E6D7C3] dark:border-[#383028] bg-[#FFFFFF] dark:bg-[#1E1914] hover:bg-[#F5EBDD] dark:hover:bg-[#2A231C] text-[#A83232] dark:text-[#E25D5D] font-bold text-xs font-stat cursor-pointer transition shadow-2xs shrink-0"
                    title="Add 5"
                  >
                    +5
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditCount((c) => Math.min(2000, c + 10))}
                    className="h-9 sm:h-10 px-2 sm:px-2.5 rounded-xl border border-[#E6D7C3] dark:border-[#383028] bg-[#FFFFFF] dark:bg-[#1E1914] hover:bg-[#F5EBDD] dark:hover:bg-[#2A231C] text-[#A83232] dark:text-[#E25D5D] font-bold text-xs font-stat cursor-pointer transition shadow-2xs shrink-0"
                    title="Add 10"
                  >
                    +10
                  </button>
                </div>

                {/* Quick Presets */}
                <div className="flex flex-wrap items-center gap-1.5 font-stat mt-2">
                  {[0, 5, 10, 20, 35].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setEditCount(preset)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition cursor-pointer ${
                        editCount === preset
                          ? 'bg-[#A83232] text-white border-[#A83232]'
                          : 'bg-white text-[#332F2B] border-[#E6D7C3] hover:bg-[#FAF5EE]'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                  {(() => {
                    const areaObj = areaById.get(editingRecord.area_id);
                    if (areaObj && areaObj.capacity > 0) {
                      return (
                        <button
                          type="button"
                          onClick={() => setEditCount(areaObj.capacity)}
                          className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition cursor-pointer ${
                            editCount === areaObj.capacity
                              ? 'bg-[#A83232] text-white border-[#A83232]'
                              : 'bg-white text-[#332F2B] border-[#E6D7C3] hover:bg-[#FAF5EE]'
                          }`}
                        >
                          Max ({areaObj.capacity})
                        </button>
                      );
                    }
                    return null;
                  })()}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#332F2B] dark:text-[#F0E8DE] mb-1.5">
                  Observed Faculty Headcount
                </label>
                <div className="flex items-center gap-1 sm:gap-1.5 max-w-full">
                  <button
                    type="button"
                    onClick={() => setEditFacultyCount((c) => Math.max(0, c - 5))}
                    className="h-9 sm:h-10 px-2 sm:px-2.5 rounded-xl border border-[#E6D7C3] dark:border-[#383028] bg-[#FFFFFF] dark:bg-[#1E1914] hover:bg-[#F5EBDD] dark:hover:bg-[#2A231C] text-[#332F2B] dark:text-[#F0E8DE] font-bold text-xs font-stat cursor-pointer transition shadow-2xs shrink-0"
                    title="Subtract 5"
                  >
                    -5
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditFacultyCount((c) => Math.max(0, c - 1))}
                    className="w-8 sm:w-10 h-9 sm:h-10 rounded-xl border border-[#E6D7C3] dark:border-[#383028] bg-[#FFFFFF] dark:bg-[#1E1914] hover:bg-[#F5EBDD] dark:hover:bg-[#2A231C] flex items-center justify-center text-[#332F2B] dark:text-[#F0E8DE] cursor-pointer transition shadow-2xs shrink-0"
                    title="Subtract 1"
                  >
                    <Minus className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                  </button>
                  <input
                    type="number"
                    min={0}
                    max={2000}
                    value={editFacultyCount}
                    onChange={(e) => setEditFacultyCount(Math.max(0, Number(e.target.value)))}
                    className="flex-1 max-w-[80px] sm:max-w-[100px] h-9 sm:h-10 text-center rounded-xl bg-[#FFFFFF] dark:bg-[#1E1914] border border-[#E6D7C3] dark:border-[#383028] text-[#332F2B] dark:text-[#F0E8DE] font-stat font-bold text-lg sm:text-xl focus:outline-none focus:ring-2 focus:ring-[#A83232]/20 focus:border-[#A83232]"
                  />
                  <button
                    type="button"
                    onClick={() => setEditFacultyCount((c) => Math.min(2000, c + 1))}
                    className="w-8 sm:w-10 h-9 sm:h-10 rounded-xl border border-[#E6D7C3] dark:border-[#383028] bg-[#FFFFFF] dark:bg-[#1E1914] hover:bg-[#F5EBDD] dark:hover:bg-[#2A231C] flex items-center justify-center text-[#332F2B] dark:text-[#F0E8DE] cursor-pointer transition shadow-2xs shrink-0"
                    title="Add 1"
                  >
                    <Plus className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditFacultyCount((c) => Math.min(2000, c + 5))}
                    className="h-9 sm:h-10 px-2 sm:px-2.5 rounded-xl border border-[#E6D7C3] dark:border-[#383028] bg-[#FFFFFF] dark:bg-[#1E1914] hover:bg-[#F5EBDD] dark:hover:bg-[#2A231C] text-[#A83232] dark:text-[#E25D5D] font-bold text-xs font-stat cursor-pointer transition shadow-2xs shrink-0"
                    title="Add 5"
                  >
                    +5
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditFacultyCount((c) => Math.min(2000, c + 10))}
                    className="h-9 sm:h-10 px-2 sm:px-2.5 rounded-xl border border-[#E6D7C3] dark:border-[#383028] bg-[#FFFFFF] dark:bg-[#1E1914] hover:bg-[#F5EBDD] dark:hover:bg-[#2A231C] text-[#A83232] dark:text-[#E25D5D] font-bold text-xs font-stat cursor-pointer transition shadow-2xs shrink-0"
                    title="Add 10"
                  >
                    +10
                  </button>
                </div>

                {/* Faculty Quick Presets */}
                <div className="flex flex-wrap items-center gap-1.5 font-stat mt-2">
                  {[0, 5, 10, 20, 35].map((preset) => (
                    <button
                      key={`edit-fac-${preset}`}
                      type="button"
                      onClick={() => setEditFacultyCount(preset)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition cursor-pointer ${
                        editFacultyCount === preset
                          ? 'bg-[#A83232] text-[#FFFFFF] border-[#A83232]'
                          : 'bg-[#FFFFFF] dark:bg-[#1E1914] text-[#332F2B] dark:text-[#F0E8DE] border-[#E6D7C3] dark:border-[#383028] hover:bg-[#F5EBDD] dark:hover:bg-[#2A231C]'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                  {(() => {
                    const areaObj = areaById.get(editingRecord.area_id);
                    if (areaObj && areaObj.capacity > 0) {
                      return (
                        <button
                          type="button"
                          onClick={() => setEditFacultyCount(areaObj.capacity)}
                          className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition cursor-pointer ${
                            editFacultyCount === areaObj.capacity
                              ? 'bg-[#A83232] text-[#FFFFFF] border-[#A83232]'
                              : 'bg-[#FFFFFF] dark:bg-[#1E1914] text-[#332F2B] dark:text-[#F0E8DE] border-[#E6D7C3] dark:border-[#383028] hover:bg-[#F5EBDD] dark:hover:bg-[#2A231C]'
                          }`}
                        >
                          Max ({areaObj.capacity})
                        </button>
                      );
                    }
                    return null;
                  })()}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#332F2B] dark:text-[#F0E8DE] mb-1">
                  Note (Optional)
                </label>
                <input
                  type="text"
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  placeholder="Optional remark"
                  className="w-full h-10 px-3 rounded-xl bg-[#FFFFFF] border border-[#E6D7C3] text-sm focus:outline-none focus:ring-2 focus:ring-[#A83232]/20 focus:border-[#A83232]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingRecord(null)}
                  className="h-9 px-4 rounded-xl border border-[#E6D7C3] bg-[#FFFFFF] text-xs font-semibold text-[#332F2B] hover:bg-[#F5EBDD] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="h-9 px-4 rounded-xl bg-[#A83232] hover:bg-[#8E2828] text-[#FFFFFF] text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {savingEdit ? 'Saving...' : 'Save Headcount'}
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      {/* ===================================================================
          MODAL 2: RECORD MISSING PAST SLOT
      =================================================================== */}
      {fillingSlot && createPortal(
        <div className="fixed inset-0 z-[9999] bg-[#332F2B]/65 dark:bg-black/80 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-4 animate-literary-fade overflow-y-auto">
          <div ref={fillModalRef} className="literary-card shadow-2xl max-w-md w-full p-4 sm:p-6 max-h-[92vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-2 mb-4">
              <div>
                <h3 className="text-base sm:text-lg font-heading font-bold text-[#332F2B]">
                  Record Missing Slot
                </h3>
                <p className="text-xs text-[#6E665E] mt-0.5 font-stat">
                  {fillingSlot.area.name} · {formatShortDate(fillingSlot.date)} at{' '}
                  {formatSlotRangeLabel(fillingSlot.slot)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setFillingSlot(null)}
                className="p-1.5 rounded-lg hover:bg-[#F5EBDD] text-[#6E665E] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveMissingSlot} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-[#332F2B] dark:text-[#F0E8DE] mb-1.5">
                  Observed Student Headcount
                </label>
                <div className="flex items-center gap-1 sm:gap-1.5 max-w-full">
                  <button
                    type="button"
                    onClick={() => setFillCount((c) => Math.max(0, c - 5))}
                    className="h-9 sm:h-10 px-2 sm:px-2.5 rounded-xl border border-[#E6D7C3] dark:border-[#383028] bg-[#FFFFFF] dark:bg-[#1E1914] hover:bg-[#F5EBDD] dark:hover:bg-[#2A231C] text-[#332F2B] dark:text-[#F0E8DE] font-bold text-xs font-stat cursor-pointer transition shadow-2xs shrink-0"
                    title="Subtract 5"
                  >
                    -5
                  </button>
                  <button
                    type="button"
                    onClick={() => setFillCount((c) => Math.max(0, c - 1))}
                    className="w-8 sm:w-10 h-9 sm:h-10 rounded-xl border border-[#E6D7C3] dark:border-[#383028] bg-[#FFFFFF] dark:bg-[#1E1914] hover:bg-[#F5EBDD] dark:hover:bg-[#2A231C] flex items-center justify-center text-[#332F2B] dark:text-[#F0E8DE] cursor-pointer transition shadow-2xs shrink-0"
                    title="Subtract 1"
                  >
                    <Minus className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                  </button>
                  <input
                    type="number"
                    min={0}
                    max={2000}
                    required
                    value={fillCount}
                    onChange={(e) => setFillCount(Math.max(0, Number(e.target.value)))}
                    className="flex-1 max-w-[80px] sm:max-w-[100px] h-9 sm:h-10 text-center rounded-xl bg-[#FFFFFF] dark:bg-[#1E1914] border border-[#E6D7C3] dark:border-[#383028] text-[#332F2B] dark:text-[#F0E8DE] font-stat font-bold text-lg sm:text-xl focus:outline-none focus:ring-2 focus:ring-[#A83232]/20 focus:border-[#A83232]"
                  />
                  <button
                    type="button"
                    onClick={() => setFillCount((c) => Math.min(2000, c + 1))}
                    className="w-8 sm:w-10 h-9 sm:h-10 rounded-xl border border-[#E6D7C3] dark:border-[#383028] bg-[#FFFFFF] dark:bg-[#1E1914] hover:bg-[#F5EBDD] dark:hover:bg-[#2A231C] flex items-center justify-center text-[#332F2B] dark:text-[#F0E8DE] cursor-pointer transition shadow-2xs shrink-0"
                    title="Add 1"
                  >
                    <Plus className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setFillCount((c) => Math.min(2000, c + 5))}
                    className="h-9 sm:h-10 px-2 sm:px-2.5 rounded-xl border border-[#E6D7C3] dark:border-[#383028] bg-[#FFFFFF] dark:bg-[#1E1914] hover:bg-[#F5EBDD] dark:hover:bg-[#2A231C] text-[#A83232] dark:text-[#E25D5D] font-bold text-xs font-stat cursor-pointer transition shadow-2xs shrink-0"
                    title="Add 5"
                  >
                    +5
                  </button>
                  <button
                    type="button"
                    onClick={() => setFillCount((c) => Math.min(2000, c + 10))}
                    className="h-9 sm:h-10 px-2 sm:px-2.5 rounded-xl border border-[#E6D7C3] dark:border-[#383028] bg-[#FFFFFF] dark:bg-[#1E1914] hover:bg-[#F5EBDD] dark:hover:bg-[#2A231C] text-[#A83232] dark:text-[#E25D5D] font-bold text-xs font-stat cursor-pointer transition shadow-2xs shrink-0"
                    title="Add 10"
                  >
                    +10
                  </button>
                </div>

                {/* Preset Pills */}
                <div className="flex flex-wrap items-center gap-1.5 mt-2 font-stat">
                  {[0, 5, 10, 15, 20, 30, fillingSlot.area.capacity].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setFillCount(preset)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition cursor-pointer ${
                        fillCount === preset
                          ? 'bg-[#A83232] text-[#FFFFFF] border-[#A83232]'
                          : 'bg-[#FFFFFF] dark:bg-[#1E1914] text-[#332F2B] dark:text-[#F0E8DE] border-[#E6D7C3] dark:border-[#383028] hover:bg-[#F5EBDD] dark:hover:bg-[#2A231C]'
                      }`}
                    >
                      {preset === fillingSlot.area.capacity ? `Max (${preset})` : preset}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#332F2B] dark:text-[#F0E8DE] mb-1.5">
                  Observed Faculty Headcount
                </label>
                <div className="flex items-center gap-1 sm:gap-1.5 max-w-full">
                  <button
                    type="button"
                    onClick={() => setFillFacultyCount((c) => Math.max(0, c - 5))}
                    className="h-9 sm:h-10 px-2 sm:px-2.5 rounded-xl border border-[#E6D7C3] dark:border-[#383028] bg-[#FFFFFF] dark:bg-[#1E1914] hover:bg-[#F5EBDD] dark:hover:bg-[#2A231C] text-[#332F2B] dark:text-[#F0E8DE] font-bold text-xs font-stat cursor-pointer transition shadow-2xs shrink-0"
                    title="Subtract 5"
                  >
                    -5
                  </button>
                  <button
                    type="button"
                    onClick={() => setFillFacultyCount((c) => Math.max(0, c - 1))}
                    className="w-8 sm:w-10 h-9 sm:h-10 rounded-xl border border-[#E6D7C3] dark:border-[#383028] bg-[#FFFFFF] dark:bg-[#1E1914] hover:bg-[#F5EBDD] dark:hover:bg-[#2A231C] flex items-center justify-center text-[#332F2B] dark:text-[#F0E8DE] cursor-pointer transition shadow-2xs shrink-0"
                    title="Subtract 1"
                  >
                    <Minus className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                  </button>
                  <input
                    type="number"
                    min={0}
                    max={2000}
                    value={fillFacultyCount}
                    onChange={(e) => setFillFacultyCount(Math.max(0, Number(e.target.value)))}
                    className="flex-1 max-w-[80px] sm:max-w-[100px] h-9 sm:h-10 text-center rounded-xl bg-[#FFFFFF] dark:bg-[#1E1914] border border-[#E6D7C3] dark:border-[#383028] text-[#332F2B] dark:text-[#F0E8DE] font-stat font-bold text-lg sm:text-xl focus:outline-none focus:ring-2 focus:ring-[#A83232]/20 focus:border-[#A83232]"
                  />
                  <button
                    type="button"
                    onClick={() => setFillFacultyCount((c) => Math.min(2000, c + 1))}
                    className="w-8 sm:w-10 h-9 sm:h-10 rounded-xl border border-[#E6D7C3] dark:border-[#383028] bg-[#FFFFFF] dark:bg-[#1E1914] hover:bg-[#F5EBDD] dark:hover:bg-[#2A231C] flex items-center justify-center text-[#332F2B] dark:text-[#F0E8DE] cursor-pointer transition shadow-2xs shrink-0"
                    title="Add 1"
                  >
                    <Plus className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setFillFacultyCount((c) => Math.min(2000, c + 5))}
                    className="h-9 sm:h-10 px-2 sm:px-2.5 rounded-xl border border-[#E6D7C3] dark:border-[#383028] bg-[#FFFFFF] dark:bg-[#1E1914] hover:bg-[#F5EBDD] dark:hover:bg-[#2A231C] text-[#A83232] dark:text-[#E25D5D] font-bold text-xs font-stat cursor-pointer transition shadow-2xs shrink-0"
                    title="Add 5"
                  >
                    +5
                  </button>
                  <button
                    type="button"
                    onClick={() => setFillFacultyCount((c) => Math.min(2000, c + 10))}
                    className="h-9 sm:h-10 px-2 sm:px-2.5 rounded-xl border border-[#E6D7C3] dark:border-[#383028] bg-[#FFFFFF] dark:bg-[#1E1914] hover:bg-[#F5EBDD] dark:hover:bg-[#2A231C] text-[#A83232] dark:text-[#E25D5D] font-bold text-xs font-stat cursor-pointer transition shadow-2xs shrink-0"
                    title="Add 10"
                  >
                    +10
                  </button>
                </div>

                {/* Faculty Preset Pills */}
                <div className="flex flex-wrap items-center gap-1.5 mt-2 font-stat">
                  {[0, 5, 10, 15, 20, 30, fillingSlot.area.capacity].map((preset) => (
                    <button
                      key={`fill-fac-${preset}`}
                      type="button"
                      onClick={() => setFillFacultyCount(preset)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition cursor-pointer ${
                        fillFacultyCount === preset
                          ? 'bg-[#A83232] text-[#FFFFFF] border-[#A83232]'
                          : 'bg-[#FFFFFF] dark:bg-[#1E1914] text-[#332F2B] dark:text-[#F0E8DE] border-[#E6D7C3] dark:border-[#383028] hover:bg-[#F5EBDD] dark:hover:bg-[#2A231C]'
                      }`}
                    >
                      {preset === fillingSlot.area.capacity ? `Max (${preset})` : preset}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#332F2B] dark:text-[#F0E8DE] mb-1">
                  Reason for Backfill
                </label>
                <input
                  type="text"
                  value={fillReason}
                  onChange={(e) => setFillReason(e.target.value)}
                  placeholder="e.g. Recorded missed interval"
                  className="w-full h-10 px-3 rounded-xl bg-[#FFFFFF] dark:bg-[#1E1914] border border-[#E6D7C3] dark:border-[#383028] text-[#332F2B] dark:text-[#F0E8DE] text-sm focus:outline-none focus:ring-2 focus:ring-[#A83232]/20 focus:border-[#A83232]"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#332F2B] dark:text-[#F0E8DE] mb-1">
                  Observation / Note (Optional)
                </label>
                <input
                  type="text"
                  value={fillNotes}
                  onChange={(e) => setFillNotes(e.target.value)}
                  placeholder="Optional remark or observation"
                  className="w-full h-10 px-3 rounded-xl bg-[#FFFFFF] dark:bg-[#1E1914] border border-[#E6D7C3] dark:border-[#383028] text-[#332F2B] dark:text-[#F0E8DE] text-sm focus:outline-none focus:ring-2 focus:ring-[#A83232]/20 focus:border-[#A83232]"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-[#E6D7C3]/60 dark:border-[#383028]">
                <button
                  type="button"
                  onClick={() => setFillingSlot(null)}
                  className="h-9 px-4 rounded-xl border border-[#E6D7C3] dark:border-[#383028] bg-[#FFFFFF] dark:bg-[#1E1914] text-xs font-semibold text-[#332F2B] dark:text-[#F0E8DE] hover:bg-[#F5EBDD] dark:hover:bg-[#2A231C] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingFill}
                  className="h-9 px-4 rounded-xl bg-[#A83232] hover:bg-[#8E2828] text-[#FFFFFF] text-xs font-semibold cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5 shadow-2xs"
                >
                  {savingFill ? 'Saving...' : 'Save Record'}
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      {/* ===================================================================
          MODAL 3: STUDENT ASSISTANT — VIEW ASSIGNED DUTY SCHEDULE (READ-ONLY)
      =================================================================== */}
      {showDutyScheduleModal && createPortal(
        <div className="fixed inset-0 z-[9999] bg-[#332F2B]/65 dark:bg-black/80 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-4 animate-literary-fade overflow-y-auto">
          <div ref={scheduleModalRef} className="literary-card shadow-2xl max-w-2xl w-full max-h-[92vh] sm:max-h-[88vh] flex flex-col relative overflow-hidden">
            <div className="h-1.5 w-full bg-gradient-to-r from-[#A83232] via-[#E7B84B] to-[#71865A] absolute top-0 left-0" />

            <div className="p-3.5 sm:p-5 border-b border-[#E6D7C3] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
                <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-[#FDF3F3] border border-[#E8BDBD] flex items-center justify-center text-[#A83232] shrink-0">
                  <CalendarClock className="w-4 h-4 sm:w-5 sm:h-5" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-base sm:text-lg font-heading font-bold text-[#332F2B] truncate">
                    My Assigned Weekly Duty Schedule
                  </h3>
                  <p className="text-xs text-[#6E665E] truncate">
                    {profile.full_name} (@{profile.username} · {profile.staff_code}) — View your fixed weekly area rotations (MWF, TTh, Saturday)
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowDutyScheduleModal(false)}
                className="p-1.5 rounded-lg hover:bg-[#F5EBDD] text-[#6E665E] cursor-pointer shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3.5 sm:p-5 overflow-y-auto space-y-4">
              {/* Current Duty Area & Next Assigned Duty Overview Cards in Modal */}
              {(dutyStatus.currentShiftOccurrence || dutyStatus.upcomingShiftOccurrence) && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {/* Current Duty Area */}
                  {dutyStatus.currentShiftOccurrence && (
                    <div className="p-3.5 rounded-xl bg-[#FEF9EC] border border-[#E7B84B] flex flex-col justify-between gap-2.5">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#A83232] text-white">
                            Current Duty Area
                          </span>
                          <span className="text-[10px] font-stat text-[#7D5B06] font-semibold">
                            {dutyStatus.currentShiftOccurrence.statusLabel}
                          </span>
                        </div>
                        <div className="text-sm font-heading font-bold text-[#332F2B]">
                          {dutyStatus.currentShiftOccurrence.assignment.areaName}
                        </div>
                        <div className="text-xs font-stat text-[#332F2B] flex items-center gap-1">
                          <Clock className="w-3.5 h-3.5 text-[#A83232] shrink-0" />
                          <span>
                            <strong>Time:</strong>{' '}
                            {formatTimeSlotLabel(dutyStatus.currentShiftOccurrence.assignment.startTime)} –{' '}
                            {formatTimeSlotLabel(dutyStatus.currentShiftOccurrence.assignment.endTime)}
                          </span>
                        </div>
                        {!dutyStatus.currentShiftOccurrence.assignment.requiresStatistics ? (
                          <div className="text-[10px] text-[#7D5B06] bg-[#FAF5EE] px-2 py-0.5 rounded border border-[#E6D7C3] font-medium">
                            Station duty (Statistics Not Required)
                          </div>
                        ) : null}
                      </div>

                      {(() => {
                        const targetArea = sortedAreas.find(
                          (a) => a.id === dutyStatus.currentShiftOccurrence?.assignment.areaId
                        );
                        if (targetArea && (!myActiveSession || myActiveSession.area_id !== targetArea.id)) {
                          if (isLockedByAnotherArea(targetArea.id)) {
                            return (
                              <button
                                type="button"
                                disabled
                                className="w-full px-3 py-1.5 rounded-lg bg-[#FAF5EE] border border-[#E6D7C3] text-[#8C7F72] text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-not-allowed opacity-80"
                              >
                                <Lock className="w-3.5 h-3.5 shrink-0" />
                                Exit {currentEnteredAreaName} First
                              </button>
                            );
                          }
                          if (todayWholeDaySuspension.isBlocked) {
                            return (
                              <button
                                type="button"
                                disabled
                                title={todayWholeDaySuspension.reasonMessage}
                                className="w-full px-3 py-1.5 rounded-lg bg-[#FAF5EE] border border-[#E6D7C3] text-[#8C7F72] text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-not-allowed opacity-80"
                              >
                                <Lock className="w-3.5 h-3.5 shrink-0" />
                                Statistics Disabled Today
                              </button>
                            );
                          }
                          return (
                            <button
                              type="button"
                              onClick={() => {
                                setShowDutyScheduleModal(false);
                                handleSelectArea(targetArea);
                              }}
                              className="w-full px-3 py-1.5 rounded-lg bg-[#A83232] hover:bg-[#8E2828] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition shadow-xs"
                            >
                              Enter Area ({targetArea.name})
                              <ArrowRight className="w-3.5 h-3.5" />
                            </button>
                          );
                        }
                        return null;
                      })()}
                    </div>
                  )}

                  {/* Next Duty Area */}
                  {dutyStatus.upcomingShiftOccurrence && (
                    <div className="p-3.5 rounded-xl bg-white border border-[#E8DCCB] flex flex-col justify-between gap-2.5">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#7D5B06] text-white">
                            Next Duty Area
                          </span>
                          <span className="text-[10px] font-stat text-[#6E665E] font-semibold">
                            {dutyStatus.upcomingShiftOccurrence.isTomorrow
                              ? 'Tomorrow'
                              : dutyStatus.upcomingShiftOccurrence.isToday
                              ? dutyStatus.upcomingShiftOccurrence.statusLabel
                              : dutyStatus.upcomingShiftOccurrence.dayName}
                          </span>
                        </div>
                        <div className="text-sm font-heading font-bold text-[#332F2B]">
                          {dutyStatus.upcomingShiftOccurrence.assignment.areaName}
                        </div>
                        <div className="text-xs font-stat text-[#332F2B] flex items-center gap-1">
                          <Clock className="w-3.5 h-3.5 text-[#7C6E5F] shrink-0" />
                          <span>
                            <strong>Time:</strong>{' '}
                            {formatTimeSlotLabel(dutyStatus.upcomingShiftOccurrence.assignment.startTime)} –{' '}
                            {formatTimeSlotLabel(dutyStatus.upcomingShiftOccurrence.assignment.endTime)}
                          </span>
                        </div>
                        {!dutyStatus.upcomingShiftOccurrence.assignment.requiresStatistics ? (
                          <div className="text-[10px] text-[#7D5B06] bg-[#FAF5EE] px-2 py-0.5 rounded border border-[#E6D7C3] font-medium">
                            Station duty (Statistics Not Required)
                          </div>
                        ) : null}
                      </div>

                      {(() => {
                        if (!dutyStatus.upcomingShiftOccurrence.isToday) return null;
                        const targetArea = sortedAreas.find(
                          (a) => a.id === dutyStatus.upcomingShiftOccurrence?.assignment.areaId
                        );
                        if (targetArea && (!myActiveSession || myActiveSession.area_id !== targetArea.id)) {
                          if (isLockedByAnotherArea(targetArea.id)) {
                            return (
                              <button
                                type="button"
                                disabled
                                className="w-full px-3 py-1.5 rounded-lg bg-[#FAF5EE] border border-[#E6D7C3] text-[#8C7F72] text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-not-allowed opacity-80"
                              >
                                <Lock className="w-3.5 h-3.5 shrink-0" />
                                Exit {currentEnteredAreaName} First
                              </button>
                            );
                          }
                          if (todayWholeDaySuspension.isBlocked) {
                            return (
                              <button
                                type="button"
                                disabled
                                title={todayWholeDaySuspension.reasonMessage}
                                className="w-full px-3 py-1.5 rounded-lg bg-[#FAF5EE] border border-[#E6D7C3] text-[#8C7F72] text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-not-allowed opacity-80"
                              >
                                <Lock className="w-3.5 h-3.5 shrink-0" />
                                Statistics Disabled Today
                              </button>
                            );
                          }
                          return (
                            <button
                              type="button"
                              onClick={() => {
                                setShowDutyScheduleModal(false);
                                handleSelectArea(targetArea);
                              }}
                              className="w-full px-3 py-1.5 rounded-lg bg-white hover:bg-[#FAF5EE] border border-[#A83232]/40 text-[#A83232] text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition shadow-xs"
                            >
                              Enter Area ({targetArea.name})
                              <ArrowRight className="w-3.5 h-3.5" />
                            </button>
                          );
                        }
                        return null;
                      })()}
                    </div>
                  )}
                </div>
              )}

              {/* Weekly Schedule Day Tabs */}
              <div className="space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                  {DAY_GROUPS.map((group) => {
                    const isSelected = dutyScheduleTab === group;
                    const groupShifts = myDutySchedules.filter((s) => isScheduleMatchingDay(s.dayGroup, group));
                    const isTodayGroup = isScheduleMatchingDay(dutyStatus.todayGroup, group);
                    const dayStyle = DAY_GROUP_COLOR_STYLES[group] || DAY_GROUP_COLOR_STYLES.Monday;

                    return (
                      <button
                        key={group}
                        type="button"
                        onClick={() => setDutyScheduleTab(group)}
                        className={`relative overflow-hidden p-3 rounded-xl border text-left transition cursor-pointer flex flex-col justify-between gap-1.5 ${
                          isSelected ? dayStyle.cardSelected : dayStyle.cardBase
                        }`}
                      >
                        <span className={`h-1 w-full absolute top-0 left-0 ${dayStyle.bar}`} />
                        <div className="flex items-center justify-between gap-1 pt-0.5">
                          <div
                            className={`text-xs font-bold flex items-center gap-1.5 ${
                              isSelected ? dayStyle.titleSelected : 'text-[#332F2B] dark:text-[#F0E8DE]'
                            }`}
                          >
                            <span className={`w-2 h-2 rounded-full ${dayStyle.dot}`} />
                            {DAY_GROUP_LABELS[group].shortDays}
                            {isTodayGroup && (
                              <span className="px-1 py-0.5 rounded text-[8px] font-bold bg-[#A83232] text-white">
                                Today
                              </span>
                            )}
                          </div>
                          <span
                            className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold font-stat shrink-0 ${
                              groupShifts.length > 0
                                ? dayStyle.badgeFilled
                                : 'bg-white/80 dark:bg-[#25201A] text-[#6E665E] dark:text-[#A6998C] border border-[#E6D7C3] dark:border-[#383028]'
                            }`}
                          >
                            {groupShifts.length}
                          </span>
                        </div>
                        <div className="text-[11px] font-semibold text-[#6E665E] dark:text-[#A6998C]">
                          {group}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Tab Rotation Entries */}
                {(() => {
                  const activeTabShifts = myDutySchedules
                    .filter((s) => isScheduleMatchingDay(s.dayGroup, dutyScheduleTab))
                    .sort((a, b) => a.startTime.localeCompare(b.startTime));

                  if (activeTabShifts.length === 0) {
                    return (
                      <div className="p-8 rounded-xl border border-[#E6D7C3] bg-[#FAF5EE] text-center space-y-1.5">
                        <div className="text-sm font-heading font-bold text-[#332F2B]">
                          No Duty Rotations for {DAY_GROUP_LABELS[dutyScheduleTab]?.label || dutyScheduleTab}
                        </div>
                        <p className="text-xs text-[#6E665E]">
                          The Librarian has not scheduled any rotations for you on {DAY_GROUP_LABELS[dutyScheduleTab].subLabel}.
                        </p>
                      </div>
                    );
                  }

                return (
                    <div className="space-y-3">
                      {activeTabShifts.map((sched, idx) => {
                        const areaObj =
                          assignableDutyAreas.find((a) => a.id === sched.areaId) ||
                          BAGGAGE_DUTY_AREA;
                        const isCurrentActive =
                          dutyStatus.currentShift?.id === sched.id &&
                          dutyStatus.todayGroup === sched.dayGroup;

                      return (
                          <div
                            key={sched.id}
                            className={`p-4 rounded-xl border transition ${
                              isCurrentActive
                                ? 'bg-[#FEF9EC] border-[#E7B84B] shadow-xs'
                                : 'bg-white border-[#E6D7C3]'
                            }`}
                          >
                            <div className="flex flex-wrap items-start justify-between gap-3">
                              <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-stat font-bold text-xs text-[#6E665E]">
                                    #{idx + 1}
                                  </span>
                                  <span
                                    className="w-2.5 h-2.5 rounded-full shrink-0"
                                    style={{
                                      backgroundColor: areaObj.color_hex || '#A83232',
                                    }}
                                  />
                                  <span className="font-heading font-bold text-base text-[#332F2B]">
                                    {sched.areaName}
                                  </span>
                                  {isCurrentActive && (
                                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#A83232] text-white">
                                      Active Duty Right Now
                                    </span>
                                  )}
                                </div>

                                <div className="text-xs font-stat text-[#332F2B] flex flex-wrap items-center gap-2 pt-0.5">
                                  <span className="px-2.5 py-0.5 rounded-md bg-[#FAF5EE] text-[#332F2B] border border-[#D6C3A9] font-semibold">
                                    {formatTimeSlotLabel(sched.startTime)} –{' '}
                                    {formatTimeSlotLabel(sched.endTime)}
                                  </span>
                                  <span>·</span>
                                  {sched.requiresStatistics ? (
                                    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#F1F5EE] text-[#455436] border border-[#C5D3B8]">
                                      <CheckCircle2 className="w-3 h-3 text-[#71865A]" />
                                      Stats Required
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#FEF9EC] text-[#7D5B06] border border-[#E7B84B]">
                                      {sched.areaName} (No Stats Required)
                                    </span>
                                  )}
                                </div>

                                {!sched.requiresStatistics ? (
                                  <div className="text-xs text-[#7D5B06] bg-[#FAF5EE] px-3 py-1.5 rounded-lg border border-[#E6D7C3] mt-2 font-medium">
                                    <strong>{sched.areaName}:</strong> Statistics not required.
                                  </div>
                                ) : sched.notes ? (
                                  <div className="text-xs text-[#332F2B] bg-[#FAF5EE] px-3 py-1.5 rounded-lg border border-[#E6D7C3] mt-2">
                                    <strong>Note:</strong> {sched.notes}
                                  </div>
                                ) : null}
                              </div>

                              {sched.requiresStatistics && areaObj.id > 0 && (
                                isLockedByAnotherArea(areaObj.id) ? (
                                  <button
                                    type="button"
                                    disabled
                                    className="px-3.5 py-2 rounded-xl bg-[#FAF5EE] border border-[#E6D7C3] text-[#8C7F72] text-xs font-semibold inline-flex items-center gap-1.5 cursor-not-allowed shrink-0 opacity-80"
                                  >
                                    <Lock className="w-3.5 h-3.5 shrink-0" />
                                    Exit {currentEnteredAreaName} First
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setShowDutyScheduleModal(false);
                                      handleSelectArea(areaObj);
                                    }}
                                    className="px-3.5 py-2 rounded-xl bg-[#A83232] hover:bg-[#8E2828] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition shrink-0"
                                  >
                                    Monitor {areaObj.name}
                                    <ArrowRight className="w-3.5 h-3.5" />
                                  </button>
                                )
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}
              </div>
            </div>

            <div className="p-4 border-t border-[#E6D7C3] dark:border-[#383028] bg-[#FAF5EE] dark:bg-[#1C1814] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs text-[#6E665E] dark:text-[#A6998C]">
                <Lock className="w-3.5 h-3.5 text-[#A83232] dark:text-[#E25D5D] shrink-0" />
                <span>
                  Managed by Librarian.
                </span>
              </div>
              <button
                type="button"
                onClick={() => setShowDutyScheduleModal(false)}
                className="px-4 py-2 rounded-xl bg-[#332F2B] dark:bg-[#251F1B] hover:bg-[#1E1B18] text-white text-xs font-semibold cursor-pointer transition"
              >
                Close
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Calendar of Activities Modal for Student Assistants (Read-Only) */}
      <CalendarActivitiesModal
        isOpen={showCalendarModal}
        onClose={() => setShowCalendarModal(false)}
        profile={profile}
        activities={calendarActivities}
        onActivitiesUpdated={(updated) => setCalendarActivities(updated)}
        closedDaysOfWeek={closedDaysOfWeek}
        onClosedDaysUpdated={(updated) => setClosedDaysOfWeek(updated)}
        temporaryHourClosures={temporaryHourClosures}
        onTemporaryHourClosuresUpdated={(updated) => setTemporaryHourClosures(updated)}
        todayDate={todayDate}
      />

      {/* Playable Worm Snake Game Easter-Egg Modal */}
      <WormSnakeGameModal
        isOpen={showSnakeGameModal}
        onClose={() => setShowSnakeGameModal(false)}
        profile={profile}
      />
    </AcademicLayout>
  );
};
