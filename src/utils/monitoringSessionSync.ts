import { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import { MONITORING_SESSION_COLUMNS, MonitoringSession } from '../types/lirc';

export const AREA_MONITORING_STORAGE_KEY = 'lirc_active_area_monitoring_sessions';
export const AREA_MONITORING_BROADCAST_CHANNEL = 'lirc_area_monitoring_broadcast';
export const AREA_MONITORING_PRESENCE_CHANNEL = 'lirc_area_monitoring_presence';

const RECENT_EXIT_TTL_MS = 8000;
const recentExitByUser = new Map<string, number>();

function isValidMonitoringSession(item: unknown): item is MonitoringSession {
  if (!item || typeof item !== 'object') return false;
  const s = item as Partial<MonitoringSession>;
  return (
    typeof s.user_id === 'string' &&
    s.user_id.length > 0 &&
    typeof s.area_id === 'number' &&
    !Number.isNaN(s.area_id) &&
    typeof s.area_name === 'string' &&
    s.status === 'active'
  );
}

function toSafeMonitoringSession(raw: any): MonitoringSession | null {
  if (!raw || typeof raw !== 'object') return null;
  const userId = raw.user_id || raw.userId;
  const areaId = Number(raw.area_id ?? raw.areaId);
  const areaName = raw.area_name || raw.areaName;
  if (typeof userId !== 'string' || !userId || Number.isNaN(areaId) || typeof areaName !== 'string') {
    return null;
  }
  const startedAt = raw.started_at || raw.startedAt || new Date().toISOString();
  return {
    id: typeof raw.id === 'number' ? raw.id : -Date.now(),
    user_id: userId,
    user_name: raw.user_name || raw.userName || 'Student Assistant',
    staff_code: raw.staff_code || raw.staffCode || '',
    area_id: areaId,
    area_name: areaName,
    status: 'active',
    started_at: startedAt,
    ended_at: null,
    records_submitted: typeof raw.records_submitted === 'number' ? raw.records_submitted : 0,
    created_at: raw.created_at || startedAt,
  };
}

export function getStoredAreaMonitoringSessions(): MonitoringSession[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(AREA_MONITORING_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidMonitoringSession);
  } catch {
    return [];
  }
}

function saveStoredAreaMonitoringSessions(sessions: MonitoringSession[]) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(AREA_MONITORING_STORAGE_KEY, JSON.stringify(sessions));
  } catch {
    // ignore storage quota errors
  }
}

export function storeAreaMonitoringSession(session: MonitoringSession) {
  recentExitByUser.delete(session.user_id);
  const current = getStoredAreaMonitoringSessions();
  const filtered = current.filter((s) => s.user_id !== session.user_id);
  filtered.push({ ...session, status: 'active', ended_at: null });
  saveStoredAreaMonitoringSessions(filtered);
}

export function removeStoredAreaMonitoringSession(userId: string, areaId?: number) {
  recentExitByUser.set(userId, Date.now());
  const current = getStoredAreaMonitoringSessions();
  const filtered = current.filter((s) => {
    if (s.user_id !== userId) return true;
    if (typeof areaId === 'number' && s.area_id !== areaId) return true;
    return false;
  });
  saveStoredAreaMonitoringSessions(filtered);
}

function isUserRecentlyExited(userId: string, sessionStartedAt?: string): boolean {
  const exitedAt = recentExitByUser.get(userId);
  if (!exitedAt) return false;
  if (Date.now() - exitedAt > RECENT_EXIT_TTL_MS) {
    recentExitByUser.delete(userId);
    return false;
  }
  if (sessionStartedAt) {
    const startedMs = Date.parse(sessionStartedAt);
    if (!Number.isNaN(startedMs) && startedMs > exitedAt) {
      recentExitByUser.delete(userId);
      return false;
    }
  }
  return true;
}

/**
 * Merges database `monitoring_sessions` rows with live realtime presence/local sessions
 * so active monitors are never dropped during transient offline/RPC lag.
 */
export function mergeMonitoringSessions(
  dbSessions: MonitoringSession[],
  liveSessions: MonitoringSession[] = []
): MonitoringSession[] {
  const byUser = new Map<string, MonitoringSession>();

  // 1. Live / presence / broadcast sessions first
  liveSessions.forEach((s) => {
    if (s.status === 'active' && !isUserRecentlyExited(s.user_id, s.started_at)) {
      byUser.set(s.user_id, s);
    }
  });

  // 2. Authoritative database sessions override same-user placeholder sessions
  dbSessions.forEach((s) => {
    if (s.status === 'active' && !isUserRecentlyExited(s.user_id, s.started_at)) {
      byUser.set(s.user_id, s);
    }
  });

  return Array.from(byUser.values()).sort((a, b) =>
    (b.started_at || '').localeCompare(a.started_at || '')
  );
}

function broadcastAreaMonitoringLocal(
  action: 'ENTER' | 'LEAVE',
  session: MonitoringSession
) {
  if (typeof window === 'undefined') return;
  try {
    if ('BroadcastChannel' in window) {
      const bc = new BroadcastChannel(AREA_MONITORING_BROADCAST_CHANNEL);
      bc.postMessage({ action, session, timestamp: Date.now() });
      bc.close();
    }
  } catch {
    // ignore
  }
}

// =========================================================================
// Shared singleton channel state (prevents duplicate-topic collisions)
// =========================================================================
let sharedChannel: RealtimeChannel | null = null;
let sharedSubscribePromise: Promise<void> | null = null;
let latestTrackedSession: MonitoringSession | null = null;
let latestDbSessions: MonitoringSession[] = [];
const broadcastSessionsByUser = new Map<string, MonitoringSession>();
const subscriberCallbacks = new Set<(sessions: MonitoringSession[]) => void>();
let sharedBc: BroadcastChannel | null = null;
let sharedPollTimer: ReturnType<typeof setInterval> | null = null;
let sharedWindowListenersBound = false;
let activeSupabaseRef: SupabaseClient | null = null;
let sharedStorageHandler: ((e: StorageEvent) => void) | null = null;
let sharedFocusHandler: (() => void) | null = null;

function applyRemoteSessionAction(action: 'ENTER' | 'LEAVE', rawSession: any) {
  if (!rawSession) return;
  if (action === 'ENTER') {
    const parsed = toSafeMonitoringSession(rawSession);
    if (parsed) {
      recentExitByUser.delete(parsed.user_id);
      broadcastSessionsByUser.set(parsed.user_id, parsed);
      storeAreaMonitoringSession(parsed);
    }
  } else if (action === 'LEAVE') {
    const uid = rawSession.user_id || rawSession.userId;
    const aid = rawSession.area_id ?? rawSession.areaId;
    if (typeof uid === 'string' && uid) {
      broadcastSessionsByUser.delete(uid);
      removeStoredAreaMonitoringSession(uid, typeof aid === 'number' ? aid : undefined);
    }
  }
  notifyAllSubscribers();
}

function getPresenceSessions(): MonitoringSession[] {
  const list: MonitoringSession[] = [];
  if (!sharedChannel) return list;
  try {
    const presenceMap = sharedChannel.presenceState();
    Object.values(presenceMap).forEach((entries) => {
      if (Array.isArray(entries)) {
        entries.forEach((raw) => {
          const parsed = toSafeMonitoringSession(raw);
          if (parsed && !isUserRecentlyExited(parsed.user_id, parsed.started_at)) {
            list.push(parsed);
          }
        });
      }
    });
  } catch {
    // ignore
  }
  return list;
}

function getMergedSnapshot(): MonitoringSession[] {
  const stored = getStoredAreaMonitoringSessions();
  const presence = getPresenceSessions();
  const tracked = latestTrackedSession ? [latestTrackedSession] : [];
  const liveCombined = [
    ...stored,
    ...Array.from(broadcastSessionsByUser.values()),
    ...presence,
    ...tracked,
  ];
  return mergeMonitoringSessions(latestDbSessions, liveCombined);
}

function notifyAllSubscribers() {
  if (subscriberCallbacks.size === 0) return;
  const snapshot = getMergedSnapshot();
  subscriberCallbacks.forEach((cb) => {
    try {
      cb(snapshot);
    } catch {
      // isolate callback failures
    }
  });
}

async function refreshFromDb(supabase: SupabaseClient) {
  try {
    const { data, error } = await supabase
      .from('monitoring_sessions')
      .select(MONITORING_SESSION_COLUMNS)
      .eq('status', 'active')
      .order('started_at', { ascending: false });

    if (error || !Array.isArray(data)) return;
    latestDbSessions = data as MonitoringSession[];

    const activeUserIdsInDb = new Set(latestDbSessions.map((s) => s.user_id));
    const stored = getStoredAreaMonitoringSessions();
    const cleanedStored = stored.filter(
      (s) => s.id < 0 || activeUserIdsInDb.has(s.user_id)
    );
    if (cleanedStored.length !== stored.length) {
      saveStoredAreaMonitoringSessions(cleanedStored);
    }
    broadcastSessionsByUser.forEach((s, uid) => {
      if (s.id > 0 && !activeUserIdsInDb.has(uid)) {
        broadcastSessionsByUser.delete(uid);
      }
    });

    notifyAllSubscribers();
  } catch {
    // preserve current live view while offline
  }
}

async function ensureSharedChannel(supabase: SupabaseClient, presenceKey?: string): Promise<RealtimeChannel> {
  activeSupabaseRef = supabase;

  const currentState = (sharedChannel as any)?.state;
  if (!sharedChannel || currentState === 'closed' || currentState === 'errored') {
    sharedSubscribePromise = null;
    sharedChannel = supabase.channel(AREA_MONITORING_PRESENCE_CHANNEL, {
      config: {
        presence: {
          key:
            presenceKey ||
            `lirc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        },
      },
    });

    sharedChannel
      .on('presence', { event: 'sync' }, () => {
        notifyAllSubscribers();
      })
      .on('presence', { event: 'join' }, ({ newPresences }) => {
        if (Array.isArray(newPresences)) {
          newPresences.forEach((item: any) => {
            const parsed = toSafeMonitoringSession(item);
            if (parsed) {
              broadcastSessionsByUser.set(parsed.user_id, parsed);
            }
          });
        }
        notifyAllSubscribers();
      })
      .on('presence', { event: 'leave' }, ({ leftPresences }) => {
        if (Array.isArray(leftPresences)) {
          leftPresences.forEach((item: any) => {
            const uid = item?.user_id || item?.userId;
            if (typeof uid === 'string' && uid) {
              broadcastSessionsByUser.delete(uid);
              removeStoredAreaMonitoringSession(
                uid,
                typeof (item?.area_id ?? item?.areaId) === 'number'
                  ? (item?.area_id ?? item?.areaId)
                  : undefined
              );
            }
          });
        }
        notifyAllSubscribers();
        void refreshFromDb(supabase);
      })
      .on('broadcast', { event: 'request_active_area_monitors' }, () => {
        if (latestTrackedSession && sharedChannel) {
          void sharedChannel.track({ ...latestTrackedSession });
          void sharedChannel.send({
            type: 'broadcast',
            event: 'area_monitoring_change',
            payload: { action: 'ENTER', session: latestTrackedSession },
          });
        }
      })
      .on('broadcast', { event: 'area_monitoring_change' }, (event) => {
        const payload = event?.payload;
        if (payload?.session && (payload.action === 'ENTER' || payload.action === 'LEAVE')) {
          applyRemoteSessionAction(payload.action, payload.session);
        }
      })
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'monitoring_sessions',
        },
        (payload) => {
          const nextRow = payload?.new as Partial<MonitoringSession> | undefined;
          if (nextRow && nextRow.user_id) {
            if (nextRow.status === 'active') {
              const parsed = toSafeMonitoringSession(nextRow);
              if (parsed) {
                recentExitByUser.delete(parsed.user_id);
                broadcastSessionsByUser.set(parsed.user_id, parsed);
              }
            } else {
              broadcastSessionsByUser.delete(nextRow.user_id);
              removeStoredAreaMonitoringSession(nextRow.user_id, nextRow.area_id);
            }
          }
          void refreshFromDb(supabase);
        }
      );
  }

  if (sharedChannel.state !== 'joined') {
    if (!sharedSubscribePromise) {
      sharedSubscribePromise = new Promise<void>((resolve) => {
        const timeout = setTimeout(resolve, 4000);
        sharedChannel!.subscribe((status) => {
          if (status === 'SUBSCRIBED') {
            clearTimeout(timeout);
            notifyAllSubscribers();
            void refreshFromDb(supabase);
            void sharedChannel?.send({
              type: 'broadcast',
              event: 'request_active_area_monitors',
              payload: { ts: Date.now() },
            });
            resolve();
          } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            clearTimeout(timeout);
            resolve();
          }
        });
      });
    }
    await sharedSubscribePromise;
  }

  return sharedChannel;
}

function bindWindowSync(supabase: SupabaseClient) {
  if (typeof window === 'undefined' || sharedWindowListenersBound) return;
  sharedWindowListenersBound = true;

  try {
    if ('BroadcastChannel' in window) {
      sharedBc = new BroadcastChannel(AREA_MONITORING_BROADCAST_CHANNEL);
      sharedBc.onmessage = (event) => {
        const data = event.data;
        if (data?.session && (data.action === 'ENTER' || data.action === 'LEAVE')) {
          applyRemoteSessionAction(data.action, data.session);
        }
      };
    }
  } catch {
    // ignore
  }

  sharedStorageHandler = (e: StorageEvent) => {
    if (e.key === AREA_MONITORING_STORAGE_KEY) {
      notifyAllSubscribers();
    }
  };
  window.addEventListener('storage', sharedStorageHandler);

  sharedFocusHandler = () => {
    const client = activeSupabaseRef || supabase;
    void refreshFromDb(client);
    notifyAllSubscribers();
    if (sharedChannel && sharedChannel.state === 'joined') {
      void sharedChannel.send({
        type: 'broadcast',
        event: 'request_active_area_monitors',
        payload: { ts: Date.now() },
      });
    }
  };
  window.addEventListener('focus', sharedFocusHandler);
  window.addEventListener('online', sharedFocusHandler);

  sharedPollTimer = setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return;
    }
    const client = activeSupabaseRef || supabase;
    if (subscriberCallbacks.size > 0) {
      void refreshFromDb(client);
      if (sharedChannel && sharedChannel.state === 'joined') {
        void sharedChannel.send({
          type: 'broadcast',
          event: 'request_active_area_monitors',
          payload: { ts: Date.now() },
        });
      }
    }
  }, 90000);
}

/**
 * Announces an active Student Assistant statistical area monitoring session across:
 * 1. Local storage + BroadcastChannel (same-browser instant sync)
 * 2. Supabase Realtime Presence + Broadcast (cross-device live sync)
 */
export async function trackAreaMonitoring(
  supabase: SupabaseClient,
  session: MonitoringSession
) {
  const cleanSession: MonitoringSession = {
    ...session,
    status: 'active',
    ended_at: null,
  };
  latestTrackedSession = cleanSession;
  storeAreaMonitoringSession(cleanSession);
  broadcastSessionsByUser.set(cleanSession.user_id, cleanSession);
  broadcastAreaMonitoringLocal('ENTER', cleanSession);
  notifyAllSubscribers();

  try {
    const channel = await ensureSharedChannel(supabase, cleanSession.user_id);
    if (channel.state === 'joined') {
      await channel.track({ ...cleanSession });
      await channel.send({
        type: 'broadcast',
        event: 'area_monitoring_change',
        payload: { action: 'ENTER', session: cleanSession },
      });
    }
  } catch (err) {
    console.warn('Could not track statistical area monitoring on Supabase presence:', err);
  }
}

/**
 * Clears an active Student Assistant statistical area monitoring session across
 * local cache, cross-tab BroadcastChannel, and Supabase Realtime Presence/Broadcast.
 */
export async function untrackAreaMonitoring(
  supabase: SupabaseClient,
  userId: string,
  areaId: number,
  userName?: string,
  staffCode?: string,
  areaName?: string
) {
  if (latestTrackedSession?.user_id === userId) {
    latestTrackedSession = null;
  }
  broadcastSessionsByUser.delete(userId);
  removeStoredAreaMonitoringSession(userId, areaId);
  const nowIso = new Date().toISOString();
  const leavePayload: MonitoringSession = {
    id: -Date.now(),
    user_id: userId,
    user_name: userName || '',
    staff_code: staffCode || '',
    area_id: areaId,
    area_name: areaName || '',
    status: 'completed',
    started_at: nowIso,
    ended_at: nowIso,
    records_submitted: 0,
    created_at: nowIso,
  };
  broadcastAreaMonitoringLocal('LEAVE', leavePayload);
  notifyAllSubscribers();

  try {
    const channel = await ensureSharedChannel(supabase, userId);
    if (channel.state === 'joined') {
      await channel.untrack();
      await channel.send({
        type: 'broadcast',
        event: 'area_monitoring_change',
        payload: { action: 'LEAVE', session: leavePayload },
      });
    }
  } catch (err) {
    console.warn('Could not untrack statistical area monitoring on Supabase presence:', err);
  }
}

/**
 * Subscribes to live active statistical monitoring sessions across:
 * 1. Postgres Changes on `public.monitoring_sessions`
 * 2. Supabase Realtime Presence + Broadcast (`AREA_MONITORING_PRESENCE_CHANNEL`)
 * 3. Browser BroadcastChannel + StorageEvent (instant same-browser sync)
 * 4. Periodic DB reconciliation every 15s (safety fallback)
 */
export function subscribeToActiveMonitoringSessions(
  supabase: SupabaseClient,
  onChange: (sessions: MonitoringSession[]) => void
): () => void {
  subscriberCallbacks.add(onChange);
  bindWindowSync(supabase);

  // Immediately deliver merged snapshot from cache/presence/DB
  onChange(getMergedSnapshot());
  void refreshFromDb(supabase);
  void ensureSharedChannel(supabase);

  return () => {
    subscriberCallbacks.delete(onChange);
    if (subscriberCallbacks.size === 0 && !latestTrackedSession && sharedChannel) {
      const ch = sharedChannel;
      sharedChannel = null;
      sharedSubscribePromise = null;
      void supabase.removeChannel(ch);
      if (sharedPollTimer) {
        clearInterval(sharedPollTimer);
        sharedPollTimer = null;
      }
      sharedBc?.close();
      sharedBc = null;
      if (sharedStorageHandler) {
        window.removeEventListener('storage', sharedStorageHandler);
        sharedStorageHandler = null;
      }
      if (sharedFocusHandler) {
        window.removeEventListener('focus', sharedFocusHandler);
        window.removeEventListener('online', sharedFocusHandler);
        sharedFocusHandler = null;
      }
      sharedWindowListenersBound = false;
    }
  };
}
