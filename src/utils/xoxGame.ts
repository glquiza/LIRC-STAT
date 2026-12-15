import { SupabaseClient } from '@supabase/supabase-js';
import { UserProfile } from '../types/lirc';
import { getCleanDisplayStaffCode, parseStaffAccount } from './invitationWorkflow';
import {
  clearNativeEndpointUnavailable,
  isNativeEndpointUnavailable,
  markNativeEndpointUnavailable,
} from './supabasePagination';

export type XoxSymbol = 'X' | 'O';
export type XoxCell = XoxSymbol | null;
export type XoxBoard = XoxCell[];
export type XoxMatchResultCode = 'x_win' | 'o_win' | 'draw';

export interface XoxOnlinePlayer {
  userId: string;
  fullName: string;
  staffCode: string;
  status: 'available' | 'in_game';
  sessionId: string | null;
  joinedAt: string;
}

export interface XoxInvitation {
  inviteId: string;
  fromUserId: string;
  fromName: string;
  fromStaffCode: string;
  toUserId: string;
  createdAt: number;
  expiresAt: number;
}

export interface XoxLeaderboardEntry {
  userId: string;
  fullName: string;
  staffCode?: string;
  totalMatches: number;
  wins: number;
  losses: number;
  draws: number;
  updatedAt: string;
}

export const XOX_REALTIME_CHANNEL = 'lirc_xox_arena_v1';
export const XOX_BROADCAST_CHANNEL = 'lirc_xox_arena_bc_v1';
export const XOX_INVITE_TIMEOUT_MS = 30000;

const XOX_STATS_CACHE_KEY = 'lirc_xox_leaderboard_v1';
const XOX_RECORDED_MATCHES_KEY = 'lirc_xox_recorded_matches_v1';
const LEADERBOARD_CACHE_TTL_MS = 3000;

let leaderboardMemo: { expiresAt: number; rows: XoxLeaderboardEntry[] } | null = null;
let inFlightLeaderboardPromise: Promise<{
  rows: XoxLeaderboardEntry[];
  usingDatabase: boolean;
}> | null = null;

export const XOX_WIN_LINES: readonly [number, number, number][] = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

export function createEmptyXoxBoard(): XoxBoard {
  return Array<XoxCell>(9).fill(null);
}

export function evaluateXoxBoard(board: XoxBoard): {
  status: 'playing' | 'win' | 'draw';
  winner: XoxSymbol | null;
  winLine: readonly [number, number, number] | null;
} {
  for (const line of XOX_WIN_LINES) {
    const [a, b, c] = line;
    const cell = board[a];
    if (cell && cell === board[b] && cell === board[c]) {
      return { status: 'win', winner: cell, winLine: line };
    }
  }
  if (board.every((cell) => cell !== null)) {
    return { status: 'draw', winner: null, winLine: null };
  }
  return { status: 'playing', winner: null, winLine: null };
}

export function generateXoxUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const hex = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
  return `${hex()}${hex()}-${hex()}-4${hex().slice(1)}-${((8 + Math.floor(Math.random() * 4)).toString(16))}${hex().slice(1)}-${hex()}${hex()}${hex()}`;
}

export function getPlayerDisplayStaffCode(profile?: UserProfile): string {
  if (!profile) return '';
  return parseStaffAccount(profile).displayStaffCode || profile.staff_code || '';
}

function readLocalStatsMap(): Record<string, XoxLeaderboardEntry> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(XOX_STATS_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeLocalStatsMap(map: Record<string, XoxLeaderboardEntry>): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(XOX_STATS_CACHE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

function hasRecordedMatchLocally(matchId: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = localStorage.getItem(XOX_RECORDED_MATCHES_KEY);
    if (!raw) return false;
    const list = JSON.parse(raw);
    return Array.isArray(list) && list.includes(matchId);
  } catch {
    return false;
  }
}

function markMatchRecordedLocally(matchId: string): void {
  if (typeof window === 'undefined') return;
  try {
    const raw = localStorage.getItem(XOX_RECORDED_MATCHES_KEY);
    const list: string[] = raw && Array.isArray(JSON.parse(raw)) ? JSON.parse(raw) : [];
    if (!list.includes(matchId)) {
      const trimmed = [matchId, ...list].slice(0, 100);
      localStorage.setItem(XOX_RECORDED_MATCHES_KEY, JSON.stringify(trimmed));
    }
  } catch {
    // ignore storage quota errors
  }
}

export function sortXoxLeaderboard(entries: XoxLeaderboardEntry[]): XoxLeaderboardEntry[] {
  return [...entries].sort((a, b) => {
    if (b.wins !== a.wins) return b.wins - a.wins;
    if (a.losses !== b.losses) return a.losses - b.losses;
    if (b.totalMatches !== a.totalMatches) return b.totalMatches - a.totalMatches;
    return a.fullName.localeCompare(b.fullName);
  });
}

function normalizeLeaderboardEntry(entry: XoxLeaderboardEntry): XoxLeaderboardEntry {
  const wins = Math.max(0, Math.floor(Number(entry.wins) || 0));
  const losses = Math.max(0, Math.floor(Number(entry.losses) || 0));
  const draws = Math.max(0, Math.floor(Number(entry.draws) || 0));
  return {
    ...entry,
    wins,
    losses,
    draws,
    totalMatches: wins + losses + draws,
  };
}

export function invalidateXoxLeaderboardCache(): void {
  leaderboardMemo = null;
}

/**
 * Fetch ranked XOX player statistics from `public.xox_player_stats` (single indexed query).
 * Falls back cleanly to cached local stats if the table has not been deployed yet.
 */
export async function fetchXoxLeaderboard(
  supabase: SupabaseClient,
  currentProfile?: UserProfile,
  options?: { forceFresh?: boolean }
): Promise<{ rows: XoxLeaderboardEntry[]; usingDatabase: boolean }> {
  if (
    !options?.forceFresh &&
    leaderboardMemo &&
    leaderboardMemo.expiresAt > Date.now()
  ) {
    return {
      rows: leaderboardMemo.rows,
      usingDatabase: !isNativeEndpointUnavailable('xox_player_stats'),
    };
  }

  if (!options?.forceFresh && inFlightLeaderboardPromise) {
    return inFlightLeaderboardPromise;
  }

  const run = (async (): Promise<{ rows: XoxLeaderboardEntry[]; usingDatabase: boolean }> => {
    const entriesByUser = new Map<string, XoxLeaderboardEntry>();
    let usingDatabase = false;

    if (options?.forceFresh) {
      clearNativeEndpointUnavailable('xox_player_stats');
      clearNativeEndpointUnavailable('record_xox_match_result');
    }

    if (!isNativeEndpointUnavailable('xox_player_stats')) {
      try {
        const { data, error } = await supabase
          .from('xox_player_stats')
          .select('user_id, full_name, staff_code, total_matches, wins, losses, draws, updated_at')
          .order('wins', { ascending: false })
          .order('losses', { ascending: true })
          .order('total_matches', { ascending: false })
          .order('full_name', { ascending: true })
          .limit(50);

        if (error) {
          markNativeEndpointUnavailable('xox_player_stats', error);
        } else if (Array.isArray(data)) {
          usingDatabase = true;
          const nextLocalMap: Record<string, XoxLeaderboardEntry> = {};
          for (const row of data as any[]) {
            if (!row?.user_id) continue;
            const cleanCode = getCleanDisplayStaffCode(row.staff_code);
            const entry = normalizeLeaderboardEntry({
              userId: String(row.user_id),
              fullName: String(row.full_name || 'Student Assistant'),
              staffCode: cleanCode || undefined,
              totalMatches: Number(row.total_matches) || 0,
              wins: Number(row.wins) || 0,
              losses: Number(row.losses) || 0,
              draws: Number(row.draws) || 0,
              updatedAt: String(row.updated_at || ''),
            });
            entriesByUser.set(entry.userId, entry);
            nextLocalMap[entry.userId] = entry;
          }
          writeLocalStatsMap(nextLocalMap);
        }
      } catch {
        // Offline or unreachable -> local fallback below
      }
    }

    if (!usingDatabase) {
      const localMap = readLocalStatsMap();
      Object.values(localMap).forEach((e) => {
        if (e?.userId) entriesByUser.set(e.userId, normalizeLeaderboardEntry(e));
      });
    }

    if (currentProfile?.id && !entriesByUser.has(currentProfile.id)) {
      entriesByUser.set(currentProfile.id, {
        userId: currentProfile.id,
        fullName: currentProfile.full_name || 'Student Assistant',
        staffCode: getPlayerDisplayStaffCode(currentProfile),
        totalMatches: 0,
        wins: 0,
        losses: 0,
        draws: 0,
        updatedAt: '',
      });
    }

    const sorted = sortXoxLeaderboard(Array.from(entriesByUser.values()));
    leaderboardMemo = {
      expiresAt: Date.now() + LEADERBOARD_CACHE_TTL_MS,
      rows: sorted,
    };
    return { rows: sorted, usingDatabase };
  })();

  inFlightLeaderboardPromise = run;
  try {
    return await run;
  } finally {
    inFlightLeaderboardPromise = null;
  }
}

export function applyXoxMatchToLocalFallback(params: {
  matchId: string;
  playerX: { userId: string; fullName: string; staffCode?: string };
  playerO: { userId: string; fullName: string; staffCode?: string };
  result: XoxMatchResultCode;
}): boolean {
  const { matchId, playerX, playerO, result } = params;
  if (!matchId || !playerX.userId || !playerO.userId || playerX.userId === playerO.userId) {
    return false;
  }
  if (hasRecordedMatchLocally(matchId)) {
    return false;
  }

  markMatchRecordedLocally(matchId);

  const nowIso = new Date().toISOString();
  const map = readLocalStatsMap();
  const ensure = (p: { userId: string; fullName: string; staffCode?: string }): XoxLeaderboardEntry =>
    map[p.userId] || {
      userId: p.userId,
      fullName: p.fullName || 'Student Assistant',
      staffCode: p.staffCode || '',
      totalMatches: 0,
      wins: 0,
      losses: 0,
      draws: 0,
      updatedAt: nowIso,
    };

  const sx = normalizeLeaderboardEntry(ensure(playerX));
  const so = normalizeLeaderboardEntry(ensure(playerO));
  if (playerX.fullName) sx.fullName = playerX.fullName;
  if (playerO.fullName) so.fullName = playerO.fullName;
  if (playerX.staffCode) sx.staffCode = playerX.staffCode;
  if (playerO.staffCode) so.staffCode = playerO.staffCode;
  sx.updatedAt = nowIso;
  so.updatedAt = nowIso;
  if (result === 'x_win') {
    sx.wins += 1;
    so.losses += 1;
  } else if (result === 'o_win') {
    so.wins += 1;
    sx.losses += 1;
  } else {
    sx.draws += 1;
    so.draws += 1;
  }
  sx.totalMatches = sx.wins + sx.losses + sx.draws;
  so.totalMatches = so.wins + so.losses + so.draws;
  map[playerX.userId] = sx;
  map[playerO.userId] = so;
  writeLocalStatsMap(map);
  invalidateXoxLeaderboardCache();
  return true;
}

/**
 * Atomically record a completed XOX match outcome once across both participants.
 * Uses `record_xox_match_result` RPC (with `xox_completed_matches` primary-key deduplication).
 */
export async function recordXoxMatchResult(
  supabase: SupabaseClient,
  params: {
    matchId: string;
    playerX: { userId: string; fullName: string; staffCode?: string };
    playerO: { userId: string; fullName: string; staffCode?: string };
    result: XoxMatchResultCode;
  }
): Promise<boolean> {
  const { matchId, playerX, playerO, result } = params;
  if (!matchId || !playerX.userId || !playerO.userId || playerX.userId === playerO.userId) {
    return false;
  }

  applyXoxMatchToLocalFallback(params);
  invalidateXoxLeaderboardCache();

  if (isNativeEndpointUnavailable('record_xox_match_result')) {
    return false;
  }

  try {
    const { data, error } = await supabase.rpc('record_xox_match_result', {
      p_match_id: matchId,
      p_player_x_id: playerX.userId,
      p_player_o_id: playerO.userId,
      p_result: result,
      p_player_x_name: playerX.fullName,
      p_player_x_code: playerX.staffCode || '',
      p_player_o_name: playerO.fullName,
      p_player_o_code: playerO.staffCode || '',
    });

    if (error) {
      markNativeEndpointUnavailable('record_xox_match_result', error);
      return false;
    }

    invalidateXoxLeaderboardCache();
    return Boolean(data);
  } catch {
    return false;
  }
}
