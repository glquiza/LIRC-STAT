import { SupabaseClient } from '@supabase/supabase-js';
import {
  ActivityLog,
  LibraryArea,
  MonitoringSession,
  OCCUPANCY_RECORD_COLUMNS,
  OccupancyRecord,
  ServerClock,
} from '../types/lirc';
import { DutyScheduleAssignment } from './invitationWorkflow';

export const OFFLINE_OCCUPANCY_QUEUE_KEY = 'lirc_offline_occupancy_queue_v1';
export const OFFLINE_SESSION_EXITS_KEY = 'lirc_offline_session_exits_v1';
export const OFFLINE_VIOLATORS_QUEUE_KEY = 'lirc_offline_violators_queue_v1';
export const OFFLINE_SA_SNAPSHOT_PREFIX = 'lirc_sa_offline_snapshot_v1_';
export const OFFLINE_SYNC_META_KEY = 'lirc_offline_sync_meta_v1';
export const OFFLINE_SYNC_EVENT = 'lirc_offline_sync_updated';
export const OFFLINE_SYNC_BC_CHANNEL = 'lirc_offline_sync_bc';

export type QueueItemSyncStatus = 'pending' | 'syncing' | 'conflict' | 'error';

export interface QueuedOccupancyRecordData {
  record_date: string;
  time_slot: string;
  area_id: number;
  area_name: string;
  occupancy_count: number;
  faculty_count: number;
  recorded_by: string;
  recorded_by_name: string;
  session_id: number | null;
  notes: string;
  recorded_at: string;
  is_off_hours_entry: boolean;
  created_at: string;
  updated_at: string;
  correction_reason?: string;
}

export interface QueuedOccupancyMutation {
  clientId: string;
  action: 'create' | 'update';
  userId: string;
  tempId?: number;
  targetRecordId?: number;
  record: QueuedOccupancyRecordData;
  status: QueueItemSyncStatus;
  errorMessage?: string;
  conflictRecord?: OccupancyRecord;
  retryCount: number;
  queuedAt: string;
}

export interface QueuedSessionExit {
  sessionId: number;
  userId: string;
  areaId: number;
  areaName: string;
  exitedAt: string;
}

export interface ViolationRecordSnapshot {
  id: string;
  carrierId?: string;
  violator_name: string;
  student_id: string;
  course: string;
  violation: string;
  recorded_by_id: string | null;
  recorded_by_name: string;
  recorded_by_staff_code?: string;
  timer_duration_seconds: number;
  remaining_seconds: number;
  timer_status: 'stopped' | 'running' | 'paused' | 'pending_verification' | 'completed';
  timer_started_at: string | null;
  completed_at: string | null;
  notes?: string;
  created_at: string;
  updated_at: string;
}

export interface QueuedViolationMutation {
  clientId: string;
  action: 'create' | 'update' | 'delete';
  violationId: string;
  record?: ViolationRecordSnapshot;
  updates?: Partial<ViolationRecordSnapshot>;
  carrierId?: string;
  updatedAt: string;
  status: 'pending' | 'syncing' | 'error';
  errorMessage?: string;
  retryCount: number;
  queuedAt: string;
}

export interface SAOfflineSnapshot {
  userId: string;
  todayDate: string;
  todayRecords: OccupancyRecord[];
  historyRecords: OccupancyRecord[];
  myTotalSubmissions: number;
  myDutySchedules: DutyScheduleAssignment[];
  myActivityLogs: ActivityLog[];
  activeSessions: MonitoringSession[];
  myActiveSession: MonitoringSession | null;
  serverClock: ServerClock | null;
  savedAt: string;
}

export interface OfflineSyncStatusSnapshot {
  isOnline: boolean;
  isSyncing: boolean;
  pendingOccupancyCount: number;
  conflictOccupancyCount: number;
  pendingViolationsCount: number;
  pendingExitsCount: number;
  totalPendingCount: number;
  lastSyncedAt: string | null;
  lastSyncError: string | null;
}

export interface SyncCycleResult {
  syncedOccupancyCount: number;
  conflictOccupancyCount: number;
  syncedViolationsCount: number;
  syncedExitsCount: number;
  syncedTempIdMap: Record<number, OccupancyRecord>;
  remainingPendingCount: number;
  error?: string;
}

type ViolatorsSyncRunner = (supabase: SupabaseClient) => Promise<number>;

let registeredViolatorsSyncRunner: ViolatorsSyncRunner | null = null;
let activeSyncPromise: Promise<SyncCycleResult> | null = null;
let runtimeIsSyncing = false;

export function registerViolatorsSyncRunner(runner: ViolatorsSyncRunner) {
  registeredViolatorsSyncRunner = runner;
}

export function isBrowserOnline(): boolean {
  if (typeof navigator === 'undefined') return true;
  return navigator.onLine !== false;
}

export function isNetworkError(err: unknown): boolean {
  if (!isBrowserOnline()) return true;
  if (!err) return false;
  const msg =
    typeof err === 'string'
      ? err
      : (err as { message?: string; details?: string; name?: string })?.message ||
        (err as { details?: string })?.details ||
        '';
  const lower = msg.toLowerCase();
  return (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network request failed') ||
    lower.includes('load failed') ||
    lower.includes('fetch') && lower.includes('error') ||
    lower.includes('err_internet_disconnected') ||
    lower.includes('err_network') ||
    lower.includes('timeout') ||
    lower.includes('econnrefused') ||
    lower.includes('enotfound') ||
    lower.includes('offline')
  );
}

function generateClientId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function readJson<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    console.warn(`[OfflineSync] Failed to write ${key}:`, err);
  }
}

export function emitOfflineSyncUpdate(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(OFFLINE_SYNC_EVENT, { detail: getOfflineSyncStatus() }));
  } catch {
    // ignore
  }
  try {
    const bc = new BroadcastChannel(OFFLINE_SYNC_BC_CHANNEL);
    bc.postMessage({ timestamp: Date.now() });
    bc.close();
  } catch {
    // ignore
  }
}

// =============================================================================
// OCCUPANCY QUEUE MANAGEMENT
// =============================================================================

export function getOccupancyQueue(userId?: string): QueuedOccupancyMutation[] {
  const all = readJson<QueuedOccupancyMutation[]>(OFFLINE_OCCUPANCY_QUEUE_KEY, []);
  if (!Array.isArray(all)) return [];
  return userId ? all.filter((item) => item.userId === userId) : all;
}

function setOccupancyQueue(list: QueuedOccupancyMutation[]): void {
  const nextJson = JSON.stringify(list);
  if (typeof window !== 'undefined' && localStorage.getItem(OFFLINE_OCCUPANCY_QUEUE_KEY) === nextJson) {
    return;
  }
  writeJson(OFFLINE_OCCUPANCY_QUEUE_KEY, list);
  emitOfflineSyncUpdate();
}

export function enqueueOccupancyCreate(params: {
  userId: string;
  tempId: number;
  record: QueuedOccupancyRecordData;
}): QueuedOccupancyMutation {
  const list = getOccupancyQueue();
  const existingIdx = list.findIndex(
    (item) =>
      item.action === 'create' &&
      item.userId === params.userId &&
      item.record.record_date === params.record.record_date &&
      item.record.time_slot === params.record.time_slot &&
      item.record.area_id === params.record.area_id
  );

  const nowIso = new Date().toISOString();
  if (existingIdx >= 0) {
    const updated: QueuedOccupancyMutation = {
      ...list[existingIdx],
      tempId: params.tempId,
      record: {
        ...list[existingIdx].record,
        ...params.record,
        created_at: list[existingIdx].record.created_at,
        recorded_at: list[existingIdx].record.recorded_at,
        updated_at: nowIso,
      },
      status: 'pending',
      errorMessage: undefined,
      conflictRecord: undefined,
    };
    const next = [...list];
    next[existingIdx] = updated;
    setOccupancyQueue(next);
    return updated;
  }

  const item: QueuedOccupancyMutation = {
    clientId: generateClientId('occ'),
    action: 'create',
    userId: params.userId,
    tempId: params.tempId,
    record: params.record,
    status: 'pending',
    retryCount: 0,
    queuedAt: nowIso,
  };
  setOccupancyQueue([...list, item]);
  return item;
}

export function enqueueOccupancyUpdate(params: {
  userId: string;
  targetRecordId: number;
  record: QueuedOccupancyRecordData;
}): QueuedOccupancyMutation {
  const list = getOccupancyQueue();
  const nowIso = new Date().toISOString();

  // If updating a record that was created offline and hasn't synced yet, update it in place!
  if (params.targetRecordId < 0) {
    const pendingCreateIdx = list.findIndex(
      (item) =>
        item.action === 'create' &&
        (item.tempId === params.targetRecordId ||
          (item.record.record_date === params.record.record_date &&
            item.record.time_slot === params.record.time_slot &&
            item.record.area_id === params.record.area_id))
    );
    if (pendingCreateIdx >= 0) {
      const target = list[pendingCreateIdx];
      const merged: QueuedOccupancyMutation = {
        ...target,
        record: {
          ...target.record,
          occupancy_count: params.record.occupancy_count,
          faculty_count: params.record.faculty_count,
          notes: params.record.notes,
          updated_at: nowIso,
          correction_reason: params.record.correction_reason,
        },
        status: 'pending',
        errorMessage: undefined,
      };
      const next = [...list];
      next[pendingCreateIdx] = merged;
      setOccupancyQueue(next);
      return merged;
    }
  }

  // Otherwise coalesce with any existing pending update for the same targetRecordId
  const existingUpdateIdx = list.findIndex(
    (item) => item.action === 'update' && item.targetRecordId === params.targetRecordId
  );
  if (existingUpdateIdx >= 0) {
    const merged: QueuedOccupancyMutation = {
      ...list[existingUpdateIdx],
      record: {
        ...list[existingUpdateIdx].record,
        ...params.record,
        updated_at: nowIso,
      },
      status: 'pending',
      errorMessage: undefined,
    };
    const next = [...list];
    next[existingUpdateIdx] = merged;
    setOccupancyQueue(next);
    return merged;
  }

  const item: QueuedOccupancyMutation = {
    clientId: generateClientId('occ_upd'),
    action: 'update',
    userId: params.userId,
    targetRecordId: params.targetRecordId,
    record: params.record,
    status: 'pending',
    retryCount: 0,
    queuedAt: nowIso,
  };
  setOccupancyQueue([...list, item]);
  return item;
}

export function removeQueuedOccupancyByClientId(clientId: string): void {
  const list = getOccupancyQueue();
  const next = list.filter((i) => i.clientId !== clientId);
  if (next.length !== list.length) {
    setOccupancyQueue(next);
  }
}

export function isRecordPendingSync(rec: { id: number; record_date: string; time_slot: string; area_id: number }, userId?: string): boolean {
  if (rec.id < 0) return true;
  const list = getOccupancyQueue(userId);
  return list.some(
    (item) =>
      item.targetRecordId === rec.id ||
      item.tempId === rec.id ||
      (item.action === 'create' &&
        item.record.record_date === rec.record_date &&
        item.record.time_slot === rec.time_slot &&
        item.record.area_id === rec.area_id)
  );
}

/**
 * Merges queued offline occupancy creations & edits into any loaded list of records
 * (preserving original dates, timestamps, and SA details while ensuring offline data stays visible).
 */
export function mergePendingOccupancyIntoRecords(
  records: OccupancyRecord[],
  userId?: string,
  filter?: { startDate?: string; endDate?: string; areaId?: number | 'ALL' }
): OccupancyRecord[] {
  const queue = getOccupancyQueue(userId);
  if (queue.length === 0) return records;

  const result = records.map((r) => ({ ...r }));

  for (const item of queue) {
    if (filter) {
      if (filter.startDate && item.record.record_date < filter.startDate) continue;
      if (filter.endDate && item.record.record_date > filter.endDate) continue;
      if (filter.areaId && filter.areaId !== 'ALL' && item.record.area_id !== filter.areaId) continue;
    }

    if (item.action === 'create') {
      const idx = result.findIndex(
        (r) =>
          (item.tempId !== undefined && r.id === item.tempId) ||
          (r.record_date === item.record.record_date &&
            r.time_slot === item.record.time_slot &&
            r.area_id === item.record.area_id)
      );
      const localRecord: OccupancyRecord = {
        id: item.tempId ?? -Date.now(),
        record_date: item.record.record_date,
        time_slot: item.record.time_slot,
        area_id: item.record.area_id,
        occupancy_count: item.record.occupancy_count,
        faculty_count: item.record.faculty_count,
        recorded_by: item.record.recorded_by,
        recorded_by_name: item.record.recorded_by_name,
        session_id: item.record.session_id,
        notes: item.record.notes,
        recorded_at: item.record.recorded_at,
        is_off_hours_entry: item.record.is_off_hours_entry,
        is_corrected: false,
        correction_count: 0,
        last_corrected_by: null,
        last_corrected_by_name: null,
        last_corrected_at: null,
        correction_reason: null,
        created_at: item.record.created_at,
        updated_at: item.record.updated_at,
      };
      if (idx >= 0) {
        // Keep server record if positive & already synced unless this item is explicitly updating/conflicting
        if (result[idx].id < 0) {
          result[idx] = localRecord;
        }
      } else {
        result.push(localRecord);
      }
    } else if (item.action === 'update' && item.targetRecordId) {
      const idx = result.findIndex((r) => r.id === item.targetRecordId);
      if (idx >= 0) {
        result[idx] = {
          ...result[idx],
          occupancy_count: item.record.occupancy_count,
          faculty_count: item.record.faculty_count,
          notes: item.record.notes,
          is_corrected: true,
          last_corrected_at: item.record.updated_at,
          updated_at: item.record.updated_at,
        };
      }
    }
  }

  return result;
}

// =============================================================================
// SESSION EXIT QUEUE (when SA exits an online session while offline)
// =============================================================================

export function getQueuedSessionExits(): QueuedSessionExit[] {
  const list = readJson<QueuedSessionExit[]>(OFFLINE_SESSION_EXITS_KEY, []);
  return Array.isArray(list) ? list : [];
}

export function enqueueSessionExit(exitItem: QueuedSessionExit): void {
  if (exitItem.sessionId <= 0) return;
  const list = getQueuedSessionExits();
  if (!list.some((x) => x.sessionId === exitItem.sessionId)) {
    writeJson(OFFLINE_SESSION_EXITS_KEY, [...list, exitItem]);
    emitOfflineSyncUpdate();
  }
}

// =============================================================================
// VIOLATORS LOGBOOK QUEUE MANAGEMENT
// =============================================================================

export function getViolatorsQueue(): QueuedViolationMutation[] {
  const all = readJson<QueuedViolationMutation[]>(OFFLINE_VIOLATORS_QUEUE_KEY, []);
  return Array.isArray(all) ? all : [];
}

export function setViolatorsQueue(list: QueuedViolationMutation[]): void {
  const nextJson = JSON.stringify(list);
  if (typeof window !== 'undefined' && localStorage.getItem(OFFLINE_VIOLATORS_QUEUE_KEY) === nextJson) {
    return;
  }
  writeJson(OFFLINE_VIOLATORS_QUEUE_KEY, list);
  emitOfflineSyncUpdate();
}

export function isViolationPendingSync(violationId: string): boolean {
  const queue = getViolatorsQueue();
  return queue.some((item) => item.violationId === violationId);
}

export function enqueueViolationCreate(record: ViolationRecordSnapshot): void {
  const list = getViolatorsQueue();
  const filtered = list.filter(
    (i) => !(i.action === 'create' && i.violationId === record.id)
  );
  filtered.push({
    clientId: generateClientId('viol_c'),
    action: 'create',
    violationId: record.id,
    record,
    updatedAt: record.updated_at || new Date().toISOString(),
    status: 'pending',
    retryCount: 0,
    queuedAt: new Date().toISOString(),
  });
  setViolatorsQueue(filtered);
}

export function enqueueViolationUpdate(
  violationId: string,
  updates: Partial<ViolationRecordSnapshot>,
  updatedAt: string
): void {
  const list = getViolatorsQueue();
  // If this violation was created offline and hasn't pushed yet, update its queued create snapshot directly
  const createIdx = list.findIndex(
    (i) => i.action === 'create' && i.violationId === violationId
  );
  if (createIdx >= 0 && list[createIdx].record) {
    const next = [...list];
    next[createIdx] = {
      ...next[createIdx],
      record: {
        ...next[createIdx].record!,
        ...updates,
        updated_at: updatedAt,
      },
      updatedAt,
      status: 'pending',
      errorMessage: undefined,
    };
    setViolatorsQueue(next);
    return;
  }

  // Coalesce with any existing update entry for the same violation
  const updIdx = list.findIndex(
    (i) => i.action === 'update' && i.violationId === violationId
  );
  if (updIdx >= 0) {
    const next = [...list];
    next[updIdx] = {
      ...next[updIdx],
      updates: {
        ...(next[updIdx].updates || {}),
        ...updates,
      },
      updatedAt,
      status: 'pending',
      errorMessage: undefined,
    };
    setViolatorsQueue(next);
    return;
  }

  list.push({
    clientId: generateClientId('viol_u'),
    action: 'update',
    violationId,
    updates,
    updatedAt,
    status: 'pending',
    retryCount: 0,
    queuedAt: new Date().toISOString(),
  });
  setViolatorsQueue(list);
}

export function enqueueViolationDelete(violationId: string, carrierId?: string): void {
  const list = getViolatorsQueue();
  const hadPendingCreateOnly = list.some(
    (i) => i.action === 'create' && i.violationId === violationId
  );
  // Drop pending create/update for this record since it's deleted
  const cleaned = list.filter((i) => i.violationId !== violationId);

  if (hadPendingCreateOnly && !carrierId) {
    // Never reached server — simply cancelling local create queue is clean!
    setViolatorsQueue(cleaned);
    return;
  }

  cleaned.push({
    clientId: generateClientId('viol_d'),
    action: 'delete',
    violationId,
    carrierId,
    updatedAt: new Date().toISOString(),
    status: 'pending',
    retryCount: 0,
    queuedAt: new Date().toISOString(),
  });
  setViolatorsQueue(cleaned);
}

// =============================================================================
// SA PORTAL SNAPSHOT CACHE
// =============================================================================

export function saveSAOfflineSnapshot(snapshot: SAOfflineSnapshot): void {
  if (!snapshot.userId) return;
  writeJson(`${OFFLINE_SA_SNAPSHOT_PREFIX}${snapshot.userId}`, snapshot);
}

export function loadSAOfflineSnapshot(userId: string): SAOfflineSnapshot | null {
  if (!userId) return null;
  const snap = readJson<SAOfflineSnapshot | null>(`${OFFLINE_SA_SNAPSHOT_PREFIX}${userId}`, null);
  return snap;
}

// =============================================================================
// SYNC META & STATUS
// =============================================================================

interface OfflineSyncMeta {
  lastSyncedAt: string | null;
  lastSyncError: string | null;
}

function getSyncMeta(): OfflineSyncMeta {
  return readJson<OfflineSyncMeta>(OFFLINE_SYNC_META_KEY, {
    lastSyncedAt: null,
    lastSyncError: null,
  });
}

function setSyncMeta(partial: Partial<OfflineSyncMeta>): void {
  const cur = getSyncMeta();
  writeJson(OFFLINE_SYNC_META_KEY, { ...cur, ...partial });
}

export function getOfflineSyncStatus(userId?: string): OfflineSyncStatusSnapshot {
  const occQueue = getOccupancyQueue(userId);
  const violQueue = getViolatorsQueue();
  const exitQueue = getQueuedSessionExits();
  const meta = getSyncMeta();

  const conflictOccupancyCount = occQueue.filter((i) => i.status === 'conflict').length;
  const pendingOccupancyCount = occQueue.filter((i) => i.status === 'pending' || i.status === 'syncing').length;
  const pendingViolationsCount = violQueue.filter((i) => i.status === 'pending' || i.status === 'syncing').length;
  const pendingExitsCount = exitQueue.length;

  return {
    isOnline: isBrowserOnline(),
    isSyncing: runtimeIsSyncing,
    pendingOccupancyCount,
    conflictOccupancyCount,
    pendingViolationsCount,
    pendingExitsCount,
    totalPendingCount:
      pendingOccupancyCount + pendingViolationsCount + pendingExitsCount + conflictOccupancyCount,
    lastSyncedAt: meta.lastSyncedAt,
    lastSyncError: meta.lastSyncError,
  };
}

export function subscribeToOfflineSync(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => onChange();
  window.addEventListener('online', handler);
  window.addEventListener('offline', handler);
  window.addEventListener(OFFLINE_SYNC_EVENT, handler);
  window.addEventListener('storage', handler);

  let bc: BroadcastChannel | null = null;
  try {
    bc = new BroadcastChannel(OFFLINE_SYNC_BC_CHANNEL);
    bc.onmessage = handler;
  } catch {
    // ignore
  }

  return () => {
    window.removeEventListener('online', handler);
    window.removeEventListener('offline', handler);
    window.removeEventListener(OFFLINE_SYNC_EVENT, handler);
    window.removeEventListener('storage', handler);
    bc?.close();
  };
}

// =============================================================================
// AUTHORITATIVE SYNC ENGINE
// =============================================================================

async function syncSingleOccupancyCreate(
  supabase: SupabaseClient,
  item: QueuedOccupancyMutation
): Promise<
  | { outcome: 'synced'; record: OccupancyRecord }
  | { outcome: 'conflict'; existing: OccupancyRecord; message: string }
  | { outcome: 'retry'; message: string }
> {
  try {
    // 1. Check if an authoritative record already exists for (record_date, time_slot, area_id)
    const { data: existing, error: lookupErr } = await supabase
      .from('occupancy_records')
      .select(OCCUPANCY_RECORD_COLUMNS)
      .eq('record_date', item.record.record_date)
      .eq('time_slot', item.record.time_slot)
      .eq('area_id', item.record.area_id)
      .maybeSingle();

    if (lookupErr) {
      return { outcome: 'retry', message: lookupErr.message || 'Could not verify existing record.' };
    }

    if (existing) {
      const serverRec = existing as OccupancyRecord;
      const sameRecorder = serverRec.recorded_by === item.record.recorded_by;
      const sameCount = Number(serverRec.occupancy_count) === Number(item.record.occupancy_count);
      const sameNotes = (serverRec.notes || '').trim() === (item.record.notes || '').trim();

      if (sameRecorder && sameCount && sameNotes) {
        return { outcome: 'synced', record: serverRec };
      }

      return {
        outcome: 'conflict',
        existing: serverRec,
        message: `Server already has ${serverRec.occupancy_count} students logged by ${
          serverRec.recorded_by_name || 'another staff'
        } for this slot.`,
      };
    }

    // 2. Direct insert preserving ORIGINAL date, timestamps, and Student Assistant info
    const validSessionId =
      item.record.session_id && item.record.session_id > 0 ? item.record.session_id : null;

    let insertRes = await supabase
      .from('occupancy_records')
      .insert({
        record_date: item.record.record_date,
        time_slot: item.record.time_slot,
        area_id: item.record.area_id,
        occupancy_count: item.record.occupancy_count,
        recorded_by: item.record.recorded_by,
        recorded_by_name: item.record.recorded_by_name,
        session_id: validSessionId,
        notes: item.record.notes,
        recorded_at: item.record.recorded_at,
        is_off_hours_entry: item.record.is_off_hours_entry,
        created_at: item.record.created_at,
        updated_at: item.record.updated_at,
      })
      .select()
      .single();

    // If session_id FK no longer exists (e.g. session closed), retry cleanly with null session_id
    if (insertRes.error && validSessionId !== null && insertRes.error.code === '23503') {
      insertRes = await supabase
        .from('occupancy_records')
        .insert({
          record_date: item.record.record_date,
          time_slot: item.record.time_slot,
          area_id: item.record.area_id,
          occupancy_count: item.record.occupancy_count,
          recorded_by: item.record.recorded_by,
          recorded_by_name: item.record.recorded_by_name,
          session_id: null,
          notes: item.record.notes,
          recorded_at: item.record.recorded_at,
          is_off_hours_entry: item.record.is_off_hours_entry,
          created_at: item.record.created_at,
          updated_at: item.record.updated_at,
        })
        .select()
        .single();
    }

    // Handle race condition on unique (record_date, time_slot, area_id)
    if (insertRes.error && insertRes.error.code === '23505') {
      const { data: racedExisting } = await supabase
        .from('occupancy_records')
        .select(OCCUPANCY_RECORD_COLUMNS)
        .eq('record_date', item.record.record_date)
        .eq('time_slot', item.record.time_slot)
        .eq('area_id', item.record.area_id)
        .maybeSingle();

      if (racedExisting) {
        const srv = racedExisting as OccupancyRecord;
        if (
          srv.recorded_by === item.record.recorded_by &&
          Number(srv.occupancy_count) === Number(item.record.occupancy_count)
        ) {
          return { outcome: 'synced', record: srv };
        }
        return {
          outcome: 'conflict',
          existing: srv,
          message: `Server already has a record (${srv.occupancy_count} students) for this interval.`,
        };
      }
    }

    if (insertRes.error || !insertRes.data) {
      return {
        outcome: 'retry',
        message: insertRes.error?.message || 'Insert failed.',
      };
    }

    return { outcome: 'synced', record: insertRes.data as OccupancyRecord };
  } catch (err: any) {
    return {
      outcome: 'retry',
      message: err?.message || 'Network error while syncing occupancy record.',
    };
  }
}

async function syncSingleOccupancyUpdate(
  supabase: SupabaseClient,
  item: QueuedOccupancyMutation
): Promise<{ ok: boolean; message?: string }> {
  if (!item.targetRecordId || item.targetRecordId <= 0) {
    return { ok: true };
  }
  const cleanReason = item.record.correction_reason || 'Updated occupancy count (offline sync)';
  try {
    const { error } = await supabase.rpc('correct_occupancy_record', {
      p_record_id: item.targetRecordId,
      p_new_count: item.record.occupancy_count,
      p_reason: cleanReason,
      p_notes: item.record.notes,
    });

    if (!error) {
      return { ok: true };
    }

    const { data: updatedRows, error: directErr } = await supabase
      .from('occupancy_records')
      .update({
        occupancy_count: item.record.occupancy_count,
        notes: item.record.notes,
        is_corrected: true,
        last_corrected_by: item.record.recorded_by,
        last_corrected_by_name: item.record.recorded_by_name,
        last_corrected_at: item.record.updated_at,
        correction_reason: cleanReason,
        updated_at: item.record.updated_at,
      })
      .eq('id', item.targetRecordId)
      .select();

    if (!directErr && Array.isArray(updatedRows) && updatedRows.length > 0) {
      return { ok: true };
    }

    return { ok: false, message: directErr?.message || error.message };
  } catch (err: any) {
    return { ok: false, message: err?.message || 'Network error while syncing update.' };
  }
}

export async function resolveOccupancyConflict(
  clientId: string,
  resolution: 'keep_server' | 'overwrite_with_local',
  supabase: SupabaseClient,
  actor?: { id: string; full_name: string }
): Promise<{ ok: boolean; record?: OccupancyRecord; error?: string }> {
  const list = getOccupancyQueue();
  const target = list.find((i) => i.clientId === clientId);
  if (!target) return { ok: true };

  if (resolution === 'keep_server') {
    setOccupancyQueue(list.filter((i) => i.clientId !== clientId));
    return { ok: true, record: target.conflictRecord };
  }

  if (!target.conflictRecord) {
    setOccupancyQueue(list.filter((i) => i.clientId !== clientId));
    return { ok: true };
  }

  const reason = `Resolved offline conflict (kept ${target.record.recorded_by_name}'s local count of ${target.record.occupancy_count})`;
  const { data, error } = await supabase.rpc('correct_occupancy_record', {
    p_record_id: target.conflictRecord.id,
    p_new_count: target.record.occupancy_count,
    p_reason: reason,
    p_notes: target.record.notes,
  });

  if (error) {
    const { data: updData, error: updErr } = await supabase
      .from('occupancy_records')
      .update({
        occupancy_count: target.record.occupancy_count,
        notes: target.record.notes,
        is_corrected: true,
        last_corrected_by: actor?.id || target.record.recorded_by,
        last_corrected_by_name: actor?.full_name || target.record.recorded_by_name,
        last_corrected_at: new Date().toISOString(),
        correction_reason: reason,
        updated_at: new Date().toISOString(),
      })
      .eq('id', target.conflictRecord.id)
      .select()
      .single();

    if (updErr) {
      return { ok: false, error: updErr.message };
    }
    setOccupancyQueue(list.filter((i) => i.clientId !== clientId));
    return { ok: true, record: updData as OccupancyRecord };
  }

  setOccupancyQueue(list.filter((i) => i.clientId !== clientId));
  return { ok: true, record: data as OccupancyRecord };
}

export async function syncAllOfflineQueues(supabase: SupabaseClient): Promise<SyncCycleResult> {
  if (activeSyncPromise) {
    return activeSyncPromise;
  }

  activeSyncPromise = (async (): Promise<SyncCycleResult> => {
    const result: SyncCycleResult = {
      syncedOccupancyCount: 0,
      conflictOccupancyCount: 0,
      syncedViolationsCount: 0,
      syncedExitsCount: 0,
      syncedTempIdMap: {},
      remainingPendingCount: getOfflineSyncStatus().totalPendingCount,
    };

    if (!isBrowserOnline()) {
      return result;
    }

    runtimeIsSyncing = true;
    emitOfflineSyncUpdate();

    try {
      // 1. Flush queued session exits (preserving any added mid-flight)
      const exits = getQueuedSessionExits();
      if (exits.length > 0) {
        const processedExitIds = new Set(exits.map((e) => `${e.userId}|${e.sessionId}`));
        const remainingExits: QueuedSessionExit[] = [];
        for (const ex of exits) {
          try {
            const { error } = await supabase.rpc('exit_monitoring_session', {
              p_session_id: ex.sessionId,
            });
            if (!error || /not found|already|closed/i.test(error.message || '')) {
              result.syncedExitsCount++;
            } else {
              remainingExits.push(ex);
            }
          } catch {
            remainingExits.push(ex);
          }
        }
        const latestExits = getQueuedSessionExits();
        const addedExitsMidFlight = latestExits.filter(
          (e) => !processedExitIds.has(`${e.userId}|${e.sessionId}`)
        );
        writeJson(OFFLINE_SESSION_EXITS_KEY, [...remainingExits, ...addedExitsMidFlight]);
      }

      // 2. Flush queued occupancy creates first, then updates (strict chronological order, race-safe)
      const occQueue = getOccupancyQueue().sort((a, b) =>
        a.queuedAt.localeCompare(b.queuedAt)
      );

      if (occQueue.length > 0) {
        const processedOccVersions = new Map<string, string>();
        occQueue.forEach((item) =>
          processedOccVersions.set(item.clientId, item.record.updated_at || item.queuedAt)
        );
        const nextQueue: QueuedOccupancyMutation[] = [];

        for (const item of occQueue) {
          if (item.status === 'conflict') {
            nextQueue.push(item);
            result.conflictOccupancyCount++;
            continue;
          }

          if (!isBrowserOnline()) {
            nextQueue.push(item);
            continue;
          }

          if (item.action === 'create') {
            const res = await syncSingleOccupancyCreate(supabase, item);
            if (res.outcome === 'synced') {
              result.syncedOccupancyCount++;
              if (item.tempId !== undefined) {
                result.syncedTempIdMap[item.tempId] = res.record;
              }
            } else if (res.outcome === 'conflict') {
              result.conflictOccupancyCount++;
              nextQueue.push({
                ...item,
                status: 'conflict',
                conflictRecord: res.existing,
                errorMessage: res.message,
              });
            } else {
              nextQueue.push({
                ...item,
                status: isNetworkError(res.message) ? 'pending' : 'error',
                errorMessage: res.message,
                retryCount: item.retryCount + 1,
              });
            }
          } else if (item.action === 'update') {
            const upd = await syncSingleOccupancyUpdate(supabase, item);
            if (upd.ok) {
              result.syncedOccupancyCount++;
              // Clean up any local override stored for this record
              try {
                const ovRaw = localStorage.getItem('lirc_student_count_overrides_v1');
                if (ovRaw && item.targetRecordId) {
                  const ovMap = JSON.parse(ovRaw);
                  if (ovMap[item.targetRecordId]) {
                    delete ovMap[item.targetRecordId];
                    localStorage.setItem('lirc_student_count_overrides_v1', JSON.stringify(ovMap));
                  }
                }
              } catch {
                // ignore
              }
            } else {
              nextQueue.push({
                ...item,
                status: isNetworkError(upd.message) ? 'pending' : 'error',
                errorMessage: upd.message,
                retryCount: item.retryCount + 1,
              });
            }
          }
        }

        const latestOccQueue = getOccupancyQueue();
        const addedOccMidFlight = latestOccQueue.filter((item) => {
          const seenVersion = processedOccVersions.get(item.clientId);
          if (seenVersion === undefined) {
            return !nextQueue.some((nq) => nq.clientId === item.clientId);
          }
          return (item.record.updated_at || item.queuedAt) !== seenVersion;
        });
        const nextQueueFiltered = nextQueue.filter(
          (nq) => !addedOccMidFlight.some((added) => added.clientId === nq.clientId)
        );
        writeJson(OFFLINE_OCCUPANCY_QUEUE_KEY, [...nextQueueFiltered, ...addedOccMidFlight]);
      }

      // 3. Flush queued Violators Logbook mutations
      if (registeredViolatorsSyncRunner && isBrowserOnline()) {
        try {
          result.syncedViolationsCount = await registeredViolatorsSyncRunner(supabase);
        } catch (err: any) {
          console.warn('[OfflineSync] Violators sync runner error:', err);
        }
      }

      const finalStatus = getOfflineSyncStatus();
      result.remainingPendingCount = finalStatus.totalPendingCount;
      setSyncMeta({
        lastSyncedAt:
          result.syncedOccupancyCount > 0 ||
          result.syncedViolationsCount > 0 ||
          result.syncedExitsCount > 0 ||
          finalStatus.totalPendingCount === 0
            ? new Date().toISOString()
            : getSyncMeta().lastSyncedAt,
        lastSyncError: null,
      });

      return result;
    } catch (err: any) {
      result.error = err?.message || 'Synchronization error';
      setSyncMeta({ lastSyncError: result.error || null });
      return result;
    } finally {
      runtimeIsSyncing = false;
      activeSyncPromise = null;
      emitOfflineSyncUpdate();
    }
  })();

  return activeSyncPromise;
}

/**
 * Resolves a local offline MonitoringSession placeholder for offline duty continuity.
 */
export function createLocalOfflineMonitoringSession(
  userId: string,
  userName: string,
  staffCode: string,
  area: LibraryArea
): MonitoringSession {
  const nowIso = new Date().toISOString();
  return {
    id: -Date.now(),
    user_id: userId,
    user_name: userName,
    staff_code: staffCode,
    area_id: area.id,
    area_name: area.name,
    status: 'active',
    started_at: nowIso,
    ended_at: null,
    records_submitted: 0,
    created_at: nowIso,
  };
}
