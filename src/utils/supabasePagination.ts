import { SupabaseClient } from '@supabase/supabase-js';
import { StaffRole, UserProfile } from '../types/lirc';
import { isCarrierProfile } from './invitationWorkflow';

const DEFAULT_PAGE_SIZE = 1000;
const MAX_FALLBACK_PAGES = 50;

function withTimeout<T>(promise: PromiseLike<T>, ms?: number): Promise<T | null> {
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

async function fetchAllPages<T extends { id?: string }>(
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
        ? supabase.from('user_profiles').select('*', { count: 'exact' })
        : supabase.from('user_profiles').select('*')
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
export async function fetchAllLoginDirectoryRows(
  supabase: SupabaseClient,
  timeoutMs = 8000
): Promise<{ rows: any[]; complete: boolean; error: any }> {
  const res = await fetchAllPages<any>((from, to, includeExactCount) =>
    withTimeout(
      supabase
        .rpc(
          'get_login_directory',
          undefined,
          includeExactCount ? { count: 'exact' } : undefined
        )
        .range(from, to),
      timeoutMs
    )
  );

  return { rows: res.rows, complete: res.complete, error: res.error };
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
    const dir = await fetchAllLoginDirectoryRows(supabase, 8000);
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
