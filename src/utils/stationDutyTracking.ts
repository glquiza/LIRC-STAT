import { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';

export interface StationDutyPresence {
  userId: string;
  userName: string;
  staffCode: string;
  areaId: number;
  areaName: string;
  startedAt: string;
}

export const STATION_DUTY_STORAGE_KEY = 'lirc_active_station_duty_sessions';
export const STATION_DUTY_BROADCAST_CHANNEL = 'lirc_station_duty_broadcast';
export const STATION_DUTY_PRESENCE_CHANNEL = 'lirc_station_duty_presence';

/**
 * Retrieves the currently active station duty sessions cached in local storage.
 */
export function getStoredStationDutySessions(): StationDutyPresence[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STATION_DUTY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (s) => s && typeof s.userId === 'string' && typeof s.areaId === 'number'
      );
    }
  } catch {
    // ignore
  }
  return [];
}

/**
 * Stores or updates an active station duty session in local storage.
 */
export function storeStationDutySession(session: StationDutyPresence) {
  if (typeof window === 'undefined') return;
  try {
    const current = getStoredStationDutySessions();
    // Each student assistant can only actively monitor one station at a time
    const filtered = current.filter((s) => s.userId !== session.userId);
    filtered.push(session);
    localStorage.setItem(STATION_DUTY_STORAGE_KEY, JSON.stringify(filtered));
  } catch {
    // ignore
  }
}

/**
 * Removes an active station duty session for a user/area from local storage.
 */
export function removeStoredStationDutySession(userId: string, areaId?: number) {
  if (typeof window === 'undefined') return;
  try {
    const current = getStoredStationDutySessions();
    const filtered = current.filter((s) => {
      if (s.userId !== userId) return true;
      if (typeof areaId === 'number' && s.areaId !== areaId) return true;
      return false;
    });
    localStorage.setItem(STATION_DUTY_STORAGE_KEY, JSON.stringify(filtered));
  } catch {
    // ignore
  }
}

/**
 * Cross-tab local broadcast channel sender for instant same-browser notification.
 */
export function broadcastStationDutyLocal(
  action: 'ENTER' | 'LEAVE',
  session: StationDutyPresence
) {
  if (typeof window === 'undefined') return;
  try {
    const bc = new BroadcastChannel(STATION_DUTY_BROADCAST_CHANNEL);
    bc.postMessage({ action, session, timestamp: Date.now() });
    bc.close();
  } catch {
    // ignore
  }
}

let activePresenceChannel: RealtimeChannel | null = null;
let latestTrackedSession: StationDutyPresence | null = null;
let hasRequestListenerBound = false;

/**
 * Activates real-time presence tracking when a student assistant enters a service duty station.
 */
export async function trackStationDuty(
  supabase: SupabaseClient,
  session: StationDutyPresence
) {
  latestTrackedSession = session;
  storeStationDutySession(session);
  broadcastStationDutyLocal('ENTER', session);

  try {
    const state = (activePresenceChannel as any)?.state;
    if (!activePresenceChannel || state === 'closed' || state === 'errored') {
      hasRequestListenerBound = false;
      activePresenceChannel = supabase.channel(STATION_DUTY_PRESENCE_CHANNEL, {
        config: { presence: { key: session.userId } },
      });
    }

    if (!hasRequestListenerBound) {
      hasRequestListenerBound = true;
      activePresenceChannel.on('broadcast', { event: 'request_active_stations' }, () => {
        if (latestTrackedSession && activePresenceChannel) {
          void activePresenceChannel.track({ ...latestTrackedSession });
          void activePresenceChannel.send({
            type: 'broadcast',
            event: 'station_change',
            payload: { action: 'ENTER', session: latestTrackedSession },
          });
        }
      });
    }

    if (activePresenceChannel.state !== 'joined') {
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(resolve, 4000);
        activePresenceChannel!.subscribe((status) => {
          if (status === 'SUBSCRIBED' || status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            clearTimeout(timeout);
            resolve();
          }
        });
      });
    }

    if (activePresenceChannel.state === 'joined') {
      await activePresenceChannel.track({
        userId: session.userId,
        userName: session.userName,
        staffCode: session.staffCode,
        areaId: session.areaId,
        areaName: session.areaName,
        startedAt: session.startedAt,
      });

      await activePresenceChannel.send({
        type: 'broadcast',
        event: 'station_change',
        payload: { action: 'ENTER', session },
      });
    }
  } catch (err) {
    console.warn('Could not track station duty on Supabase presence:', err);
  }
}

/**
 * Untracks real-time presence when a student assistant exits or leaves a service duty station.
 */
export async function untrackStationDuty(
  supabase: SupabaseClient,
  userId: string,
  areaId: number,
  userName: string,
  staffCode: string,
  areaName: string
) {
  if (latestTrackedSession?.userId === userId) {
    latestTrackedSession = null;
  }
  removeStoredStationDutySession(userId, areaId);
  const exitSession: StationDutyPresence = {
    userId,
    userName,
    staffCode,
    areaId,
    areaName,
    startedAt: '',
  };
  broadcastStationDutyLocal('LEAVE', exitSession);

  try {
    if (!activePresenceChannel) {
      activePresenceChannel = supabase.channel(STATION_DUTY_PRESENCE_CHANNEL, {
        config: { presence: { key: userId } },
      });
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(resolve, 3000);
        activePresenceChannel!.subscribe((status) => {
          if (status === 'SUBSCRIBED' || status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            clearTimeout(timeout);
            resolve();
          }
        });
      });
    }

    if (activePresenceChannel) {
      await activePresenceChannel.untrack();
      await activePresenceChannel.send({
        type: 'broadcast',
        event: 'station_change',
        payload: { action: 'LEAVE', session: exitSession },
      });
    }
  } catch (err) {
    console.warn('Could not untrack station duty on Supabase presence:', err);
  }
}

/**
 * Subscribes to station duty changes across:
 * 1. Supabase Realtime Presence on STATION_DUTY_PRESENCE_CHANNEL (cross-device sync)
 * 2. Supabase Realtime Broadcast ('station_change' + 'request_active_stations' handshake)
 * 3. Browser BroadcastChannel (instant < 5ms sync across tabs)
 * 4. Browser StorageEvent (local cache sync)
 */
export function subscribeToStationDuty(
  supabase: SupabaseClient,
  onChange: (sessions: StationDutyPresence[]) => void
): () => void {
  let isMounted = true;

  const consolidateAndNotify = (presenceMap?: Record<string, any[]>) => {
    if (!isMounted) return;
    const combinedMap = new Map<string, StationDutyPresence>();

    // 1. Load stored local sessions (same-browser instant continuity)
    const stored = getStoredStationDutySessions();
    stored.forEach((s) => {
      combinedMap.set(`${s.userId}|${s.areaId}`, s);
    });

    // 2. Load live Supabase Realtime Presence state from STATION_DUTY_PRESENCE_CHANNEL
    if (presenceMap) {
      Object.values(presenceMap).forEach((entries) => {
        if (Array.isArray(entries)) {
          entries.forEach((item) => {
            if (item && item.userId && typeof item.areaId === 'number') {
              combinedMap.set(`${item.userId}|${item.areaId}`, {
                userId: item.userId,
                userName: item.userName || 'Student Assistant',
                staffCode: item.staffCode || '',
                areaId: item.areaId,
                areaName: item.areaName || 'Service Station',
                startedAt: item.startedAt || new Date().toISOString(),
              });
            }
          });
        }
      });
    }

    onChange(Array.from(combinedMap.values()));
  };

  // Initial notify from stored cache
  consolidateAndNotify();

  // 1. Subscribe to the SAME shared Supabase Realtime Presence & Broadcast channel
  const presenceChannel = supabase.channel(STATION_DUTY_PRESENCE_CHANNEL, {
    config: { presence: { key: `viewer_${Date.now()}_${Math.random().toString(36).slice(2, 6)}` } },
  });

  presenceChannel
    .on('presence', { event: 'sync' }, () => {
      if (!isMounted) return;
      consolidateAndNotify(presenceChannel.presenceState());
    })
    .on('presence', { event: 'join' }, ({ newPresences }) => {
      if (!isMounted) return;
      if (Array.isArray(newPresences)) {
        newPresences.forEach((item: any) => {
          if (item && item.userId && typeof item.areaId === 'number') {
            storeStationDutySession({
              userId: item.userId,
              userName: item.userName || 'Student Assistant',
              staffCode: item.staffCode || '',
              areaId: item.areaId,
              areaName: item.areaName || 'Service Station',
              startedAt: item.startedAt || new Date().toISOString(),
            });
          }
        });
      }
      consolidateAndNotify(presenceChannel.presenceState());
    })
    .on('presence', { event: 'leave' }, ({ leftPresences }) => {
      if (!isMounted) return;
      if (Array.isArray(leftPresences)) {
        leftPresences.forEach((item: any) => {
          if (item && item.userId) {
            removeStoredStationDutySession(
              item.userId,
              typeof item.areaId === 'number' ? item.areaId : undefined
            );
          }
        });
      }
      consolidateAndNotify(presenceChannel.presenceState());
    })
    .on('broadcast', { event: 'station_change' }, (event) => {
      if (!isMounted) return;
      const payload = event?.payload;
      if (payload?.session) {
        if (payload.action === 'ENTER') {
          storeStationDutySession(payload.session);
        } else if (payload.action === 'LEAVE') {
          removeStoredStationDutySession(payload.session.userId, payload.session.areaId);
        }
        consolidateAndNotify(presenceChannel.presenceState());
      }
    })
    .subscribe((status) => {
      if (!isMounted) return;
      if (status === 'SUBSCRIBED') {
        consolidateAndNotify(presenceChannel.presenceState());
        // Ask any active Student Assistants on the network to re-announce immediately
        void presenceChannel.send({
          type: 'broadcast',
          event: 'request_active_stations',
          payload: { ts: Date.now() },
        });
      }
    });

  // Periodic re-sync & handshake every 90s while visible in case an SA joined after a brief disconnect
  const resyncTimer = setInterval(() => {
    if (!isMounted) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return;
    }
    consolidateAndNotify(presenceChannel.presenceState());
    if (presenceChannel.state === 'joined') {
      void presenceChannel.send({
        type: 'broadcast',
        event: 'request_active_stations',
        payload: { ts: Date.now() },
      });
    }
  }, 90000);

  // 2. Cross-tab BroadcastChannel
  let bc: BroadcastChannel | null = null;
  try {
    bc = new BroadcastChannel(STATION_DUTY_BROADCAST_CHANNEL);
    bc.onmessage = (event) => {
      if (!isMounted) return;
      const data = event.data;
      if (data?.session) {
        if (data.action === 'ENTER') {
          storeStationDutySession(data.session);
        } else if (data.action === 'LEAVE') {
          removeStoredStationDutySession(data.session.userId, data.session.areaId);
        }
        consolidateAndNotify(presenceChannel.presenceState());
      }
    };
  } catch {
    // ignore
  }

  // 3. Storage event listener
  const handleStorage = (e: StorageEvent) => {
    if (e.key === STATION_DUTY_STORAGE_KEY) {
      consolidateAndNotify(presenceChannel.presenceState());
    }
  };
  window.addEventListener('storage', handleStorage);

  // 4. Focus event listener
  const handleFocus = () => {
    consolidateAndNotify(presenceChannel.presenceState());
    if (presenceChannel.state === 'joined') {
      void presenceChannel.send({
        type: 'broadcast',
        event: 'request_active_stations',
        payload: { ts: Date.now() },
      });
    }
  };
  window.addEventListener('focus', handleFocus);

  return () => {
    isMounted = false;
    clearInterval(resyncTimer);
    if (activePresenceChannel === presenceChannel) {
      activePresenceChannel = null;
      hasRequestListenerBound = false;
    }
    void supabase.removeChannel(presenceChannel);
    bc?.close();
    window.removeEventListener('storage', handleStorage);
    window.removeEventListener('focus', handleFocus);
  };
}
