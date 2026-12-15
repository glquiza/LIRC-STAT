import { SupabaseClient } from '@supabase/supabase-js';
import * as XLSX from 'xlsx';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  AlignmentType,
  BorderStyle,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import { formatTimestampPHT, getTodayPHT } from './statistics';
import {
  enqueueViolationCreate,
  enqueueViolationDelete,
  enqueueViolationUpdate,
  getViolatorsQueue,
  isBrowserOnline,
  isNetworkError,
  QueuedViolationMutation,
  registerViolatorsSyncRunner,
  setViolatorsQueue,
} from './offlineSync';
import {
  fetchAllLoginDirectoryRows,
  fetchAllPages,
  invalidateLoginDirectoryCache,
  isNativeEndpointUnavailable,
  markNativeEndpointUnavailable,
  withTimeout,
} from './supabasePagination';

let legacyViolationsDirConfirmedEmpty = false;

export type TimerStatus = 'stopped' | 'running' | 'paused' | 'pending_verification' | 'completed';

export interface LibraryViolationRecord {
  id: string;
  carrierId?: string;
  violator_name: string;
  student_id: string;
  course: string;
  violation: string;
  recorded_by_id: string | null;
  recorded_by_name: string;
  recorded_by_staff_code?: string;
  timer_duration_seconds: number; // Default 3600 (1 hour)
  remaining_seconds: number;      // Seconds left when stopped/paused
  timer_status: TimerStatus;
  timer_started_at: string | null; // ISO string when current running segment started
  completed_at: string | null;    // ISO string when timer reached zero or marked completed
  notes?: string;
  created_at: string;
  updated_at: string;
}

export const VIOLATORS_STORAGE_KEY = 'lirc_library_violations_v1';
export const VIOLATORS_DELETED_KEY = 'lirc_violators_deleted_ids';
export const VIOLATORS_BROADCAST_CHANNEL = 'lirc_violators_channel';
export const VIOLATORS_CROSS_TAB_CHANNEL = 'lirc_violators_realtime';
export const VIOLATION_CARRIER_PREFIX = 'VIOLATION_CARRIER::';
export const VIOLATION_UPDATE_PREFIX = 'VIOLATION_UPDATE::';
export const VIOLATION_DELETE_PREFIX = 'VIOLATION_DELETE::';
export const VIOLATION_STAFF_CODE_PREFIX = 'VIOL_REC::';
export const DEFAULT_TIMER_DURATION_MINUTES = 60;
export const DEFAULT_TIMER_DURATION_SECONDS = DEFAULT_TIMER_DURATION_MINUTES * 60; // 1 hour

/**
 * Formats a timer duration in seconds into a compact badge/button label
 * (e.g. 3600 -> "1-Hr", 1800 -> "30-Min", 5400 -> "1h 30m").
 */
export function formatTimerDurationButton(seconds: number): string {
  const mins = Math.max(1, Math.round((Number(seconds) || DEFAULT_TIMER_DURATION_SECONDS) / 60));
  if (mins === 60) return '1-Hr';
  if (mins % 60 === 0) {
    const hrs = mins / 60;
    return `${hrs}-Hr`;
  }
  if (mins > 60) {
    const hrs = Math.floor(mins / 60);
    const rem = mins % 60;
    return `${hrs}h ${rem}m`;
  }
  return `${mins}-Min`;
}

/**
 * Formats a timer duration in seconds into a readable completion label
 * (e.g. 3600 -> "1 Hr", 1800 -> "30 Mins", 5400 -> "1 Hr 30 Mins").
 */
export function formatTimerDurationText(seconds: number): string {
  const mins = Math.max(1, Math.round((Number(seconds) || DEFAULT_TIMER_DURATION_SECONDS) / 60));
  if (mins === 60) return '1 Hr';
  if (mins % 60 === 0) {
    const hrs = mins / 60;
    return `${hrs} Hrs`;
  }
  if (mins > 60) {
    const hrs = Math.floor(mins / 60);
    const rem = mins % 60;
    return `${hrs} Hr${hrs > 1 ? 's' : ''} ${rem} Min${rem > 1 ? 's' : ''}`;
  }
  return `${mins} Min${mins > 1 ? 's' : ''}`;
}

/**
 * Unicode-safe Base64 encoder (handles non-ASCII Philippine student names safely)
 */
export function encodeUnicodeBase64(str: string): string {
  try {
    return btoa(
      encodeURIComponent(str).replace(/%([0-9A-F]{2})/g, (_, p1) =>
        String.fromCharCode(parseInt(p1, 16))
      )
    );
  } catch {
    try {
      return btoa(unescape(encodeURIComponent(str)));
    } catch {
      return btoa(str);
    }
  }
}

/**
 * Unicode-safe Base64 decoder
 */
export function decodeUnicodeBase64(str: string): string {
  try {
    return decodeURIComponent(
      Array.prototype.map
        .call(atob(str), (c: string) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
        .join('')
    );
  } catch {
    try {
      return decodeURIComponent(escape(atob(str)));
    } catch {
      return atob(str);
    }
  }
}

/**
 * Common library violation categories for quick selection or pill chips
 */
export const COMMON_VIOLATIONS = [
  'Disorderly Conduct / Excessive Noise',
  'Phone Noise',
  'Eating / Drinking in Non-Designated Area',
  'Improper Attire / Failure to Wear School ID',
  'Unauthorized Moving / Reserving of Tables & Chairs',
  'Mutilation or Defacing Library Materials',
  'Refusal to Cooperate with Library Staff / Duty SA',
  'Unauthorized Use of Restricted Library Equipment',
  'Loitering / Sleeping in Reading Areas',
];

/**
 * Calculates accurate remaining seconds using wall-clock timestamp comparison
 * to ensure accuracy across tab backgrounding, minimization, or page reload.
 */
export function calculateEffectiveRemainingSeconds(record: LibraryViolationRecord): number {
  if (record.timer_status === 'completed' || record.timer_status === 'pending_verification') return 0;
  if (record.timer_status === 'stopped' || record.timer_status === 'paused') {
    return Math.max(0, record.remaining_seconds);
  }
  if (record.timer_status === 'running' && record.timer_started_at) {
    const startedMs = new Date(record.timer_started_at).getTime();
    if (Number.isNaN(startedMs)) {
      return Math.max(0, record.remaining_seconds);
    }
    const elapsed = Math.max(0, Math.floor((Date.now() - startedMs) / 1000));
    const remaining = record.remaining_seconds - elapsed;
    return Math.max(0, remaining);
  }
  return Math.max(0, record.remaining_seconds);
}

/**
 * Resolves the real-time status of a record's timer. If running and countdown reached 0,
 * it returns 'pending_verification' until a staff user verifies and marks it completed.
 */
export function resolveEffectiveTimerStatus(record: LibraryViolationRecord): TimerStatus {
  if (record.timer_status === 'completed') return 'completed';
  if (record.timer_status === 'pending_verification') return 'pending_verification';
  if (record.timer_status === 'running') {
    const remaining = calculateEffectiveRemainingSeconds(record);
    if (remaining <= 0) return 'pending_verification';
    return 'running';
  }
  return record.timer_status;
}

/**
 * Formats seconds into HH:MM:SS or MM:SS
 */
export function formatTimerCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;

  if (hours > 0) {
    return `${hours.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

/**
 * Read cached violations from localStorage
 */
export function getViolationsFromStorage(): LibraryViolationRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(VIOLATORS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error('[ViolatorsLogbook] Failed to read from localStorage:', err);
    return [];
  }
}

/**
 * Save violations to localStorage and optionally notify other tabs/components
 */
export function saveViolationsToStorage(
  records: LibraryViolationRecord[],
  broadcastLocal = true
): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(VIOLATORS_STORAGE_KEY, JSON.stringify(records));
    if (broadcastLocal) {
      window.dispatchEvent(new CustomEvent('lirc_violators_updated', { detail: records }));
    }
  } catch (err) {
    console.error('[ViolatorsLogbook] Failed to save to localStorage:', err);
  }
}

/**
 * Returns set of deleted violation IDs from local storage blacklist.
 */
export function getDeletedViolationIds(): Set<string> {
  const set = new Set<string>();
  if (typeof window === 'undefined') return set;
  try {
    const raw = localStorage.getItem(VIOLATORS_DELETED_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        arr.forEach((k: string) => {
          if (k && typeof k === 'string') set.add(k.trim().toLowerCase());
        });
      }
    }
  } catch {
    // ignore
  }
  return set;
}

/**
 * Records deleted violation IDs into local blacklist to prevent unwanted resurrection.
 */
export function recordDeletedViolationId(...ids: (string | undefined | null)[]): void {
  if (typeof window === 'undefined') return;
  try {
    const current = getDeletedViolationIds();
    ids.forEach((id) => {
      if (id && typeof id === 'string' && id.trim()) {
        current.add(id.trim().toLowerCase());
      }
    });
    localStorage.setItem(VIOLATORS_DELETED_KEY, JSON.stringify(Array.from(current)));
  } catch {
    // ignore
  }
}

/**
 * Returns count of currently active (running or paused) violation countdowns
 */
export function getActiveViolationsCount(): number {
  const records = getViolationsFromStorage();
  const deleted = getDeletedViolationIds();
  return records.filter((r) => {
    if (deleted.has(r.id.toLowerCase())) return false;
    if (r.carrierId && deleted.has(r.carrierId.toLowerCase())) return false;
    const st = resolveEffectiveTimerStatus(r);
    return st === 'running' || st === 'paused' || st === 'pending_verification';
  }).length;
}

let activeViolatorsBroadcastChannel: any = null;

/**
 * Broadcast event across open tabs and Supabase Realtime channel
 */
export function broadcastViolatorsChange(
  action: 'created' | 'updated' | 'deleted' | 'sync',
  record?: any,
  supabase?: SupabaseClient | null,
  emitLocalWindow = true
) {
  if (typeof window !== 'undefined') {
    try {
      const bc = new BroadcastChannel(VIOLATORS_CROSS_TAB_CHANNEL);
      bc.postMessage({ action, record, timestamp: Date.now() });
      bc.close();
    } catch {
      // ignore if unsupported
    }
    if (emitLocalWindow) {
      window.dispatchEvent(new CustomEvent('lirc_violators_updated', { detail: { action, record } }));
    }
  }

  if (supabase && activeViolatorsBroadcastChannel && activeViolatorsBroadcastChannel.state === 'joined') {
    try {
      void activeViolatorsBroadcastChannel.send({
        type: 'broadcast',
        event: 'violations_updated',
        payload: { action, record, timestamp: Date.now() },
      });
    } catch (err) {
      console.warn('[ViolatorsLogbook] Realtime broadcast warning:', err);
    }
  }
}

/**
 * Parse carrier row from get_login_directory
 */
export function parseCarrierViolationRecord(row: {
  id: string;
  full_name: string;
  staff_code?: string;
}): 
  | { type: 'record'; record: LibraryViolationRecord }
  | { type: 'update'; id: string; updates: Partial<LibraryViolationRecord>; updated_at: string }
  | { type: 'delete'; id: string }
  | null {
  const fn = (row.full_name || '').trim();

  // 1. Check for Tombstone Deletion carrier
  if (fn.startsWith(VIOLATION_DELETE_PREFIX)) {
    const deletedId = fn.slice(VIOLATION_DELETE_PREFIX.length).trim();
    return { type: 'delete', id: deletedId };
  }

  // 2. Check for Timer/Status Update carrier
  if (fn.startsWith(VIOLATION_UPDATE_PREFIX)) {
    try {
      const b64 = fn.slice(VIOLATION_UPDATE_PREFIX.length).trim();
      const json = decodeUnicodeBase64(b64);
      const parsed = JSON.parse(json);
      if (parsed && parsed.id && parsed.updates) {
        return {
          type: 'update',
          id: String(parsed.id),
          updates: parsed.updates,
          updated_at: parsed.updated_at || '1970-01-01T00:00:00.000Z',
        };
      }
    } catch {
      // ignore
    }
    return null;
  }

  // 3. Check for Base Violation Carrier
  if (fn.startsWith(VIOLATION_CARRIER_PREFIX)) {
    try {
      const b64 = fn.slice(VIOLATION_CARRIER_PREFIX.length).trim();
      const json = decodeUnicodeBase64(b64);
      const parsed = JSON.parse(json);
      if (parsed && parsed.violator_name) {
        return {
          type: 'record',
          record: {
            id: String(parsed.id || row.id),
            carrierId: row.id,
            violator_name: parsed.violator_name || '',
            student_id: parsed.student_id || '',
            course: parsed.course || '',
            violation: parsed.violation || '',
            recorded_by_id: parsed.recorded_by_id || null,
            recorded_by_name: parsed.recorded_by_name || '',
            recorded_by_staff_code: parsed.recorded_by_staff_code || '',
            timer_duration_seconds: Number(parsed.timer_duration_seconds) || DEFAULT_TIMER_DURATION_SECONDS,
            remaining_seconds: Number(parsed.remaining_seconds) ?? DEFAULT_TIMER_DURATION_SECONDS,
            timer_status: (parsed.timer_status as TimerStatus) || 'stopped',
            timer_started_at: parsed.timer_started_at || null,
            completed_at: parsed.completed_at || null,
            notes: parsed.notes || '',
            created_at: parsed.created_at || new Date().toISOString(),
            updated_at: parsed.updated_at || parsed.created_at || '1970-01-01T00:00:00.000Z',
          },
        };
      }
    } catch {
      // ignore
    }
    return null;
  }

  return null;
}

/**
 * Persist a violation record as a carrier profile in Supabase user_profiles via register_staff_account
 */
async function persistCarrierRecord(
  record: LibraryViolationRecord,
  supabase: SupabaseClient
): Promise<string | null> {
  try {
    const b64 = encodeUnicodeBase64(JSON.stringify(record));
    const randSuffix = Math.random().toString(36).slice(2, 6);
    const cleanKey = `${record.id.replace(/[^a-zA-Z0-9]/g, '').slice(-8)}_${Date.now().toString().slice(-4)}_${randSuffix}`;
    const cleanStudentId = record.student_id.replace(/[^a-zA-Z0-9-]/g, '').slice(0, 16);
    const { data: uid, error } = await supabase.rpc('register_staff_account', {
      p_email: `viol_${cleanKey}@lirc.internal`,
      p_username: `viol_${cleanKey}`,
      p_password: 'Password123!',
      p_full_name: `${VIOLATION_CARRIER_PREFIX}${b64}`,
      p_staff_code: `${VIOLATION_STAFF_CODE_PREFIX}${cleanStudentId}`,
      p_role: 'student_assistant',
    });

    if (!error && uid) {
      return String(uid);
    }
  } catch (err) {
    console.warn('[ViolatorsLogbook] persistCarrierRecord warning:', err);
  }
  return null;
}

let activeViolatorsSyncPromise: Promise<number> | null = null;

/**
 * Flush any locally queued Violators Logbook mutations (create, update timer, delete) to Supabase.
 */
export async function syncViolatorsQueue(
  supabase: SupabaseClient,
  options?: { includeErrored?: boolean }
): Promise<number> {
  if (activeViolatorsSyncPromise) {
    return activeViolatorsSyncPromise;
  }

  let shouldFlushNewItems = false;
  activeViolatorsSyncPromise = (async () => {
    const queue = getViolatorsQueue().sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
    if (queue.length === 0 || !isBrowserOnline()) return 0;

    const pendingItems = queue.filter((i) =>
      options?.includeErrored ? true : i.status !== 'error'
    );
    if (pendingItems.length === 0) return 0;

    let syncedCount = 0;
    const processedVersions = new Map<string, string>();
    const createdCarrierIds = new Map<string, string>();
    pendingItems.forEach((i) => processedVersions.set(i.clientId, i.updatedAt));
    const remaining: QueuedViolationMutation[] = queue.filter((i) =>
      options?.includeErrored ? false : i.status === 'error'
    );

    for (const item of pendingItems) {
      if (!isBrowserOnline()) {
        remaining.push(item);
        continue;
      }

      try {
        if (item.action === 'create' && item.record) {
          const rec = item.record;
          let nativeOk = false;
          let nativeNetworkFail = false;

          if (!isNativeEndpointUnavailable('library_violations')) try {
            const { error: insErr } = await supabase.from('library_violations').insert([
              {
                id: rec.id,
                violator_name: rec.violator_name,
                student_id: rec.student_id,
                course: rec.course,
                violation: rec.violation,
                recorded_by_id: rec.recorded_by_id,
                recorded_by_name: rec.recorded_by_name,
                recorded_by_staff_code: rec.recorded_by_staff_code || '',
                timer_duration_seconds: rec.timer_duration_seconds,
                remaining_seconds: rec.remaining_seconds,
                timer_status: rec.timer_status,
                timer_started_at: rec.timer_started_at,
                completed_at: rec.completed_at,
                notes: rec.notes || '',
                created_at: rec.created_at,
                updated_at: rec.updated_at,
              },
            ]);
            if (!insErr) {
              nativeOk = true;
            } else if (insErr.code === '23505') {
              // Row already exists (e.g. timer was started while create was in flight) — sync latest timer state
              const { error: updAfterDupErr } = await supabase
                .from('library_violations')
                .update({
                  remaining_seconds: rec.remaining_seconds,
                  timer_status: rec.timer_status,
                  timer_started_at: rec.timer_started_at,
                  completed_at: rec.completed_at,
                  timer_duration_seconds: rec.timer_duration_seconds,
                  notes: rec.notes || '',
                  updated_at: rec.updated_at,
                })
                .eq('id', rec.id);
              if (!updAfterDupErr) {
                nativeOk = true;
              } else if (isNetworkError(updAfterDupErr)) {
                nativeNetworkFail = true;
              } else {
                markNativeEndpointUnavailable('library_violations', updAfterDupErr);
              }
            } else if (isNetworkError(insErr)) {
              nativeNetworkFail = true;
            } else {
              markNativeEndpointUnavailable('library_violations', insErr);
            }
          } catch (err) {
            if (isNetworkError(err)) nativeNetworkFail = true;
          }

          let carrierOk = Boolean(rec.carrierId);
          // Only fall back to carrier profile storage when native table write did not succeed
          if (!nativeOk && !nativeNetworkFail) {
            if (!carrierOk) {
              const carrierId = await persistCarrierRecord(rec, supabase);
              if (carrierId) {
                carrierOk = true;
                createdCarrierIds.set(item.clientId, carrierId);
                const cur = getViolationsFromStorage();
                saveViolationsToStorage(
                  cur.map((r) => (r.id === rec.id ? { ...r, carrierId } : r)),
                  false
                );
              }
            } else {
              // Carrier already exists on server; persist any updated fields as a VUPD carrier
              try {
                const updatePayload = {
                  id: rec.id,
                  updates: {
                    timer_duration_seconds: rec.timer_duration_seconds,
                    remaining_seconds: rec.remaining_seconds,
                    timer_status: rec.timer_status,
                    timer_started_at: rec.timer_started_at,
                    completed_at: rec.completed_at,
                    notes: rec.notes || '',
                  },
                  updated_at: rec.updated_at,
                };
                const b64 = encodeUnicodeBase64(JSON.stringify(updatePayload));
                const randSuffix = Math.random().toString(36).slice(2, 6);
                const cleanKey = `${rec.id.replace(/[^a-zA-Z0-9]/g, '').slice(-8)}_${Date.now().toString().slice(-4)}_${randSuffix}`;
                const { error: rpcErr } = await supabase.rpc('register_staff_account', {
                  p_email: `vupd_${cleanKey}@lirc.internal`,
                  p_username: `vupd_${cleanKey}`,
                  p_password: 'Password123!',
                  p_full_name: `${VIOLATION_UPDATE_PREFIX}${b64}`,
                  p_staff_code: `VIOL_UPD::${rec.id.slice(0, 16)}`,
                  p_role: 'student_assistant',
                });
                if (!rpcErr) carrierOk = true;
                else carrierOk = false;
              } catch {
                carrierOk = false;
              }
            }
          }

          if (nativeOk || carrierOk) {
            syncedCount++;
          } else if (nativeNetworkFail || !isBrowserOnline()) {
            remaining.push({
              ...item,
              status: 'pending',
              retryCount: item.retryCount + 1,
            });
          } else {
            // Non-network server rejection: mark error so it doesn't spin endlessly every frame
            remaining.push({
              ...item,
              status: 'error',
              errorMessage: 'Unable to sync entry with server.',
              retryCount: item.retryCount + 1,
            });
          }
        } else if (item.action === 'update' && item.updates) {
          const updates = item.updates;
          let nativeNetworkFail = false;
          let nativeOk = false;
          let carrierOk = false;

          try {
            const dbPayload: any = {
              updated_at: item.updatedAt,
            };
            if (updates.timer_status !== undefined) dbPayload.timer_status = updates.timer_status;
            if (updates.timer_duration_seconds !== undefined) {
              dbPayload.timer_duration_seconds = updates.timer_duration_seconds;
            }
            if (updates.remaining_seconds !== undefined) {
              dbPayload.remaining_seconds = updates.remaining_seconds;
            }
            if (updates.timer_started_at !== undefined) {
              dbPayload.timer_started_at = updates.timer_started_at;
            }
            if (updates.completed_at !== undefined) dbPayload.completed_at = updates.completed_at;
            if (updates.notes !== undefined) dbPayload.notes = updates.notes;

            if (!isNativeEndpointUnavailable('library_violations')) {
              const { data: updData, error: updErr } = await supabase
                .from('library_violations')
                .update(dbPayload)
                .eq('id', item.violationId)
                .select('id');
              if (!updErr && Array.isArray(updData) && updData.length > 0) nativeOk = true;
              else if (updErr && isNetworkError(updErr)) nativeNetworkFail = true;
              else if (updErr) markNativeEndpointUnavailable('library_violations', updErr);
            }
          } catch (err) {
            if (isNetworkError(err)) nativeNetworkFail = true;
          }

          if (!nativeOk && !nativeNetworkFail) {
            try {
              const updatePayload = {
                id: item.violationId,
                updates,
                updated_at: item.updatedAt,
              };
              const b64 = encodeUnicodeBase64(JSON.stringify(updatePayload));
              const randSuffix = Math.random().toString(36).slice(2, 6);
              const cleanKey = `${item.violationId.replace(/[^a-zA-Z0-9]/g, '').slice(-8)}_${Date.now().toString().slice(-4)}_${randSuffix}`;
              const { error: rpcErr } = await supabase.rpc('register_staff_account', {
                p_email: `vupd_${cleanKey}@lirc.internal`,
                p_username: `vupd_${cleanKey}`,
                p_password: 'Password123!',
                p_full_name: `${VIOLATION_UPDATE_PREFIX}${b64}`,
                p_staff_code: `VIOL_UPD::${item.violationId.slice(0, 16)}`,
                p_role: 'student_assistant',
              });
              if (!rpcErr) carrierOk = true;
            } catch {
              // ignore
            }
          }

          if (nativeOk || carrierOk) {
            syncedCount++;
          } else if (nativeNetworkFail || !isBrowserOnline()) {
            remaining.push({
              ...item,
              status: 'pending',
              retryCount: item.retryCount + 1,
            });
          } else {
            remaining.push({
              ...item,
              status: 'error',
              errorMessage: 'Unable to sync violation update.',
              retryCount: item.retryCount + 1,
            });
          }
        } else if (item.action === 'delete') {
          let nativeNetworkFail = false;
          let nativeOk = false;
          let tombstoneOk = false;

          if (!isNativeEndpointUnavailable('library_violations')) try {
            const { error: delErr } = await supabase
              .from('library_violations')
              .delete()
              .eq('id', item.violationId);
            if (!delErr) nativeOk = true;
            else if (isNetworkError(delErr)) nativeNetworkFail = true;
            else markNativeEndpointUnavailable('library_violations', delErr);
          } catch (err) {
            if (isNetworkError(err)) nativeNetworkFail = true;
          }

          if (item.carrierId && !item.carrierId.startsWith('viol_')) {
            try {
              await supabase.rpc('admin_delete_staff_account', { p_user_id: item.carrierId });
            } catch {
              // ignore
            }
          }

          if (!nativeOk && !nativeNetworkFail) {
            try {
              const cleanKey = `${item.violationId.replace(/[^a-zA-Z0-9]/g, '').slice(-8)}_${Date.now().toString().slice(-4)}`;
              const { error: tombErr } = await supabase.rpc('register_staff_account', {
                p_email: `vdel_${cleanKey}@lirc.internal`,
                p_username: `vdel_${cleanKey}`,
                p_password: 'Password123!',
                p_full_name: `${VIOLATION_DELETE_PREFIX}${item.violationId}`,
                p_staff_code: `VIOL_DEL::${item.violationId.slice(0, 16)}`,
                p_role: 'student_assistant',
              });
              if (!tombErr) tombstoneOk = true;
            } catch {
              // ignore
            }
          }

          if (nativeOk || tombstoneOk) {
            syncedCount++;
          } else if (nativeNetworkFail || !isBrowserOnline()) {
            remaining.push({
              ...item,
              status: 'pending',
              retryCount: item.retryCount + 1,
            });
          } else {
            remaining.push({
              ...item,
              status: 'error',
              errorMessage: 'Unable to sync deletion.',
              retryCount: item.retryCount + 1,
            });
          }
        }
      } catch {
        remaining.push({
          ...item,
          status: 'pending',
          retryCount: item.retryCount + 1,
        });
      }
    }

    // Preserve any newly queued or modified items added while this async flush was running
    const latestQueue = getViolatorsQueue();
    const addedMidFlight = latestQueue
      .filter((item) => {
        const seenUpdatedAt = processedVersions.get(item.clientId);
        if (seenUpdatedAt === undefined) {
          return !remaining.some((r) => r.clientId === item.clientId);
        }
        return item.updatedAt !== seenUpdatedAt;
      })
      .map((item) => {
        const createdCid = createdCarrierIds.get(item.clientId);
        if (createdCid && item.action === 'create' && item.record && !item.record.carrierId) {
          return {
            ...item,
            record: { ...item.record, carrierId: createdCid },
          };
        }
        return item;
      });
    const remainingFiltered = remaining.filter(
      (rem) => !addedMidFlight.some((added) => added.clientId === rem.clientId)
    );
    const mergedQueue = [...remainingFiltered, ...addedMidFlight];
    shouldFlushNewItems = addedMidFlight.length > 0;
    setViolatorsQueue(mergedQueue);

    if (syncedCount > 0) {
      invalidateLoginDirectoryCache('VIOL_');
      broadcastViolatorsChange('sync', null, supabase, false);
    }
    return syncedCount;
  })().finally(() => {
    activeViolatorsSyncPromise = null;
    if (shouldFlushNewItems && isBrowserOnline()) {
      setTimeout(() => {
        void syncViolatorsQueue(supabase);
      }, 200);
    }
  });

  return activeViolatorsSyncPromise;
}

registerViolatorsSyncRunner(syncViolatorsQueue);

let violationsMutationEpoch = 0;

function applyPendingQueueOverlay(
  recordsMap: Map<string, LibraryViolationRecord>,
  deletedIds: Set<string>
) {
  const pendingQueue = getViolatorsQueue()
    .filter((i) => i.status !== 'error')
    .sort((a, b) => a.queuedAt.localeCompare(b.queuedAt));
  for (const item of pendingQueue) {
    if (item.action === 'create' && item.record) {
      if (!deletedIds.has(item.record.id.toLowerCase())) {
        const existing = recordsMap.get(item.record.id);
        if (!existing || new Date(item.record.updated_at).getTime() >= new Date(existing.updated_at).getTime()) {
          recordsMap.set(item.record.id, item.record);
        }
      }
    } else if (item.action === 'update' && item.updates) {
      const target = recordsMap.get(item.violationId);
      if (target) {
        recordsMap.set(item.violationId, {
          ...target,
          ...item.updates,
          updated_at: item.updatedAt,
        });
      }
    } else if (item.action === 'delete') {
      recordsMap.delete(item.violationId);
    }
  }
}

/**
 * Synchronous cached snapshot with pending offline queue edits applied for 0ms mount render.
 */
export function getCachedViolationsImmediate(): LibraryViolationRecord[] {
  const cached = getViolationsFromStorage();
  const deletedIds = getDeletedViolationIds();
  const recordsMap = new Map<string, LibraryViolationRecord>();

  cached.forEach((r) => {
    if (
      !deletedIds.has(r.id.toLowerCase()) &&
      (!r.carrierId || !deletedIds.has(r.carrierId.toLowerCase()))
    ) {
      recordsMap.set(r.id, r);
    }
  });

  applyPendingQueueOverlay(recordsMap, deletedIds);

  return Array.from(recordsMap.values())
    .filter(
      (r) =>
        !deletedIds.has(r.id.toLowerCase()) &&
        (!r.carrierId || !deletedIds.has(r.carrierId.toLowerCase()))
    )
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
}

/**
 * Fetch all violations from Supabase (querying native table and full paginated carrier directory in parallel)
 * Merges any queued offline mutations cleanly without re-emitting self-triggering storage events.
 */
export async function fetchViolations(supabase?: SupabaseClient | null): Promise<LibraryViolationRecord[]> {
  const deletedIds = getDeletedViolationIds();
  const epochAtStart = violationsMutationEpoch;

  if (!supabase || !isBrowserOnline()) {
    return getCachedViolationsImmediate();
  }

  const recordsMap = new Map<string, LibraryViolationRecord>();
  const updatesList: { id: string; updates: Partial<LibraryViolationRecord>; updated_at: string }[] = [];

  // Run paginated native table select and filtered carrier directory lookup concurrently
  const [nativeOutcome, dirOutcome] = await Promise.allSettled([
    isNativeEndpointUnavailable('library_violations')
      ? Promise.resolve({ rows: [] as any[], complete: false, error: null })
      : fetchAllPages<any>((from, to, includeExactCount) =>
          withTimeout(
            supabase
              .from('library_violations')
              .select(
                'id,violator_name,student_id,course,violation,recorded_by_id,recorded_by_name,recorded_by_staff_code,timer_duration_seconds,remaining_seconds,timer_status,timer_started_at,completed_at,notes,created_at,updated_at',
                includeExactCount ? { count: 'exact' } : undefined
              )
              .order('created_at', { ascending: false })
              .range(from, to),
            8000
          )
        ),
    legacyViolationsDirConfirmedEmpty
      ? Promise.resolve({ rows: [] as any[], complete: true, error: null })
      : fetchAllLoginDirectoryRows(supabase, 8000, {
          select: 'id,full_name,staff_code',
          orFilter: 'full_name.like.VIOLATION_%,staff_code.like.VIOL_%',
          dedupMs: 5000,
        }),
  ]);

  let nativeSucceeded = false;
  if (nativeOutcome.status === 'fulfilled') {
    const { rows: data, complete, error } = nativeOutcome.value;
    if (error) {
      markNativeEndpointUnavailable('library_violations', error);
    } else if (complete && Array.isArray(data)) {
      nativeSucceeded = true;
      data.forEach((d: any) => {
        const duration = Number(d.timer_duration_seconds) > 0 ? Number(d.timer_duration_seconds) : DEFAULT_TIMER_DURATION_SECONDS;
        const parsedRemaining =
          d.remaining_seconds !== null && d.remaining_seconds !== undefined && !Number.isNaN(Number(d.remaining_seconds))
            ? Number(d.remaining_seconds)
            : duration;
        const timerStatus = (d.timer_status as TimerStatus) || 'stopped';
        const item: LibraryViolationRecord = {
          id: String(d.id),
          violator_name: d.violator_name || '',
          student_id: d.student_id || '',
          course: d.course || '',
          violation: d.violation || '',
          recorded_by_id: d.recorded_by_id || null,
          recorded_by_name: d.recorded_by_name || '',
          recorded_by_staff_code: d.recorded_by_staff_code || '',
          timer_duration_seconds: duration,
          remaining_seconds: timerStatus === 'stopped' && parsedRemaining <= 0 ? duration : parsedRemaining,
          timer_status: timerStatus,
          timer_started_at: d.timer_started_at || null,
          completed_at: d.completed_at || null,
          notes: d.notes || '',
          created_at: d.created_at || new Date().toISOString(),
          updated_at: d.updated_at || new Date().toISOString(),
        };
        if (!deletedIds.has(item.id.toLowerCase())) {
          recordsMap.set(item.id, item);
        }
      });
    }
  }

  let dirComplete = false;
  const dirRows = dirOutcome.status === 'fulfilled' ? dirOutcome.value.rows : [];
  if (dirOutcome.status === 'fulfilled') {
    dirComplete = dirOutcome.value.complete;
    if (nativeSucceeded && dirComplete && dirRows.length === 0) {
      legacyViolationsDirConfirmedEmpty = true;
    }
  }

  // If neither native table nor full carrier directory succeeded, seed from cache so partial pages/timeouts never drop entries
  if (!nativeSucceeded && !dirComplete) {
    getCachedViolationsImmediate().forEach((cachedRec) => {
      recordsMap.set(cachedRec.id, cachedRec);
    });
  }

  if (dirRows.length > 0) {
    for (const row of dirRows) {
      const parsed = parseCarrierViolationRecord(row);
      if (!parsed) continue;

      if (parsed.type === 'delete') {
        deletedIds.add(parsed.id.toLowerCase());
        recordDeletedViolationId(parsed.id);
        recordsMap.delete(parsed.id);
      } else if (parsed.type === 'record') {
        if (
          !deletedIds.has(parsed.record.id.toLowerCase()) &&
          (!parsed.record.carrierId || !deletedIds.has(parsed.record.carrierId.toLowerCase()))
        ) {
          const existing = recordsMap.get(parsed.record.id);
          if (
            !existing ||
            new Date(parsed.record.updated_at).getTime() > new Date(existing.updated_at).getTime()
          ) {
            recordsMap.set(parsed.record.id, parsed.record);
          }
        }
      } else if (parsed.type === 'update') {
        updatesList.push(parsed);
      }
    }

    updatesList.sort((a, b) => new Date(a.updated_at).getTime() - new Date(b.updated_at).getTime());
    for (const upd of updatesList) {
      const target = recordsMap.get(upd.id);
      if (target && new Date(upd.updated_at).getTime() >= new Date(target.updated_at).getTime()) {
        recordsMap.set(upd.id, {
          ...target,
          ...upd.updates,
          updated_at: upd.updated_at,
        });
      }
    }
  }

  // 3. Preserve any local records touched while fetch was in-flight or strictly newer than server snapshot
  const localSnapshot = getCachedViolationsImmediate();
  localSnapshot.forEach((localRec) => {
    if (deletedIds.has(localRec.id.toLowerCase())) return;
    const fetchedRec = recordsMap.get(localRec.id);
    const localUpdatedMs = new Date(localRec.updated_at).getTime();
    const fetchedUpdatedMs = fetchedRec ? new Date(fetchedRec.updated_at).getTime() : -1;
    if (
      (violationsMutationEpoch !== epochAtStart && (!fetchedRec || localUpdatedMs >= fetchedUpdatedMs)) ||
      (fetchedRec && localUpdatedMs > fetchedUpdatedMs)
    ) {
      recordsMap.set(localRec.id, localRec);
    }
  });

  // 4. Apply any pending offline queue items cleanly on top of fetched server data (without mutating queue)
  applyPendingQueueOverlay(recordsMap, deletedIds);

  // 4. Final filter & sort (pass broadcastLocal = false so read never re-triggers subscribeToViolations loop)
  const result = Array.from(recordsMap.values())
    .filter((r) => !deletedIds.has(r.id.toLowerCase()) && (!r.carrierId || !deletedIds.has(r.carrierId.toLowerCase())))
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

  saveViolationsToStorage(result, false);
  return result;
}

/**
 * Add a new violation record
 */
export async function createViolation(
  payload: {
    violator_name: string;
    student_id: string;
    course: string;
    violation: string;
    recorded_by_id: string | null;
    recorded_by_name: string;
    recorded_by_staff_code?: string;
    timer_duration_seconds?: number;
    notes?: string;
  },
  supabase?: SupabaseClient | null
): Promise<LibraryViolationRecord> {
  const duration =
    payload.timer_duration_seconds && payload.timer_duration_seconds > 0
      ? Math.round(payload.timer_duration_seconds)
      : DEFAULT_TIMER_DURATION_SECONDS;
  const now = new Date().toISOString();
  const id = typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `viol_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;

  const newRecord: LibraryViolationRecord = {
    id,
    violator_name: payload.violator_name.trim().toUpperCase(),
    student_id: payload.student_id.replace(/\D/g, '').trim(),
    course: payload.course.trim().toUpperCase(),
    violation: payload.violation.trim().toUpperCase(),
    recorded_by_id: payload.recorded_by_id || null,
    recorded_by_name: payload.recorded_by_name.trim(),
    recorded_by_staff_code: payload.recorded_by_staff_code || '',
    timer_duration_seconds: duration,
    remaining_seconds: duration,
    timer_status: 'stopped',
    timer_started_at: null,
    completed_at: null,
    notes: payload.notes || '',
    created_at: now,
    updated_at: now,
  };

  // Immediate 0ms local update + persistent offline queue guarantee (zero data loss)
  violationsMutationEpoch += 1;
  const current = getViolationsFromStorage();
  const updated = [newRecord, ...current.filter((r) => r.id !== id)];
  saveViolationsToStorage(updated, false);
  enqueueViolationCreate(newRecord);

  // Broadcast immediate change across tabs/devices without blocking UI
  broadcastViolatorsChange('created', newRecord, supabase, false);

  if (supabase && isBrowserOnline()) {
    void syncViolatorsQueue(supabase);
  }

  return newRecord;
}

/**
 * Update an existing violation timer state (play, pause, complete, or duration change)
 */
export async function updateViolationTimer(
  id: string,
  updates: Partial<LibraryViolationRecord>,
  supabase?: SupabaseClient | null,
  fallbackRecord?: LibraryViolationRecord
): Promise<LibraryViolationRecord | null> {
  violationsMutationEpoch += 1;
  const current = getViolationsFromStorage();
  const index = current.findIndex((r) => r.id === id);
  const target = index !== -1 ? current[index] : fallbackRecord;
  if (!target) return null;

  const updatedRecord: LibraryViolationRecord = {
    ...target,
    ...updates,
    updated_at: new Date().toISOString(),
  };

  if (index !== -1) {
    current[index] = updatedRecord;
  } else {
    current.unshift(updatedRecord);
  }
  saveViolationsToStorage(current, false);
  enqueueViolationUpdate(id, updates, updatedRecord.updated_at);

  // Broadcast immediate change without blocking UI
  broadcastViolatorsChange('updated', updatedRecord, supabase, false);

  if (supabase && isBrowserOnline()) {
    void syncViolatorsQueue(supabase);
  }

  return updatedRecord;
}

/**
 * Remove a violation record
 */
export async function removeViolation(
  id: string,
  supabase?: SupabaseClient | null,
  carrierId?: string
): Promise<boolean> {
  return removeMultipleViolations([{ id, carrierId }], supabase);
}

/**
 * Batch-remove multiple violation records in a single local cache write,
 * batched database `.in()` delete query, and single Realtime broadcast.
 */
export async function removeMultipleViolations(
  items: Array<{ id: string; carrierId?: string }>,
  supabase?: SupabaseClient | null
): Promise<boolean> {
  if (!Array.isArray(items) || items.length === 0) return true;

  violationsMutationEpoch += 1;
  const current = getViolationsFromStorage();
  const byId = new Map(current.map((r) => [r.id, r]));

  const idSet = new Set<string>();
  const allDeletedTokens: string[] = [];
  const resolvedItems: Array<{ id: string; carrierId?: string }> = [];

  for (const item of items) {
    if (!item?.id || idSet.has(item.id)) continue;
    idSet.add(item.id);
    const resolvedCarrierId = item.carrierId || byId.get(item.id)?.carrierId;
    resolvedItems.push({ id: item.id, carrierId: resolvedCarrierId });
    allDeletedTokens.push(item.id);
    if (resolvedCarrierId) allDeletedTokens.push(resolvedCarrierId);
  }

  recordDeletedViolationId(...allDeletedTokens);
  saveViolationsToStorage(current.filter((r) => !idSet.has(r.id)), false);

  // Clean up any offline queue entries and queue fallback deletes first
  for (const item of resolvedItems) {
    enqueueViolationDelete(item.id, item.carrierId);
  }

  broadcastViolatorsChange(
    'deleted',
    resolvedItems.length === 1
      ? { id: resolvedItems[0].id }
      : { ids: resolvedItems.map((i) => i.id) },
    supabase,
    false
  );

  // Batch-delete native table rows in a single SQL query per 100 IDs when online
  if (supabase && isBrowserOnline()) {
    const nativeEligibleIds = resolvedItems
      .filter((i) => !i.carrierId || i.carrierId.startsWith('viol_'))
      .map((i) => i.id);

    const directlyDeletedIds = new Set<string>();
    if (!isNativeEndpointUnavailable('library_violations') && nativeEligibleIds.length > 0) {
      for (let i = 0; i < nativeEligibleIds.length; i += 100) {
        const chunk = nativeEligibleIds.slice(i, i + 100);
        try {
          const { error } = await supabase
            .from('library_violations')
            .delete()
            .in('id', chunk);
          if (!error) {
            chunk.forEach((id) => directlyDeletedIds.add(id));
          } else if (!isNetworkError(error)) {
            markNativeEndpointUnavailable('library_violations', error);
            break;
          }
        } catch {
          // Leave queued for background retry
        }
      }
    }

    if (directlyDeletedIds.size > 0) {
      const latestQueue = getViolatorsQueue();
      setViolatorsQueue(
        latestQueue.filter(
          (q) => !(q.action === 'delete' && directlyDeletedIds.has(q.violationId))
        )
      );
    }

    if (directlyDeletedIds.size < resolvedItems.length) {
      void syncViolatorsQueue(supabase);
    }
  }

  return true;
}

const violatorsRealtimeListeners = new Set<() => void>();

/**
 * Subscribe to realtime updates across clients
 */
export function subscribeToViolations(
  supabase: SupabaseClient | null | undefined,
  onUpdate: () => void
): () => void {
  // Listen to local window events
  const localHandler = () => onUpdate();
  window.addEventListener('lirc_violators_updated', localHandler);
  window.addEventListener('storage', localHandler);
  window.addEventListener('focus', localHandler);

  let bc: BroadcastChannel | null = null;
  try {
    bc = new BroadcastChannel(VIOLATORS_CROSS_TAB_CHANNEL);
    bc.onmessage = () => onUpdate();
  } catch {
    // ignore
  }

  let registeredRealtime = false;
  if (supabase) {
    violatorsRealtimeListeners.add(onUpdate);
    registeredRealtime = true;
    if (!activeViolatorsBroadcastChannel) {
      try {
        const notifyAll = () => {
          violatorsRealtimeListeners.forEach((cb) => {
            try {
              cb();
            } catch {
              // ignore
            }
          });
        };
        activeViolatorsBroadcastChannel = supabase
          .channel(VIOLATORS_BROADCAST_CHANNEL)
          .on('broadcast', { event: 'violations_updated' }, notifyAll)
          .on(
            'postgres_changes',
            { event: '*', schema: 'public', table: 'library_violations' },
            notifyAll
          )
          .subscribe();
      } catch (err) {
        console.warn('[ViolatorsLogbook] Supabase subscription failed:', err);
      }
    }
  }

  return () => {
    window.removeEventListener('lirc_violators_updated', localHandler);
    window.removeEventListener('storage', localHandler);
    window.removeEventListener('focus', localHandler);
    bc?.close();
    if (registeredRealtime) {
      violatorsRealtimeListeners.delete(onUpdate);
      if (violatorsRealtimeListeners.size === 0 && activeViolatorsBroadcastChannel && supabase) {
        const ch = activeViolatorsBroadcastChannel;
        activeViolatorsBroadcastChannel = null;
        try {
          void supabase.removeChannel(ch);
        } catch {
          // ignore
        }
      }
    }
  };
}

/**
 * Helper to sanitize filenames
 */
function sanitizeFileName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_\-]+/g, '_');
}

/**
 * 1. EXCEL EXPORT (.xlsx)
 */
export function exportViolationsToExcel(
  records: LibraryViolationRecord[],
  preparedBy: string
): void {
  const wb = XLSX.utils.book_new();

  const totalViolations = records.length;
  const runningCount = records.filter((r) => resolveEffectiveTimerStatus(r) === 'running').length;
  const completedCount = records.filter((r) => resolveEffectiveTimerStatus(r) === 'completed').length;
  const pausedCount = records.filter((r) => resolveEffectiveTimerStatus(r) === 'paused').length;
  const stoppedCount = records.filter((r) => resolveEffectiveTimerStatus(r) === 'stopped').length;

  const headerRows: (string | number)[][] = [
    ['LIRC MANAGEMENT SYSTEM – LEARNING & INFORMATION RESOURCE CENTER'],
    ['VIOLATORS LOGBOOK & MONITORING REGISTRY'],
    [`Generated Date: ${new Date().toLocaleString()}`, '', `Prepared By: ${preparedBy}`],
    [],
    ['EXECUTIVE SUMMARY'],
    ['Total Violations Logged', totalViolations],
    ['Currently Active / Running Timers', runningCount],
    ['Completed Monitoring Periods', completedCount],
    ['Paused Timers', pausedCount],
    ['Pending / Stopped Timers', stoppedCount],
    [],
    [
      'No.',
      'Date & Time Recorded',
      'Student Name',
      'Student ID',
      'Course / Program',
      'Violation Details',
      'Recorded By (Student Assistant)',
      'Timer Status',
      'Remaining Time',
      'Completion Timestamp',
      'Notes',
    ],
  ];

  records.forEach((rec, idx) => {
    const effStatus = resolveEffectiveTimerStatus(rec);
    const effRemaining = calculateEffectiveRemainingSeconds(rec);
    const statusLabel =
      effStatus === 'completed'
        ? 'COMPLETED'
        : effStatus === 'pending_verification'
        ? 'AWAITING VERIFICATION'
        : effStatus === 'running'
        ? 'RUNNING'
        : effStatus === 'paused'
        ? 'PAUSED'
        : 'STOPPED';

    headerRows.push([
      idx + 1,
      formatTimestampPHT(rec.created_at),
      rec.violator_name,
      rec.student_id,
      rec.course,
      rec.violation,
      rec.recorded_by_name || 'Student Assistant',
      statusLabel,
      effStatus === 'completed'
        ? '00:00 (Done)'
        : effStatus === 'pending_verification'
        ? '00:00 (Verify)'
        : formatTimerCountdown(effRemaining),
      rec.completed_at
        ? formatTimestampPHT(rec.completed_at)
        : effStatus === 'completed'
        ? 'Completed'
        : effStatus === 'pending_verification'
        ? 'Awaiting Verification'
        : 'Pending',
      rec.notes || '',
    ]);
  });

  const ws = XLSX.utils.aoa_to_sheet(headerRows);

  ws['!cols'] = [
    { wch: 6 },  // No.
    { wch: 22 }, // Date & Time
    { wch: 26 }, // Student Name
    { wch: 16 }, // Student ID
    { wch: 18 }, // Course
    { wch: 38 }, // Violation Details
    { wch: 28 }, // Recorded By
    { wch: 16 }, // Timer Status
    { wch: 18 }, // Remaining Time
    { wch: 22 }, // Completion Timestamp
    { wch: 30 }, // Notes
  ];

  XLSX.utils.book_append_sheet(wb, ws, 'Violators Logbook');

  const fileName = `LIRC_Violators_Logbook_${sanitizeFileName(getTodayPHT())}.xlsx`;
  XLSX.writeFile(wb, fileName);
}

/**
 * 2. PDF EXPORT (.pdf)
 */
export function exportViolationsToPDF(
  records: LibraryViolationRecord[],
  preparedBy: string
): void {
  const doc = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: 'a4',
  });

  const totalViolations = records.length;
  const runningCount = records.filter((r) => resolveEffectiveTimerStatus(r) === 'running').length;
  const completedCount = records.filter((r) => resolveEffectiveTimerStatus(r) === 'completed').length;

  // Header banner matching academic palette
  doc.setFillColor(168, 50, 50); // Burgundy #A83232
  doc.rect(0, 0, 297, 24, 'F');

  doc.setFillColor(231, 184, 75); // Mustard #E7B84B gold accent bar
  doc.rect(0, 24, 297, 2, 'F');

  // Title text
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(255, 255, 255);
  doc.text('LIRC MANAGEMENT SYSTEM — LEARNING & INFORMATION RESOURCE CENTER', 14, 11);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.text('VIOLATORS LOGBOOK & MONITORING REGISTRY REPORT', 14, 18);

  // Metadata block
  doc.setFontSize(8.5);
  doc.setTextColor(70, 70, 70);
  doc.text(`Generated: ${new Date().toLocaleString()}`, 14, 32);
  doc.text(`Prepared By: ${preparedBy} (LIRC Staff)`, 14, 37);

  doc.text(
    `Total Logged: ${totalViolations}  |  Active Timers: ${runningCount}  |  Completed: ${completedCount}`,
    200,
    32
  );

  // Table columns
  const tableHeaders = [
    '#',
    'Date / Time',
    'Violator Name',
    'Student ID',
    'Course',
    'Violation Details',
    'Recorded By',
    'Timer Status',
    'Remaining',
  ];

  const tableRows = records.map((rec, index) => {
    const effStatus = resolveEffectiveTimerStatus(rec);
    const effRemaining = calculateEffectiveRemainingSeconds(rec);
    const statusText =
      effStatus === 'completed'
        ? 'COMPLETED'
        : effStatus === 'pending_verification'
        ? 'VERIFY'
        : effStatus === 'running'
        ? 'RUNNING'
        : effStatus === 'paused'
        ? 'PAUSED'
        : 'STOPPED';

    return [
      (index + 1).toString(),
      formatTimestampPHT(rec.created_at),
      rec.violator_name,
      rec.student_id,
      rec.course,
      rec.violation,
      rec.recorded_by_name || 'Student Assistant',
      statusText,
      effStatus === 'completed'
        ? 'Completed'
        : effStatus === 'pending_verification'
        ? '00:00 (Verify)'
        : formatTimerCountdown(effRemaining),
    ];
  });

  autoTable(doc, {
    head: [tableHeaders],
    body: tableRows,
    startY: 42,
    margin: { left: 14, right: 14 },
    theme: 'grid',
    headStyles: {
      fillColor: [168, 50, 50],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 8.5,
      halign: 'center',
    },
    styles: {
      fontSize: 8,
      cellPadding: 2.2,
      textColor: [40, 40, 40],
      overflow: 'linebreak',
    },
    columnStyles: {
      0: { cellWidth: 10, halign: 'center' },
      1: { cellWidth: 26 },
      2: { cellWidth: 38, fontStyle: 'bold' },
      3: { cellWidth: 24, halign: 'center' },
      4: { cellWidth: 22, halign: 'center' },
      5: { cellWidth: 64 },
      6: { cellWidth: 38 },
      7: { cellWidth: 24, halign: 'center' },
      8: { cellWidth: 23, halign: 'center', fontStyle: 'bold' },
    },
    alternateRowStyles: {
      fillColor: [249, 246, 240], // Light parchment tint
    },
    didDrawPage: (data) => {
      // Footer page numbering
      const str = `Page ${doc.getNumberOfPages()} — LIRC Violators Logbook Registry`;
      doc.setFontSize(8);
      doc.setTextColor(130, 130, 130);
      doc.text(str, 14, 204);
    },
  });

  const fileName = `LIRC_Violators_Logbook_${sanitizeFileName(getTodayPHT())}.pdf`;
  doc.save(fileName);
}

/**
 * 3. WORD DOCUMENT EXPORT (.docx)
 */
export async function exportViolationsToWord(
  records: LibraryViolationRecord[],
  preparedBy: string
): Promise<void> {
  const totalViolations = records.length;
  const runningCount = records.filter((r) => resolveEffectiveTimerStatus(r) === 'running').length;
  const completedCount = records.filter((r) => resolveEffectiveTimerStatus(r) === 'completed').length;
  const pausedCount = records.filter((r) => resolveEffectiveTimerStatus(r) === 'paused').length;

  const border = {
    top: { style: BorderStyle.SINGLE, size: 1, color: 'D1D5DB' },
    bottom: { style: BorderStyle.SINGLE, size: 1, color: 'D1D5DB' },
    left: { style: BorderStyle.SINGLE, size: 1, color: 'D1D5DB' },
    right: { style: BorderStyle.SINGLE, size: 1, color: 'D1D5DB' },
  };

  const makeCell = (
    text: string,
    isHeader = false,
    alignRight = false,
    bold = false,
    customColor?: string
  ) =>
    new TableCell({
      borders: border,
      shading: isHeader ? { fill: 'A83232', type: ShadingType.CLEAR } : undefined,
      children: [
        new Paragraph({
          alignment: alignRight ? AlignmentType.RIGHT : AlignmentType.LEFT,
          children: [
            new TextRun({
              text,
              bold: isHeader || bold,
              color: isHeader ? 'FFFFFF' : customColor || '1F2937',
              size: isHeader ? 19 : 17,
              font: 'Calibri',
            }),
          ],
        }),
      ],
    });

  const tableRows: TableRow[] = [
    new TableRow({
      tableHeader: true,
      children: [
        makeCell('No.', true),
        makeCell('Date / Time', true),
        makeCell('Student Name', true),
        makeCell('Student ID', true),
        makeCell('Course', true),
        makeCell('Violation Details', true),
        makeCell('Recorded By', true),
        makeCell('Timer Status', true),
        makeCell('Remaining Time', true),
      ],
    }),
    ...records.map((rec, idx) => {
      const effStatus = resolveEffectiveTimerStatus(rec);
      const effRemaining = calculateEffectiveRemainingSeconds(rec);
      const statusText =
        effStatus === 'completed'
          ? 'COMPLETED'
          : effStatus === 'pending_verification'
          ? 'AWAITING VERIFICATION'
          : effStatus === 'running'
          ? 'RUNNING'
          : effStatus === 'paused'
          ? 'PAUSED'
          : 'STOPPED';

      return new TableRow({
        children: [
          makeCell((idx + 1).toString(), false, false, false),
          makeCell(formatTimestampPHT(rec.created_at)),
          makeCell(rec.violator_name, false, false, true),
          makeCell(rec.student_id),
          makeCell(rec.course),
          makeCell(rec.violation),
          makeCell(rec.recorded_by_name || 'Student Assistant'),
          makeCell(
            statusText,
            false,
            false,
            true,
            effStatus === 'completed' ? '16A34A' : effStatus === 'running' ? 'A83232' : 'D97706'
          ),
          makeCell(
            effStatus === 'completed'
              ? 'Completed (00:00)'
              : effStatus === 'pending_verification'
              ? '00:00 (Verify)'
              : formatTimerCountdown(effRemaining),
            false,
            false,
            true
          ),
        ],
      });
    }),
  ];

  const doc = new Document({
    sections: [
      {
        children: [
          new Paragraph({
            heading: HeadingLevel.HEADING_1,
            children: [
              new TextRun({
                text: 'LIRC MANAGEMENT SYSTEM — LEARNING & INFORMATION RESOURCE CENTER',
                bold: true,
                size: 26,
                color: 'A83232',
                font: 'Calibri',
              }),
            ],
          }),
          new Paragraph({
            spacing: { after: 120 },
            children: [
              new TextRun({
                text: 'VIOLATORS LOGBOOK & MONITORING REGISTRY REPORT',
                bold: true,
                size: 20,
                color: '374151',
                font: 'Calibri',
              }),
            ],
          }),
          new Paragraph({
            spacing: { after: 160 },
            children: [
              new TextRun({
                text: `Generated: ${new Date().toLocaleString()}  |  Prepared By: ${preparedBy}  |  Total Records: ${totalViolations}`,
                size: 18,
                color: '6B7280',
                font: 'Calibri',
              }),
            ],
          }),
          new Paragraph({
            spacing: { after: 140 },
            children: [
              new TextRun({
                text: `Summary: ${runningCount} Active Countdown(s)  •  ${completedCount} Completed  •  ${pausedCount} Paused`,
                bold: true,
                size: 18,
                color: '1F2937',
                font: 'Calibri',
              }),
            ],
          }),
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: tableRows,
          }),
          new Paragraph({
            spacing: { before: 360, after: 60 },
            children: [
              new TextRun({
                text: 'Official Certified Report:',
                size: 18,
                color: '4B5563',
                font: 'Calibri',
              }),
            ],
          }),
          new Paragraph({
            children: [
              new TextRun({
                text: preparedBy,
                bold: true,
                size: 20,
                color: '111827',
                font: 'Calibri',
              }),
            ],
          }),
          new Paragraph({
            children: [
              new TextRun({
                text: 'Librarian / Staff In-Charge, Learning & Information Resource Center (LIRC)',
                size: 18,
                color: '6B7280',
                font: 'Calibri',
              }),
            ],
          }),
        ],
      },
    ],
  });

  const blob = await Packer.toBlob(doc);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `LIRC_Violators_Logbook_${sanitizeFileName(getTodayPHT())}.docx`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
