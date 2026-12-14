import { SupabaseClient } from '@supabase/supabase-js';
import { UserProfile } from '../types/lirc';
import { isCarrierProfile, parseStaffAccount } from './invitationWorkflow';
import {
  fetchAllLoginDirectoryRows,
  invalidateLoginDirectoryCache,
  isNativeEndpointUnavailable,
  markNativeEndpointUnavailable,
} from './supabasePagination';

export const SNAKE_SCORE_CARRIER_PREFIX = 'SNAKE_SCORE::';
export const SNAKE_SCORE_STAFF_PREFIX = 'SNAKE_SC::';
export const SNAKE_LEADERBOARD_STORAGE_KEY = 'lirc_worm_snake_leaderboard_v1';
export const HIGH_SCORE_STORAGE_KEY = 'lirc_worm_snake_high_score';

export interface WormLeaderboardEntry {
  userId: string;
  fullName: string;
  staffCode?: string;
  highestScore: number;
  updatedAt: string;
}

function encodeUnicodeBase64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function decodeUnicodeBase64(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export function getLeaderboardCache(): Record<string, WormLeaderboardEntry> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(SNAKE_LEADERBOARD_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveLeaderboardCache(map: Record<string, WormLeaderboardEntry>) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(SNAKE_LEADERBOARD_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export function getPersonalStoredHighScore(userId?: string): number {
  if (typeof window === 'undefined') return 0;
  try {
    if (userId) {
      const map = getLeaderboardCache();
      const cachedScore = map[userId]?.highestScore;
      if (typeof cachedScore === 'number' && cachedScore > 0) {
        return cachedScore;
      }
      const userRaw = localStorage.getItem(`${HIGH_SCORE_STORAGE_KEY}_${userId}`);
      if (userRaw) {
        const p = parseInt(userRaw, 10);
        if (Number.isFinite(p) && p > 0) return p;
      }
    }
    const raw = localStorage.getItem(HIGH_SCORE_STORAGE_KEY);
    const parsed = raw ? parseInt(raw, 10) : 0;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

export function savePersonalStoredHighScore(score: number, userId?: string) {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(HIGH_SCORE_STORAGE_KEY, String(score));
    if (userId) {
      localStorage.setItem(`${HIGH_SCORE_STORAGE_KEY}_${userId}`, String(score));
    }
  } catch {
    // ignore
  }
}

function parseScoreCarrier(fullName: string): {
  userId: string;
  fullName: string;
  staffCode?: string;
  score: number;
  updatedAt: string;
} | null {
  if (!fullName || !fullName.startsWith(SNAKE_SCORE_CARRIER_PREFIX)) return null;
  try {
    const b64 = fullName.slice(SNAKE_SCORE_CARRIER_PREFIX.length);
    const parsed = JSON.parse(decodeUnicodeBase64(b64));
    if (!parsed || !parsed.userId) return null;
    const score = Number(parsed.score) || 0;
    return {
      userId: String(parsed.userId),
      fullName: String(parsed.fullName || 'Student Assistant'),
      staffCode: parsed.staffCode ? String(parsed.staffCode) : undefined,
      score: Math.max(0, Math.round(score)),
      updatedAt: String(parsed.updatedAt || ''),
    };
  } catch {
    return null;
  }
}

/**
 * Fetch ranked Student Assistants ordered by highest Snake Game score (descending).
 */
export async function fetchWormLeaderboard(
  supabase: SupabaseClient,
  currentProfile?: UserProfile
): Promise<WormLeaderboardEntry[]> {
  const entriesByUser = new Map<string, WormLeaderboardEntry>();

  const mergeEntry = (incoming: WormLeaderboardEntry) => {
    const existing = entriesByUser.get(incoming.userId);
    if (!existing) {
      entriesByUser.set(incoming.userId, incoming);
      return;
    }
    const bestScore = Math.max(existing.highestScore, incoming.highestScore);
    const cleanName =
      incoming.fullName && incoming.fullName !== 'Student Assistant'
        ? incoming.fullName
        : existing.fullName;
    entriesByUser.set(incoming.userId, {
      userId: existing.userId,
      fullName: cleanName,
      staffCode: incoming.staffCode || existing.staffCode,
      highestScore: bestScore,
      updatedAt:
        incoming.highestScore >= existing.highestScore
          ? incoming.updatedAt || existing.updatedAt
          : existing.updatedAt,
    });
  };

  // Seed from local browser cache
  const localCache = getLeaderboardCache();
  Object.values(localCache).forEach(mergeEntry);

  if (currentProfile && currentProfile.role === 'student_assistant') {
    const parsedSelf = parseStaffAccount(currentProfile);
    const localBest = getPersonalStoredHighScore(currentProfile.id);
    mergeEntry({
      userId: currentProfile.id,
      fullName: currentProfile.full_name || 'Student Assistant',
      staffCode: parsedSelf.displayStaffCode || currentProfile.staff_code,
      highestScore: localBest,
      updatedAt: '',
    });
  }

  // 1. Try native worm_snake_scores table if migration is applied (skipped once unavailable)
  if (!isNativeEndpointUnavailable('worm_snake_scores')) try {
    const { data, error } = await supabase
      .from('worm_snake_scores')
      .select('user_id, full_name, staff_code, highest_score, updated_at')
      .order('highest_score', { ascending: false });

    if (error) {
      markNativeEndpointUnavailable('worm_snake_scores', error);
    } else if (Array.isArray(data)) {
      for (const row of data as any[]) {
        if (!row.user_id) continue;
        mergeEntry({
          userId: String(row.user_id),
          fullName: String(row.full_name || 'Student Assistant'),
          staffCode: row.staff_code ? String(row.staff_code) : undefined,
          highestScore: Math.max(0, Math.round(Number(row.highest_score) || 0)),
          updatedAt: String(row.updated_at || ''),
        });
      }
    }
  } catch {
    // Table may not exist yet; fall through to carrier directory
  }

  // 2. Query active Student Assistants and score carriers via get_login_directory
  try {
    const { rows: dirData, error: dirErr } = await fetchAllLoginDirectoryRows(supabase, 8000, {
      select: 'id,full_name,staff_code,role,shift_schedule',
      orFilter:
        'role.eq.student_assistant,full_name.like.SNAKE_SCORE::%,staff_code.like.SNAKE_SC::%',
      notLikes: [
        { column: 'full_name', pattern: 'VIOLATION_%' },
        { column: 'full_name', pattern: 'CALENDAR_%' },
        { column: 'full_name', pattern: 'INVITE_CODE::%' },
      ],
      dedupMs: 5000,
    });
    if (!dirErr && Array.isArray(dirData)) {
      for (const row of dirData as any[]) {
        const fn = String(row.full_name || '');

        // Score carrier row
        if (fn.startsWith(SNAKE_SCORE_CARRIER_PREFIX)) {
          const decoded = parseScoreCarrier(fn);
          if (decoded) {
            mergeEntry({
              userId: decoded.userId,
              fullName: decoded.fullName,
              staffCode: decoded.staffCode,
              highestScore: decoded.score,
              updatedAt: decoded.updatedAt,
            });
          }
          continue;
        }

        // Approved active Student Assistant profile
        if (row.role === 'student_assistant' && !isCarrierProfile(row) && row.shift_schedule !== 'REMOVED') {
          const parsed = parseStaffAccount(row as UserProfile);
          if (parsed.approvalStatus === 'approved') {
            mergeEntry({
              userId: String(row.id),
              fullName: fn || 'Student Assistant',
              staffCode: parsed.displayStaffCode || row.staff_code,
              highestScore: 0,
              updatedAt: '',
            });
          }
        }
      }
    }
  } catch (err) {
    console.warn('[WormLeaderboard] directory query warning:', err);
  }

  // Update local cache
  const nextCache: Record<string, WormLeaderboardEntry> = {};
  entriesByUser.forEach((val, key) => {
    nextCache[key] = val;
  });
  saveLeaderboardCache(nextCache);

  // Rank strictly highest to lowest, tie-break alphabetically by fullName
  return Array.from(entriesByUser.values()).sort((a, b) => {
    if (b.highestScore !== a.highestScore) return b.highestScore - a.highestScore;
    return a.fullName.localeCompare(b.fullName);
  });
}

/**
 * Persist a Student Assistant's new highest Snake Game score to Supabase & local cache.
 */
export async function submitWormHighScore(
  supabase: SupabaseClient,
  profile: UserProfile | undefined,
  newScore: number
): Promise<void> {
  const cleanScore = Math.max(0, Math.round(newScore));
  if (cleanScore <= 0) return;

  savePersonalStoredHighScore(cleanScore, profile?.id);

  if (!profile?.id) return;

  const parsedSelf = parseStaffAccount(profile);
  const nowIso = new Date().toISOString();
  const displayCode = parsedSelf.displayStaffCode || profile.staff_code || '';

  const cache = getLeaderboardCache();
  const prevBest = cache[profile.id]?.highestScore || 0;
  cache[profile.id] = {
    userId: profile.id,
    fullName: profile.full_name || 'Student Assistant',
    staffCode: displayCode,
    highestScore: Math.max(prevBest, cleanScore),
    updatedAt: nowIso,
  };
  saveLeaderboardCache(cache);

  // 1. Try native worm_snake_scores upsert RPC if available (skipped once unavailable)
  let savedToNativeTable = false;
  if (!isNativeEndpointUnavailable('upsert_worm_snake_score')) try {
    const { error } = await supabase.rpc('upsert_worm_snake_score', {
      p_score: cleanScore,
    });
    if (!error) {
      savedToNativeTable = true;
    } else {
      markNativeEndpointUnavailable('upsert_worm_snake_score', error);
    }
  } catch {
    // RPC may not exist yet; use carrier fallback below
  }

  invalidateLoginDirectoryCache('SNAKE_');
  if (savedToNativeTable) return;

  // 2. Fallback: persist score carrier via register_staff_account so all Student Assistants see it
  try {
    const payload = {
      userId: profile.id,
      fullName: profile.full_name || 'Student Assistant',
      staffCode: displayCode,
      score: cleanScore,
      updatedAt: nowIso,
    };
    const b64 = encodeUnicodeBase64(JSON.stringify(payload));
    const shortId = profile.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8);
    const stamp = Date.now().toString(36).slice(-5);

    await supabase.rpc('register_staff_account', {
      p_email: `snake_${shortId}_${stamp}@lirc.internal`,
      p_username: `snake_${shortId}_${stamp}`,
      p_password: 'Password123!',
      p_full_name: `${SNAKE_SCORE_CARRIER_PREFIX}${b64}`,
      p_staff_code: `${SNAKE_SCORE_STAFF_PREFIX}${shortId}`,
      p_role: 'student_assistant',
    });
  } catch (err) {
    console.warn('[WormLeaderboard] score sync warning:', err);
  }
}
