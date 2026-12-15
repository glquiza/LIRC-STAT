import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  Check,
  Clock,
  Crown,
  Gamepad2,
  LogOut,
  Medal,
  RefreshCw,
  RotateCcw,
  Swords,
  Trophy,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { UserProfile } from '../types/lirc';
import {
  applyXoxMatchToLocalFallback,
  createEmptyXoxBoard,
  evaluateXoxBoard,
  fetchXoxLeaderboard,
  generateXoxUuid,
  getPlayerDisplayStaffCode,
  invalidateXoxLeaderboardCache,
  recordXoxMatchResult,
  XoxBoard,
  XoxInvitation,
  XoxLeaderboardEntry,
  XoxMatchResultCode,
  XoxOnlinePlayer,
  XoxSymbol,
  XOX_BROADCAST_CHANNEL,
  XOX_INVITE_TIMEOUT_MS,
  XOX_REALTIME_CHANNEL,
} from '../utils/xoxGame';

interface XoxGameModalProps {
  isOpen: boolean;
  onClose: () => void;
  onBack?: () => void;
  profile: UserProfile;
}

interface XoxPlayerInfo {
  userId: string;
  fullName: string;
  staffCode: string;
}

interface XoxActiveMatch {
  matchId: string;
  roundNumber: number;
  playerX: XoxPlayerInfo;
  playerO: XoxPlayerInfo;
  board: XoxBoard;
  turn: XoxSymbol;
  status: 'playing' | 'finished';
  winner: XoxSymbol | null;
  winLine: readonly [number, number, number] | null;
  result: XoxMatchResultCode | null;
}

type RematchState = 'idle' | 'requested_by_me' | 'requested_by_opponent' | 'declined';

interface XoxNotice {
  id: number;
  tone: 'info' | 'success' | 'warn';
  text: string;
}

function getInitials(name: string): string {
  const parts = (name || 'SA').trim().split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0][0] || ''}${parts[parts.length - 1][0] || ''}`.toUpperCase();
  }
  return (name || 'SA').slice(0, 2).toUpperCase();
}

const SymbolMark: React.FC<{ symbol: XoxSymbol; size?: 'sm' | 'lg' }> = ({
  symbol,
  size = 'lg',
}) => {
  const dim = size === 'sm' ? 'w-3.5 h-3.5' : 'w-9 h-9 sm:w-10 sm:h-10';
  if (symbol === 'X') {
    return (
      <svg viewBox="0 0 36 36" fill="none" className={dim} aria-hidden="true">
        <path
          d="M8 8L28 28M28 8L8 28"
          stroke="#A83232"
          strokeWidth={size === 'sm' ? '4.5' : '4.2'}
          strokeLinecap="round"
        />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 36 36" fill="none" className={dim} aria-hidden="true">
      <circle
        cx="18"
        cy="18"
        r="10.5"
        stroke="#5B940D"
        strokeWidth={size === 'sm' ? '4.5' : '4.2'}
      />
    </svg>
  );
};

export const XoxGameModal: React.FC<XoxGameModalProps> = ({
  isOpen,
  onClose,
  onBack,
  profile,
}) => {
  const [activeTab, setActiveTab] = useState<'play' | 'leaderboard'>('play');
  const [onlinePlayers, setOnlinePlayers] = useState<XoxOnlinePlayer[]>([]);
  const [incomingInvites, setIncomingInvites] = useState<XoxInvitation[]>([]);
  const [outgoingInvites, setOutgoingInvites] = useState<Record<string, XoxInvitation>>({});
  const [activeMatch, setActiveMatch] = useState<XoxActiveMatch | null>(null);
  const [rematchState, setRematchState] = useState<RematchState>('idle');
  const [notice, setNotice] = useState<XoxNotice | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Leaderboard state
  const [leaderboard, setLeaderboard] = useState<XoxLeaderboardEntry[]>([]);
  const [loadingLeaderboard, setLoadingLeaderboard] = useState<boolean>(false);

  const channelRef = useRef<RealtimeChannel | null>(null);
  const bcRef = useRef<BroadcastChannel | null>(null);
  const activeMatchRef = useRef<XoxActiveMatch | null>(null);
  const activeTabRef = useRef<'play' | 'leaderboard'>('play');
  const outgoingInvitesRef = useRef<Record<string, XoxInvitation>>({});
  const recordedMatchIdsRef = useRef<Set<string>>(new Set());
  const pendingStatsWriteRef = useRef<Promise<any> | null>(null);
  const presencePlayersRef = useRef<Map<string, XoxOnlinePlayer>>(new Map());
  const broadcastPlayersRef = useRef<Map<string, XoxOnlinePlayer & { lastSeenMs: number }>>(new Map());
  const myProfileRef = useRef<{ id: string; fullName: string; staffCode: string }>({
    id: profile.id,
    fullName: profile.full_name || 'Student Assistant',
    staffCode: getPlayerDisplayStaffCode(profile),
  });
  const myStaffCode = useMemo(() => getPlayerDisplayStaffCode(profile), [profile]);

  myProfileRef.current = {
    id: profile.id,
    fullName: profile.full_name || 'Student Assistant',
    staffCode: myStaffCode,
  };
  activeMatchRef.current = activeMatch;
  activeTabRef.current = activeTab;
  outgoingInvitesRef.current = outgoingInvites;

  const pushNotice = useCallback((tone: XoxNotice['tone'], text: string) => {
    const id = Date.now();
    setNotice({ id, tone, text });
  }, []);

  // Auto-dismiss transient inline notice after 4.5s
  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => {
      setNotice((prev) => (prev?.id === notice.id ? null : prev));
    }, 4500);
    return () => window.clearTimeout(t);
  }, [notice]);

  const loadLeaderboard = useCallback(
    async (forceFresh = false) => {
      setLoadingLeaderboard(true);
      try {
        if (pendingStatsWriteRef.current) {
          await pendingStatsWriteRef.current.catch(() => null);
        }
        const res = await fetchXoxLeaderboard(supabase, profile, { forceFresh });
        setLeaderboard(res.rows);
      } finally {
        setLoadingLeaderboard(false);
      }
    },
    [profile]
  );

  // Send an event to both Supabase Realtime Broadcast & same-browser BroadcastChannel
  const sendSignal = useCallback(
    (event: string, payload: Record<string, any>) => {
      const ch = channelRef.current;
      if (ch && ch.state === 'joined') {
        void ch.send({
          type: 'broadcast',
          event,
          payload,
        });
      }
      try {
        bcRef.current?.postMessage({ event, payload });
      } catch {
        // ignore closed channel
      }
    },
    []
  );

  const rebuildOnlinePlayers = useCallback(() => {
    const now = Date.now();
    const merged = new Map<string, XoxOnlinePlayer>();

    for (const [uid, p] of presencePlayersRef.current.entries()) {
      if (uid !== profile.id) merged.set(uid, p);
    }

    for (const [uid, bp] of broadcastPlayersRef.current.entries()) {
      if (uid === profile.id) continue;
      if (now - bp.lastSeenMs > 180000 && !presencePlayersRef.current.has(uid)) {
        broadcastPlayersRef.current.delete(uid);
        continue;
      }
      const existing = merged.get(uid);
      if (!existing) {
        merged.set(uid, {
          userId: bp.userId,
          fullName: bp.fullName,
          staffCode: bp.staffCode,
          status: bp.status,
          sessionId: bp.sessionId,
          joinedAt: bp.joinedAt,
        });
      } else {
        // Prefer whichever status reflects active match/most recent broadcast state
        merged.set(uid, {
          ...existing,
          fullName: bp.fullName || existing.fullName,
          staffCode: bp.staffCode || existing.staffCode,
          status: bp.status,
          sessionId: bp.sessionId,
        });
      }
    }

    const others = Array.from(merged.values()).sort((a, b) => {
      if (a.status !== b.status) return a.status === 'available' ? -1 : 1;
      return a.fullName.localeCompare(b.fullName);
    });

    const onlineIds = new Set(others.map((o) => o.userId));
    setOnlinePlayers(others);

    setIncomingInvites((prev) => prev.filter((i) => onlineIds.has(i.fromUserId)));
    setOutgoingInvites((prev) => {
      let changed = false;
      const next: Record<string, XoxInvitation> = {};
      for (const [k, inv] of Object.entries(prev)) {
        if (onlineIds.has(k)) {
          next[k] = inv;
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });

    const current = activeMatchRef.current;
    if (current) {
      const opp =
        current.playerX.userId === profile.id ? current.playerO : current.playerX;
      if (!onlineIds.has(opp.userId)) {
        setActiveMatch(null);
        setRematchState('idle');
        const me = myProfileRef.current;
        const ch = channelRef.current;
        if (ch && ch.state === 'joined') {
          void ch.track({
            userId: me.id,
            fullName: me.fullName,
            staffCode: me.staffCode,
            status: 'available',
            sessionId: null,
            joinedAt: new Date().toISOString(),
          });
        }
        sendSignal('xox_presence_announce', {
          fromUserId: me.id,
          userId: me.id,
          fullName: me.fullName,
          staffCode: me.staffCode,
          status: 'available',
          sessionId: null,
          joinedAt: new Date().toISOString(),
        });
        pushNotice('warn', `${opp.fullName} disconnected`);
      }
    }
  }, [profile.id, pushNotice, sendSignal]);

  const trackMyPresence = useCallback(
    async (status: 'available' | 'in_game', sessionId: string | null) => {
      const me = myProfileRef.current;
      const payload = {
        userId: me.id,
        fullName: me.fullName,
        staffCode: me.staffCode,
        status,
        sessionId,
        joinedAt: new Date().toISOString(),
      };
      sendSignal('xox_presence_announce', { ...payload, fromUserId: me.id });
      const ch = channelRef.current;
      if (!ch || ch.state !== 'joined') return;
      try {
        await ch.track(payload);
      } catch {
        // non-fatal
      }
    },
    [sendSignal]
  );

  const finalizeMatchOutcome = useCallback(
    async (finishedMatch: XoxActiveMatch) => {
      if (!finishedMatch.result) return;
      if (recordedMatchIdsRef.current.has(finishedMatch.matchId)) return;
      recordedMatchIdsRef.current.add(finishedMatch.matchId);

      const writePromise = recordXoxMatchResult(supabase, {
        matchId: finishedMatch.matchId,
        playerX: finishedMatch.playerX,
        playerO: finishedMatch.playerO,
        result: finishedMatch.result,
      });
      pendingStatsWriteRef.current = writePromise;
      try {
        await writePromise;
      } finally {
        if (pendingStatsWriteRef.current === writePromise) {
          pendingStatsWriteRef.current = null;
        }
      }

      sendSignal('xox_stats_sync', {
        matchId: finishedMatch.matchId,
        playerX: finishedMatch.playerX,
        playerO: finishedMatch.playerO,
        result: finishedMatch.result,
        fromUserId: profile.id,
      });

      invalidateXoxLeaderboardCache();
      if (activeTabRef.current === 'leaderboard') {
        void loadLeaderboard(true);
      }
    },
    [loadLeaderboard, profile.id, sendSignal]
  );

  const handleIncomingSignal = useCallback(
    (event: string, payload: any) => {
      if (!payload || payload.fromUserId === profile.id) return;

      if (event === 'xox_who_is_online') {
        const senderId = String(payload.userId || payload.fromUserId || '');
        if (senderId && senderId !== profile.id) {
          broadcastPlayersRef.current.set(senderId, {
            userId: senderId,
            fullName: String(payload.fullName || 'Student Assistant'),
            staffCode: String(payload.staffCode || ''),
            status: payload.status === 'in_game' ? 'in_game' : 'available',
            sessionId: (payload.sessionId as string | null) ?? null,
            joinedAt: String(payload.joinedAt || new Date().toISOString()),
            lastSeenMs: Date.now(),
          });
          rebuildOnlinePlayers();
        }
        const me = myProfileRef.current;
        const curr = activeMatchRef.current;
        sendSignal('xox_presence_announce', {
          fromUserId: me.id,
          userId: me.id,
          fullName: me.fullName,
          staffCode: me.staffCode,
          status: curr ? 'in_game' : 'available',
          sessionId: curr?.matchId || null,
          joinedAt: new Date().toISOString(),
        });
        return;
      }

      if (event === 'xox_presence_announce') {
        const uid = String(payload.userId || payload.fromUserId || '');
        if (!uid || uid === profile.id) return;
        broadcastPlayersRef.current.set(uid, {
          userId: uid,
          fullName: String(payload.fullName || 'Student Assistant'),
          staffCode: String(payload.staffCode || ''),
          status: payload.status === 'in_game' ? 'in_game' : 'available',
          sessionId: (payload.sessionId as string | null) ?? null,
          joinedAt: String(payload.joinedAt || new Date().toISOString()),
          lastSeenMs: Date.now(),
        });
        rebuildOnlinePlayers();
        return;
      }

      if (event === 'xox_presence_leave') {
        const uid = String(payload.userId || payload.fromUserId || '');
        if (!uid || uid === profile.id) return;
        broadcastPlayersRef.current.delete(uid);
        presencePlayersRef.current.delete(uid);
        rebuildOnlinePlayers();
        return;
      }

      if (event === 'xox_invite') {
        if (payload.toUserId !== profile.id) return;
        // Ignore if already in an active match
        if (activeMatchRef.current) {
          sendSignal('xox_invite_decline', {
            inviteId: payload.inviteId,
            fromUserId: profile.id,
            fromName: profile.full_name || 'Student Assistant',
            toUserId: payload.fromUserId,
            reason: 'busy',
          });
          return;
        }
        const inv: XoxInvitation = {
          inviteId: String(payload.inviteId),
          fromUserId: String(payload.fromUserId),
          fromName: String(payload.fromName || 'Student Assistant'),
          fromStaffCode: String(payload.fromStaffCode || ''),
          toUserId: profile.id,
          createdAt: Number(payload.createdAt) || Date.now(),
          expiresAt: Number(payload.expiresAt) || Date.now() + XOX_INVITE_TIMEOUT_MS,
        };
        setIncomingInvites((prev) => {
          const filtered = prev.filter(
            (i) => i.inviteId !== inv.inviteId && i.fromUserId !== inv.fromUserId
          );
          return [inv, ...filtered];
        });
        return;
      }

      if (event === 'xox_invite_cancel') {
        if (payload.toUserId !== profile.id) return;
        setIncomingInvites((prev) => prev.filter((i) => i.inviteId !== payload.inviteId));
        return;
      }

      if (event === 'xox_invite_decline') {
        if (payload.toUserId !== profile.id) return;
        setOutgoingInvites((prev) => {
          const next = { ...prev };
          delete next[payload.fromUserId];
          return next;
        });
        pushNotice(
          'warn',
          payload.reason === 'busy'
            ? `${payload.fromName || 'Player'} is already in a game`
            : `${payload.fromName || 'Player'} declined`
        );
        return;
      }

      if (event === 'xox_invite_accept') {
        if (payload.inviterId !== profile.id) return;
        const nextMatch: XoxActiveMatch = {
          matchId: String(payload.matchId),
          roundNumber: 1,
          playerX: payload.playerX,
          playerO: payload.playerO,
          board: createEmptyXoxBoard(),
          turn: 'X',
          status: 'playing',
          winner: null,
          winLine: null,
          result: null,
        };
        setOutgoingInvites({});
        setIncomingInvites([]);
        setRematchState('idle');
        setActiveMatch(nextMatch);
        setActiveTab('play');
        void trackMyPresence('in_game', nextMatch.matchId);
        return;
      }

      if (event === 'xox_move') {
        const current = activeMatchRef.current;
        if (!current) return;
        if (payload.matchId !== current.matchId || payload.roundNumber !== current.roundNumber) return;
        if (current.status !== 'playing') return;

        const expectedUid =
          current.turn === 'X' ? current.playerX.userId : current.playerO.userId;
        if (payload.byUserId !== expectedUid || payload.symbol !== current.turn) return;

        const idx = Number(payload.index);
        if (!Number.isInteger(idx) || idx < 0 || idx > 8 || current.board[idx] !== null) return;

        const nextBoard = [...current.board];
        nextBoard[idx] = current.turn;
        const evalRes = evaluateXoxBoard(nextBoard);
        const resultCode: XoxMatchResultCode | null =
          evalRes.status === 'win'
            ? evalRes.winner === 'X'
              ? 'x_win'
              : 'o_win'
            : evalRes.status === 'draw'
            ? 'draw'
            : null;

        const updatedMatch: XoxActiveMatch = {
          ...current,
          board: nextBoard,
          turn: current.turn === 'X' ? 'O' : 'X',
          status: evalRes.status === 'playing' ? 'playing' : 'finished',
          winner: evalRes.winner,
          winLine: evalRes.winLine,
          result: resultCode,
        };
        setActiveMatch(updatedMatch);
        if (updatedMatch.status === 'finished') {
          void finalizeMatchOutcome(updatedMatch);
        }
        return;
      }

      if (event === 'xox_rematch_request') {
        const current = activeMatchRef.current;
        if (!current || payload.matchId !== current.matchId) return;
        setRematchState('requested_by_opponent');
        return;
      }

      if (event === 'xox_rematch_accept') {
        const current = activeMatchRef.current;
        if (!current || payload.oldMatchId !== current.matchId) return;
        const nextMatch: XoxActiveMatch = {
          matchId: String(payload.newMatchId),
          roundNumber: Number(payload.newRoundNumber) || current.roundNumber + 1,
          playerX: payload.playerX,
          playerO: payload.playerO,
          board: createEmptyXoxBoard(),
          turn: 'X',
          status: 'playing',
          winner: null,
          winLine: null,
          result: null,
        };
        setRematchState('idle');
        setActiveMatch(nextMatch);
        void trackMyPresence('in_game', nextMatch.matchId);
        return;
      }

      if (event === 'xox_rematch_decline') {
        const current = activeMatchRef.current;
        if (!current || payload.matchId !== current.matchId) return;
        setRematchState('declined');
        pushNotice('warn', `${payload.fromName || 'Opponent'} declined rematch`);
        return;
      }

      if (event === 'xox_match_leave') {
        const current = activeMatchRef.current;
        if (!current || payload.matchId !== current.matchId) return;
        setActiveMatch(null);
        setRematchState('idle');
        void trackMyPresence('available', null);
        pushNotice('warn', `${payload.fromName || 'Opponent'} left the game`);
        return;
      }

      if (event === 'xox_stats_sync') {
        if (payload?.matchId && payload?.playerX && payload?.playerO && payload?.result) {
          applyXoxMatchToLocalFallback({
            matchId: String(payload.matchId),
            playerX: payload.playerX,
            playerO: payload.playerO,
            result: payload.result,
          });
        }
        invalidateXoxLeaderboardCache();
        if (activeTabRef.current === 'leaderboard') {
          void loadLeaderboard(true);
        }
      }
    },
    [
      finalizeMatchOutcome,
      loadLeaderboard,
      profile.full_name,
      profile.id,
      pushNotice,
      rebuildOnlinePlayers,
      sendSignal,
      trackMyPresence,
    ]
  );

  const handleIncomingSignalRef = useRef(handleIncomingSignal);
  handleIncomingSignalRef.current = handleIncomingSignal;
  const rebuildOnlinePlayersRef = useRef(rebuildOnlinePlayers);
  rebuildOnlinePlayersRef.current = rebuildOnlinePlayers;
  const sendSignalRef = useRef(sendSignal);
  sendSignalRef.current = sendSignal;

  // Presence + Broadcast lifecycle: ONLY connected while inside XOX Game modal
  useEffect(() => {
    if (!isOpen || !profile?.id) return;

    setActiveTab('play');
    setActiveMatch(null);
    setIncomingInvites([]);
    setOutgoingInvites({});
    setRematchState('idle');
    setNotice(null);
    presencePlayersRef.current.clear();
    broadcastPlayersRef.current.clear();

    let isEffectActive = true;

    let bc: BroadcastChannel | null = null;
    try {
      bc = new BroadcastChannel(XOX_BROADCAST_CHANNEL);
      bc.onmessage = (evt) => {
        if (!isEffectActive) return;
        if (evt.data?.event) {
          handleIncomingSignalRef.current(evt.data.event, evt.data.payload);
        }
      };
      bcRef.current = bc;
    } catch {
      bcRef.current = null;
    }

    const ch = supabase.channel(XOX_REALTIME_CHANNEL, {
      config: {
        presence: { key: profile.id },
        broadcast: { self: false },
      },
    });
    channelRef.current = ch;

    const syncOnlineList = () => {
      if (!isEffectActive) return;
      const state = ch.presenceState() as Record<string, any[]>;
      const playersMap = new Map<string, XoxOnlinePlayer>();

      Object.values(state).forEach((presences) => {
        if (!Array.isArray(presences)) return;
        for (const p of presences) {
          if (!p?.userId) continue;
          const uid = String(p.userId);
          const existing = playersMap.get(uid);
          const isInGame = p.status === 'in_game' || existing?.status === 'in_game';
          playersMap.set(uid, {
            userId: uid,
            fullName: String(p.fullName || existing?.fullName || 'Student Assistant'),
            staffCode: String(p.staffCode || existing?.staffCode || ''),
            status: isInGame ? 'in_game' : 'available',
            sessionId: (p.sessionId as string | null) ?? existing?.sessionId ?? null,
            joinedAt: String(p.joinedAt || existing?.joinedAt || ''),
          });
        }
      });

      presencePlayersRef.current = playersMap;
      rebuildOnlinePlayersRef.current();
    };

    const announceOnlineNow = () => {
      if (!isEffectActive) return;
      const me = myProfileRef.current;
      const curr = activeMatchRef.current;
      const payload = {
        fromUserId: me.id,
        userId: me.id,
        fullName: me.fullName,
        staffCode: me.staffCode,
        status: curr ? ('in_game' as const) : ('available' as const),
        sessionId: curr?.matchId || null,
        joinedAt: new Date().toISOString(),
      };
      sendSignalRef.current('xox_who_is_online', payload);
      sendSignalRef.current('xox_presence_announce', payload);
    };

    ch.on('presence', { event: 'sync' }, syncOnlineList)
      .on('presence', { event: 'join' }, ({ newPresences }) => {
        if (!isEffectActive) return;
        if (Array.isArray(newPresences)) {
          for (const p of newPresences as any[]) {
            if (!p?.userId || p.userId === profile.id) continue;
            broadcastPlayersRef.current.set(String(p.userId), {
              userId: String(p.userId),
              fullName: String(p.fullName || 'Student Assistant'),
              staffCode: String(p.staffCode || ''),
              status: p.status === 'in_game' ? 'in_game' : 'available',
              sessionId: (p.sessionId as string | null) ?? null,
              joinedAt: String(p.joinedAt || new Date().toISOString()),
              lastSeenMs: Date.now(),
            });
          }
        }
        syncOnlineList();
      })
      .on('presence', { event: 'leave' }, ({ leftPresences }) => {
        if (!isEffectActive) return;
        if (Array.isArray(leftPresences)) {
          for (const p of leftPresences as any[]) {
            if (p?.userId) {
              broadcastPlayersRef.current.delete(String(p.userId));
            }
          }
        }
        syncOnlineList();
      })
      .on('broadcast', { event: 'xox_who_is_online' }, ({ payload }) =>
        handleIncomingSignalRef.current('xox_who_is_online', payload)
      )
      .on('broadcast', { event: 'xox_presence_announce' }, ({ payload }) =>
        handleIncomingSignalRef.current('xox_presence_announce', payload)
      )
      .on('broadcast', { event: 'xox_presence_leave' }, ({ payload }) =>
        handleIncomingSignalRef.current('xox_presence_leave', payload)
      )
      .on('broadcast', { event: 'xox_invite' }, ({ payload }) =>
        handleIncomingSignalRef.current('xox_invite', payload)
      )
      .on('broadcast', { event: 'xox_invite_cancel' }, ({ payload }) =>
        handleIncomingSignalRef.current('xox_invite_cancel', payload)
      )
      .on('broadcast', { event: 'xox_invite_decline' }, ({ payload }) =>
        handleIncomingSignalRef.current('xox_invite_decline', payload)
      )
      .on('broadcast', { event: 'xox_invite_accept' }, ({ payload }) =>
        handleIncomingSignalRef.current('xox_invite_accept', payload)
      )
      .on('broadcast', { event: 'xox_move' }, ({ payload }) =>
        handleIncomingSignalRef.current('xox_move', payload)
      )
      .on('broadcast', { event: 'xox_rematch_request' }, ({ payload }) =>
        handleIncomingSignalRef.current('xox_rematch_request', payload)
      )
      .on('broadcast', { event: 'xox_rematch_accept' }, ({ payload }) =>
        handleIncomingSignalRef.current('xox_rematch_accept', payload)
      )
      .on('broadcast', { event: 'xox_rematch_decline' }, ({ payload }) =>
        handleIncomingSignalRef.current('xox_rematch_decline', payload)
      )
      .on('broadcast', { event: 'xox_match_leave' }, ({ payload }) =>
        handleIncomingSignalRef.current('xox_match_leave', payload)
      )
      .on('broadcast', { event: 'xox_stats_sync' }, ({ payload }) =>
        handleIncomingSignalRef.current('xox_stats_sync', payload)
      )
      .subscribe(async (status) => {
        if (!isEffectActive) return;
        if (status === 'SUBSCRIBED') {
          const me = myProfileRef.current;
          const curr = activeMatchRef.current;
          await ch.track({
            userId: me.id,
            fullName: me.fullName,
            staffCode: me.staffCode,
            status: curr ? 'in_game' : 'available',
            sessionId: curr?.matchId || null,
            joinedAt: new Date().toISOString(),
          });
          syncOnlineList();
          announceOnlineNow();
        }
      });

    // Lightweight 35s presence heartbeat while XOX is visible (zero DB calls)
    const heartbeatTimer = window.setInterval(() => {
      if (!isEffectActive) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      announceOnlineNow();
    }, 35000);

    const handleBeforeUnload = () => {
      const me = myProfileRef.current;
      sendSignalRef.current('xox_presence_leave', { fromUserId: me.id, userId: me.id });
    };
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      isEffectActive = false;
      window.clearInterval(heartbeatTimer);
      window.removeEventListener('beforeunload', handleBeforeUnload);

      const me = myProfileRef.current;
      const current = activeMatchRef.current;
      if (current) {
        sendSignalRef.current('xox_match_leave', {
          matchId: current.matchId,
          fromUserId: me.id,
          fromName: me.fullName,
        });
      }
      Object.values(outgoingInvitesRef.current).forEach((inv) => {
        sendSignalRef.current('xox_invite_cancel', {
          inviteId: inv.inviteId,
          fromUserId: me.id,
          toUserId: inv.toUserId,
          reason: 'cancelled',
        });
      });
      sendSignalRef.current('xox_presence_leave', { fromUserId: me.id, userId: me.id });

      channelRef.current = null;
      void ch.untrack();
      void supabase.removeChannel(ch);

      if (bc) {
        try {
          bc.close();
        } catch {
          // ignore
        }
        bcRef.current = null;
      }
    };
  }, [isOpen, profile?.id]);

  // 1-second local countdown ticker ONLY when invitations are pending (zero network calls)
  const hasPendingInvites =
    incomingInvites.length > 0 || Object.keys(outgoingInvites).length > 0;

  useEffect(() => {
    if (!isOpen || !hasPendingInvites) return;
    setNowMs(Date.now());

    const timer = window.setInterval(() => {
      const now = Date.now();
      setNowMs(now);

      // Expire incoming invites
      setIncomingInvites((prev) => prev.filter((inv) => inv.expiresAt > now));

      // Expire outgoing invites after 30 seconds and notify inviter
      const currentOutgoing = outgoingInvitesRef.current;
      const expired = Object.values(currentOutgoing).filter((inv) => inv.expiresAt <= now);
      if (expired.length > 0) {
        setOutgoingInvites((prev) => {
          const next = { ...prev };
          for (const exp of expired) {
            delete next[exp.toUserId];
          }
          return next;
        });
        for (const exp of expired) {
          sendSignal('xox_invite_cancel', {
            inviteId: exp.inviteId,
            fromUserId: profile.id,
            toUserId: exp.toUserId,
            reason: 'expired',
          });
        }
        pushNotice('warn', 'Invitation expired (30s)');
      }
    }, 500);

    return () => window.clearInterval(timer);
  }, [isOpen, hasPendingInvites, profile.id, pushNotice, sendSignal]);

  // Load leaderboard when opening the Leaderboard tab
  useEffect(() => {
    if (isOpen && activeTab === 'leaderboard') {
      void loadLeaderboard(false);
    }
  }, [isOpen, activeTab, loadLeaderboard]);

  const handleSendInvite = (target: XoxOnlinePlayer) => {
    if (target.userId === profile.id) return;
    if (target.status === 'in_game') return;
    if (outgoingInvites[target.userId]) return;

    const now = Date.now();
    const inv: XoxInvitation = {
      inviteId: generateXoxUuid(),
      fromUserId: profile.id,
      fromName: profile.full_name || 'Student Assistant',
      fromStaffCode: myStaffCode,
      toUserId: target.userId,
      createdAt: now,
      expiresAt: now + XOX_INVITE_TIMEOUT_MS,
    };

    setOutgoingInvites((prev) => ({ ...prev, [target.userId]: inv }));
    sendSignal('xox_invite', inv as unknown as Record<string, any>);
    pushNotice('info', `Invited ${target.fullName}`);
  };

  const handleAcceptInvite = (inv: XoxInvitation) => {
    const matchId = generateXoxUuid();
    const inviterIsX = Math.random() < 0.5;
    const inviterInfo: XoxPlayerInfo = {
      userId: inv.fromUserId,
      fullName: inv.fromName,
      staffCode: inv.fromStaffCode,
    };
    const selfInfo: XoxPlayerInfo = {
      userId: profile.id,
      fullName: profile.full_name || 'Student Assistant',
      staffCode: myStaffCode,
    };
    const playerX = inviterIsX ? inviterInfo : selfInfo;
    const playerO = inviterIsX ? selfInfo : inviterInfo;

    const nextMatch: XoxActiveMatch = {
      matchId,
      roundNumber: 1,
      playerX,
      playerO,
      board: createEmptyXoxBoard(),
      turn: 'X',
      status: 'playing',
      winner: null,
      winLine: null,
      result: null,
    };

    // Decline any other queued incoming invites cleanly
    incomingInvites
      .filter((other) => other.inviteId !== inv.inviteId)
      .forEach((other) => {
        sendSignal('xox_invite_decline', {
          inviteId: other.inviteId,
          fromUserId: profile.id,
          fromName: profile.full_name || 'Student Assistant',
          toUserId: other.fromUserId,
          reason: 'busy',
        });
      });

    setIncomingInvites([]);
    setOutgoingInvites({});
    setRematchState('idle');
    setActiveMatch(nextMatch);
    setActiveTab('play');
    void trackMyPresence('in_game', matchId);

    sendSignal('xox_invite_accept', {
      inviteId: inv.inviteId,
      matchId,
      inviterId: inv.fromUserId,
      inviteeId: profile.id,
      fromUserId: profile.id,
      playerX,
      playerO,
    });
  };

  const handleDeclineInvite = (inv: XoxInvitation) => {
    setIncomingInvites((prev) => prev.filter((i) => i.inviteId !== inv.inviteId));
    sendSignal('xox_invite_decline', {
      inviteId: inv.inviteId,
      fromUserId: profile.id,
      fromName: profile.full_name || 'Student Assistant',
      toUserId: inv.fromUserId,
    });
  };

  const handleCellClick = (index: number) => {
    if (!activeMatch || activeMatch.status !== 'playing') return;
    if (activeMatch.board[index] !== null) return;

    const mySymbol: XoxSymbol | null =
      activeMatch.playerX.userId === profile.id
        ? 'X'
        : activeMatch.playerO.userId === profile.id
        ? 'O'
        : null;

    if (!mySymbol || activeMatch.turn !== mySymbol) return;

    const nextBoard = [...activeMatch.board];
    nextBoard[index] = mySymbol;
    const evalRes = evaluateXoxBoard(nextBoard);
    const resultCode: XoxMatchResultCode | null =
      evalRes.status === 'win'
        ? evalRes.winner === 'X'
          ? 'x_win'
          : 'o_win'
        : evalRes.status === 'draw'
        ? 'draw'
        : null;

    const updatedMatch: XoxActiveMatch = {
      ...activeMatch,
      board: nextBoard,
      turn: mySymbol === 'X' ? 'O' : 'X',
      status: evalRes.status === 'playing' ? 'playing' : 'finished',
      winner: evalRes.winner,
      winLine: evalRes.winLine,
      result: resultCode,
    };

    setActiveMatch(updatedMatch);
    sendSignal('xox_move', {
      matchId: activeMatch.matchId,
      roundNumber: activeMatch.roundNumber,
      index,
      symbol: mySymbol,
      byUserId: profile.id,
      fromUserId: profile.id,
    });

    if (updatedMatch.status === 'finished') {
      void finalizeMatchOutcome(updatedMatch);
    }
  };

  const handleRequestRematch = () => {
    if (!activeMatch || activeMatch.status !== 'finished') return;
    if (rematchState === 'requested_by_me') return;
    setRematchState('requested_by_me');
    sendSignal('xox_rematch_request', {
      matchId: activeMatch.matchId,
      roundNumber: activeMatch.roundNumber,
      fromUserId: profile.id,
      fromName: profile.full_name || 'Student Assistant',
    });
  };

  const handleAcceptRematch = () => {
    if (!activeMatch) return;
    const swap = Math.random() < 0.5;
    const playerX = swap ? activeMatch.playerO : activeMatch.playerX;
    const playerO = swap ? activeMatch.playerX : activeMatch.playerO;
    const newMatchId = generateXoxUuid();
    const newRound = activeMatch.roundNumber + 1;

    const nextMatch: XoxActiveMatch = {
      matchId: newMatchId,
      roundNumber: newRound,
      playerX,
      playerO,
      board: createEmptyXoxBoard(),
      turn: 'X',
      status: 'playing',
      winner: null,
      winLine: null,
      result: null,
    };

    sendSignal('xox_rematch_accept', {
      oldMatchId: activeMatch.matchId,
      newMatchId,
      newRoundNumber: newRound,
      playerX,
      playerO,
      fromUserId: profile.id,
    });

    setRematchState('idle');
    setActiveMatch(nextMatch);
    void trackMyPresence('in_game', newMatchId);
  };

  const handleDeclineRematch = () => {
    if (!activeMatch) return;
    setRematchState('idle');
    sendSignal('xox_rematch_decline', {
      matchId: activeMatch.matchId,
      fromUserId: profile.id,
      fromName: profile.full_name || 'Student Assistant',
    });
  };

  const handleLeaveMatch = () => {
    if (!activeMatch) return;
    sendSignal('xox_match_leave', {
      matchId: activeMatch.matchId,
      fromUserId: profile.id,
      fromName: profile.full_name || 'Student Assistant',
    });
    setActiveMatch(null);
    setRematchState('idle');
    void trackMyPresence('available', null);
  };

  if (!isOpen || typeof document === 'undefined') return null;

  const mySymbol: XoxSymbol | null = activeMatch
    ? activeMatch.playerX.userId === profile.id
      ? 'X'
      : 'O'
    : null;
  const isMyTurn = Boolean(activeMatch && activeMatch.status === 'playing' && activeMatch.turn === mySymbol);
  const availableCount = onlinePlayers.filter((p) => p.status === 'available').length;

  return createPortal(
    <div
      className="fixed inset-0 z-[9999] bg-[#332F2B]/70 dark:bg-black/80 backdrop-blur-[2px] flex items-center justify-center p-2.5 sm:p-4 overscroll-contain animate-literary-fade"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[480px] min-h-[540px] sm:min-h-[580px] bg-[#FFFFFF] dark:bg-[#1E1914] rounded-2xl border border-[#E6D7C3] dark:border-[#383028] shadow-2xl overflow-hidden max-h-[94dvh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="XOX Multiplayer"
      >
        <div className="h-1.5 w-full bg-gradient-to-r from-[#A83232] via-[#E7B84B] to-[#6DAE11] shrink-0" />

        {/* Header */}
        <div className="px-3.5 sm:px-5 py-2.5 sm:py-3 border-b border-[#E6D7C3] dark:border-[#383028] flex items-center justify-between gap-2 bg-[#FAF5EE]/85 dark:bg-[#241E18] shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {onBack && (
              <button
                type="button"
                onClick={onBack}
                className="p-1.5 rounded-lg hover:bg-[#E6D7C3]/60 dark:hover:bg-[#383028] text-[#6E665E] dark:text-[#A6998C] cursor-pointer transition shrink-0"
                aria-label="Back to Mini-Games"
                title="Back to Mini-Games"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            )}
            <div className="w-8 h-8 rounded-xl bg-[#FDF2F2] dark:bg-[#2D1A1A] border border-[#A83232]/30 flex items-center justify-center shrink-0">
              <Swords className="w-4 h-4 text-[#A83232] dark:text-[#E25D5D]" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h3 className="text-sm font-heading font-bold text-[#332F2B] dark:text-[#F0E8DE] truncate">
                  XOX
                </h3>
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-[#EBF3E3] dark:bg-[#1E2E17] text-[#455436] dark:text-[#9ED926] shrink-0">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#6DAE11] animate-pulse" />
                  Online
                </span>
              </div>
              <p className="text-[11px] text-[#6E665E] dark:text-[#A6998C] truncate">
                {activeMatch
                  ? `Round ${activeMatch.roundNumber}`
                  : activeTab === 'leaderboard'
                  ? 'Player Rankings'
                  : '1v1 Arena'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <div className="inline-flex p-0.5 rounded-xl bg-[#EFE6D8] dark:bg-[#2B241D] border border-[#E6D7C3] dark:border-[#383028]">
              <button
                type="button"
                onClick={() => setActiveTab('play')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer transition ${
                  activeTab === 'play'
                    ? 'bg-white dark:bg-[#1E1914] text-[#332F2B] dark:text-[#F0E8DE] shadow-2xs'
                    : 'text-[#6E665E] dark:text-[#A6998C] hover:text-[#332F2B]'
                }`}
              >
                <Gamepad2 className="w-3.5 h-3.5" />
                <span>Play</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('leaderboard')}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer transition ${
                  activeTab === 'leaderboard'
                    ? 'bg-[#A83232] text-white shadow-2xs'
                    : 'text-[#6E665E] dark:text-[#A6998C] hover:text-[#332F2B]'
                }`}
              >
                <Trophy className="w-3.5 h-3.5" />
                <span>Ranks</span>
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-[#E6D7C3]/60 dark:hover:bg-[#383028] text-[#6E665E] dark:text-[#A6998C] cursor-pointer transition"
              aria-label="Close XOX"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="overflow-y-auto overscroll-contain flex-1 flex flex-col p-3.5 sm:p-5 gap-3">
          {/* Exclusively in-XOX Incoming Invitation Notifications */}
          {incomingInvites.length > 0 && !activeMatch && (
            <div className="space-y-2">
              {incomingInvites.map((inv) => {
                const secsLeft = Math.max(1, Math.ceil((inv.expiresAt - nowMs) / 1000));
                return (
                  <div
                    key={inv.inviteId}
                    className="p-3 rounded-xl bg-[#FEF9EC] dark:bg-[#2A2212] border border-[#E7B84B] flex items-center justify-between gap-2.5 shadow-xs"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-lg bg-[#A83232] text-white text-xs font-bold flex items-center justify-center shrink-0">
                        {getInitials(inv.fromName)}
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-[#332F2B] dark:text-[#F0E8DE] truncate">
                          {inv.fromName}
                        </p>
                        <p className="text-[11px] text-[#7D5B06] dark:text-[#F5D075] flex items-center gap-1">
                          <span>Invited you</span>
                          <span className="font-stat font-bold">• {secsLeft}s</span>
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleAcceptInvite(inv)}
                        className="px-2.5 py-1.5 rounded-lg bg-[#6DAE11] hover:bg-[#5B940D] text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer transition"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>Accept</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeclineInvite(inv)}
                        className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#1E1914] border border-[#D6C3A9] dark:border-[#383028] hover:bg-[#FAF5EE] text-[#6E665E] dark:text-[#A6998C] text-[11px] font-bold cursor-pointer transition"
                      >
                        Decline
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Transient Inline Status Pill */}
          {notice && (
            <div
              className={`px-3 py-2 rounded-xl text-xs font-semibold flex items-center justify-between gap-2 border ${
                notice.tone === 'warn'
                  ? 'bg-[#FDF2F2] dark:bg-[#2D1A1A] border-[#E8BABA] dark:border-[#5C2A2A] text-[#A83232] dark:text-[#F59E9E]'
                  : notice.tone === 'success'
                  ? 'bg-[#EBF3E3] dark:bg-[#1E2E17] border-[#B6D49A] text-[#455436] dark:text-[#9ED926]'
                  : 'bg-[#FAF5EE] dark:bg-[#25201A] border-[#E6D7C3] dark:border-[#383028] text-[#332F2B] dark:text-[#F0E8DE]'
              }`}
            >
              <span className="truncate">{notice.text}</span>
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="p-0.5 opacity-70 hover:opacity-100 cursor-pointer shrink-0"
                aria-label="Dismiss"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {activeTab === 'leaderboard' ? (
            /* ================================================================
               DEDICATED XOX LEADERBOARD
            ================================================================ */
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Crown className="w-4 h-4 text-[#A83232] dark:text-[#E25D5D] shrink-0" />
                  <h4 className="text-xs font-heading font-bold uppercase tracking-wider text-[#332F2B] dark:text-[#F0E8DE] truncate">
                    XOX Leaderboard
                  </h4>
                </div>
                <button
                  type="button"
                  onClick={() => void loadLeaderboard(true)}
                  disabled={loadingLeaderboard}
                  className="px-2.5 py-1 rounded-lg border border-[#D6C3A9] dark:border-[#383028] bg-[#FAF5EE] dark:bg-[#25201A] hover:bg-[#EFE6D8] text-[11px] font-semibold text-[#332F2B] dark:text-[#F0E8DE] inline-flex items-center gap-1 cursor-pointer transition disabled:opacity-50 shrink-0"
                >
                  <RefreshCw className={`w-3 h-3 ${loadingLeaderboard ? 'animate-spin' : ''}`} />
                  <span>Refresh</span>
                </button>
              </div>

              {loadingLeaderboard && leaderboard.length === 0 ? (
                <div className="py-10 text-center text-xs text-[#6E665E] dark:text-[#A6998C]">
                  Loading rankings...
                </div>
              ) : leaderboard.length === 0 ? (
                <div className="py-10 text-center rounded-xl border border-dashed border-[#D6C3A9] dark:border-[#383028] bg-[#FAF5EE]/60 dark:bg-[#25201A]/40">
                  <Trophy className="w-7 h-7 mx-auto text-[#C5B197] mb-1.5" />
                  <p className="text-xs font-semibold text-[#332F2B] dark:text-[#F0E8DE]">
                    No completed matches yet
                  </p>
                </div>
              ) : (
                <div className="rounded-xl border border-[#E6D7C3] dark:border-[#383028] overflow-hidden">
                  <div className="grid grid-cols-[36px_minmax(0,1fr)_52px_34px_34px_34px] items-center px-2.5 py-2 bg-[#FAF5EE] dark:bg-[#241E18] border-b border-[#E6D7C3] dark:border-[#383028] text-[10px] font-bold uppercase tracking-wider text-[#6E665E] dark:text-[#A6998C]">
                    <span className="text-center">#</span>
                    <span>Player</span>
                    <span className="text-center" title="Total Matches">Matches</span>
                    <span className="text-center text-[#5B940D]" title="Wins">W</span>
                    <span className="text-center text-[#A83232]" title="Losses">L</span>
                    <span className="text-center" title="Draws">D</span>
                  </div>

                  <div className="max-h-[340px] overflow-y-auto divide-y divide-[#E6D7C3]/60 dark:divide-[#383028]/70">
                    {(() => {
                      let currentRank = 1;
                      return leaderboard.map((entry, idx) => {
                        if (idx > 0) {
                          const prev = leaderboard[idx - 1];
                          const isTied =
                            prev.wins === entry.wins &&
                            prev.losses === entry.losses &&
                            prev.totalMatches === entry.totalMatches;
                          if (!isTied) {
                            currentRank = idx + 1;
                          }
                        }
                        const rank = currentRank;
                        const isSelf = entry.userId === profile.id;
                        return (
                          <div
                            key={entry.userId}
                            className={`grid grid-cols-[36px_minmax(0,1fr)_52px_34px_34px_34px] items-center px-2.5 py-2 text-xs ${
                              isSelf
                                ? 'bg-[#FEF9EC]/80 dark:bg-[#2A2212]/70'
                                : 'bg-white dark:bg-[#1E1914]'
                            }`}
                          >
                            <div className="flex items-center justify-center">
                              {rank === 1 ? (
                                <Medal className="w-4 h-4 text-[#D99B16]" />
                              ) : rank === 2 ? (
                                <Medal className="w-4 h-4 text-[#8B95A1]" />
                              ) : rank === 3 ? (
                                <Medal className="w-4 h-4 text-[#B86E39]" />
                              ) : (
                                <span className="font-stat font-bold text-[11px] text-[#6E665E] dark:text-[#A6998C]">
                                  {rank}
                                </span>
                              )}
                            </div>
                            <div className="min-w-0 pr-1.5">
                              <p className="font-semibold text-[#332F2B] dark:text-[#F0E8DE] truncate">
                                {entry.fullName}
                                {isSelf && (
                                  <span className="ml-1 text-[10px] font-bold text-[#A83232] dark:text-[#E25D5D]">
                                    (You)
                                  </span>
                                )}
                              </p>
                            </div>
                            <span className="text-center font-stat font-semibold text-[#332F2B] dark:text-[#F0E8DE] tabular-nums">
                              {entry.totalMatches}
                            </span>
                            <span className="text-center font-stat font-bold text-[#5B940D] dark:text-[#9ED926] tabular-nums">
                              {entry.wins}
                            </span>
                            <span className="text-center font-stat font-semibold text-[#A83232] dark:text-[#F59E9E] tabular-nums">
                              {entry.losses}
                            </span>
                            <span className="text-center font-stat font-semibold text-[#6E665E] dark:text-[#A6998C] tabular-nums">
                              {entry.draws}
                            </span>
                          </div>
                        );
                      });
                    })()}
                  </div>
                </div>
              )}
            </div>
          ) : activeMatch ? (
            /* ================================================================
               ACTIVE 3x3 GAME BOARD
            ================================================================ */
            <div className="space-y-3.5">
              {/* Players & Turn Banner */}
              <div className="grid grid-cols-2 gap-2">
                {(['X', 'O'] as const).map((sym) => {
                  const player = sym === 'X' ? activeMatch.playerX : activeMatch.playerO;
                  const isSelf = player.userId === profile.id;
                  const isTurn =
                    activeMatch.status === 'playing' && activeMatch.turn === sym;
                  const isWinner =
                    activeMatch.status === 'finished' && activeMatch.winner === sym;

                  return (
                    <div
                      key={sym}
                      className={`px-2.5 py-2 rounded-xl border flex items-center gap-2 transition ${
                        isWinner
                          ? 'bg-[#FEF9EC] dark:bg-[#2A2212] border-[#E7B84B] ring-2 ring-[#E7B84B]/40'
                          : isTurn
                          ? sym === 'X'
                            ? 'bg-[#FDF2F2] dark:bg-[#2D1A1A] border-[#A83232] ring-2 ring-[#A83232]/20'
                            : 'bg-[#EBF3E3] dark:bg-[#1E2E17] border-[#6DAE11] ring-2 ring-[#6DAE11]/25'
                          : 'bg-[#FAF5EE]/70 dark:bg-[#25201A] border-[#E6D7C3] dark:border-[#383028] opacity-80'
                      }`}
                    >
                      <div className="w-7 h-7 rounded-lg bg-white dark:bg-[#1E1914] border border-[#E6D7C3] dark:border-[#383028] flex items-center justify-center shrink-0">
                        <SymbolMark symbol={sym} size="sm" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-bold text-[#332F2B] dark:text-[#F0E8DE] truncate">
                          {player.fullName}
                        </p>
                        <p className="text-[10px] font-semibold text-[#6E665E] dark:text-[#A6998C] truncate">
                          {isSelf ? 'You' : 'Opponent'}
                          {isTurn ? ' • Turn' : ''}
                          {isWinner ? ' • Winner' : ''}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Outcome / Turn Status Strip */}
              <div className="flex justify-center">
                {activeMatch.status === 'playing' ? (
                  <span
                    className={`px-3.5 py-1 rounded-full text-xs font-bold border ${
                      isMyTurn
                        ? 'bg-[#EBF3E3] dark:bg-[#1E2E17] border-[#71865A] text-[#455436] dark:text-[#9ED926]'
                        : 'bg-[#FAF5EE] dark:bg-[#25201A] border-[#E6D7C3] dark:border-[#383028] text-[#6E665E] dark:text-[#A6998C]'
                    }`}
                  >
                    {isMyTurn ? `Your Turn (${mySymbol})` : `Opponent's Turn (${activeMatch.turn})`}
                  </span>
                ) : activeMatch.winner ? (
                  <span
                    className={`px-4 py-1.5 rounded-full text-xs font-extrabold inline-flex items-center gap-1.5 border ${
                      activeMatch.winner === mySymbol
                        ? 'bg-[#E7B84B] border-[#D19E2B] text-[#332F2B]'
                        : 'bg-[#FDF2F2] dark:bg-[#2D1A1A] border-[#E8BABA] text-[#A83232] dark:text-[#F59E9E]'
                    }`}
                  >
                    <Trophy className="w-3.5 h-3.5" />
                    <span>
                      {activeMatch.winner === mySymbol
                        ? 'You Won!'
                        : `${
                            activeMatch.winner === 'X'
                              ? activeMatch.playerX.fullName
                              : activeMatch.playerO.fullName
                          } Won`}
                    </span>
                  </span>
                ) : (
                  <span className="px-4 py-1.5 rounded-full text-xs font-extrabold bg-[#FAF5EE] dark:bg-[#25201A] border border-[#D6C3A9] dark:border-[#383028] text-[#332F2B] dark:text-[#F0E8DE]">
                    Draw Match
                  </span>
                )}
              </div>

              {/* 3x3 Board */}
              <div className="flex justify-center">
                <div className="w-[288px] h-[288px] sm:w-[318px] sm:h-[318px] shrink-0 grid grid-cols-3 grid-rows-3 gap-2.5 p-3 rounded-2xl bg-[#FAF5EE] dark:bg-[#16120E] border-2 border-[#D6C3A9] dark:border-[#383028] shadow-inner">
                  {activeMatch.board.map((cell, idx) => {
                    const isWinCell = Boolean(activeMatch.winLine?.includes(idx));
                    const canPlayCell = isMyTurn && cell === null;
                    return (
                      <button
                        key={idx}
                        type="button"
                        disabled={!canPlayCell}
                        onClick={() => handleCellClick(idx)}
                        aria-label={`Cell ${idx + 1}${cell ? `: ${cell}` : ''}`}
                        className={`w-full h-full min-w-0 min-h-0 rounded-xl border flex items-center justify-center transition-colors select-none ${
                          isWinCell
                            ? 'bg-[#FEF9EC] dark:bg-[#2A2212] border-[#E7B84B] ring-2 ring-[#E7B84B]/50'
                            : cell !== null
                            ? 'bg-white dark:bg-[#241E18] border-[#E6D7C3] dark:border-[#383028]'
                            : canPlayCell
                            ? 'bg-white dark:bg-[#241E18] border-[#D6C3A9] dark:border-[#383028] hover:border-[#A83232]/60 hover:bg-[#FFFDF9] cursor-pointer'
                            : 'bg-white/75 dark:bg-[#201A15] border-[#E6D7C3]/70 dark:border-[#383028]/70 cursor-not-allowed'
                        }`}
                      >
                        {cell && <SymbolMark symbol={cell} size="lg" />}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Rematch Request Prompt (inside XOX match view only) */}
              {activeMatch.status === 'finished' && rematchState === 'requested_by_opponent' && (
                <div className="p-2.5 rounded-xl bg-[#FEF9EC] dark:bg-[#2A2212] border border-[#E7B84B] flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#332F2B] dark:text-[#F0E8DE] truncate">
                    Opponent wants to play again
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={handleAcceptRematch}
                      className="px-2.5 py-1 rounded-lg bg-[#6DAE11] hover:bg-[#5B940D] text-white text-[11px] font-bold cursor-pointer transition"
                    >
                      Accept
                    </button>
                    <button
                      type="button"
                      onClick={handleDeclineRematch}
                      className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#1E1914] border border-[#D6C3A9] dark:border-[#383028] text-[#6E665E] text-[11px] font-bold cursor-pointer transition"
                    >
                      Decline
                    </button>
                  </div>
                </div>
              )}

              {/* Bottom Action Row */}
              <div className="flex items-center gap-2 pt-1">
                {activeMatch.status === 'finished' && (
                  <button
                    type="button"
                    disabled={rematchState === 'requested_by_me' || rematchState === 'requested_by_opponent'}
                    onClick={handleRequestRematch}
                    className="flex-1 py-2 px-3 rounded-xl bg-[#6DAE11] hover:bg-[#5B940D] disabled:bg-[#9FB882] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-default transition"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>
                      {rematchState === 'requested_by_me' ? 'Waiting...' : 'Play Again'}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleLeaveMatch}
                  className="flex-1 py-2 px-3 rounded-xl border border-[#D6C3A9] dark:border-[#383028] bg-[#FAF5EE] dark:bg-[#25201A] hover:bg-[#EFE6D8] text-[#332F2B] dark:text-[#F0E8DE] text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer transition"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>{activeMatch.status === 'playing' ? 'Leave Match' : 'Exit'}</span>
                </button>
              </div>
            </div>
          ) : (
            /* ================================================================
               ONLINE SA LOBBY (INVITATIONS)
            ================================================================ */
            <div className="flex-1 flex flex-col gap-3 min-h-0">
              {/* Self Ready Card + Live Count */}
              <div className="px-3 py-2 rounded-xl bg-[#FAF5EE] dark:bg-[#241E18] border border-[#E6D7C3] dark:border-[#383028] flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <UserCheck className="w-4 h-4 text-[#5B940D] shrink-0" />
                  <span className="text-xs font-semibold text-[#332F2B] dark:text-[#F0E8DE] truncate">
                    {profile.full_name}
                  </span>
                </div>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#EBF3E3] dark:bg-[#1E2E17] text-[#455436] dark:text-[#9ED926] shrink-0">
                  {availableCount} Available
                </span>
              </div>

              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[#6E665E] dark:text-[#A6998C] flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5" />
                  Online Players ({onlinePlayers.length})
                </span>
              </div>

              {onlinePlayers.length === 0 ? (
                <div className="flex-1 min-h-[220px] px-4 py-8 flex flex-col items-center justify-center text-center rounded-2xl border border-dashed border-[#D6C3A9] dark:border-[#383028] bg-[#FAF5EE]/50 dark:bg-[#241E18]/40">
                  <Users className="w-9 h-9 mx-auto text-[#C5B197] mb-2.5" />
                  <p className="text-xs font-bold text-[#332F2B] dark:text-[#F0E8DE]">
                    No other SAs in XOX
                  </p>
                  <p className="text-[11px] text-[#6E665E] dark:text-[#A6998C] mt-0.5">
                    SAs appear here when they enter XOX.
                  </p>
                </div>
              ) : (
                <div className="flex-1 space-y-2 overflow-y-auto pr-0.5">
                  {onlinePlayers.map((player) => {
                    const pendingInv = outgoingInvites[player.userId];
                    const secsLeft = pendingInv
                      ? Math.max(1, Math.ceil((pendingInv.expiresAt - nowMs) / 1000))
                      : 0;

                    return (
                      <div
                        key={player.userId}
                        className="px-3 py-2.5 rounded-xl bg-white dark:bg-[#241E18] border border-[#E6D7C3] dark:border-[#383028] flex items-center justify-between gap-2.5"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="relative w-8 h-8 rounded-lg bg-[#FAF5EE] dark:bg-[#1E1914] border border-[#D6C3A9] dark:border-[#383028] flex items-center justify-center text-xs font-bold text-[#332F2B] dark:text-[#F0E8DE] shrink-0">
                            {getInitials(player.fullName)}
                            <span
                              className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-white dark:border-[#241E18] ${
                                player.status === 'available' ? 'bg-[#6DAE11]' : 'bg-[#E7B84B]'
                              }`}
                            />
                          </div>
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-[#332F2B] dark:text-[#F0E8DE] truncate">
                              {player.fullName}
                            </p>
                            <p className="text-[10px] text-[#6E665E] dark:text-[#A6998C] truncate">
                              {player.status === 'available' ? 'Available' : 'In Game'}
                            </p>
                          </div>
                        </div>

                        <button
                          type="button"
                          disabled={player.status === 'in_game' || Boolean(pendingInv)}
                          onClick={() => handleSendInvite(player)}
                          className={`px-3 py-1.5 rounded-xl text-[11px] font-bold inline-flex items-center gap-1 shrink-0 transition ${
                            pendingInv
                              ? 'bg-[#FEF9EC] dark:bg-[#2A2212] text-[#7D5B06] dark:text-[#F5D075] border border-[#E7B84B] cursor-default'
                              : player.status === 'in_game'
                              ? 'bg-[#FAF5EE] dark:bg-[#1E1914] text-[#9A9086] border border-[#E6D7C3] dark:border-[#383028] cursor-not-allowed'
                              : 'bg-[#A83232] hover:bg-[#8E2828] text-white cursor-pointer shadow-2xs'
                          }`}
                        >
                          {pendingInv ? (
                            <>
                              <Clock className="w-3 h-3" />
                              <span>{secsLeft}s</span>
                            </>
                          ) : player.status === 'in_game' ? (
                            <span>Busy</span>
                          ) : (
                            <span>Invite to Play</span>
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
