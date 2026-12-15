import { SupabaseClient } from '@supabase/supabase-js';
import { StaffRole, USER_PROFILE_COLUMNS, UserProfile } from '../types/lirc';
import { isCarrierProfile } from './invitationWorkflow';

const DEFAULT_PAGE_SIZE = 1000;
const MAX_FALLBACK_PAGES = 50;

export function withTimeout<T>(promise: PromiseLike<T>, ms?: number): Promise<T | null> {
  if (!ms || ms <= 0) return Promise.resolve(promise);
  return Promise.race([
    Promise.resolve(promise),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), ms)),
  ]);
}

interface PageResult<T> {
  data: T[] | null;
  error: any;
  count?: number | null;
}

export async function fetchAllPages<T extends { id?: string }>(
  fetchPage: (
    from: number,
    to: number,
    includeExactCount: boolean
  ) => Promise<PageResult<T> | null>,
  pageSize = DEFAULT_PAGE_SIZE
): Promise<{ rows: T[]; complete: boolean; error: any; succeeded: boolean }> {
  const firstRes = await fetchPage(0, pageSize - 1, true);
  if (!firstRes || firstRes.error || !Array.isArray(firstRes.data)) {
    return {
      rows: [],
      complete: false,
      error: firstRes?.error ?? new Error('Timed out or failed fetching paginated query'),
      succeeded: false,
    };
  }

  const seenIds = new Set<string>();
  const ordered: T[] = [];
  const appendRows = (items: T[]) => {
    for (const item of items) {
      if (item && item.id) {
        if (!seenIds.has(item.id)) {
          seenIds.add(item.id);
          ordered.push(item);
        }
      } else {
        ordered.push(item);
      }
    }
  };

  appendRows(firstRes.data);
  const totalCount = typeof firstRes.count === 'number' ? firstRes.count : null;
  let complete = true;

  if (totalCount !== null && totalCount > firstRes.data.length) {
    const offsets: number[] = [];
    for (let offset = pageSize; offset < totalCount; offset += pageSize) {
      offsets.push(offset);
    }
    const pageResults = await Promise.all(
      offsets.map((offset) => fetchPage(offset, offset + pageSize - 1, false))
    );
    for (const pageRes of pageResults) {
      if (!pageRes || pageRes.error || !Array.isArray(pageRes.data)) {
        complete = false;
      } else {
        appendRows(pageRes.data);
      }
    }
  } else if (totalCount === null && firstRes.data.length === pageSize) {
    for (let page = 1; page < MAX_FALLBACK_PAGES; page++) {
      const offset = page * pageSize;
      const pageRes = await fetchPage(offset, offset + pageSize - 1, false);
      if (!pageRes || pageRes.error || !Array.isArray(pageRes.data)) {
        complete = false;
        break;
      }
      appendRows(pageRes.data);
      if (pageRes.data.length < pageSize) break;
    }
  }

  return { rows: ordered, complete, error: null, succeeded: true };
}

/**
 * Fetches ALL rows from `public.user_profiles` across PostgREST 1,000-row pages
 * so carrier rows never push older staff accounts or duty schedules past the cap.
 */
export async function fetchAllUserProfiles(
  supabase: SupabaseClient,
  options?: { ascending?: boolean; timeoutMs?: number; excludeCarriers?: boolean }
): Promise<{ data: UserProfile[] | null; error: any; complete: boolean }> {
  const asc = options?.ascending ?? false;
  const timeoutMs = options?.timeoutMs ?? 8000;
  const excludeCarriers = options?.excludeCarriers ?? false;

  const res = await fetchAllPages<UserProfile>((from, to, includeExactCount) => {
    let query = (
      includeExactCount
        ? supabase.from('user_profiles').select(USER_PROFILE_COLUMNS, { count: 'exact' })
        : supabase.from('user_profiles').select(USER_PROFILE_COLUMNS)
    );

    if (excludeCarriers) {
      query = query.or(
        'full_name.is.null,and(full_name.not.like.VIOLATION_%,full_name.not.like.CALENDAR_%,full_name.not.like.INSTITUTIONAL_%,full_name.not.like.INST_%,full_name.not.like.SNAKE_%,full_name.not.like.REMOVED_%)'
      );
    }

    return withTimeout(
      query
        .order('created_at', { ascending: asc })
        .order('id', { ascending: asc })
        .range(from, to),
      timeoutMs
    );
  });

  if (!res.succeeded) {
    return { data: null, error: res.error, complete: false };
  }
  return { data: res.rows, error: null, complete: res.complete };
}

/**
 * Fetches ALL pages from `get_login_directory` (bypasses PostgREST's 1,000-row cap
 * so staff accounts and carrier records past row 1,000 are never truncated).
 */
export interface LoginDirectoryQueryOptions {
  /** Comma-separated PostgREST column projection to minimize egress payload. */
  select?: string;
  /** PostgREST `.or(...)` filter evaluated server-side on `get_login_directory`. */
  orFilter?: string;
  /** Single-column `.like(column, pattern)` filter evaluated server-side. */
  like?: { column: string; pattern: string };
  /** Optional `.not(column, 'like', pattern)` exclusion filters evaluated server-side. */
  notLikes?: Array<{ column: string; pattern: string }>;
  /** Reuse an in-flight or recently completed identical query within this TTL (ms). */
  dedupMs?: number;
  /** Bypass cached responses when a fresh read-after-write is required. */
  forceFresh?: boolean;
}

type DirectoryQueryResult = { rows: any[]; complete: boolean; error: any };

const DIRECTORY_CACHE_MAX_ENTRIES = 24;
const inFlightDirectoryQueries = new Map<string, Promise<DirectoryQueryResult>>();
const recentDirectoryCache = new Map<string, { expiresAt: number; result: DirectoryQueryResult }>();
const unavailableNativeEndpoints = new Set<string>();

function buildDirectoryCacheKey(options?: LoginDirectoryQueryOptions): string {
  if (!options) return '__ALL__';
  return JSON.stringify({
    select: options.select || '',
    orFilter: options.orFilter || '',
    like: options.like ? `${options.like.column}:${options.like.pattern}` : '',
    notLikes: (options.notLikes || []).map((n) => `${n.column}:${n.pattern}`),
  });
}

export function invalidateLoginDirectoryCache(keySubstring?: string): void {
  if (!keySubstring) {
    recentDirectoryCache.clear();
    return;
  }
  for (const key of recentDirectoryCache.keys()) {
    if (key.includes(keySubstring)) {
      recentDirectoryCache.delete(key);
    }
  }
}

export function isNativeEndpointError(error: any): boolean {
  if (!error) return false;
  const code = String(error.code ?? '');
  const status = Number(error.status ?? error.statusCode ?? 0);
  const msg = String(error.message ?? error.details ?? '').toLowerCase();
  return (
    code === 'PGRST205' ||
    code === 'PGRST202' ||
    code === '42P01' ||
    code === '42883' ||
    status === 404 ||
    msg.includes('could not find the table') ||
    msg.includes('could not find the function') ||
    (msg.includes('relation') && msg.includes('does not exist'))
  );
}

export function isNativeEndpointUnavailable(endpointKey: string): boolean {
  return unavailableNativeEndpoints.has(endpointKey);
}

export function markNativeEndpointUnavailable(endpointKey: string, error?: any): void {
  if (!error || isNativeEndpointError(error)) {
    unavailableNativeEndpoints.add(endpointKey);
  }
}

export function clearNativeEndpointUnavailable(endpointKey: string): void {
  unavailableNativeEndpoints.delete(endpointKey);
}

export async function fetchAllLoginDirectoryRows(
  supabase: SupabaseClient,
  timeoutMs = 8000,
  options?: LoginDirectoryQueryOptions
): Promise<DirectoryQueryResult> {
  const dedupMs = Math.max(0, Number(options?.dedupMs ?? 0));
  const cacheKey = buildDirectoryCacheKey(options);

  if (dedupMs > 0 && !options?.forceFresh) {
    const cached = recentDirectoryCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.result;
    }
    const pending = inFlightDirectoryQueries.get(cacheKey);
    if (pending) {
      return pending;
    }
  }

  const runPromise = (async (): Promise<DirectoryQueryResult> => {
    const res = await fetchAllPages<any>((from, to, includeExactCount) => {
      let query: any = supabase.rpc(
        'get_login_directory',
        undefined,
        includeExactCount ? { count: 'exact' } : undefined
      );
      if (options?.orFilter) {
        query = query.or(options.orFilter);
      }
      if (options?.like) {
        query = query.like(options.like.column, options.like.pattern);
      }
      if (options?.notLikes && options.notLikes.length > 0) {
        for (const nl of options.notLikes) {
          query = query.not(nl.column, 'like', nl.pattern);
        }
      }
      if (options?.select) {
        query = query.select(options.select);
      }
      return withTimeout(query.range(from, to), timeoutMs);
    });

    const result: DirectoryQueryResult = {
      rows: res.rows,
      complete: res.complete,
      error: res.error,
    };

    if (dedupMs > 0 && !result.error && result.complete) {
      if (recentDirectoryCache.size >= DIRECTORY_CACHE_MAX_ENTRIES) {
        const oldestKey = recentDirectoryCache.keys().next().value;
        if (oldestKey !== undefined) {
          recentDirectoryCache.delete(oldestKey);
        }
      }
      recentDirectoryCache.set(cacheKey, {
        expiresAt: Date.now() + dedupMs,
        result,
      });
    }

    return result;
  })();

  if (dedupMs > 0 && !options?.forceFresh) {
    inFlightDirectoryQueries.set(cacheKey, runPromise);
    try {
      return await runPromise;
    } finally {
      inFlightDirectoryQueries.delete(cacheKey);
    }
  }

  return runPromise;
}

/**
 * Loads all non-carrier user profiles (plus invite carriers) across pages,
 * supplementing from `get_login_directory` if `user_profiles` load failed,
 * was incomplete, or only returned <= 1 non-carrier account (e.g. RLS fallback).
 */
export async function fetchStaffRosterProfiles(
  supabase: SupabaseClient
): Promise<{ data: UserProfile[] | null; error: any; complete: boolean }> {
  const primary = await fetchAllUserProfiles(supabase, {
    ascending: false,
    excludeCarriers: true,
  });
  const profiles = primary.data ? [...primary.data] : [];

  const nonCarrierCount = profiles.filter(
    (u) => u.shift_schedule !== 'REMOVED' && !isCarrierProfile(u)
  ).length;

  if (!primary.data || !primary.complete || nonCarrierCount <= 1) {
    const dir = await fetchAllLoginDirectoryRows(supabase, 8000, {
      notLikes: [
        { column: 'full_name', pattern: 'VIOLATION_%' },
        { column: 'full_name', pattern: 'CALENDAR_%' },
        { column: 'full_name', pattern: 'SNAKE_SCORE::%' },
        { column: 'staff_code', pattern: 'VIOL_%' },
        { column: 'staff_code', pattern: 'CAL_%' },
        { column: 'staff_code', pattern: 'SNAKE_SC::%' },
      ],
      dedupMs: 5000,
    });
    if (dir.rows.length > 0) {
      const existingIds = new Set(profiles.map((p) => p.id));
      const nowIso = new Date().toISOString();
      for (const r of dir.rows) {
        if (!r?.id || existingIds.has(r.id)) continue;
        existingIds.add(r.id);
        profiles.push({
          id: String(r.id),
          username: String(r.username || ''),
          email: String(r.email || ''),
          full_name: String(r.full_name || ''),
          staff_code: String(r.staff_code || ''),
          role: (r.role === 'librarian' ? 'librarian' : 'student_assistant') as StaffRole,
          assigned_area_id: null,
          shift_schedule: String(r.shift_schedule || '8:00 AM - 6:00 PM'),
          is_active: true,
          created_at: nowIso,
          updated_at: nowIso,
        });
      }
      return { data: profiles, error: null, complete: primary.complete || dir.complete };
    }
  }

  return primary;
}
