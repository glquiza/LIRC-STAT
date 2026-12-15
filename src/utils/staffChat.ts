import { SupabaseClient } from '@supabase/supabase-js';
import { StaffRole, UserProfile } from '../types/lirc';
import { getCleanDisplayStaffCode } from './invitationWorkflow';
import {
  clearNativeEndpointUnavailable,
  isNativeEndpointUnavailable,
  markNativeEndpointUnavailable,
  withTimeout,
} from './supabasePagination';

export interface StaffChatMessage {
  id: string;
  numericId?: number;
  senderId: string;
  senderName: string;
  senderRole: StaffRole;
  recipientId: string | null;
  body: string;
  createdAt: string;
}

export interface ChatStaffMember {
  id: string;
  fullName: string;
  role: StaffRole;
  staffCode: string;
}

export interface ChatReadCursors {
  groupLastSeenMs: number;
  dmLastSeenMs: Record<string, number>;
}

export const STAFF_CHAT_PAGE_SIZE = 20;
export const STAFF_CHAT_MAX_LENGTH = 500;
export const STAFF_CHAT_REALTIME_CHANNEL = 'lirc_staff_chat_v1';
export const STAFF_CHAT_BROADCAST_CHANNEL = 'lirc_staff_chat_bc_v1';

const CHAT_GROUP_CACHE_KEY = 'lirc_staff_chat_cache_v1';
const CHAT_DM_CACHE_KEY_PREFIX = 'lirc_staff_dm_cache_v1_';
const STAFF_DIR_CACHE_KEY = 'lirc_staff_chat_dir_v1';
const READ_CURSOR_KEY_PREFIX = 'lirc_chat_read_cursors_v1_';

const CHAT_CACHE_MAX_ITEMS = 40;
const DM_CACHE_MAX_PEERS = 15;
const DM_CACHE_MAX_PER_PEER = 25;
const INITIAL_FETCH_DEDUP_MS = 4000;
const STAFF_DIR_CACHE_TTL_MS = 60_000;

let cachedGroupPage: { expiresAt: number; messages: StaffChatMessage[]; hasMore: boolean } | null = null;
let inFlightGroupPromise: Promise<{
  messages: StaffChatMessage[];
  hasMore: boolean;
  fromDb: boolean;
}> | null = null;

const cachedDmPages = new Map<
  string,
  { expiresAt: number; messages: StaffChatMessage[]; hasMore: boolean }
>();
let cachedDmSummary: { expiresAt: number; latestByPeer: Record<string, StaffChatMessage> } | null = null;
let cachedStaffDirectory: { expiresAt: number; ownerId: string; members: ChatStaffMember[] } | null = null;

function isMissingColumnOrRpcError(error: any, token: string): boolean {
  const msg = String(error?.message || error?.details || error?.hint || '').toLowerCase();
  const code = String(error?.code || '').toUpperCase();
  return (
    code === '42703' ||
    code === 'PGRST202' ||
    code === 'PGRST204' ||
    msg.includes(token.toLowerCase()) ||
    msg.includes('could not find')
  );
}

export function mapStaffChatRow(row: any): StaffChatMessage | null {
  if (!row || row.id === undefined || row.id === null) return null;
  const numId = Number(row.id);
  return {
    id: String(row.id),
    numericId: Number.isFinite(numId) ? numId : undefined,
    senderId: String(row.sender_id || ''),
    senderName: String(row.sender_name || 'Library Staff'),
    senderRole: row.sender_role === 'librarian' ? 'librarian' : 'student_assistant',
    recipientId: row.recipient_id ? String(row.recipient_id) : null,
    body: String(row.body || ''),
    createdAt: String(row.created_at || new Date().toISOString()),
  };
}

export function getDmPeerId(msg: StaffChatMessage, myUserId: string): string | null {
  if (!msg.recipientId) return null;
  if (msg.senderId === myUserId) return msg.recipientId;
  if (msg.recipientId === myUserId) return msg.senderId;
  return null;
}

export function readChatCache(): StaffChatMessage[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(CHAT_GROUP_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((m) => m && !m.recipientId)
      .slice(-CHAT_CACHE_MAX_ITEMS);
  } catch {
    return [];
  }
}

export function writeChatCache(messages: StaffChatMessage[]): void {
  if (typeof window === 'undefined') return;
  try {
    const groupOnly = messages.filter((m) => !m.recipientId).slice(-CHAT_CACHE_MAX_ITEMS);
    localStorage.setItem(CHAT_GROUP_CACHE_KEY, JSON.stringify(groupOnly));
  } catch {
    // ignore storage quota errors
  }
}

export function readDmCache(myUserId: string): Record<string, StaffChatMessage[]> {
  if (typeof window === 'undefined' || !myUserId) return {};
  try {
    const raw = localStorage.getItem(`${CHAT_DM_CACHE_KEY_PREFIX}${myUserId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function writeDmCache(
  myUserId: string,
  threads: Record<string, StaffChatMessage[]>
): void {
  if (typeof window === 'undefined' || !myUserId) return;
  try {
    const entries = Object.entries(threads)
      .filter(([, list]) => Array.isArray(list) && list.length > 0)
      .sort((a, b) => {
        const la = new Date(a[1][a[1].length - 1]?.createdAt || 0).getTime();
        const lb = new Date(b[1][b[1].length - 1]?.createdAt || 0).getTime();
        return lb - la;
      })
      .slice(0, DM_CACHE_MAX_PEERS)
      .map(([peerId, list]) => [peerId, list.slice(-DM_CACHE_MAX_PER_PEER)]);
    localStorage.setItem(
      `${CHAT_DM_CACHE_KEY_PREFIX}${myUserId}`,
      JSON.stringify(Object.fromEntries(entries))
    );
  } catch {
    // ignore storage quota errors
  }
}

export function readChatCursors(userId: string): ChatReadCursors {
  if (typeof window === 'undefined' || !userId) {
    return { groupLastSeenMs: 0, dmLastSeenMs: {} };
  }
  try {
    const raw = localStorage.getItem(`${READ_CURSOR_KEY_PREFIX}${userId}`);
    if (!raw) return { groupLastSeenMs: 0, dmLastSeenMs: {} };
    const parsed = JSON.parse(raw);
    return {
      groupLastSeenMs: typeof parsed?.groupLastSeenMs === 'number' ? parsed.groupLastSeenMs : 0,
      dmLastSeenMs:
        parsed?.dmLastSeenMs && typeof parsed.dmLastSeenMs === 'object' ? parsed.dmLastSeenMs : {},
    };
  } catch {
    return { groupLastSeenMs: 0, dmLastSeenMs: {} };
  }
}

export function writeChatCursors(userId: string, cursors: ChatReadCursors): void {
  if (typeof window === 'undefined' || !userId) return;
  try {
    localStorage.setItem(`${READ_CURSOR_KEY_PREFIX}${userId}`, JSON.stringify(cursors));
  } catch {
    // ignore
  }
}

export function mergeChatMessages(
  existing: StaffChatMessage[],
  incoming: StaffChatMessage[]
): StaffChatMessage[] {
  const byId = new Map<string, StaffChatMessage>();
  for (const m of existing) {
    if (m?.id) byId.set(m.id, m);
  }
  for (const m of incoming) {
    if (m?.id) byId.set(m.id, m);
  }
  return Array.from(byId.values()).sort((a, b) => {
    if (a.numericId !== undefined && b.numericId !== undefined) {
      return a.numericId - b.numericId;
    }
    const ta = new Date(a.createdAt).getTime();
    const tb = new Date(b.createdAt).getTime();
    if (ta !== tb) return ta - tb;
    return a.id.localeCompare(b.id);
  });
}

export function invalidateStaffChatCache(): void {
  cachedGroupPage = null;
  cachedDmPages.clear();
  cachedDmSummary = null;
}

/**
 * Lazy-load ONLY the latest page (`STAFF_CHAT_PAGE_SIZE = 20`) of Group Chat messages.
 */
export async function fetchLatestStaffChatMessages(
  supabase: SupabaseClient,
  options?: { forceFresh?: boolean }
): Promise<{ messages: StaffChatMessage[]; hasMore: boolean; fromDb: boolean }> {
  if (
    !options?.forceFresh &&
    cachedGroupPage &&
    cachedGroupPage.expiresAt > Date.now()
  ) {
    return {
      messages: cachedGroupPage.messages,
      hasMore: cachedGroupPage.hasMore,
      fromDb: !isNativeEndpointUnavailable('staff_chat_messages'),
    };
  }

  if (!options?.forceFresh && inFlightGroupPromise) {
    return inFlightGroupPromise;
  }

  const run = (async () => {
    if (options?.forceFresh) {
      clearNativeEndpointUnavailable('staff_chat_messages');
      clearNativeEndpointUnavailable('staff_chat_dm_column');
      clearNativeEndpointUnavailable('send_staff_chat_message');
    }

    if (!isNativeEndpointUnavailable('staff_chat_messages')) {
      try {
        const useDmFilter = !isNativeEndpointUnavailable('staff_chat_dm_column');
        let res = await withTimeout(
          useDmFilter
            ? supabase
                .from('staff_chat_messages')
                .select('id,sender_id,sender_name,sender_role,recipient_id,body,created_at')
                .is('recipient_id', null)
                .order('id', { ascending: false })
                .limit(STAFF_CHAT_PAGE_SIZE + 1)
            : supabase
                .from('staff_chat_messages')
                .select('id,sender_id,sender_name,sender_role,body,created_at')
                .order('id', { ascending: false })
                .limit(STAFF_CHAT_PAGE_SIZE + 1),
          6000
        );

        // Graceful fallback if DM migration hasn't been applied yet
        if (res?.error && useDmFilter && isMissingColumnOrRpcError(res.error, 'recipient_id')) {
          markNativeEndpointUnavailable('staff_chat_dm_column', res.error);
          res = await withTimeout(
            supabase
              .from('staff_chat_messages')
              .select('id,sender_id,sender_name,sender_role,body,created_at')
              .order('id', { ascending: false })
              .limit(STAFF_CHAT_PAGE_SIZE + 1),
            6000
          );
        }

        if (res && res.error) {
          markNativeEndpointUnavailable('staff_chat_messages', res.error);
        } else if (res && Array.isArray(res.data)) {
          const hasMore = res.data.length > STAFF_CHAT_PAGE_SIZE;
          const slice = res.data.slice(0, STAFF_CHAT_PAGE_SIZE);
          const mapped = slice
            .map(mapStaffChatRow)
            .filter((m): m is StaffChatMessage => m !== null && !m.recipientId)
            .reverse();

          writeChatCache(mapped);
          cachedGroupPage = {
            expiresAt: Date.now() + INITIAL_FETCH_DEDUP_MS,
            messages: mapped,
            hasMore,
          };
          return { messages: mapped, hasMore, fromDb: true };
        }
      } catch {
        // Offline / unreachable -> fallback to local cache below
      }
    }

    const fallback = readChatCache();
    return { messages: fallback, hasMore: false, fromDb: false };
  })();

  inFlightGroupPromise = run;
  try {
    return await run;
  } finally {
    inFlightGroupPromise = null;
  }
}

/**
 * Keyset-paginated lazy loader for older Group Chat messages before `oldestNumericId`.
 */
export async function fetchOlderStaffChatMessages(
  supabase: SupabaseClient,
  oldestNumericId: number
): Promise<{ messages: StaffChatMessage[]; hasMore: boolean }> {
  if (!Number.isFinite(oldestNumericId) || isNativeEndpointUnavailable('staff_chat_messages')) {
    return { messages: [], hasMore: false };
  }

  try {
    const useDmFilter = !isNativeEndpointUnavailable('staff_chat_dm_column');
    const res = await withTimeout(
      useDmFilter
        ? supabase
            .from('staff_chat_messages')
            .select('id,sender_id,sender_name,sender_role,recipient_id,body,created_at')
            .is('recipient_id', null)
            .lt('id', oldestNumericId)
            .order('id', { ascending: false })
            .limit(STAFF_CHAT_PAGE_SIZE + 1)
        : supabase
            .from('staff_chat_messages')
            .select('id,sender_id,sender_name,sender_role,body,created_at')
            .lt('id', oldestNumericId)
            .order('id', { ascending: false })
            .limit(STAFF_CHAT_PAGE_SIZE + 1),
      6000
    );

    if (res && res.error) {
      if (useDmFilter && isMissingColumnOrRpcError(res.error, 'recipient_id')) {
        markNativeEndpointUnavailable('staff_chat_dm_column', res.error);
      } else {
        markNativeEndpointUnavailable('staff_chat_messages', res.error);
      }
      return { messages: [], hasMore: false };
    }

    if (res && Array.isArray(res.data)) {
      const hasMore = res.data.length > STAFF_CHAT_PAGE_SIZE;
      const slice = res.data.slice(0, STAFF_CHAT_PAGE_SIZE);
      const mapped = slice
        .map(mapStaffChatRow)
        .filter((m): m is StaffChatMessage => m !== null && !m.recipientId)
        .reverse();
      return { messages: mapped, hasMore };
    }
  } catch {
    // ignore network error
  }

  return { messages: [], hasMore: false };
}

/**
 * Lazy-load recent Direct Message previews across partners (1 tiny query, max 25 rows).
 */
export async function fetchRecentDirectMessageSummaries(
  supabase: SupabaseClient,
  myUserId: string,
  options?: { forceFresh?: boolean }
): Promise<Record<string, StaffChatMessage>> {
  if (!myUserId) return {};
  if (!options?.forceFresh && cachedDmSummary && cachedDmSummary.expiresAt > Date.now()) {
    return cachedDmSummary.latestByPeer;
  }

  if (options?.forceFresh) {
    clearNativeEndpointUnavailable('staff_chat_dm_column');
  }

  const latestByPeer: Record<string, StaffChatMessage> = {};
  const localCache = readDmCache(myUserId);
  for (const [peerId, list] of Object.entries(localCache)) {
    if (list.length > 0) latestByPeer[peerId] = list[list.length - 1];
  }

  if (
    isNativeEndpointUnavailable('staff_chat_messages') ||
    isNativeEndpointUnavailable('staff_chat_dm_column')
  ) {
    return latestByPeer;
  }

  try {
    const res = await withTimeout(
      supabase
        .from('staff_chat_messages')
        .select('id,sender_id,sender_name,sender_role,recipient_id,body,created_at')
        .not('recipient_id', 'is', null)
        .or(`sender_id.eq.${myUserId},recipient_id.eq.${myUserId}`)
        .order('id', { ascending: false })
        .limit(25),
      6000
    );

    if (res?.error) {
      if (isMissingColumnOrRpcError(res.error, 'recipient_id')) {
        markNativeEndpointUnavailable('staff_chat_dm_column', res.error);
      }
      return latestByPeer;
    }

    if (Array.isArray(res?.data)) {
      const grouped: Record<string, StaffChatMessage[]> = { ...localCache };
      for (const row of res.data) {
        const msg = mapStaffChatRow(row);
        if (!msg) continue;
        const peerId = getDmPeerId(msg, myUserId);
        if (!peerId) continue;
        if (!latestByPeer[peerId]) {
          latestByPeer[peerId] = msg;
        } else if ((msg.numericId ?? 0) > (latestByPeer[peerId].numericId ?? 0)) {
          latestByPeer[peerId] = msg;
        }
        grouped[peerId] = mergeChatMessages(grouped[peerId] || [], [msg]);
      }
      writeDmCache(myUserId, grouped);
      cachedDmSummary = {
        expiresAt: Date.now() + 15_000,
        latestByPeer,
      };
    }
  } catch {
    // ignore network error, fallback to local cache
  }

  return latestByPeer;
}

/**
 * Lazy-load a 1-on-1 DM thread between `myUserId` and `peerId` (`STAFF_CHAT_PAGE_SIZE = 20`).
 */
export async function fetchDirectChatMessages(
  supabase: SupabaseClient,
  myUserId: string,
  peerId: string,
  options?: { forceFresh?: boolean }
): Promise<{ messages: StaffChatMessage[]; hasMore: boolean }> {
  if (!myUserId || !peerId) return { messages: [], hasMore: false };

  const cacheKey = `${myUserId}:${peerId}`;
  const cached = cachedDmPages.get(cacheKey);
  if (!options?.forceFresh && cached && cached.expiresAt > Date.now()) {
    return { messages: cached.messages, hasMore: cached.hasMore };
  }

  if (options?.forceFresh) {
    clearNativeEndpointUnavailable('staff_chat_dm_column');
  }

  const localFallback = readDmCache(myUserId)[peerId] || [];

  if (
    isNativeEndpointUnavailable('staff_chat_messages') ||
    isNativeEndpointUnavailable('staff_chat_dm_column')
  ) {
    return { messages: localFallback, hasMore: false };
  }

  try {
    const res = await withTimeout(
      supabase
        .from('staff_chat_messages')
        .select('id,sender_id,sender_name,sender_role,recipient_id,body,created_at')
        .or(
          `and(sender_id.eq.${myUserId},recipient_id.eq.${peerId}),and(sender_id.eq.${peerId},recipient_id.eq.${myUserId})`
        )
        .order('id', { ascending: false })
        .limit(STAFF_CHAT_PAGE_SIZE + 1),
      6000
    );

    if (res?.error) {
      if (isMissingColumnOrRpcError(res.error, 'recipient_id')) {
        markNativeEndpointUnavailable('staff_chat_dm_column', res.error);
      }
      return { messages: localFallback, hasMore: false };
    }

    if (Array.isArray(res?.data)) {
      const hasMore = res.data.length > STAFF_CHAT_PAGE_SIZE;
      const slice = res.data.slice(0, STAFF_CHAT_PAGE_SIZE);
      const mapped = slice
        .map(mapStaffChatRow)
        .filter((m): m is StaffChatMessage => m !== null && m.recipientId !== null)
        .reverse();

      const merged = mergeChatMessages(localFallback.filter((m) => m.id.startsWith('local_')), mapped);
      const allCached = readDmCache(myUserId);
      allCached[peerId] = mapped;
      writeDmCache(myUserId, allCached);

      cachedDmPages.set(cacheKey, {
        expiresAt: Date.now() + INITIAL_FETCH_DEDUP_MS,
        messages: merged,
        hasMore,
      });
      return { messages: merged, hasMore };
    }
  } catch {
    // ignore network error
  }

  return { messages: localFallback, hasMore: false };
}

/**
 * Keyset-paginated older DMs between `myUserId` and `peerId`.
 */
export async function fetchOlderDirectChatMessages(
  supabase: SupabaseClient,
  myUserId: string,
  peerId: string,
  oldestNumericId: number
): Promise<{ messages: StaffChatMessage[]; hasMore: boolean }> {
  if (
    !myUserId ||
    !peerId ||
    !Number.isFinite(oldestNumericId) ||
    isNativeEndpointUnavailable('staff_chat_messages') ||
    isNativeEndpointUnavailable('staff_chat_dm_column')
  ) {
    return { messages: [], hasMore: false };
  }

  try {
    const res = await withTimeout(
      supabase
        .from('staff_chat_messages')
        .select('id,sender_id,sender_name,sender_role,recipient_id,body,created_at')
        .lt('id', oldestNumericId)
        .or(
          `and(sender_id.eq.${myUserId},recipient_id.eq.${peerId}),and(sender_id.eq.${peerId},recipient_id.eq.${myUserId})`
        )
        .order('id', { ascending: false })
        .limit(STAFF_CHAT_PAGE_SIZE + 1),
      6000
    );

    if (!res?.error && Array.isArray(res?.data)) {
      const hasMore = res.data.length > STAFF_CHAT_PAGE_SIZE;
      const slice = res.data.slice(0, STAFF_CHAT_PAGE_SIZE);
      const mapped = slice
        .map(mapStaffChatRow)
        .filter((m): m is StaffChatMessage => m !== null && m.recipientId !== null)
        .reverse();
      return { messages: mapped, hasMore };
    }
  } catch {
    // ignore
  }

  return { messages: [], hasMore: false };
}

/**
 * Fetch active non-carrier staff directory (Librarians + SAs) with 60s TTL cache.
 */
export async function fetchChatStaffDirectory(
  supabase: SupabaseClient,
  currentUser: UserProfile,
  options?: { forceFresh?: boolean }
): Promise<ChatStaffMember[]> {
  if (
    !options?.forceFresh &&
    cachedStaffDirectory &&
    cachedStaffDirectory.ownerId === currentUser.id &&
    cachedStaffDirectory.expiresAt > Date.now()
  ) {
    return cachedStaffDirectory.members;
  }

  if (options?.forceFresh) {
    clearNativeEndpointUnavailable('get_chat_staff_directory');
  }

  if (!isNativeEndpointUnavailable('get_chat_staff_directory')) {
    try {
      const res = await withTimeout(supabase.rpc('get_chat_staff_directory'), 6000);
      if (res && !res.error && Array.isArray(res.data)) {
        const members: ChatStaffMember[] = res.data
          .filter((r: any) => r?.id && r.id !== currentUser.id)
          .map((r: any): ChatStaffMember => ({
            id: String(r.id),
            fullName: String(r.full_name || 'Library Staff'),
            role: (r.role === 'librarian' ? 'librarian' : 'student_assistant') as StaffRole,
            staffCode: getCleanDisplayStaffCode(r.staff_code),
          }));
        cachedStaffDirectory = {
          expiresAt: Date.now() + STAFF_DIR_CACHE_TTL_MS,
          ownerId: currentUser.id,
          members,
        };
        try {
          localStorage.setItem(STAFF_DIR_CACHE_KEY, JSON.stringify(members));
        } catch {
          // ignore
        }
        return members;
      }

      if (res?.error) {
        markNativeEndpointUnavailable('get_chat_staff_directory', res.error);
      }
    } catch {
      // ignore network error
    }
  }

  // Fallback for Librarians (who can read user_profiles directly via RLS) if RPC isn't deployed yet
  if (currentUser.role === 'librarian') {
    try {
      const res = await withTimeout(
        supabase
          .from('user_profiles')
          .select('id,full_name,role,staff_code,shift_schedule')
          .eq('is_active', true)
          .in('role', ['librarian', 'student_assistant'])
          .neq('id', currentUser.id)
          .limit(60),
        6000
      );
      if (!res?.error && Array.isArray(res?.data)) {
        const members: ChatStaffMember[] = res.data
          .filter((r: any) => {
            const name = String(r.full_name || '');
            const shift = String(r.shift_schedule || '');
            return (
              shift !== 'REMOVED' &&
              !/^(VIOLATION_|CALENDAR_|INSTITUTIONAL_|INST_|SNAKE_|REMOVED_)/.test(name)
            );
          })
          .map((r: any): ChatStaffMember => ({
            id: String(r.id),
            fullName: String(r.full_name || 'Library Staff'),
            role: (r.role === 'librarian' ? 'librarian' : 'student_assistant') as StaffRole,
            staffCode: getCleanDisplayStaffCode(r.staff_code),
          }))
          .sort((a, b) => {
            if (a.role !== b.role) return a.role === 'librarian' ? -1 : 1;
            return a.fullName.localeCompare(b.fullName);
          });
        cachedStaffDirectory = {
          expiresAt: Date.now() + STAFF_DIR_CACHE_TTL_MS,
          ownerId: currentUser.id,
          members,
        };
        return members;
      }
    } catch {
      // ignore
    }
  }

  try {
    const raw = localStorage.getItem(STAFF_DIR_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter((m: ChatStaffMember) => m?.id && m.id !== currentUser.id);
      }
    }
  } catch {
    // ignore
  }

  return [];
}

/**
 * Persist a Group Chat message (`recipientId = null`) or Direct Message (`recipientId = uuid`)
 * via rate-limited RPC `send_staff_chat_message`.
 */
export async function sendStaffChatMessage(
  supabase: SupabaseClient,
  profile: UserProfile,
  rawBody: string,
  recipientId: string | null = null
): Promise<{ message: StaffChatMessage | null; errorText?: string; persistedToDb: boolean }> {
  const cleanBody = rawBody.trim().replace(/[\r\n]{3,}/g, '\n\n');
  if (!cleanBody) {
    return { message: null, errorText: 'Please enter a message.', persistedToDb: false };
  }
  if (cleanBody.length > STAFF_CHAT_MAX_LENGTH) {
    return {
      message: null,
      errorText: `Message cannot exceed ${STAFF_CHAT_MAX_LENGTH} characters.`,
      persistedToDb: false,
    };
  }
  if (recipientId && recipientId === profile.id) {
    return { message: null, errorText: 'You cannot message yourself.', persistedToDb: false };
  }

  if (!isNativeEndpointUnavailable('send_staff_chat_message')) {
    try {
      const args = recipientId
        ? { p_body: cleanBody, p_recipient_id: recipientId }
        : { p_body: cleanBody };

      let res = await withTimeout(
        supabase.rpc('send_staff_chat_message', args),
        6000
      );

      // If group chat failed only because DB still has the 1-arg RPC, never happen if only p_body passed,
      // but guard DM-specific missing overload cleanly
      if (res?.error && recipientId && isMissingColumnOrRpcError(res.error, 'send_staff_chat_message')) {
        markNativeEndpointUnavailable('send_staff_chat_dm_rpc', res.error);
      }

      if (res && !res.error && res.data) {
        const mapped = mapStaffChatRow(res.data);
        if (mapped) {
          if (mapped.recipientId) {
            cachedDmSummary = null;
            cachedDmPages.delete(`${profile.id}:${mapped.recipientId}`);
            const allCached = readDmCache(profile.id);
            allCached[mapped.recipientId] = mergeChatMessages(
              allCached[mapped.recipientId] || [],
              [mapped]
            );
            writeDmCache(profile.id, allCached);
          } else {
            cachedGroupPage = null;
            writeChatCache(mergeChatMessages(readChatCache(), [mapped]));
          }
          return { message: mapped, persistedToDb: true };
        }
      }

      if (res?.error) {
        const msg = String(res.error.message || '');
        if (msg.includes('RATE_LIMIT')) {
          return {
            message: null,
            errorText: 'Sending too fast. Please wait a few seconds.',
            persistedToDb: false,
          };
        }
        if (!recipientId) {
          markNativeEndpointUnavailable('send_staff_chat_message', res.error);
        }
      }
    } catch {
      // network error -> broadcast-only fallback below
    }
  }

  const localFallbackMsg: StaffChatMessage = {
    id: `local_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    senderId: profile.id,
    senderName: profile.full_name || 'Library Staff',
    senderRole: profile.role === 'librarian' ? 'librarian' : 'student_assistant',
    recipientId: recipientId || null,
    body: cleanBody,
    createdAt: new Date().toISOString(),
  };

  if (localFallbackMsg.recipientId) {
    const allCached = readDmCache(profile.id);
    allCached[localFallbackMsg.recipientId] = mergeChatMessages(
      allCached[localFallbackMsg.recipientId] || [],
      [localFallbackMsg]
    );
    writeDmCache(profile.id, allCached);
  } else {
    writeChatCache(mergeChatMessages(readChatCache(), [localFallbackMsg]));
  }

  return { message: localFallbackMsg, persistedToDb: false };
}

export function formatChatTimePHT(iso: string): string {
  try {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return '';
    return dt.toLocaleTimeString('en-US', {
      timeZone: 'Asia/Manila',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export function formatChatDayLabelPHT(iso: string): string {
  try {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return '';
    const msgDate = dt.toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
    if (msgDate === today) return 'Today';
    return dt.toLocaleDateString('en-US', {
      timeZone: 'Asia/Manila',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return '';
  }
}
