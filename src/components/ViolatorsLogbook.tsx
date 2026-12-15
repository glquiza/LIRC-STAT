import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  Clock,
  Download,
  Edit3,
  FileSpreadsheet,
  FileText,
  Filter,
  GraduationCap,
  History,
  Info,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Square,
  Trash2,
  User,
  UserCheck,
  X,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { UserProfile } from '../types/lirc';
import { getCleanDisplayStaffCode } from '../utils/invitationWorkflow';
import {
  getOfflineSyncStatus,
  isViolationPendingSync,
  OfflineSyncStatusSnapshot,
  subscribeToOfflineSync,
  syncAllOfflineQueues,
} from '../utils/offlineSync';
import {
  calculateEffectiveRemainingSeconds,
  createViolation,
  DEFAULT_TIMER_DURATION_MINUTES,
  DEFAULT_TIMER_DURATION_SECONDS,
  exportViolationsToExcel,
  exportViolationsToPDF,
  exportViolationsToWord,
  fetchViolations,
  formatTimerCountdown,
  formatTimerDurationButton,
  formatTimerDurationText,
  getCachedViolationsImmediate,
  LibraryViolationRecord,
  removeMultipleViolations,
  removeViolation,
  resolveEffectiveTimerStatus,
  subscribeToViolations,
  TimerStatus,
  updateViolationTimer,
} from '../utils/violatorsLogbook';
import { formatTimestampPHT } from '../utils/statistics';

interface ViolatorsLogbookProps {
  mode: 'student_assistant' | 'librarian';
  profile: UserProfile;
  onRecordCountChange?: (activeCount: number) => void;
}

export const ViolatorsLogbook: React.FC<ViolatorsLogbookProps> = ({
  mode,
  profile,
  onRecordCountChange,
}) => {
  const [records, setRecords] = useState<LibraryViolationRecord[]>(() =>
    getCachedViolationsImmediate()
  );
  const [loading, setLoading] = useState<boolean>(() => {
    if (getCachedViolationsImmediate().length > 0) return false;
    try {
      return sessionStorage.getItem('lirc_violators_loaded_once') !== '1';
    } catch {
      return false;
    }
  });
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'all' | TimerStatus>('all');
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [exportDropdownOpen, setExportDropdownOpen] = useState<boolean>(false);
  const exportDropdownRef = useRef<HTMLDivElement | null>(null);

  // Close export dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        exportDropdownRef.current &&
        !exportDropdownRef.current.contains(e.target as Node)
      ) {
        setExportDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Form states for Student Assistant / Librarian
  const [violatorName, setViolatorName] = useState<string>('');
  const [studentId, setStudentId] = useState<string>('');
  const [course, setCourse] = useState<string>('');
  const [violation, setViolation] = useState<string>('');
  const [timerMinutesInput, setTimerMinutesInput] = useState<string>(
    String(DEFAULT_TIMER_DURATION_MINUTES)
  );
  const [notes, setNotes] = useState<string>('');
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [showAddModal, setShowAddModal] = useState<boolean>(false);

  // Inline custom timer duration editor for stopped records
  const [editingDurationId, setEditingDurationId] = useState<string | null>(null);
  const [editingDurationMinutes, setEditingDurationMinutes] = useState<string>('');

  // Deletion modal & multi-select state
  const [recordToDelete, setRecordToDelete] = useState<LibraryViolationRecord | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [confirmBatchDelete, setConfirmBatchDelete] = useState<boolean>(false);
  const [deleting, setDeleting] = useState<boolean>(false);

  // Wall-clock tick for running countdowns
  const [, setTick] = useState<number>(0);
  const completingIdsRef = useRef<Set<string>>(new Set());
  const recordsRef = useRef<LibraryViolationRecord[]>(records);
  recordsRef.current = records;
  const [syncStatus, setSyncStatus] = useState<OfflineSyncStatusSnapshot>(() =>
    getOfflineSyncStatus()
  );

  // Load records (guarded against re-entrant event storms)
  const isFetchingRef = useRef<boolean>(false);
  const debounceTimerRef = useRef<number | null>(null);

  const loadData = async () => {
    if (isFetchingRef.current) return;
    isFetchingRef.current = true;
    try {
      const data = await fetchViolations(supabase);
      setRecords(data);
      try {
        sessionStorage.setItem('lirc_violators_loaded_once', '1');
      } catch {
        // ignore
      }
    } catch (err) {
      console.error('[ViolatorsLogbook] Load error:', err);
    } finally {
      isFetchingRef.current = false;
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    const scheduleRefresh = () => {
      if (debounceTimerRef.current) {
        window.clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = window.setTimeout(() => {
        void loadData();
      }, 250);
    };
    const unsubscribe = subscribeToViolations(supabase, scheduleRefresh);
    const unsubSync = subscribeToOfflineSync(() => {
      setSyncStatus(getOfflineSyncStatus());
    });
    const handleOnline = () => {
      syncAllOfflineQueues(supabase).then(() => {
        void loadData();
      });
    };
    window.addEventListener('online', handleOnline);
    return () => {
      if (debounceTimerRef.current) {
        window.clearTimeout(debounceTimerRef.current);
      }
      unsubscribe();
      unsubSync();
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  // Prune any selected IDs that are no longer present (e.g. deleted remotely)
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const existing = new Set(records.map((r) => r.id));
      let changed = false;
      const next = new Set<string>();
      prev.forEach((id) => {
        if (existing.has(id)) next.add(id);
        else changed = true;
      });
      return changed ? next : prev;
    });
  }, [records]);

  // Transition an expired running timer to awaiting staff verification (pinned & highlighted until verified)
  const transitionExpiredTimers = (list: LibraryViolationRecord[]) => {
    list.forEach((record) => {
      if (record.timer_status === 'running') {
        const remaining = calculateEffectiveRemainingSeconds(record);
        if (remaining <= 0 && !completingIdsRef.current.has(record.id)) {
          completingIdsRef.current.add(record.id);
          const nowIso = new Date().toISOString();
          setRecords((prev) =>
            prev.map((r) =>
              r.id === record.id
                ? {
                    ...r,
                    timer_status: 'pending_verification',
                    remaining_seconds: 0,
                    completed_at: null,
                    timer_started_at: null,
                    updated_at: nowIso,
                  }
                : r
            )
          );
          updateViolationTimer(
            record.id,
            {
              timer_status: 'pending_verification',
              remaining_seconds: 0,
              completed_at: null,
              timer_started_at: null,
            },
            supabase,
            record
          ).then(() => {
            setRecords(getCachedViolationsImmediate());
          });
        }
      }
    });
  };

  // Persist any running timer that already expired while away/closed
  useEffect(() => {
    transitionExpiredTimers(records);
  }, [records]);

  // Timer interval: tick every second while any timer is running
  const hasRunningTimers = records.some((r) => resolveEffectiveTimerStatus(r) === 'running');
  useEffect(() => {
    if (!hasRunningTimers) return;

    const interval = setInterval(() => {
      setTick((prev) => prev + 1);
      transitionExpiredTimers(recordsRef.current);
    }, 1000);

    return () => clearInterval(interval);
  }, [hasRunningTimers]);

  // Keep parent notified of active (running, paused, or awaiting verification) count for badges
  useEffect(() => {
    const activeCount = records.filter((r) => {
      const st = resolveEffectiveTimerStatus(r);
      return st === 'running' || st === 'paused' || st === 'pending_verification';
    }).length;
    onRecordCountChange?.(activeCount);
  }, [records, onRecordCountChange]);

  // Handle Verify & Mark Completed (for finished timers awaiting verification)
  const handleVerifyCompletion = async (record: LibraryViolationRecord) => {
    try {
      completingIdsRef.current.delete(record.id);
      const nowIso = new Date().toISOString();
      const updates: Partial<LibraryViolationRecord> = {
        timer_status: 'completed',
        remaining_seconds: 0,
        completed_at: nowIso,
        timer_started_at: null,
      };
      setRecords((prev) =>
        prev.map((r) => (r.id === record.id ? { ...r, ...updates, updated_at: nowIso } : r))
      );
      await updateViolationTimer(record.id, updates, supabase, record);
      setRecords(getCachedViolationsImmediate());
    } catch (err) {
      console.error('[ViolatorsLogbook] Verify timer error:', err);
    }
  };

  // Handle Play
  const handlePlayTimer = async (record: LibraryViolationRecord) => {
    try {
      completingIdsRef.current.delete(record.id);
      const currentRemaining = calculateEffectiveRemainingSeconds(record);
      const startSeconds =
        record.timer_status === 'stopped' && currentRemaining <= 0
          ? record.timer_duration_seconds || DEFAULT_TIMER_DURATION_SECONDS
          : currentRemaining;

      const updates: Partial<LibraryViolationRecord> =
        startSeconds <= 0
          ? {
              timer_status: 'pending_verification',
              remaining_seconds: 0,
              completed_at: null,
              timer_started_at: null,
            }
          : {
              timer_status: 'running',
              remaining_seconds: startSeconds,
              timer_started_at: new Date().toISOString(),
              completed_at: null,
            };

      const nowIso = new Date().toISOString();
      setRecords((prev) =>
        prev.map((r) => (r.id === record.id ? { ...r, ...updates, updated_at: nowIso } : r))
      );

      await updateViolationTimer(record.id, updates, supabase, record);
      setRecords(getCachedViolationsImmediate());
    } catch (err) {
      console.error('[ViolatorsLogbook] Play timer error:', err);
    }
  };

  // Handle Pause
  const handlePauseTimer = async (record: LibraryViolationRecord) => {
    try {
      const remaining = calculateEffectiveRemainingSeconds(record);
      const updates: Partial<LibraryViolationRecord> = {
        timer_status: 'paused',
        remaining_seconds: remaining,
        timer_started_at: null,
      };
      const nowIso = new Date().toISOString();
      setRecords((prev) =>
        prev.map((r) => (r.id === record.id ? { ...r, ...updates, updated_at: nowIso } : r))
      );
      await updateViolationTimer(record.id, updates, supabase, record);
      setRecords(getCachedViolationsImmediate());
    } catch (err) {
      console.error('[ViolatorsLogbook] Pause timer error:', err);
    }
  };

  // Handle updating duration for a stopped/unstarted record
  const handleSaveCustomDuration = async (record: LibraryViolationRecord) => {
    const parsed = parseInt(editingDurationMinutes, 10);
    const validMinutes =
      Number.isFinite(parsed) && parsed > 0
        ? Math.min(480, parsed)
        : DEFAULT_TIMER_DURATION_MINUTES;
    const newDurationSeconds = validMinutes * 60;

    try {
      completingIdsRef.current.delete(record.id);
      const updates: Partial<LibraryViolationRecord> = {
        timer_duration_seconds: newDurationSeconds,
        remaining_seconds: newDurationSeconds,
        timer_status: 'stopped',
        timer_started_at: null,
        completed_at: null,
      };
      const nowIso = new Date().toISOString();
      setRecords((prev) =>
        prev.map((r) => (r.id === record.id ? { ...r, ...updates, updated_at: nowIso } : r))
      );
      await updateViolationTimer(record.id, updates, supabase, record);
      setEditingDurationId(null);
      setEditingDurationMinutes('');
      setRecords(getCachedViolationsImmediate());
    } catch (err) {
      console.error('[ViolatorsLogbook] Update duration error:', err);
    }
  };

  // Handle Add Violation
  const handleSubmitViolation = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFormSuccess(null);

    const cleanName = violatorName.trim().toUpperCase();
    const cleanStudentId = studentId.replace(/\D/g, '').trim();
    const cleanCourse = course.trim().toUpperCase();
    const cleanViolation = violation.trim().toUpperCase();

    if (!cleanName) {
      setFormError("Please enter the violator's full name.");
      return;
    }
    if (!cleanStudentId || !/^\d+$/.test(cleanStudentId)) {
      setFormError("Please enter a valid numeric Student ID (digits 0–9 only).");
      return;
    }
    if (!cleanCourse) {
      setFormError("Please enter the violator's course or academic program.");
      return;
    }
    if (!cleanViolation) {
      setFormError('Please specify the violation committed.');
      return;
    }

    const parsedMinutes = parseInt(timerMinutesInput, 10);
    if (timerMinutesInput.trim() !== '' && (!Number.isFinite(parsedMinutes) || parsedMinutes <= 0)) {
      setFormError('Countdown timer duration must be at least 1 minute.');
      return;
    }
    const effectiveMinutes =
      timerMinutesInput.trim() === ''
        ? DEFAULT_TIMER_DURATION_MINUTES
        : Math.min(480, Math.max(1, parsedMinutes));
    const durationSeconds = effectiveMinutes * 60;

    setSubmitting(true);
    try {
      await createViolation(
        {
          violator_name: cleanName,
          student_id: cleanStudentId,
          course: cleanCourse,
          violation: cleanViolation,
          recorded_by_id: profile.id,
          recorded_by_name: profile.full_name || 'Student Assistant',
          recorded_by_staff_code: getCleanDisplayStaffCode(profile.staff_code),
          timer_duration_seconds: durationSeconds,
          notes: notes.trim(),
        },
        supabase
      );

      // Reset form
      setViolatorName('');
      setStudentId('');
      setCourse('');
      setViolation('');
      setTimerMinutesInput(String(DEFAULT_TIMER_DURATION_MINUTES));
      setNotes('');
      setFormSuccess(
        syncStatus.isOnline
          ? `Violation record logged with a ${formatTimerDurationText(durationSeconds)} countdown timer!`
          : `Saved locally offline with a ${formatTimerDurationText(durationSeconds)} timer. It will automatically sync once connected.`
      );
      setShowAddModal(false);
      setRecords(getCachedViolationsImmediate());

      setTimeout(() => {
        setFormSuccess(null);
      }, 5000);
    } catch (err: any) {
      setFormError(err.message || 'Failed to record violation. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  // Handle Single & Batch Delete Confirmation
  const selectedRecordsList = useMemo(
    () => records.filter((r) => selectedIds.has(r.id)),
    [records, selectedIds]
  );

  const handleConfirmDelete = async () => {
    const targets = recordToDelete
      ? [recordToDelete]
      : confirmBatchDelete
      ? selectedRecordsList
      : [];
    if (targets.length === 0) return;

    setDeleting(true);
    try {
      if (targets.length === 1) {
        await removeViolation(targets[0].id, supabase, targets[0].carrierId);
      } else {
        await removeMultipleViolations(
          targets.map((r) => ({ id: r.id, carrierId: r.carrierId })),
          supabase
        );
      }
      setRecordToDelete(null);
      setConfirmBatchDelete(false);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        targets.forEach((t) => next.delete(t.id));
        return next;
      });
      setRecords(getCachedViolationsImmediate());
    } catch (err) {
      console.error('[ViolatorsLogbook] Remove error:', err);
    } finally {
      setDeleting(false);
    }
  };

  // Handle Exports (Librarian)
  const handleExport = async (format: 'xlsx' | 'pdf' | 'docx') => {
    const listToExport = filteredRecords.length > 0 ? filteredRecords : records;
    if (listToExport.length === 0) {
      setExportNotice('No violation records available to export.');
      setTimeout(() => setExportNotice(null), 3000);
      return;
    }
    setIsExporting(true);
    try {
      const preparedBy = profile.full_name || 'LIRC Staff';
      if (format === 'xlsx') {
        exportViolationsToExcel(listToExport, preparedBy);
        setExportNotice('Excel report (.xlsx) generated successfully.');
      } else if (format === 'pdf') {
        exportViolationsToPDF(listToExport, preparedBy);
        setExportNotice('PDF document (.pdf) downloaded.');
      } else if (format === 'docx') {
        await exportViolationsToWord(listToExport, preparedBy);
        setExportNotice('Word report (.docx) created.');
      }
    } catch (err: any) {
      console.error('[ViolatorsLogbook] Export failed:', err);
      setExportNotice(`Export failed: ${err.message || 'Unknown error'}`);
    } finally {
      setIsExporting(false);
      setTimeout(() => setExportNotice(null), 4000);
    }
  };

  // Filtered list: finished timers awaiting verification stay pinned at the top
  const filteredRecords = useMemo(() => {
    return records
      .filter((rec) => {
        const effStatus = resolveEffectiveTimerStatus(rec);

        if (statusFilter !== 'all' && effStatus !== statusFilter) {
          return false;
        }

        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase().trim();
          const matchName = rec.violator_name.toLowerCase().includes(q);
          const matchId = rec.student_id.toLowerCase().includes(q);
          const matchCourse = rec.course.toLowerCase().includes(q);
          const matchViolation = rec.violation.toLowerCase().includes(q);
          const matchRecorder = (rec.recorded_by_name || '').toLowerCase().includes(q);
          return matchName || matchId || matchCourse || matchViolation || matchRecorder;
        }

        return true;
      })
      .sort((a, b) => {
        const aVerify = resolveEffectiveTimerStatus(a) === 'pending_verification';
        const bVerify = resolveEffectiveTimerStatus(b) === 'pending_verification';
        if (aVerify !== bVerify) return aVerify ? -1 : 1;
        return 0;
      });
  }, [records, statusFilter, searchQuery]);

  // Counts for KPIs
  const totalCount = records.length;
  const runningCount = records.filter((r) => resolveEffectiveTimerStatus(r) === 'running').length;
  const pausedCount = records.filter((r) => resolveEffectiveTimerStatus(r) === 'paused').length;
  const pendingVerifyCount = records.filter(
    (r) => resolveEffectiveTimerStatus(r) === 'pending_verification'
  ).length;
  const completedCount = records.filter((r) => resolveEffectiveTimerStatus(r) === 'completed').length;

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-gradient-to-r from-[#A83232] to-[#8B2626] rounded-2xl p-6 text-white shadow-md relative z-30 border border-[#A83232]/30">
        <div className="absolute inset-0 rounded-2xl overflow-hidden pointer-events-none">
          <div className="absolute right-0 top-0 w-96 h-full bg-white/5 transform skew-x-12" />
        </div>
        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="w-13 h-13 rounded-xl bg-white/10 backdrop-blur-sm border border-white/20 flex items-center justify-center p-3 text-amber-300 shadow-inner">
              <ShieldAlert className="w-8 h-8" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold uppercase tracking-wider bg-[#E7B84B] text-[#422006] shadow-sm">
                  LIRC Registry
                </span>
                <span className="text-white/70 text-xs">
                  {mode === 'librarian' ? 'Chief Librarian Oversight' : 'Student Assistant Station'}
                </span>
              </div>
              <h1 className="text-2xl font-bold tracking-tight text-white mt-1">
                Violators Logbook
              </h1>
            </div>
          </div>

          {/* Action buttons */}
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              onClick={() => loadData()}
              className="px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-medium transition flex items-center gap-1.5 border border-white/20 backdrop-blur-sm"
              title="Refresh Records"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>

            <button
              type="button"
              onClick={() => setShowAddModal(true)}
              className="px-4 py-2 rounded-xl bg-[#E7B84B] hover:bg-[#d6a539] text-[#332F2B] text-xs font-bold transition shadow-md flex items-center gap-1.5 transform hover:-translate-y-0.5 active:translate-y-0 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Log New Violation</span>
            </button>

            {mode === 'librarian' && (
              <div className="relative" ref={exportDropdownRef}>
                <button
                  type="button"
                  disabled={isExporting}
                  onClick={() => setExportDropdownOpen((prev) => !prev)}
                  className="px-4 py-2 rounded-xl bg-[#71865A] hover:bg-[#5E7149] text-white text-xs font-bold tracking-wider flex items-center gap-2 cursor-pointer shadow-sm transition active:scale-95 disabled:opacity-50"
                  title="Export Violations Logbook"
                  aria-haspopup="true"
                  aria-expanded={exportDropdownOpen}
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>EXPORT</span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 transition-transform duration-200 ${
                      exportDropdownOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {exportDropdownOpen && (
                  <div className="absolute right-0 mt-2 w-64 bg-white rounded-2xl border border-[#E6D7C3] shadow-2xl p-2 z-50 animate-literary-fade space-y-1">
                    <div className="px-3 py-1.5 text-[10px] font-bold text-[#8C827A] uppercase tracking-wider">
                      Available Export Formats
                    </div>

                    {/* Excel */}
                    <button
                      type="button"
                      disabled={isExporting}
                      onClick={() => {
                        setExportDropdownOpen(false);
                        handleExport('xlsx');
                      }}
                      className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-[#F2ECE1] transition flex items-center gap-3 cursor-pointer group"
                    >
                      <div className="w-8 h-8 rounded-lg bg-[#71865A]/15 text-[#71865A] flex items-center justify-center group-hover:bg-[#71865A] group-hover:text-white transition">
                        <FileSpreadsheet className="w-4 h-4" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="text-xs font-bold text-[#332F2B] group-hover:text-[#1E1B18]">
                          Excel
                        </div>
                        <div className="text-[10px] text-[#8C827A]">Spreadsheet (.xlsx)</div>
                      </div>
                    </button>

                    {/* PDF */}
                    <button
                      type="button"
                      disabled={isExporting}
                      onClick={() => {
                        setExportDropdownOpen(false);
                        handleExport('pdf');
                      }}
                      className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-[#F2ECE1] transition flex items-center gap-3 cursor-pointer group"
                    >
                      <div className="w-8 h-8 rounded-lg bg-[#A83232]/15 text-[#A83232] flex items-center justify-center group-hover:bg-[#A83232] group-hover:text-white transition">
                        <Download className="w-4 h-4" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="text-xs font-bold text-[#332F2B] group-hover:text-[#1E1B18]">
                          PDF
                        </div>
                        <div className="text-[10px] text-[#8C827A]">Printable document (.pdf)</div>
                      </div>
                    </button>

                    {/* Word Document */}
                    <button
                      type="button"
                      disabled={isExporting}
                      onClick={() => {
                        setExportDropdownOpen(false);
                        handleExport('docx');
                      }}
                      className="w-full text-left px-3 py-2.5 rounded-xl hover:bg-[#F2ECE1] transition flex items-center gap-3 cursor-pointer group disabled:opacity-50"
                    >
                      <div className="w-8 h-8 rounded-lg bg-[#332F2B]/15 text-[#332F2B] flex items-center justify-center group-hover:bg-[#332F2B] group-hover:text-white transition">
                        <FileText className="w-4 h-4" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="text-xs font-bold text-[#332F2B] group-hover:text-[#1E1B18]">
                          Word Document
                        </div>
                        <div className="text-[10px] text-[#8C827A]">Editable document (.docx)</div>
                      </div>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Export feedback toast */}
      {exportNotice && (
        <div className="p-3 bg-amber-50 border border-amber-200 text-amber-900 rounded-xl text-xs font-medium flex items-center gap-2 animate-fade-in shadow-sm">
          <Info className="w-4 h-4 text-amber-600 shrink-0" />
          <span>{exportNotice}</span>
        </div>
      )}

      {/* Form success banner */}
      {formSuccess && (
        <div className="p-3.5 bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-xl text-xs font-medium flex items-center gap-2.5 animate-fade-in shadow-sm">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{formSuccess}</span>
        </div>
      )}

      {/* KPI Stat Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-white dark:bg-[#1B1714] p-3.5 sm:p-4 rounded-xl border border-stone-200/80 dark:border-[#383028] shadow-sm flex items-center gap-3 sm:gap-3.5">
          <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-lg bg-stone-100 dark:bg-[#251F1A] text-stone-700 dark:text-[#D6C7B7] flex items-center justify-center shrink-0">
            <ShieldAlert className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="text-xl sm:text-2xl font-bold text-stone-900 dark:text-[#F0E8DE] truncate">{totalCount}</div>
            <div className="text-[10px] sm:text-xs font-medium text-stone-500 dark:text-[#A6998C] uppercase tracking-wider truncate">Total Records</div>
          </div>
        </div>

        <div className="bg-white dark:bg-[#1B1714] p-3.5 sm:p-4 rounded-xl border border-stone-200/80 dark:border-[#383028] shadow-sm flex items-center gap-3 sm:gap-3.5">
          <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-lg bg-red-50 dark:bg-red-950/40 text-[#A83232] dark:text-[#E25D5D] flex items-center justify-center shrink-0">
            <Clock className="w-5 h-5 animate-pulse" />
          </div>
          <div className="min-w-0">
            <div className="text-xl sm:text-2xl font-bold text-[#A83232] dark:text-[#E25D5D] truncate">{runningCount}</div>
            <div className="text-[10px] sm:text-xs font-medium text-stone-500 dark:text-[#A6998C] uppercase tracking-wider truncate">Active Countdown</div>
          </div>
        </div>

        <div className="bg-white dark:bg-[#1B1714] p-3.5 sm:p-4 rounded-xl border border-stone-200/80 dark:border-[#383028] shadow-sm flex items-center gap-3 sm:gap-3.5">
          <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-lg bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-[#E7B84B] flex items-center justify-center shrink-0">
            <Pause className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="text-xl sm:text-2xl font-bold text-amber-700 dark:text-[#E7B84B] truncate">{pausedCount}</div>
            <div className="text-[10px] sm:text-xs font-medium text-stone-500 dark:text-[#A6998C] uppercase tracking-wider truncate">Paused Timers</div>
          </div>
        </div>

        <div className="bg-white dark:bg-[#1B1714] p-3.5 sm:p-4 rounded-xl border border-stone-200/80 dark:border-[#383028] shadow-sm flex items-center gap-3 sm:gap-3.5">
          <div className="w-10 h-10 sm:w-11 sm:h-11 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-[#71865A] flex items-center justify-center shrink-0">
            <CheckCircle2 className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="text-xl sm:text-2xl font-bold text-emerald-700 dark:text-[#71865A] truncate">{completedCount}</div>
            <div className="text-[10px] sm:text-xs font-medium text-stone-500 dark:text-[#A6998C] uppercase tracking-wider truncate">Completed Timers</div>
          </div>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="bg-white dark:bg-[#1B1714] p-3.5 sm:p-4 rounded-2xl border border-stone-200 dark:border-[#383028] shadow-sm flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        {/* Search Input */}
        <div className="relative flex-1">
          <Search className="w-4 h-4 absolute left-3 top-2.5 sm:top-3 text-stone-400 dark:text-[#8F8275]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by student name, ID, course, violation, or assistant..."
            className="w-full pl-9 pr-8 py-2 text-xs rounded-xl border border-stone-300 dark:border-[#383028] bg-white dark:bg-[#251F1A] text-stone-900 dark:text-[#F0E8DE] placeholder-stone-400 dark:placeholder-[#8F8275] focus:outline-none focus:ring-2 focus:ring-[#A83232]/20 focus:border-[#A83232] transition"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className="absolute right-2.5 top-2.5 text-stone-400 hover:text-stone-600 dark:hover:text-[#F0E8DE]"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Status Filter Buttons */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0">
          <span className="text-xs text-stone-400 dark:text-[#8F8275] flex items-center gap-1 mr-1 shrink-0">
            <Filter className="w-3.5 h-3.5" />
            <span>Filter:</span>
          </span>
          {(['all', 'pending_verification', 'running', 'paused', 'completed'] as const).map((st) => (
            <button
              key={st}
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition shrink-0 cursor-pointer ${
                statusFilter === st
                  ? st === 'pending_verification'
                    ? 'bg-amber-600 text-white shadow-sm'
                    : 'bg-[#332F2B] dark:bg-[#F0E8DE] text-white dark:text-[#1B1714] shadow-sm'
                  : st === 'pending_verification' && pendingVerifyCount > 0
                  ? 'bg-amber-100 dark:bg-amber-950/60 hover:bg-amber-200 dark:hover:bg-amber-900/60 text-amber-900 dark:text-[#F3CE75] border border-amber-300 dark:border-amber-700'
                  : 'bg-stone-100 dark:bg-[#251F1A] hover:bg-stone-200 dark:hover:bg-[#332B24] text-stone-700 dark:text-[#D6C7B7]'
              }`}
            >
              {st === 'all'
                ? `All (${records.length})`
                : st === 'pending_verification'
                ? `Needs Verification (${pendingVerifyCount})`
                : st === 'running'
                ? `Active (${runningCount})`
                : st === 'paused'
                ? `Paused (${pausedCount})`
                : `Completed (${completedCount})`}
            </button>
          ))}
        </div>
      </div>

      {/* Violations Table / List */}
      <div className="bg-white dark:bg-[#1B1714] rounded-2xl border border-stone-200 dark:border-[#383028] shadow-sm overflow-hidden">
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-stone-200 dark:border-[#383028] flex flex-wrap items-center justify-between gap-3 bg-stone-50/50 dark:bg-[#201C18]">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h2 className="text-sm font-bold text-stone-900 dark:text-[#F0E8DE] uppercase tracking-wider">
              Recorded Violations ({filteredRecords.length})
            </h2>
            {selectedIds.size > 0 && (
              <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-red-100 dark:bg-red-950/60 text-[#A83232] dark:text-[#FF8A8A] border border-red-200 dark:border-red-900/60">
                {selectedIds.size} selected
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {selectedIds.size === 0 &&
              filteredRecords.some((r) => resolveEffectiveTimerStatus(r) === 'completed') && (
                <button
                  type="button"
                  onClick={() => {
                    const completedIds = filteredRecords
                      .filter((r) => resolveEffectiveTimerStatus(r) === 'completed')
                      .map((r) => r.id);
                    setSelectedIds(new Set(completedIds));
                  }}
                  className="px-2.5 py-1.5 rounded-xl border border-stone-200 dark:border-[#383028] bg-white dark:bg-[#251F1A] hover:bg-stone-100 dark:hover:bg-[#332B24] text-stone-700 dark:text-[#D6C7B7] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition"
                >
                  <CheckSquare className="w-3.5 h-3.5 text-emerald-600 dark:text-[#71865A]" />
                  <span>Select Completed</span>
                </button>
              )}

            {selectedIds.size > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="px-2.5 py-1.5 rounded-xl border border-stone-200 dark:border-[#383028] bg-white dark:bg-[#251F1A] hover:bg-stone-100 dark:hover:bg-[#332B24] text-stone-600 dark:text-[#D6C7B7] text-xs font-semibold cursor-pointer transition"
                >
                  Clear
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmBatchDelete(true)}
                  className="px-3 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-sm cursor-pointer transition"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Remove Selected ({selectedIds.size})</span>
                </button>
              </>
            )}
          </div>
        </div>

        {loading ? (
          <div className="py-16 text-center text-stone-500">
            <RefreshCw className="w-6 h-6 animate-spin mx-auto text-[#A83232] mb-2" />
            <p className="text-xs font-medium">Loading Violators Logbook...</p>
          </div>
        ) : filteredRecords.length === 0 ? (
          <div className="py-16 text-center px-4">
            <ShieldAlert className="w-12 h-12 mx-auto text-stone-300 mb-3" />
            <h3 className="text-sm font-bold text-stone-800">No Violation Records Found</h3>
            <p className="text-xs text-stone-500 max-w-sm mx-auto mt-1">
              {searchQuery || statusFilter !== 'all'
                ? 'No records match your search or filter criteria. Try clearing filters.'
                : 'No library violations have been logged yet. Use the form above to record a violation.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[700px]">
              <thead>
                <tr className="bg-stone-100/70 dark:bg-[#251F1A] border-b border-stone-200 dark:border-[#383028] text-[11px] font-bold text-stone-600 dark:text-[#A6998C] uppercase tracking-wider">
                  <th className="py-3 px-3 w-10 text-center whitespace-nowrap">
                    {(() => {
                      const allSelected =
                        filteredRecords.length > 0 &&
                        filteredRecords.every((r) => selectedIds.has(r.id));
                      return (
                        <button
                          type="button"
                          onClick={() => {
                            if (allSelected) {
                              setSelectedIds((prev) => {
                                const next = new Set(prev);
                                filteredRecords.forEach((r) => next.delete(r.id));
                                return next;
                              });
                            } else {
                              setSelectedIds((prev) => {
                                const next = new Set(prev);
                                filteredRecords.forEach((r) => next.add(r.id));
                                return next;
                              });
                            }
                          }}
                          title={allSelected ? 'Deselect all visible' : 'Select all visible'}
                          aria-label={allSelected ? 'Deselect all visible' : 'Select all visible'}
                          className="inline-flex items-center justify-center text-stone-500 hover:text-[#A83232] dark:text-[#A6998C] dark:hover:text-[#E25D5D] cursor-pointer"
                        >
                          {allSelected ? (
                            <CheckSquare className="w-4 h-4 text-[#A83232] dark:text-[#E25D5D]" />
                          ) : (
                            <Square className="w-4 h-4" />
                          )}
                        </button>
                      );
                    })()}
                  </th>
                  <th className="py-3 px-3 w-10 text-center whitespace-nowrap">#</th>
                  <th className="py-3 px-4 whitespace-nowrap">Violator & Student Info</th>
                  <th className="py-3 px-4 whitespace-nowrap">Violation Details</th>
                  <th className="py-3 px-4 whitespace-nowrap">Recorded By</th>
                  <th className="py-3 px-4 text-center w-56 whitespace-nowrap">Countdown Timer</th>
                  <th className="py-3 px-4 text-right w-24 whitespace-nowrap">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100 dark:divide-[#2D2620] text-xs">
                {filteredRecords.map((record, index) => {
                  const effStatus = resolveEffectiveTimerStatus(record);
                  const effRemaining = calculateEffectiveRemainingSeconds(record);
                  const durationSecs =
                    record.timer_duration_seconds || DEFAULT_TIMER_DURATION_SECONDS;
                  const durationButtonLabel = formatTimerDurationButton(durationSecs);
                  const durationTextLabel = formatTimerDurationText(durationSecs);
                  const isEditingThisDuration = editingDurationId === record.id;
                  const isPendingSync = isViolationPendingSync(record.id);

                  const isSelected = selectedIds.has(record.id);

                  return (
                    <tr
                      key={record.id}
                      className={`transition ${
                        isSelected
                          ? 'bg-red-50/60 dark:bg-red-950/30'
                          : effStatus === 'pending_verification'
                          ? 'bg-amber-100/80 dark:bg-amber-950/50 hover:bg-amber-100 dark:hover:bg-amber-950/65 border-l-4 border-l-amber-500 ring-1 ring-inset ring-amber-300/80 dark:ring-amber-700/60'
                          : effStatus === 'running'
                          ? 'bg-red-50/20 dark:bg-red-950/15 hover:bg-amber-50/30 dark:hover:bg-amber-950/20'
                          : effStatus === 'completed'
                          ? 'bg-emerald-50/10 dark:bg-emerald-950/15 hover:bg-amber-50/30 dark:hover:bg-amber-950/20'
                          : 'hover:bg-amber-50/30 dark:hover:bg-amber-950/20'
                      }`}
                    >
                      {/* Row Selection Checkbox */}
                      <td className="py-3.5 px-3 text-center">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(record.id)) next.delete(record.id);
                              else next.add(record.id);
                              return next;
                            });
                          }}
                          title={isSelected ? 'Deselect record' : 'Select record for batch removal'}
                          aria-label={isSelected ? 'Deselect record' : 'Select record'}
                          className="inline-flex items-center justify-center text-stone-400 hover:text-[#A83232] dark:text-[#8F8275] dark:hover:text-[#E25D5D] cursor-pointer"
                        >
                          {isSelected ? (
                            <CheckSquare className="w-4 h-4 text-[#A83232] dark:text-[#E25D5D]" />
                          ) : (
                            <Square className="w-4 h-4" />
                          )}
                        </button>
                      </td>

                      {/* Index */}
                      <td className="py-3.5 px-3 text-center font-mono text-stone-400 dark:text-[#8F8275] text-[11px]">
                        {index + 1}
                      </td>

                      {/* Violator Name & ID */}
                      <td className="py-3.5 px-4">
                        <div className="font-bold text-stone-900 dark:text-[#F0E8DE] text-sm">{record.violator_name}</div>
                        <div className="flex items-center gap-2 mt-0.5 text-stone-500 dark:text-[#A6998C] font-mono text-[11px]">
                          <span className="font-semibold text-stone-700 dark:text-[#D6C7B7] bg-stone-100 dark:bg-[#251F1A] px-1.5 py-0.5 rounded border border-stone-200 dark:border-[#383028]">
                            {record.student_id}
                          </span>
                          <span>•</span>
                          <span>{record.course}</span>
                        </div>
                        <div className="text-[10px] text-stone-400 dark:text-[#8F8275] mt-0.5 flex items-center gap-1.5 flex-wrap">
                          <span>Logged: {formatTimestampPHT(record.created_at)}</span>
                          {isPendingSync ? (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-[#F3CE75] border border-amber-300 dark:border-amber-800 font-semibold text-[9px]">
                              <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
                              Saved Locally · Pending Sync
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-[#88C57B] border border-emerald-200 dark:border-emerald-800 font-semibold text-[9px]">
                              <CheckCircle2 className="w-2.5 h-2.5" />
                              Synced
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Violation Details */}
                      <td className="py-3.5 px-4">
                        <div className="font-semibold text-stone-800 dark:text-[#E8DDD0]">{record.violation}</div>
                        {record.notes && (
                          <div className="text-[11px] text-stone-500 dark:text-[#A6998C] mt-0.5 italic">
                            Note: {record.notes}
                          </div>
                        )}
                      </td>

                      {/* Recorded By */}
                      <td className="py-3.5 px-4">
                        <div className="font-medium text-stone-800 dark:text-[#E8DDD0] flex items-center gap-1.5">
                          <UserCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-[#71865A] shrink-0" />
                          <span>{record.recorded_by_name || 'Student Assistant'}</span>
                        </div>
                        {record.recorded_by_staff_code && (
                          <div className="text-[10px] text-stone-400 dark:text-[#8F8275] font-mono ml-5">
                            Code: {getCleanDisplayStaffCode(record.recorded_by_staff_code)}
                          </div>
                        )}
                      </td>

                      {/* Countdown Timer Button & Controls */}
                      <td className="py-3.5 px-4 text-center">
                        <div className="flex flex-col items-center justify-center gap-1.5">
                          {/* Timer Status Card with Play/Pause/Resume, Verify & Custom Duration */}
                          {effStatus === 'pending_verification' ? (
                            <div className="flex flex-col items-center gap-1.5">
                              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-amber-200/80 dark:bg-amber-900/60 text-amber-950 dark:text-[#F6DCA0] border border-amber-400 dark:border-amber-600 font-mono font-bold text-xs">
                                <AlertTriangle className="w-3.5 h-3.5 text-amber-700 dark:text-[#E7B84B] shrink-0" />
                                <span>00:00 · Time&apos;s Up</span>
                              </div>
                              <button
                                type="button"
                                onClick={() => handleVerifyCompletion(record)}
                                className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition shadow-sm inline-flex items-center gap-1.5 cursor-pointer active:scale-95"
                                title={`Verify ${durationTextLabel} monitoring and mark as completed`}
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>Verify &amp; Complete</span>
                              </button>
                            </div>
                          ) : effStatus === 'completed' ? (
                            <div className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-[#9DD390] border border-emerald-300 dark:border-emerald-800 font-bold text-xs shadow-sm">
                              <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-[#71865A]" />
                              <span>Completed</span>
                              <span className="text-[10px] font-normal text-emerald-700 dark:text-[#88C57B] ml-1">
                                ({durationTextLabel} Finished)
                              </span>
                            </div>
                          ) : effStatus === 'running' ? (
                            <div className="flex items-center gap-2">
                              {/* Pulsing countdown pill */}
                              <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-red-100 dark:bg-red-950/60 text-[#A83232] dark:text-[#FF8A8A] border border-red-300 dark:border-red-800 font-mono font-bold text-sm shadow-sm">
                                <span className="w-2 h-2 rounded-full bg-red-600 animate-ping shrink-0" />
                                <span>{formatTimerCountdown(effRemaining)}</span>
                              </div>

                              {/* Pause Button */}
                              <button
                                type="button"
                                onClick={() => handlePauseTimer(record)}
                                className="p-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white shadow-sm transition active:scale-95 cursor-pointer"
                                title={`Pause ${durationTextLabel} Countdown (retains remaining time)`}
                              >
                                <Pause className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : effStatus === 'paused' ? (
                            <div className="flex items-center gap-2">
                              {/* Paused pill */}
                              <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-[#F3CE75] border border-amber-300 dark:border-amber-800 font-mono font-bold text-sm">
                                <Pause className="w-3.5 h-3.5 text-amber-600 dark:text-[#E7B84B]" />
                                <span>{formatTimerCountdown(effRemaining)}</span>
                                <span className="text-[10px] uppercase font-sans text-amber-600 dark:text-[#E7B84B] font-normal">
                                  Paused
                                </span>
                              </div>

                              {/* Play / Resume Button */}
                              <button
                                type="button"
                                onClick={() => handlePlayTimer(record)}
                                className="p-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm transition active:scale-95 cursor-pointer"
                                title={`Resume ${durationTextLabel} Countdown`}
                              >
                                <Play className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ) : isEditingThisDuration ? (
                            /* Inline custom duration editor before starting timer */
                            <div className="inline-flex items-center gap-1.5 bg-stone-50 dark:bg-[#251F1A] p-1.5 rounded-xl border border-stone-200 dark:border-[#383028]">
                              <input
                                type="text"
                                inputMode="numeric"
                                pattern="[0-9]*"
                                value={editingDurationMinutes}
                                onChange={(e) =>
                                  setEditingDurationMinutes(e.target.value.replace(/\D/g, ''))
                                }
                                placeholder="60"
                                className="w-14 px-2 py-1 text-xs font-mono font-bold text-center rounded-lg border border-stone-300 dark:border-[#383028] bg-white dark:bg-[#1E1915] text-stone-900 dark:text-[#F0E8DE] focus:outline-none focus:border-[#A83232]"
                                title="Duration in minutes (1–480)"
                              />
                              <span className="text-[10px] font-medium text-stone-500 dark:text-[#A6998C]">
                                min
                              </span>
                              <button
                                type="button"
                                onClick={() => handleSaveCustomDuration(record)}
                                className="p-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer transition"
                                title="Save custom duration"
                              >
                                <Check className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingDurationId(null);
                                  setEditingDurationMinutes('');
                                }}
                                className="p-1.5 rounded-lg bg-stone-200 dark:bg-[#332B24] hover:bg-stone-300 text-stone-700 dark:text-[#D6C7B7] cursor-pointer transition"
                                title="Cancel"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </div>
                          ) : (
                            /* Stopped / Ready state */
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handlePlayTimer(record)}
                                className="px-3 py-1.5 rounded-xl bg-[#A83232] hover:bg-[#8B2626] text-white text-xs font-bold transition shadow-sm flex items-center gap-1.5 cursor-pointer"
                                title={`Start ${durationTextLabel} Countdown Timer`}
                              >
                                <Play className="w-3.5 h-3.5" />
                                <span>Start {durationButtonLabel} Timer</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingDurationId(record.id);
                                  setEditingDurationMinutes(
                                    String(Math.max(1, Math.round(durationSecs / 60)))
                                  );
                                }}
                                className="p-1.5 rounded-xl border border-stone-200 dark:border-[#383028] bg-stone-50 dark:bg-[#251F1A] hover:bg-stone-100 dark:hover:bg-[#332B24] text-stone-600 dark:text-[#D6C7B7] cursor-pointer transition"
                                title="Customize countdown duration"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}

                          {/* Completion or Started sub-label */}
                          {effStatus === 'completed' && record.completed_at && (
                            <div className="text-[10px] text-stone-400 dark:text-[#8F8275]">
                              Done at: {formatTimestampPHT(record.completed_at)}
                            </div>
                          )}
                          {effStatus === 'running' && (
                            <div className="text-[10px] text-red-600 dark:text-[#FF8A8A] font-medium animate-pulse">
                              Counting down live...
                            </div>
                          )}
                        </div>
                      </td>

                      {/* Remove Button (Far Right) */}
                      <td className="py-3.5 px-4 text-right">
                        <button
                          onClick={() => setRecordToDelete(record)}
                          className="px-2.5 py-1.5 rounded-lg border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 text-xs font-medium transition flex items-center gap-1 ml-auto cursor-pointer"
                          title="Remove this violation record"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Remove</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Single & Multiple Delete Confirmation Modal */}
      {(recordToDelete || (confirmBatchDelete && selectedRecordsList.length > 0)) &&
        createPortal(
          <div className="fixed inset-0 z-[9999] flex items-center justify-center p-3 sm:p-4 bg-[#332F2B]/65 dark:bg-black/80 backdrop-blur-[2px] animate-fade-in">
            <div className="bg-white dark:bg-[#1E1915] rounded-2xl max-w-md w-full p-5 sm:p-6 shadow-2xl border border-stone-200 dark:border-[#383028] max-h-[90vh] overflow-y-auto">
            <div className="w-12 h-12 rounded-full bg-red-100 dark:bg-red-950/60 text-red-600 dark:text-[#E25D5D] flex items-center justify-center mx-auto mb-4">
              <AlertTriangle className="w-6 h-6" />
            </div>
            {recordToDelete ? (
              <>
                <h3 className="text-base font-bold text-stone-900 dark:text-[#F0E8DE] text-center">
                  Remove Violation Record?
                </h3>
                <p className="text-xs text-stone-600 dark:text-[#C5B7A8] text-center mt-2 leading-relaxed">
                  Are you sure you want to remove the violation record for{' '}
                  <strong className="text-stone-900 dark:text-[#FFFFFF]">{recordToDelete.violator_name}</strong> (
                  {recordToDelete.student_id})?
                </p>
              </>
            ) : (
              <>
                <h3 className="text-base font-bold text-stone-900 dark:text-[#F0E8DE] text-center">
                  Remove {selectedRecordsList.length} Violation Records?
                </h3>
                <p className="text-xs text-stone-600 dark:text-[#C5B7A8] text-center mt-2 leading-relaxed">
                  Are you sure you want to permanently remove all{' '}
                  <strong className="text-stone-900 dark:text-[#FFFFFF]">{selectedRecordsList.length}</strong> selected
                  violation records?
                </p>
                <div className="mt-3 rounded-xl bg-stone-50 dark:bg-[#251F1A] border border-stone-200 dark:border-[#383028] px-3 py-2 text-[11px] text-stone-600 dark:text-[#D6C7B7] space-y-1 max-h-28 overflow-y-auto">
                  {selectedRecordsList.slice(0, 4).map((r) => (
                    <div key={r.id} className="flex items-center justify-between gap-2 truncate">
                      <span className="font-semibold truncate">{r.violator_name}</span>
                      <span className="font-mono text-[10px] text-stone-400 shrink-0">{r.student_id}</span>
                    </div>
                  ))}
                  {selectedRecordsList.length > 4 && (
                    <div className="text-[10px] text-stone-400 pt-0.5">
                      +{selectedRecordsList.length - 4} more selected
                    </div>
                  )}
                </div>
              </>
            )}
            <p className="text-[11px] text-stone-400 dark:text-[#8F8275] text-center mt-2">
              This action will remove the selected record(s) and their timer(s) from the logbook.
            </p>

            <div className="mt-6 flex items-center justify-end gap-3">
              <button
                type="button"
                disabled={deleting}
                onClick={() => {
                  setRecordToDelete(null);
                  setConfirmBatchDelete(false);
                }}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-stone-700 dark:text-[#D6C7B7] bg-stone-100 dark:bg-[#251F1A] hover:bg-stone-200 dark:hover:bg-[#332B24] transition cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="px-4 py-2 rounded-xl text-xs font-semibold text-white bg-red-600 hover:bg-red-700 transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {deleting && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                <span>
                  {recordToDelete
                    ? 'Yes, Remove Record'
                    : `Yes, Remove All (${selectedRecordsList.length})`}
                </span>
              </button>
            </div>
          </div>
        </div>,
          document.body
        )}

      {/* Student Assistant Add Violation Modal (if triggered via button) */}
      {showAddModal &&
        createPortal(
          <div className="fixed inset-0 z-[9999] flex items-center justify-center p-3 sm:p-4 bg-[#332F2B]/65 dark:bg-black/80 backdrop-blur-[2px] animate-fade-in">
            <div className="bg-white dark:bg-[#1E1915] rounded-2xl max-w-xl w-full p-5 sm:p-6 shadow-2xl border border-stone-200 dark:border-[#383028] max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-stone-200 dark:border-[#383028]">
              <div className="flex items-center gap-2">
                <ShieldAlert className="w-5 h-5 text-[#A83232] dark:text-[#E25D5D]" />
                <h3 className="text-base font-bold text-stone-900 dark:text-[#F0E8DE]">Log New Library Violation</h3>
              </div>
              <button
                onClick={() => setShowAddModal(false)}
                className="text-stone-400 hover:text-stone-600 dark:hover:text-[#F0E8DE] p-1.5 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmitViolation} className="mt-4 space-y-4">
              {formError && (
                <div className="p-3 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 text-red-700 dark:text-[#FF8A8A] rounded-xl text-xs font-medium flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-stone-700 dark:text-[#D6C7B7] uppercase tracking-wider mb-1">
                  Violator&apos;s Name <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={violatorName}
                  onChange={(e) => setViolatorName(e.target.value.toUpperCase())}
                  placeholder="e.g. Gary Luis Alquiza"
                  className="w-full px-3 py-2 text-sm rounded-xl border border-stone-300 dark:border-[#383028] bg-white dark:bg-[#251F1A] text-stone-900 dark:text-[#F0E8DE] placeholder-stone-400 dark:placeholder-[#8F8275] focus:outline-none focus:ring-2 focus:ring-[#A83232]/20 focus:border-[#A83232] uppercase placeholder:normal-case"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-stone-700 dark:text-[#D6C7B7] uppercase tracking-wider mb-1">
                    Student ID <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    required
                    value={studentId}
                    onKeyDown={(e) => {
                      if (
                        e.key.length === 1 &&
                        !/^\d$/.test(e.key) &&
                        !e.ctrlKey &&
                        !e.metaKey &&
                        !e.altKey
                      ) {
                        e.preventDefault();
                      }
                    }}
                    onChange={(e) => setStudentId(e.target.value.replace(/\D/g, ''))}
                    placeholder="e.g. 920155"
                    className="w-full px-3 py-2 text-sm rounded-xl border border-stone-300 dark:border-[#383028] bg-white dark:bg-[#251F1A] text-stone-900 dark:text-[#F0E8DE] placeholder-stone-400 dark:placeholder-[#8F8275] focus:outline-none focus:ring-2 focus:ring-[#A83232]/20 focus:border-[#A83232] font-mono placeholder:font-sans"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-stone-700 dark:text-[#D6C7B7] uppercase tracking-wider mb-1">
                    Course / Program <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={course}
                    onChange={(e) => setCourse(e.target.value.toUpperCase())}
                    placeholder="e.g. BSIT"
                    className="w-full px-3 py-2 text-sm rounded-xl border border-stone-300 dark:border-[#383028] bg-white dark:bg-[#251F1A] text-stone-900 dark:text-[#F0E8DE] placeholder-stone-400 dark:placeholder-[#8F8275] focus:outline-none focus:ring-2 focus:ring-[#A83232]/20 focus:border-[#A83232] uppercase placeholder:normal-case"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-stone-700 dark:text-[#D6C7B7] uppercase tracking-wider mb-1">
                  Violation <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={violation}
                  onChange={(e) => setViolation(e.target.value.toUpperCase())}
                  placeholder="Specify violation..."
                  className="w-full px-3 py-2 text-sm rounded-xl border border-stone-300 dark:border-[#383028] bg-white dark:bg-[#251F1A] text-stone-900 dark:text-[#F0E8DE] placeholder-stone-400 dark:placeholder-[#8F8275] focus:outline-none focus:ring-2 focus:ring-[#A83232]/20 focus:border-[#A83232] uppercase placeholder:normal-case"
                />
              </div>

              {/* Customizable Countdown Timer Duration (Default: 60 minutes / 1 hour) */}
              <div className="p-3.5 rounded-xl border border-stone-200 dark:border-[#383028] bg-stone-50/70 dark:bg-[#251F1A] space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-xs font-bold text-stone-700 dark:text-[#D6C7B7] uppercase tracking-wider flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-[#A83232] dark:text-[#E25D5D]" />
                    <span>Countdown Timer Duration (Minutes)</span>
                  </label>
                  <span className="text-[11px] font-semibold text-[#71865A]">
                    Default: 60 mins (1 Hr)
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      value={timerMinutesInput}
                      onKeyDown={(e) => {
                        if (
                          e.key.length === 1 &&
                          !/^\d$/.test(e.key) &&
                          !e.ctrlKey &&
                          !e.metaKey &&
                          !e.altKey
                        ) {
                          e.preventDefault();
                        }
                      }}
                      onChange={(e) => setTimerMinutesInput(e.target.value.replace(/\D/g, ''))}
                      placeholder="60"
                      className="w-20 px-3 py-1.5 text-sm font-mono font-bold text-center rounded-xl border border-stone-300 dark:border-[#383028] bg-white dark:bg-[#1E1915] text-stone-900 dark:text-[#F0E8DE] focus:outline-none focus:ring-2 focus:ring-[#A83232]/20 focus:border-[#A83232]"
                    />
                    <span className="text-xs font-medium text-stone-600 dark:text-[#A6998C]">
                      minutes
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {[15, 30, 45, 60, 90, 120].map((mins) => {
                      const active =
                        (timerMinutesInput.trim() === '' ? 60 : Number(timerMinutesInput)) === mins;
                      return (
                        <button
                          key={mins}
                          type="button"
                          onClick={() => setTimerMinutesInput(String(mins))}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition cursor-pointer ${
                            active
                              ? 'bg-[#A83232] text-white border-[#A83232]'
                              : 'bg-white dark:bg-[#1E1915] text-stone-700 dark:text-[#D6C7B7] border-stone-200 dark:border-[#383028] hover:bg-stone-100 dark:hover:bg-[#332B24]'
                          }`}
                        >
                          {mins === 60 ? '60m (1 Hr)' : `${mins}m`}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <p className="text-[11px] text-stone-500 dark:text-[#A6998C]">
                  {(() => {
                    const parsed = parseInt(timerMinutesInput, 10);
                    const effMins =
                      timerMinutesInput.trim() === ''
                        ? 60
                        : Number.isFinite(parsed) && parsed > 0
                        ? Math.min(480, parsed)
                        : 60;
                    return `Selected timer: ${formatTimerDurationText(
                      effMins * 60
                    )} (${formatTimerCountdown(effMins * 60)}). Leave blank to use the 1-hour default.`;
                  })()}
                </p>
              </div>

              <div className="p-3 bg-stone-50 dark:bg-[#251F1A] rounded-xl border border-stone-200 dark:border-[#383028] text-xs text-stone-600 dark:text-[#A6998C]">
                <span className="font-semibold text-stone-800 dark:text-[#E8DDD0]">Recording Assistant (Automatic): </span>
                {profile.full_name || 'Student Assistant'}
              </div>

              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 rounded-xl text-xs font-semibold text-stone-700 dark:text-[#D6C7B7] bg-stone-100 dark:bg-[#251F1A] hover:bg-stone-200 dark:hover:bg-[#332B24] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-5 py-2 rounded-xl text-xs font-bold text-white bg-[#A83232] hover:bg-[#8B2626] shadow-sm flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {submitting && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  <span>Save Record & Arm Timer</span>
                </button>
              </div>
            </form>
          </div>
        </div>,
          document.body
        )}
    </div>
  );
};

export default ViolatorsLogbook;
