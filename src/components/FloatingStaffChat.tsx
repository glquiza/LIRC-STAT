import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  ChevronUp,
  GripHorizontal,
  MessageCircle,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { UserProfile } from '../types/lirc';
import {
  ChatReadCursors,
  ChatStaffMember,
  fetchChatStaffDirectory,
  fetchDirectChatMessages,
  fetchLatestStaffChatMessages,
  fetchOlderDirectChatMessages,
  fetchOlderStaffChatMessages,
  fetchRecentDirectMessageSummaries,
  formatChatDayLabelPHT,
  formatChatTimePHT,
  getDmPeerId,
  invalidateStaffChatCache,
  mapStaffChatRow,
  mergeChatMessages,
  readChatCache,
  readChatCursors,
  readDmCache,
  sendStaffChatMessage,
  STAFF_CHAT_BROADCAST_CHANNEL,
  STAFF_CHAT_MAX_LENGTH,
  STAFF_CHAT_REALTIME_CHANNEL,
  StaffChatMessage,
  writeChatCache,
  writeChatCursors,
  writeDmCache,
} from '../utils/staffChat';

interface FloatingStaffChatProps {
  profile: UserProfile;
}

interface HeadPosition {
  x: number;
  y: number;
}

type ChatViewMode = 'group' | 'direct_list' | 'direct_thread';

const HEAD_SIZE = 54;
const EDGE_MARGIN = 12;
const POS_STORAGE_KEY = 'lirc_chat_head_pos_v1';

function clampPosition(x: number, y: number): HeadPosition {
  if (typeof window === 'undefined') return { x: 20, y: 20 };
  const maxX = Math.max(EDGE_MARGIN, window.innerWidth - HEAD_SIZE - EDGE_MARGIN);
  const maxY = Math.max(EDGE_MARGIN, window.innerHeight - HEAD_SIZE - EDGE_MARGIN);
  return {
    x: Math.min(maxX, Math.max(EDGE_MARGIN, Math.round(x))),
    y: Math.min(maxY, Math.max(EDGE_MARGIN, Math.round(y))),
  };
}

function getInitialHeadPosition(): HeadPosition {
  if (typeof window === 'undefined') return { x: 24, y: 24 };
  try {
    const raw = localStorage.getItem(POS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (typeof parsed?.x === 'number' && typeof parsed?.y === 'number') {
        return clampPosition(parsed.x, parsed.y);
      }
    }
  } catch {
    // ignore storage errors
  }
  return clampPosition(window.innerWidth - HEAD_SIZE - 20, window.innerHeight - HEAD_SIZE - 24);
}

function saveHeadPosition(pos: HeadPosition): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(POS_STORAGE_KEY, JSON.stringify(pos));
  } catch {
    // ignore storage errors
  }
}

function getInitials(name: string): string {
  const parts = (name || 'Staff').trim().split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0][0] || ''}${parts[parts.length - 1][0] || ''}`.toUpperCase();
  }
  return (name || 'LS').slice(0, 2).toUpperCase();
}

export const FloatingStaffChat: React.FC<FloatingStaffChatProps> = ({ profile }) => {
  const [isOpen, setIsOpen] = useState<boolean>(false);
  const [viewMode, setViewMode] = useState<ChatViewMode>('group');
  const [headPos, setHeadPos] = useState<HeadPosition>(() => getInitialHeadPosition());
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [viewport, setViewport] = useState<{ w: number; h: number }>(() =>
    typeof window !== 'undefined'
      ? { w: window.innerWidth, h: window.innerHeight }
      : { w: 1280, h: 800 }
  );

  // Group Chat state
  const [groupMessages, setGroupMessages] = useState<StaffChatMessage[]>(() => readChatCache());
  const [groupHasMore, setGroupHasMore] = useState<boolean>(false);
  const [loadingGroup, setLoadingGroup] = useState<boolean>(false);
  const [loadingOlderGroup, setLoadingOlderGroup] = useState<boolean>(false);

  // Direct Messages state
  const [staffDirectory, setStaffDirectory] = useState<ChatStaffMember[]>([]);
  const [presenceMembers, setPresenceMembers] = useState<Record<string, ChatStaffMember>>({});
  const [loadingDirectory, setLoadingDirectory] = useState<boolean>(false);
  const [dmSearch, setDmSearch] = useState<string>('');
  const [activeDmPeer, setActiveDmPeer] = useState<ChatStaffMember | null>(null);
  const [dmThreads, setDmThreads] = useState<Record<string, StaffChatMessage[]>>(() =>
    readDmCache(profile.id)
  );
  const [dmPreviews, setDmPreviews] = useState<Record<string, StaffChatMessage>>({});
  const [dmHasMoreByPeer, setDmHasMoreByPeer] = useState<Record<string, boolean>>({});
  const [loadingDmThread, setLoadingDmThread] = useState<boolean>(false);
  const [loadingOlderDm, setLoadingOlderDm] = useState<boolean>(false);

  // Unread & composer state
  const [unreadGroupCount, setUnreadGroupCount] = useState<number>(0);
  const [unreadDmByPeer, setUnreadDmByPeer] = useState<Record<string, number>>({});
  const [sending, setSending] = useState<boolean>(false);
  const [draft, setDraft] = useState<string>('');
  const [errorText, setErrorText] = useState<string | null>(null);

  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;
  const activeDmPeerRef = useRef(activeDmPeer);
  activeDmPeerRef.current = activeDmPeer;
  const groupMessagesRef = useRef(groupMessages);
  groupMessagesRef.current = groupMessages;

  const hasLoadedGroupRef = useRef<boolean>(false);
  const hasLoadedDmDirRef = useRef<boolean>(false);
  const cursorsRef = useRef<ChatReadCursors>(readChatCursors(profile.id));

  const channelRef = useRef<RealtimeChannel | null>(null);
  const bcRef = useRef<BroadcastChannel | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const recentSendTimesRef = useRef<number[]>([]);
  const dragStateRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  }>({ active: false, moved: false, startX: 0, startY: 0, origX: 0, origY: 0 });
  const headPosRef = useRef<HeadPosition>(headPos);
  headPosRef.current = headPos;

  // Keep local read cursor ref synced when user switches profile
  useEffect(() => {
    cursorsRef.current = readChatCursors(profile.id);
    setDmThreads(readDmCache(profile.id));
    hasLoadedGroupRef.current = false;
    hasLoadedDmDirRef.current = false;
    setUnreadGroupCount(0);
    setUnreadDmByPeer({});
    setActiveDmPeer(null);
    setViewMode('group');
  }, [profile.id]);

  // Keep head clamped inside viewport on window resize / mobile orientation changes
  useEffect(() => {
    const onResize = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight });
      setHeadPos((prev) => {
        const clamped = clampPosition(prev.x, prev.y);
        saveHeadPosition(clamped);
        return clamped;
      });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const scrollToBottom = useCallback((smooth = true) => {
    const el = scrollContainerRef.current;
    if (!el) return;
    requestAnimationFrame(() => {
      el.scrollTo({
        top: el.scrollHeight,
        behavior: smooth ? 'smooth' : 'auto',
      });
    });
  }, []);

  const markGroupRead = useCallback(
    (latestIso?: string) => {
      const ts = latestIso ? new Date(latestIso).getTime() : Date.now();
      const nextMs = Math.max(cursorsRef.current.groupLastSeenMs, Number.isFinite(ts) ? ts : Date.now());
      cursorsRef.current = { ...cursorsRef.current, groupLastSeenMs: nextMs };
      writeChatCursors(profile.id, cursorsRef.current);
      setUnreadGroupCount(0);
    },
    [profile.id]
  );

  const markDmRead = useCallback(
    (peerId: string, latestIso?: string) => {
      const ts = latestIso ? new Date(latestIso).getTime() : Date.now();
      const prevPeerMs = cursorsRef.current.dmLastSeenMs[peerId] || 0;
      const nextMs = Math.max(prevPeerMs, Number.isFinite(ts) ? ts : Date.now());
      cursorsRef.current = {
        ...cursorsRef.current,
        dmLastSeenMs: { ...cursorsRef.current.dmLastSeenMs, [peerId]: nextMs },
      };
      writeChatCursors(profile.id, cursorsRef.current);
      setUnreadDmByPeer((prev) => {
        if (!prev[peerId]) return prev;
        const next = { ...prev };
        delete next[peerId];
        return next;
      });
    },
    [profile.id]
  );

  const receiveIncomingMessage = useCallback(
    (msg: StaffChatMessage) => {
      // Handle Direct Message
      if (msg.recipientId) {
        const peerId = getDmPeerId(msg, profile.id);
        if (!peerId) return; // Ignore DMs that do not involve the signed-in user

        let wasAdded = false;
        setDmThreads((prev) => {
          const existing = prev[peerId] || [];
          if (existing.some((m) => m.id === msg.id)) return prev;
          wasAdded = true;
          const updated = {
            ...prev,
            [peerId]: mergeChatMessages(existing, [msg]),
          };
          writeDmCache(profile.id, updated);
          return updated;
        });

        setDmPreviews((prev) => {
          const current = prev[peerId];
          if (current?.id === msg.id) return prev;
          return { ...prev, [peerId]: msg };
        });

        if (!wasAdded) return;

        const viewingThisDm =
          isOpenRef.current &&
          viewModeRef.current === 'direct_thread' &&
          activeDmPeerRef.current?.id === peerId;

        if (!viewingThisDm && msg.senderId !== profile.id) {
          setUnreadDmByPeer((prev) => ({
            ...prev,
            [peerId]: Math.min(99, (prev[peerId] || 0) + 1),
          }));
        } else if (viewingThisDm) {
          if (msg.senderId !== profile.id) {
            markDmRead(peerId, msg.createdAt);
          }
          const el = scrollContainerRef.current;
          const nearBottom =
            !el || el.scrollHeight - el.scrollTop - el.clientHeight < 120;
          if (nearBottom || msg.senderId === profile.id) {
            scrollToBottom(true);
          }
        }
        return;
      }

      // Handle Group Chat Message
      let wasAdded = false;
      setGroupMessages((prev) => {
        if (prev.some((m) => m.id === msg.id)) return prev;
        wasAdded = true;
        const merged = mergeChatMessages(prev, [msg]);
        writeChatCache(merged);
        return merged;
      });

      if (!wasAdded) return;

      const viewingGroup = isOpenRef.current && viewModeRef.current === 'group';
      if (!viewingGroup && msg.senderId !== profile.id) {
        setUnreadGroupCount((c) => Math.min(99, c + 1));
      } else if (viewingGroup) {
        if (msg.senderId !== profile.id) {
          markGroupRead(msg.createdAt);
        }
        const el = scrollContainerRef.current;
        const nearBottom =
          !el || el.scrollHeight - el.scrollTop - el.clientHeight < 120;
        if (nearBottom || msg.senderId === profile.id) {
          scrollToBottom(true);
        }
      }
    },
    [markDmRead, markGroupRead, profile.id, scrollToBottom]
  );

  const receiveIncomingRef = useRef(receiveIncomingMessage);
  receiveIncomingRef.current = receiveIncomingMessage;

  // Single lightweight Realtime subscription reused over Supabase's shared WebSocket
  useEffect(() => {
    if (!profile?.id) return;

    let active = true;
    let bc: BroadcastChannel | null = null;

    try {
      bc = new BroadcastChannel(STAFF_CHAT_BROADCAST_CHANNEL);
      bc.onmessage = (evt) => {
        if (!active) return;
        if (evt.data?.type === 'chat_message' && evt.data.message) {
          receiveIncomingRef.current(evt.data.message as StaffChatMessage);
        }
      };
      bcRef.current = bc;
    } catch {
      bcRef.current = null;
    }

    const ch = supabase.channel(STAFF_CHAT_REALTIME_CHANNEL, {
      config: {
        broadcast: { self: false },
        presence: { key: profile.id },
      },
    });
    channelRef.current = ch;

    const syncPresence = () => {
      if (!active) return;
      const state = ch.presenceState<Record<string, any>>();
      const next: Record<string, ChatStaffMember> = {};
      for (const [key, presences] of Object.entries(state)) {
        const entry = Array.isArray(presences) ? presences[0] : null;
        const uid = String(entry?.userId || key || '');
        if (!uid || uid === profile.id) continue;
        next[uid] = {
          id: uid,
          fullName: String(entry?.fullName || 'Library Staff'),
          role: entry?.role === 'librarian' ? 'librarian' : 'student_assistant',
          staffCode: String(entry?.staffCode || ''),
        };
      }
      setPresenceMembers(next);
    };

    ch.on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'staff_chat_messages' },
      (payload) => {
        if (!active || !payload?.new) return;
        const mapped = mapStaffChatRow(payload.new);
        if (mapped) {
          receiveIncomingRef.current(mapped);
        }
      }
    )
      .on('broadcast', { event: 'chat_message' }, ({ payload }) => {
        if (!active || !payload?.message) return;
        const msg = payload.message as StaffChatMessage;
        // Double-guard DMs on broadcast fallback
        if (
          msg.recipientId &&
          msg.recipientId !== profile.id &&
          msg.senderId !== profile.id
        ) {
          return;
        }
        receiveIncomingRef.current(msg);
      })
      .on('presence', { event: 'sync' }, syncPresence)
      .on('presence', { event: 'join' }, syncPresence)
      .on('presence', { event: 'leave' }, syncPresence)
      .subscribe((status) => {
        if (status === 'SUBSCRIBED' && active) {
          void ch.track({
            userId: profile.id,
            fullName: profile.full_name || 'Library Staff',
            role: profile.role === 'librarian' ? 'librarian' : 'student_assistant',
            staffCode: profile.staff_code || '',
          });
        }
      });

    return () => {
      active = false;
      invalidateStaffChatCache();
      channelRef.current = null;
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
  }, [profile?.id, profile?.full_name, profile?.role, profile?.staff_code]);

  const loadGroupMessages = useCallback(
    async (forceFresh = false) => {
      setLoadingGroup(true);
      try {
        const res = await fetchLatestStaffChatMessages(supabase, { forceFresh });
        setGroupMessages((prev) =>
          forceFresh ? res.messages : mergeChatMessages(prev, res.messages)
        );
        setGroupHasMore(res.hasMore);
        hasLoadedGroupRef.current = true;
        const latest = res.messages[res.messages.length - 1];
        if (isOpenRef.current && viewModeRef.current === 'group') {
          markGroupRead(latest?.createdAt);
        }
        scrollToBottom(false);
      } finally {
        setLoadingGroup(false);
      }
    },
    [markGroupRead, scrollToBottom]
  );

  const loadDirectOverview = useCallback(
    async (forceFresh = false) => {
      setLoadingDirectory(true);
      try {
        const [members, previews] = await Promise.all([
          fetchChatStaffDirectory(supabase, profile, { forceFresh }),
          fetchRecentDirectMessageSummaries(supabase, profile.id, { forceFresh }),
        ]);
        setStaffDirectory(members);
        setDmPreviews((prev) => ({ ...prev, ...previews }));

        // Surface unread badge for unseen incoming DMs loaded on open
        const unseenMap: Record<string, number> = {};
        for (const [peerId, msg] of Object.entries(previews)) {
          if (msg.senderId === profile.id) continue;
          const msgMs = new Date(msg.createdAt).getTime();
          const lastSeen = cursorsRef.current.dmLastSeenMs[peerId] || 0;
          if (Number.isFinite(msgMs) && msgMs > lastSeen) {
            unseenMap[peerId] = 1;
          }
        }
        if (Object.keys(unseenMap).length > 0) {
          setUnreadDmByPeer((prev) => ({ ...unseenMap, ...prev }));
        }
        hasLoadedDmDirRef.current = true;
      } finally {
        setLoadingDirectory(false);
      }
    },
    [profile]
  );

  const openDirectThread = useCallback(
    async (member: ChatStaffMember, forceFresh = false) => {
      setActiveDmPeer(member);
      setViewMode('direct_thread');
      setErrorText(null);
      markDmRead(member.id);
      setLoadingDmThread(true);
      try {
        const res = await fetchDirectChatMessages(supabase, profile.id, member.id, {
          forceFresh,
        });
        setDmThreads((prev) => ({
          ...prev,
          [member.id]: forceFresh
            ? res.messages
            : mergeChatMessages(prev[member.id] || [], res.messages),
        }));
        setDmHasMoreByPeer((prev) => ({ ...prev, [member.id]: res.hasMore }));
        const latest = res.messages[res.messages.length - 1];
        if (latest) {
          setDmPreviews((prev) => ({ ...prev, [member.id]: latest }));
          markDmRead(member.id, latest.createdAt);
        }
        scrollToBottom(false);
      } finally {
        setLoadingDmThread(false);
        window.setTimeout(() => inputRef.current?.focus(), 60);
      }
    },
    [markDmRead, profile.id, scrollToBottom]
  );

  // Lazy-load ONLY when the chat box is opened or user switches tabs
  useEffect(() => {
    if (!isOpen) return;
    setErrorText(null);

    if (viewMode === 'group') {
      const latest = groupMessagesRef.current[groupMessagesRef.current.length - 1];
      markGroupRead(latest?.createdAt);
      if (!hasLoadedGroupRef.current) {
        void loadGroupMessages(false);
      } else {
        scrollToBottom(false);
      }
      // Silently check recent DM previews once so Direct tab unread dot stays accurate
      if (!hasLoadedDmDirRef.current) {
        void loadDirectOverview(false);
      }
    } else if (viewMode === 'direct_list') {
      if (!hasLoadedDmDirRef.current) {
        void loadDirectOverview(false);
      }
    } else if (viewMode === 'direct_thread' && activeDmPeer) {
      markDmRead(activeDmPeer.id);
      scrollToBottom(false);
    }

    if (viewMode !== 'direct_list') {
      const focusTimer = window.setTimeout(() => {
        inputRef.current?.focus();
      }, 80);
      return () => window.clearTimeout(focusTimer);
    }
  }, [
    isOpen,
    viewMode,
    activeDmPeer,
    loadDirectOverview,
    loadGroupMessages,
    markDmRead,
    markGroupRead,
    scrollToBottom,
  ]);

  // Close with Escape when chat box is open
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen]);

  const activeThreadMessages = useMemo(() => {
    if (viewMode === 'group') return groupMessages;
    if (viewMode === 'direct_thread' && activeDmPeer) {
      return dmThreads[activeDmPeer.id] || [];
    }
    return [];
  }, [activeDmPeer, dmThreads, groupMessages, viewMode]);

  const activeHasMore =
    viewMode === 'group'
      ? groupHasMore
      : viewMode === 'direct_thread' && activeDmPeer
      ? Boolean(dmHasMoreByPeer[activeDmPeer.id])
      : false;

  const activeLoadingInitial =
    viewMode === 'group'
      ? loadingGroup
      : viewMode === 'direct_thread'
      ? loadingDmThread
      : false;

  const activeLoadingOlder = viewMode === 'group' ? loadingOlderGroup : loadingOlderDm;

  const handleLoadOlder = async () => {
    const oldestNumeric = activeThreadMessages.find((m) => m.numericId !== undefined)?.numericId;
    if (oldestNumeric === undefined || activeLoadingOlder) return;

    const el = scrollContainerRef.current;
    const prevScrollHeight = el?.scrollHeight || 0;

    if (viewMode === 'group') {
      setLoadingOlderGroup(true);
      try {
        const res = await fetchOlderStaffChatMessages(supabase, oldestNumeric);
        if (res.messages.length > 0) {
          setGroupMessages((prev) => mergeChatMessages(res.messages, prev));
          requestAnimationFrame(() => {
            if (el) el.scrollTop += el.scrollHeight - prevScrollHeight;
          });
        }
        setGroupHasMore(res.hasMore);
      } finally {
        setLoadingOlderGroup(false);
      }
    } else if (viewMode === 'direct_thread' && activeDmPeer) {
      const peerId = activeDmPeer.id;
      setLoadingOlderDm(true);
      try {
        const res = await fetchOlderDirectChatMessages(supabase, profile.id, peerId, oldestNumeric);
        if (res.messages.length > 0) {
          setDmThreads((prev) => ({
            ...prev,
            [peerId]: mergeChatMessages(res.messages, prev[peerId] || []),
          }));
          requestAnimationFrame(() => {
            if (el) el.scrollTop += el.scrollHeight - prevScrollHeight;
          });
        }
        setDmHasMoreByPeer((prev) => ({ ...prev, [peerId]: res.hasMore }));
      } finally {
        setLoadingOlderDm(false);
      }
    }
  };

  const handleSend = async () => {
    const text = draft.trim();
    if (!text || sending) return;

    const targetRecipientId =
      viewMode === 'direct_thread' && activeDmPeer ? activeDmPeer.id : null;

    // Client-side rate limit guard (max 8 messages per 10 seconds)
    const now = Date.now();
    recentSendTimesRef.current = recentSendTimesRef.current.filter((t) => now - t < 10000);
    if (recentSendTimesRef.current.length >= 8) {
      setErrorText('Sending too fast. Please wait a few seconds.');
      return;
    }

    setSending(true);
    setErrorText(null);
    recentSendTimesRef.current.push(now);

    try {
      const res = await sendStaffChatMessage(supabase, profile, text, targetRecipientId);
      if (!res.message) {
        setErrorText(res.errorText || 'Could not send message.');
        return;
      }

      setDraft('');
      receiveIncomingMessage(res.message);

      // For Group Chat (or offline DM fallback before DB migration runs), broadcast via Realtime
      // Note: DB-persisted DMs are delivered privately by Postgres Changes RLS to sender & recipient only.
      if (!targetRecipientId || !res.persistedToDb) {
        const ch = channelRef.current;
        if (ch && ch.state === 'joined') {
          void ch.send({
            type: 'broadcast',
            event: 'chat_message',
            payload: { message: res.message },
          });
        }
      }
      try {
        bcRef.current?.postMessage({ type: 'chat_message', message: res.message });
      } catch {
        // ignore
      }
    } finally {
      setSending(false);
    }
  };

  // Merge DB directory + live presence + DM conversation contacts cleanly
  const mergedContacts = useMemo(() => {
    const byId = new Map<string, ChatStaffMember>();
    for (const m of staffDirectory) {
      if (m.id !== profile.id) byId.set(m.id, m);
    }
    for (const m of Object.values(presenceMembers)) {
      if (m.id !== profile.id && !byId.has(m.id)) {
        byId.set(m.id, m);
      }
    }
    for (const [peerId, msg] of Object.entries(dmPreviews)) {
      if (peerId !== profile.id && !byId.has(peerId) && msg.senderId === peerId) {
        byId.set(peerId, {
          id: peerId,
          fullName: msg.senderName,
          role: msg.senderRole,
          staffCode: '',
        });
      }
    }

    const q = dmSearch.trim().toLowerCase();
    return Array.from(byId.values())
      .filter(
        (m) =>
          !q ||
          m.fullName.toLowerCase().includes(q) ||
          m.staffCode.toLowerCase().includes(q)
      )
      .sort((a, b) => {
        const unreadA = unreadDmByPeer[a.id] || 0;
        const unreadB = unreadDmByPeer[b.id] || 0;
        if (unreadA !== unreadB) return unreadB - unreadA;

        const prevA = dmPreviews[a.id] ? new Date(dmPreviews[a.id].createdAt).getTime() : 0;
        const prevB = dmPreviews[b.id] ? new Date(dmPreviews[b.id].createdAt).getTime() : 0;
        if (prevA !== prevB) return prevB - prevA;

        const onlineA = Boolean(presenceMembers[a.id]);
        const onlineB = Boolean(presenceMembers[b.id]);
        if (onlineA !== onlineB) return onlineA ? -1 : 1;

        if (a.role !== b.role) return a.role === 'librarian' ? -1 : 1;
        return a.fullName.localeCompare(b.fullName);
      });
  }, [dmPreviews, dmSearch, presenceMembers, profile.id, staffDirectory, unreadDmByPeer]);

  const onlineCount = Object.keys(presenceMembers).length;
  const totalUnreadDm = Object.values(unreadDmByPeer).reduce((sum, n) => sum + n, 0);
  const totalUnread = unreadGroupCount + totalUnreadDm;

  // Draggable Chat Head pointer handlers (supports both mouse & touch)
  const handleHeadPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();

    dragStateRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startY: e.clientY,
      origX: headPosRef.current.x,
      origY: headPosRef.current.y,
    };

    const onPointerMove = (moveEvent: PointerEvent) => {
      const st = dragStateRef.current;
      if (!st.active) return;
      const dx = moveEvent.clientX - st.startX;
      const dy = moveEvent.clientY - st.startY;
      if (!st.moved && Math.hypot(dx, dy) > 6) {
        st.moved = true;
        setIsDragging(true);
      }
      if (st.moved) {
        setHeadPos(clampPosition(st.origX + dx, st.origY + dy));
      }
    };

    const onPointerUp = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);

      const st = dragStateRef.current;
      st.active = false;
      setIsDragging(false);

      if (st.moved) {
        saveHeadPosition(headPosRef.current);
      } else {
        setIsOpen((prev) => !prev);
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
  };

  // Compute safe viewport-clamped anchor for the chat box next to the draggable chat head
  const chatBoxGeometry = useMemo(() => {
    const boxW = Math.min(360, viewport.w - EDGE_MARGIN * 2);
    const boxH = Math.min(480, viewport.h - HEAD_SIZE - EDGE_MARGIN * 3);

    const openLeft = headPos.x + HEAD_SIZE / 2 > viewport.w / 2;
    const rawLeft = openLeft ? headPos.x + HEAD_SIZE - boxW : headPos.x;
    const left = Math.min(viewport.w - boxW - EDGE_MARGIN, Math.max(EDGE_MARGIN, rawLeft));

    const openAbove = headPos.y >= boxH + EDGE_MARGIN * 2 || headPos.y > viewport.h / 2;
    const rawTop = openAbove ? headPos.y - boxH - 10 : headPos.y + HEAD_SIZE + 10;
    const top = Math.min(viewport.h - boxH - EDGE_MARGIN, Math.max(EDGE_MARGIN, rawTop));

    return { left, top, width: boxW, height: boxH };
  }, [headPos.x, headPos.y, viewport.w, viewport.h]);

  if (!profile?.id || typeof document === 'undefined') return null;

  const isDmPeerOnline = activeDmPeer ? Boolean(presenceMembers[activeDmPeer.id]) : false;

  return createPortal(
    <>
      {/* Draggable Circular Chat Head */}
      <button
        type="button"
        onPointerDown={handleHeadPointerDown}
        title="Staff Chat (drag to move, click to open)"
        aria-label={isOpen ? 'Close Staff Chat' : 'Open Staff Chat'}
        style={{
          left: `${headPos.x}px`,
          top: `${headPos.y}px`,
          width: `${HEAD_SIZE}px`,
          height: `${HEAD_SIZE}px`,
          touchAction: 'none',
        }}
        className={`fixed z-[9500] rounded-full bg-gradient-to-br from-[#A83232] via-[#942727] to-[#7C1E1E] text-white border-2 border-[#E7B84B]/85 shadow-[0_8px_24px_rgba(51,47,43,0.32)] flex items-center justify-center select-none transition-transform ${
          isDragging
            ? 'scale-105 cursor-grabbing shadow-[0_12px_28px_rgba(51,47,43,0.4)]'
            : 'hover:scale-105 cursor-grab active:scale-95'
        }`}
      >
        {isOpen ? <X className="w-5 h-5" /> : <MessageCircle className="w-5 h-5" />}

        {/* Unread Message Badge */}
        {!isOpen && totalUnread > 0 && (
          <span className="absolute -top-1 -right-1 min-w-[20px] h-5 px-1.5 rounded-full bg-[#E7B84B] text-[#332F2B] text-[10px] font-extrabold font-stat border-2 border-white dark:border-[#1E1914] flex items-center justify-center shadow-xs">
            {totalUnread > 99 ? '99+' : totalUnread}
          </span>
        )}
      </button>

      {/* Real-Time Chat Box */}
      {isOpen && (
        <div
          style={{
            left: `${chatBoxGeometry.left}px`,
            top: `${chatBoxGeometry.top}px`,
            width: `${chatBoxGeometry.width}px`,
            height: `${chatBoxGeometry.height}px`,
          }}
          role="dialog"
          aria-label="LIRC Staff Chat"
          className="fixed z-[9499] bg-[#FFFFFF] dark:bg-[#1E1914] rounded-2xl border border-[#E6D7C3] dark:border-[#383028] shadow-2xl overflow-hidden flex flex-col animate-literary-fade"
        >
          <div className="h-1 w-full bg-gradient-to-r from-[#A83232] via-[#E7B84B] to-[#6DAE11] shrink-0" />

          {/* Header */}
          {viewMode === 'direct_thread' && activeDmPeer ? (
            <div className="px-3 py-2.5 border-b border-[#E6D7C3] dark:border-[#383028] bg-[#FAF5EE]/90 dark:bg-[#241E18] flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  onClick={() => setViewMode('direct_list')}
                  aria-label="Back to staff list"
                  className="p-1.5 rounded-lg hover:bg-[#E6D7C3]/60 dark:hover:bg-[#383028] text-[#332F2B] dark:text-[#F0E8DE] cursor-pointer transition shrink-0"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <div className="relative w-7 h-7 rounded-full bg-[#FDF2F2] dark:bg-[#2D1A1A] border border-[#A83232]/25 flex items-center justify-center text-[10px] font-bold text-[#A83232] dark:text-[#F59E9E] shrink-0">
                  {getInitials(activeDmPeer.fullName)}
                  {isDmPeerOnline && (
                    <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[#6DAE11] border-2 border-[#FAF5EE] dark:border-[#241E18]" />
                  )}
                </div>
                <div className="min-w-0">
                  <h3 className="text-xs font-heading font-bold text-[#332F2B] dark:text-[#F0E8DE] truncate">
                    {activeDmPeer.fullName}
                  </h3>
                  <p className="text-[10px] text-[#6E665E] dark:text-[#A6998C] truncate">
                    {activeDmPeer.role === 'librarian' ? 'Librarian' : 'Student Assistant'}
                    {isDmPeerOnline ? ' • Online' : ''}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => void openDirectThread(activeDmPeer, true)}
                  disabled={loadingDmThread}
                  title="Refresh messages"
                  aria-label="Refresh messages"
                  className="p-1.5 rounded-lg hover:bg-[#E6D7C3]/60 dark:hover:bg-[#383028] text-[#6E665E] dark:text-[#A6998C] cursor-pointer transition disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingDmThread ? 'animate-spin' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={() => setIsOpen(false)}
                  title="Minimize chat"
                  aria-label="Minimize chat"
                  className="p-1.5 rounded-lg hover:bg-[#E6D7C3]/60 dark:hover:bg-[#383028] text-[#6E665E] dark:text-[#A6998C] cursor-pointer transition"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ) : (
            <div className="border-b border-[#E6D7C3] dark:border-[#383028] bg-[#FAF5EE]/90 dark:bg-[#241E18] shrink-0">
              <div className="px-3.5 pt-2.5 pb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-7 h-7 rounded-lg bg-[#FDF2F2] dark:bg-[#2D1A1A] border border-[#A83232]/25 flex items-center justify-center shrink-0">
                    <MessageCircle className="w-3.5 h-3.5 text-[#A83232] dark:text-[#E25D5D]" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <h3 className="text-xs font-heading font-bold text-[#332F2B] dark:text-[#F0E8DE] truncate">
                        Staff Chat
                      </h3>
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9px] font-bold bg-[#EBF3E3] dark:bg-[#1E2E17] text-[#455436] dark:text-[#9ED926] shrink-0">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#6DAE11] animate-pulse" />
                        {onlineCount > 0 ? `${onlineCount} online` : 'Live'}
                      </span>
                    </div>
                    <p className="text-[10px] text-[#6E665E] dark:text-[#A6998C] truncate">
                      Group &amp; Direct Messages
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      viewMode === 'group'
                        ? void loadGroupMessages(true)
                        : void loadDirectOverview(true)
                    }
                    disabled={viewMode === 'group' ? loadingGroup : loadingDirectory}
                    title="Refresh"
                    aria-label="Refresh chat"
                    className="p-1.5 rounded-lg hover:bg-[#E6D7C3]/60 dark:hover:bg-[#383028] text-[#6E665E] dark:text-[#A6998C] cursor-pointer transition disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${
                        (viewMode === 'group' ? loadingGroup : loadingDirectory)
                          ? 'animate-spin'
                          : ''
                      }`}
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsOpen(false)}
                    title="Minimize chat"
                    aria-label="Minimize chat"
                    className="p-1.5 rounded-lg hover:bg-[#E6D7C3]/60 dark:hover:bg-[#383028] text-[#6E665E] dark:text-[#A6998C] cursor-pointer transition"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Group vs Direct Tabs */}
              <div className="px-3 pb-2 flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setViewMode('group')}
                  className={`flex-1 py-1.5 px-2.5 rounded-lg text-[11px] font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer transition ${
                    viewMode === 'group'
                      ? 'bg-[#A83232] text-white shadow-2xs'
                      : 'bg-white/80 dark:bg-[#1E1914] text-[#6E665E] dark:text-[#A6998C] border border-[#E6D7C3] dark:border-[#383028] hover:text-[#332F2B]'
                  }`}
                >
                  <Users className="w-3.5 h-3.5" />
                  <span>Group Chat</span>
                  {unreadGroupCount > 0 && viewMode !== 'group' && (
                    <span className="px-1.5 py-0.2 rounded-full text-[9px] bg-[#E7B84B] text-[#332F2B] font-extrabold font-stat">
                      {unreadGroupCount}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('direct_list')}
                  className={`flex-1 py-1.5 px-2.5 rounded-lg text-[11px] font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer transition ${
                    viewMode === 'direct_list'
                      ? 'bg-[#A83232] text-white shadow-2xs'
                      : 'bg-white/80 dark:bg-[#1E1914] text-[#6E665E] dark:text-[#A6998C] border border-[#E6D7C3] dark:border-[#383028] hover:text-[#332F2B]'
                  }`}
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  <span>Direct</span>
                  {totalUnreadDm > 0 && (
                    <span className="px-1.5 py-0.2 rounded-full text-[9px] bg-[#E7B84B] text-[#332F2B] font-extrabold font-stat">
                      {totalUnreadDm > 99 ? '99+' : totalUnreadDm}
                    </span>
                  )}
                </button>
              </div>
            </div>
          )}

          {/* Body: Direct Contacts Picker OR Conversation Thread */}
          {viewMode === 'direct_list' ? (
            <div className="flex-1 flex flex-col min-h-0 bg-[#FAF5EE]/40 dark:bg-[#17130F]">
              <div className="p-2.5 border-b border-[#E6D7C3]/70 dark:border-[#383028] bg-white/70 dark:bg-[#1E1914] shrink-0">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[#8C8278] absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={dmSearch}
                    onChange={(e) => setDmSearch(e.target.value)}
                    placeholder="Search Librarian or SA..."
                    className="w-full rounded-lg border border-[#D6C3A9] dark:border-[#383028] bg-[#FAF5EE]/70 dark:bg-[#25201A] pl-8 pr-7 py-1.5 text-xs text-[#332F2B] dark:text-[#F0E8DE] placeholder-[#9A9086] focus:outline-none focus:border-[#A83232]"
                  />
                  {dmSearch && (
                    <button
                      type="button"
                      onClick={() => setDmSearch('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-[#8C8278] hover:text-[#332F2B] cursor-pointer"
                      aria-label="Clear search"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>

              <div className="flex-1 overflow-y-auto overscroll-contain divide-y divide-[#E6D7C3]/60 dark:divide-[#383028]/70">
                {loadingDirectory && mergedContacts.length === 0 ? (
                  <div className="h-full flex items-center justify-center text-xs text-[#6E665E] dark:text-[#A6998C]">
                    Loading staff...
                  </div>
                ) : mergedContacts.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-center px-4">
                    <Users className="w-7 h-7 text-[#C5B197] mb-1.5" />
                    <p className="text-xs font-bold text-[#332F2B] dark:text-[#F0E8DE]">
                      {dmSearch ? 'No matching staff found' : 'No other staff available'}
                    </p>
                    <p className="text-[11px] text-[#6E665E] dark:text-[#A6998C] mt-0.5">
                      Librarians and Student Assistants appear here for 1-on-1 chat.
                    </p>
                  </div>
                ) : (
                  mergedContacts.map((member) => {
                    const isOnline = Boolean(presenceMembers[member.id]);
                    const isLibrarian = member.role === 'librarian';
                    const preview = dmPreviews[member.id];
                    const unread = unreadDmByPeer[member.id] || 0;

                    return (
                      <button
                        key={member.id}
                        type="button"
                        onClick={() => void openDirectThread(member)}
                        className="w-full px-3 py-2.5 flex items-center justify-between gap-2.5 text-left hover:bg-[#FAF5EE] dark:hover:bg-[#241E18] cursor-pointer transition"
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <div className="relative w-8 h-8 rounded-full bg-[#FDF2F2] dark:bg-[#2D1A1A] border border-[#A83232]/25 flex items-center justify-center text-[11px] font-bold text-[#A83232] dark:text-[#F59E9E] shrink-0">
                            {getInitials(member.fullName)}
                            {isOnline && (
                              <span
                                title="Online"
                                className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[#6DAE11] border-2 border-white dark:border-[#1E1914]"
                              />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="text-xs font-bold text-[#332F2B] dark:text-[#F0E8DE] truncate">
                                {member.fullName}
                              </span>
                              <span
                                className={`px-1.5 py-0.2 rounded-full text-[9px] font-bold shrink-0 ${
                                  isLibrarian
                                    ? 'bg-[#FDF2F2] dark:bg-[#2D1A1A] text-[#A83232] dark:text-[#F59E9E]'
                                    : 'bg-[#EBF3E3] dark:bg-[#1E2E17] text-[#455436] dark:text-[#9ED926]'
                                }`}
                              >
                                {isLibrarian ? 'Librarian' : 'SA'}
                              </span>
                            </div>
                            <p className="text-[11px] text-[#6E665E] dark:text-[#A6998C] truncate mt-0.5">
                              {preview
                                ? `${preview.senderId === profile.id ? 'You: ' : ''}${preview.body}`
                                : isOnline
                                ? 'Online now'
                                : 'Tap to send a direct message'}
                            </p>
                          </div>
                        </div>

                        <div className="flex flex-col items-end gap-1 shrink-0">
                          {preview && (
                            <span className="text-[9px] font-stat text-[#8C8278] dark:text-[#A6998C]">
                              {formatChatTimePHT(preview.createdAt)}
                            </span>
                          )}
                          {unread > 0 && (
                            <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-[#E7B84B] text-[#332F2B] text-[9px] font-extrabold font-stat flex items-center justify-center">
                              {unread}
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          ) : (
            <>
              {/* Shared Message Thread View (Group Chat & 1-on-1 Direct Message) */}
              <div
                ref={scrollContainerRef}
                className="flex-1 overflow-y-auto overscroll-contain px-3 py-2.5 space-y-2.5 bg-[#FAF5EE]/40 dark:bg-[#17130F]"
              >
                {activeHasMore && (
                  <div className="flex justify-center pb-1">
                    <button
                      type="button"
                      onClick={() => void handleLoadOlder()}
                      disabled={activeLoadingOlder}
                      className="px-3 py-1 rounded-full border border-[#D6C3A9] dark:border-[#383028] bg-white dark:bg-[#241E18] hover:bg-[#FAF5EE] text-[10px] font-bold text-[#6E665E] dark:text-[#A6998C] inline-flex items-center gap-1 cursor-pointer transition disabled:opacity-50"
                    >
                      <ChevronUp className="w-3 h-3" />
                      <span>{activeLoadingOlder ? 'Loading...' : 'Load older messages'}</span>
                    </button>
                  </div>
                )}

                {activeLoadingInitial && activeThreadMessages.length === 0 ? (
                  <div className="h-full flex items-center justify-center text-xs text-[#6E665E] dark:text-[#A6998C]">
                    Loading messages...
                  </div>
                ) : activeThreadMessages.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-center px-4">
                    <MessageCircle className="w-7 h-7 text-[#C5B197] mb-1.5" />
                    <p className="text-xs font-bold text-[#332F2B] dark:text-[#F0E8DE]">
                      No messages yet
                    </p>
                    <p className="text-[11px] text-[#6E665E] dark:text-[#A6998C] mt-0.5">
                      {viewMode === 'direct_thread' && activeDmPeer
                        ? `Start a private conversation with ${activeDmPeer.fullName}.`
                        : 'Send a message to coordinate with Librarians and SAs.'}
                    </p>
                  </div>
                ) : (
                  activeThreadMessages.map((msg, idx) => {
                    const isSelf = msg.senderId === profile.id;
                    const prevDay =
                      idx > 0 ? formatChatDayLabelPHT(activeThreadMessages[idx - 1].createdAt) : '';
                    const curDay = formatChatDayLabelPHT(msg.createdAt);
                    const showDayDivider = curDay && curDay !== prevDay;
                    const isLibrarian = msg.senderRole === 'librarian';
                    const showSenderHeader = viewMode === 'group' && !isSelf;

                    return (
                      <React.Fragment key={msg.id}>
                        {showDayDivider && (
                          <div className="flex items-center justify-center py-0.5">
                            <span className="px-2.5 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-wider bg-[#EFE6D8] dark:bg-[#2B241D] text-[#6E665E] dark:text-[#A6998C]">
                              {curDay}
                            </span>
                          </div>
                        )}

                        <div className={`flex flex-col ${isSelf ? 'items-end' : 'items-start'}`}>
                          {showSenderHeader && (
                            <div className="flex items-center gap-1.5 mb-0.5 px-1 max-w-full">
                              <span className="text-[10px] font-bold text-[#332F2B] dark:text-[#F0E8DE] truncate">
                                {msg.senderName}
                              </span>
                              <span
                                className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[9px] font-bold shrink-0 ${
                                  isLibrarian
                                    ? 'bg-[#FDF2F2] dark:bg-[#2D1A1A] text-[#A83232] dark:text-[#F59E9E] border border-[#A83232]/25'
                                    : 'bg-[#EBF3E3] dark:bg-[#1E2E17] text-[#455436] dark:text-[#9ED926] border border-[#71865A]/30'
                                }`}
                              >
                                {isLibrarian ? (
                                  <ShieldCheck className="w-2.5 h-2.5" />
                                ) : (
                                  <UserCheck className="w-2.5 h-2.5" />
                                )}
                                {isLibrarian ? 'Librarian' : 'SA'}
                              </span>
                            </div>
                          )}

                          <div
                            className={`max-w-[84%] rounded-2xl px-3 py-2 text-xs leading-relaxed shadow-2xs ${
                              isSelf
                                ? 'bg-[#A83232] text-white rounded-br-sm'
                                : 'bg-white dark:bg-[#241E18] text-[#332F2B] dark:text-[#F0E8DE] border border-[#E6D7C3] dark:border-[#383028] rounded-bl-sm'
                            }`}
                          >
                            <p className="whitespace-pre-wrap break-words">{msg.body}</p>
                            <p
                              className={`text-[9px] mt-1 text-right ${
                                isSelf
                                  ? 'text-white/75'
                                  : 'text-[#8C8278] dark:text-[#A6998C]'
                              }`}
                            >
                              {formatChatTimePHT(msg.createdAt)}
                            </p>
                          </div>
                        </div>
                      </React.Fragment>
                    );
                  })
                )}
              </div>

              {/* Inline Error / Rate-limit Pill */}
              {errorText && (
                <div className="px-3 py-1.5 bg-[#FDF2F2] dark:bg-[#2D1A1A] border-t border-[#E8BABA] dark:border-[#5C2A2A] text-[11px] font-semibold text-[#A83232] dark:text-[#F59E9E] flex items-center justify-between gap-2 shrink-0">
                  <span className="truncate">{errorText}</span>
                  <button
                    type="button"
                    onClick={() => setErrorText(null)}
                    className="opacity-70 hover:opacity-100 cursor-pointer shrink-0"
                    aria-label="Dismiss error"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              )}

              {/* Composer */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSend();
                }}
                className="p-2.5 border-t border-[#E6D7C3] dark:border-[#383028] bg-white dark:bg-[#1E1914] flex items-end gap-2 shrink-0"
              >
                <div className="flex-1 min-w-0 relative">
                  <textarea
                    ref={inputRef}
                    rows={1}
                    value={draft}
                    maxLength={STAFF_CHAT_MAX_LENGTH}
                    onChange={(e) => {
                      setDraft(e.target.value);
                      if (errorText) setErrorText(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void handleSend();
                      }
                    }}
                    placeholder={
                      viewMode === 'direct_thread' && activeDmPeer
                        ? `Message ${activeDmPeer.fullName.split(' ')[0]}...`
                        : 'Message group chat...'
                    }
                    className="w-full resize-none rounded-xl border border-[#D6C3A9] dark:border-[#383028] bg-[#FAF5EE]/70 dark:bg-[#25201A] px-3 py-2 text-xs text-[#332F2B] dark:text-[#F0E8DE] placeholder-[#9A9086] focus:outline-none focus:border-[#A83232] max-h-20 overflow-y-auto"
                  />
                  {draft.length >= 400 && (
                    <span className="absolute right-2 bottom-1 text-[9px] font-stat text-[#8C8278]">
                      {draft.length}/{STAFF_CHAT_MAX_LENGTH}
                    </span>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={!draft.trim() || sending}
                  aria-label="Send message"
                  className="h-9 w-9 rounded-xl bg-[#A83232] hover:bg-[#8E2828] disabled:bg-[#C99B9B] dark:disabled:bg-[#5C3A3A] text-white flex items-center justify-center shrink-0 cursor-pointer disabled:cursor-not-allowed transition shadow-xs"
                >
                  <Send className="w-4 h-4" />
                </button>
              </form>
            </>
          )}

          {/* Subtle drag tip */}
          <div className="px-3 py-1 bg-[#FAF5EE]/70 dark:bg-[#241E18] border-t border-[#E6D7C3]/50 dark:border-[#383028]/60 flex items-center justify-between text-[9px] text-[#8C8278] dark:text-[#A6998C] shrink-0">
            <span className="inline-flex items-center gap-1">
              <GripHorizontal className="w-3 h-3" />
              Drag chat button to move
            </span>
            <span>
              {getInitials(profile.full_name)} •{' '}
              {viewMode === 'direct_thread' ? 'Private DM' : 'Ready'}
            </span>
          </div>
        </div>
      )}
    </>,
    document.body
  );
};
