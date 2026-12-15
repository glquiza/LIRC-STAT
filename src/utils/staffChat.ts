import { SupabaseClient } from '@supabase/supabase-js';
import { StaffRole, UserProfile } from '../types/lirc';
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
  body: string;
  createdAt: string;
}

export const STAFF_CHAT_PAGE_SIZE = 20;
export const STAFF_CHAT_MAX_LENGTH = 500;
export const STAFF_CHAT_REALTIME_CHANNEL = 'lirc_staff_chat_v1';
export const STAFF_CHAT_BROADCAST_CHANNEL = 'lirc_staff_chat_bc_v1';

const CHAT_CACHE_STORAGE_KEY = 'lirc_staff_chat_cache_v1';
const CHAT_CACHE_MAX_ITEMS = 40;
const INITIAL_FETCH_DEDUP_MS = 4000;

let cachedLatestPage: { expiresAt: number; messages: StaffChatMessage[]; hasMore: boolean } | null = null;
let inFlightLatestPromise: Promise<{
  messages: StaffChatMessage[];
  hasMore: boolean;
  fromDb: boolean;
}> | null = null;

function mapDbRow(row: any): StaffChatMessage | null {
  if (!row || row.id === undefined || row.id === null) return null;
  const numId = Number(row.id);
  return {
    id: String(row.id),
    numericId: Number.isFinite(numId) ? numId : undefined,
    senderId: String(row.sender_id || ''),
    senderName: String(row.sender_name || 'Library Staff'),
    senderRole: row.sender_role === 'librarian' ? 'librarian' : 'student_assistant',
    body: String(row.body || ''),
    createdAt: String(row.created_at || new Date().toISOString()),
  };
}

export function readChatCache(): StaffChatMessage[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(CHAT_CACHE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(-CHAT_CACHE_MAX_ITEMS) : [];
  } catch {
    return [];
  }
}

export function writeChatCache(messages: StaffChatMessage[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(
      CHAT_CACHE_STORAGE_KEY,
      JSON.stringify(messages.slice(-CHAT_CACHE_MAX_ITEMS))
    );
  } catch {
    // ignore storage quota errors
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
  cachedLatestPage = null;
}

/**
 * Lazy-load ONLY the latest page (`STAFF_CHAT_PAGE_SIZE = 20`) of staff chat messages.
 * Uses keyset pagination & deduplication so repeated opens stay minimal on free-tier egress.
 */
export async function fetchLatestStaffChatMessages(
  supabase: SupabaseClient,
  options?: { forceFresh?: boolean }
): Promise<{ messages: StaffChatMessage[]; hasMore: boolean; fromDb: boolean }> {
  if (
    !options?.forceFresh &&
    cachedLatestPage &&
    cachedLatestPage.expiresAt > Date.now()
  ) {
    return {
      messages: cachedLatestPage.messages,
      hasMore: cachedLatestPage.hasMore,
      fromDb: !isNativeEndpointUnavailable('staff_chat_messages'),
    };
  }

  if (!options?.forceFresh && inFlightLatestPromise) {
    return inFlightLatestPromise;
  }

  const run = (async () => {
    if (options?.forceFresh) {
      clearNativeEndpointUnavailable('staff_chat_messages');
      clearNativeEndpointUnavailable('send_staff_chat_message');
    }

    if (!isNativeEndpointUnavailable('staff_chat_messages')) {
      try {
        const res = await withTimeout(
          supabase
            .from('staff_chat_messages')
            .select('id,sender_id,sender_name,sender_role,body,created_at')
            .order('id', { ascending: false })
            .limit(STAFF_CHAT_PAGE_SIZE + 1),
          6000
        );

        if (res && res.error) {
          markNativeEndpointUnavailable('staff_chat_messages', res.error);
        } else if (res && Array.isArray(res.data)) {
          const hasMore = res.data.length > STAFF_CHAT_PAGE_SIZE;
          const slice = res.data.slice(0, STAFF_CHAT_PAGE_SIZE);
          const mapped = slice
            .map(mapDbRow)
            .filter((m): m is StaffChatMessage => m !== null)
            .reverse();

          writeChatCache(mapped);
          cachedLatestPage = {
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

  inFlightLatestPromise = run;
  try {
    return await run;
  } finally {
    inFlightLatestPromise = null;
  }
}

/**
 * Keyset-paginated lazy loader for older messages before `oldestNumericId`.
 */
export async function fetchOlderStaffChatMessages(
  supabase: SupabaseClient,
  oldestNumericId: number
): Promise<{ messages: StaffChatMessage[]; hasMore: boolean }> {
  if (!Number.isFinite(oldestNumericId) || isNativeEndpointUnavailable('staff_chat_messages')) {
    return { messages: [], hasMore: false };
  }

  try {
    const res = await withTimeout(
      supabase
        .from('staff_chat_messages')
        .select('id,sender_id,sender_name,sender_role,body,created_at')
        .lt('id', oldestNumericId)
        .order('id', { ascending: false })
        .limit(STAFF_CHAT_PAGE_SIZE + 1),
      6000
    );

    if (res && res.error) {
      markNativeEndpointUnavailable('staff_chat_messages', res.error);
      return { messages: [], hasMore: false };
    }

    if (res && Array.isArray(res.data)) {
      const hasMore = res.data.length > STAFF_CHAT_PAGE_SIZE;
      const slice = res.data.slice(0, STAFF_CHAT_PAGE_SIZE);
      const mapped = slice
        .map(mapDbRow)
        .filter((m): m is StaffChatMessage => m !== null)
        .reverse();
      return { messages: mapped, hasMore };
    }
  } catch {
    // ignore network error
  }

  return { messages: [], hasMore: false };
}

/**
 * Persist a chat message via rate-limited RPC (`send_staff_chat_message`)
 * or return a clean local/realtime broadcast payload if native table isn't deployed yet.
 */
export async function sendStaffChatMessage(
  supabase: SupabaseClient,
  profile: UserProfile,
  rawBody: string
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

  if (!isNativeEndpointUnavailable('send_staff_chat_message')) {
    try {
      const res = await withTimeout(
        supabase.rpc('send_staff_chat_message', { p_body: cleanBody }),
        6000
      );

      if (res && !res.error && res.data) {
        const mapped = mapDbRow(res.data);
        if (mapped) {
          invalidateStaffChatCache();
          writeChatCache(mergeChatMessages(readChatCache(), [mapped]));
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
        markNativeEndpointUnavailable('send_staff_chat_message', res.error);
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
    body: cleanBody,
    createdAt: new Date().toISOString(),
  };

  writeChatCache(mergeChatMessages(readChatCache(), [localFallbackMsg]));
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
