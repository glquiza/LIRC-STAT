import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronUp,
  GripHorizontal,
  MessageCircle,
  RefreshCw,
  Send,
  ShieldCheck,
  UserCheck,
  X,
} from 'lucide-react';
import { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { UserProfile } from '../types/lirc';
import {
  fetchLatestStaffChatMessages,
  fetchOlderStaffChatMessages,
  formatChatDayLabelPHT,
  formatChatTimePHT,
  invalidateStaffChatCache,
  mergeChatMessages,
  readChatCache,
  sendStaffChatMessage,
  STAFF_CHAT_BROADCAST_CHANNEL,
  STAFF_CHAT_MAX_LENGTH,
  STAFF_CHAT_REALTIME_CHANNEL,
  StaffChatMessage,
  writeChatCache,
} from '../utils/staffChat';

interface FloatingStaffChatProps {
  profile: UserProfile;
}

interface HeadPosition {
  x: number;
  y: number;
}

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
  const [headPos, setHeadPos] = useState<HeadPosition>(() => getInitialHeadPosition());
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [viewport, setViewport] = useState<{ w: number; h: number }>(() =>
    typeof window !== 'undefined'
      ? { w: window.innerWidth, h: window.innerHeight }
      : { w: 1280, h: 800 }
  );

  const [messages, setMessages] = useState<StaffChatMessage[]>(() => readChatCache());
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [loadingInitial, setLoadingInitial] = useState<boolean>(false);
  const [loadingOlder, setLoadingOlder] = useState<boolean>(false);
  const [sending, setSending] = useState<boolean>(false);
  const [draft, setDraft] = useState<string>('');
  const [errorText, setErrorText] = useState<string | null>(null);
  const [unreadCount, setUnreadCount] = useState<number>(0);

  const isOpenRef = useRef<boolean>(isOpen);
  isOpenRef.current = isOpen;
  const hasLoadedOnceRef = useRef<boolean>(false);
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

  const receiveIncomingMessage = useCallback(
    (msg: StaffChatMessage) => {
      let wasAdded = false;
      setMessages((prev) => {
        if (prev.some((m) => m.id === msg.id)) return prev;
        wasAdded = true;
        const merged = mergeChatMessages(prev, [msg]);
        writeChatCache(merged);
        return merged;
      });

      if (!wasAdded) return;

      if (!isOpenRef.current && msg.senderId !== profile.id) {
        setUnreadCount((c) => Math.min(99, c + 1));
      } else if (isOpenRef.current) {
        const el = scrollContainerRef.current;
        const nearBottom =
          !el || el.scrollHeight - el.scrollTop - el.clientHeight < 120;
        if (nearBottom || msg.senderId === profile.id) {
          scrollToBottom(true);
        }
      }
    },
    [profile.id, scrollToBottom]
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
      config: { broadcast: { self: false } },
    });
    channelRef.current = ch;

    ch.on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'staff_chat_messages' },
      (payload) => {
        if (!active || !payload?.new) return;
        const row: any = payload.new;
        const mapped: StaffChatMessage = {
          id: String(row.id),
          numericId: Number.isFinite(Number(row.id)) ? Number(row.id) : undefined,
          senderId: String(row.sender_id || ''),
          senderName: String(row.sender_name || 'Library Staff'),
          senderRole: row.sender_role === 'librarian' ? 'librarian' : 'student_assistant',
          body: String(row.body || ''),
          createdAt: String(row.created_at || new Date().toISOString()),
        };
        receiveIncomingRef.current(mapped);
      }
    )
      .on('broadcast', { event: 'chat_message' }, ({ payload }) => {
        if (!active || !payload?.message) return;
        receiveIncomingRef.current(payload.message as StaffChatMessage);
      })
      .subscribe();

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
  }, [profile?.id]);

  const loadLatestMessages = useCallback(
    async (forceFresh = false) => {
      setLoadingInitial(true);
      try {
        const res = await fetchLatestStaffChatMessages(supabase, { forceFresh });
        setMessages((prev) =>
          forceFresh ? res.messages : mergeChatMessages(prev, res.messages)
        );
        setHasMore(res.hasMore);
        hasLoadedOnceRef.current = true;
        scrollToBottom(false);
      } finally {
        setLoadingInitial(false);
      }
    },
    [scrollToBottom]
  );

  // Lazy-load ONLY when the chat box is opened for the first time
  useEffect(() => {
    if (!isOpen) return;
    setUnreadCount(0);
    setErrorText(null);
    if (!hasLoadedOnceRef.current) {
      void loadLatestMessages(false);
    } else {
      scrollToBottom(false);
    }
    const focusTimer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 80);
    return () => window.clearTimeout(focusTimer);
  }, [isOpen, loadLatestMessages, scrollToBottom]);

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

  const handleLoadOlder = async () => {
    const oldestNumeric = messages.find((m) => m.numericId !== undefined)?.numericId;
    if (oldestNumeric === undefined || loadingOlder) return;

    const el = scrollContainerRef.current;
    const prevScrollHeight = el?.scrollHeight || 0;

    setLoadingOlder(true);
    try {
      const res = await fetchOlderStaffChatMessages(supabase, oldestNumeric);
      if (res.messages.length > 0) {
        setMessages((prev) => mergeChatMessages(res.messages, prev));
        requestAnimationFrame(() => {
          if (el) {
            el.scrollTop += el.scrollHeight - prevScrollHeight;
          }
        });
      }
      setHasMore(res.hasMore);
    } finally {
      setLoadingOlder(false);
    }
  };

  const handleSend = async () => {
    const text = draft.trim();
    if (!text || sending) return;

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
      const res = await sendStaffChatMessage(supabase, profile, text);
      if (!res.message) {
        setErrorText(res.errorText || 'Could not send message.');
        return;
      }

      setDraft('');
      receiveIncomingMessage(res.message);

      // Push instant broadcast for zero-latency delivery alongside DB persistence
      const ch = channelRef.current;
      if (ch && ch.state === 'joined') {
        void ch.send({
          type: 'broadcast',
          event: 'chat_message',
          payload: { message: res.message },
        });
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
    const boxH = Math.min(470, viewport.h - HEAD_SIZE - EDGE_MARGIN * 3);

    const openLeft = headPos.x + HEAD_SIZE / 2 > viewport.w / 2;
    const rawLeft = openLeft ? headPos.x + HEAD_SIZE - boxW : headPos.x;
    const left = Math.min(viewport.w - boxW - EDGE_MARGIN, Math.max(EDGE_MARGIN, rawLeft));

    const openAbove = headPos.y >= boxH + EDGE_MARGIN * 2 || headPos.y > viewport.h / 2;
    const rawTop = openAbove ? headPos.y - boxH - 10 : headPos.y + HEAD_SIZE + 10;
    const top = Math.min(viewport.h - boxH - EDGE_MARGIN, Math.max(EDGE_MARGIN, rawTop));

    return { left, top, width: boxW, height: boxH };
  }, [headPos.x, headPos.y, viewport.w, viewport.h]);

  if (!profile?.id || typeof document === 'undefined') return null;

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
        {isOpen ? (
          <X className="w-5 h-5" />
        ) : (
          <MessageCircle className="w-5 h-5" />
        )}

        {/* Unread Message Badge */}
        {!isOpen && unreadCount > 0 && (
          <span className="absolute -top-1 -right-1 min-w-[20px] h-5 px-1.5 rounded-full bg-[#E7B84B] text-[#332F2B] text-[10px] font-extrabold font-stat border-2 border-white dark:border-[#1E1914] flex items-center justify-center shadow-xs">
            {unreadCount > 99 ? '99+' : unreadCount}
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
          <div className="px-3.5 py-2.5 border-b border-[#E6D7C3] dark:border-[#383028] bg-[#FAF5EE]/90 dark:bg-[#241E18] flex items-center justify-between gap-2 shrink-0">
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
                    Live
                  </span>
                </div>
                <p className="text-[10px] text-[#6E665E] dark:text-[#A6998C] truncate">
                  Librarians & Student Assistants
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => void loadLatestMessages(true)}
                disabled={loadingInitial}
                title="Refresh messages"
                aria-label="Refresh messages"
                className="p-1.5 rounded-lg hover:bg-[#E6D7C3]/60 dark:hover:bg-[#383028] text-[#6E665E] dark:text-[#A6998C] cursor-pointer transition disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingInitial ? 'animate-spin' : ''}`} />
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

          {/* Messages List */}
          <div
            ref={scrollContainerRef}
            className="flex-1 overflow-y-auto overscroll-contain px-3 py-2.5 space-y-2.5 bg-[#FAF5EE]/40 dark:bg-[#17130F]"
          >
            {hasMore && (
              <div className="flex justify-center pb-1">
                <button
                  type="button"
                  onClick={() => void handleLoadOlder()}
                  disabled={loadingOlder}
                  className="px-3 py-1 rounded-full border border-[#D6C3A9] dark:border-[#383028] bg-white dark:bg-[#241E18] hover:bg-[#FAF5EE] text-[10px] font-bold text-[#6E665E] dark:text-[#A6998C] inline-flex items-center gap-1 cursor-pointer transition disabled:opacity-50"
                >
                  <ChevronUp className="w-3 h-3" />
                  <span>{loadingOlder ? 'Loading...' : 'Load older messages'}</span>
                </button>
              </div>
            )}

            {loadingInitial && messages.length === 0 ? (
              <div className="h-full flex items-center justify-center text-xs text-[#6E665E] dark:text-[#A6998C]">
                Loading chat...
              </div>
            ) : messages.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-center px-4">
                <MessageCircle className="w-7 h-7 text-[#C5B197] mb-1.5" />
                <p className="text-xs font-bold text-[#332F2B] dark:text-[#F0E8DE]">
                  No messages yet
                </p>
                <p className="text-[11px] text-[#6E665E] dark:text-[#A6998C] mt-0.5">
                  Send a message to coordinate with Librarians and SAs.
                </p>
              </div>
            ) : (
              messages.map((msg, idx) => {
                const isSelf = msg.senderId === profile.id;
                const prevDay = idx > 0 ? formatChatDayLabelPHT(messages[idx - 1].createdAt) : '';
                const curDay = formatChatDayLabelPHT(msg.createdAt);
                const showDayDivider = curDay && curDay !== prevDay;
                const isLibrarian = msg.senderRole === 'librarian';

                return (
                  <React.Fragment key={msg.id}>
                    {showDayDivider && (
                      <div className="flex items-center justify-center py-0.5">
                        <span className="px-2.5 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-wider bg-[#EFE6D8] dark:bg-[#2B241D] text-[#6E665E] dark:text-[#A6998C]">
                          {curDay}
                        </span>
                      </div>
                    )}

                    <div
                      className={`flex flex-col ${
                        isSelf ? 'items-end' : 'items-start'
                      }`}
                    >
                      {!isSelf && (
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
                placeholder="Type a message..."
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

          {/* Subtle drag tip */}
          <div className="px-3 py-1 bg-[#FAF5EE]/70 dark:bg-[#241E18] border-t border-[#E6D7C3]/50 dark:border-[#383028]/60 flex items-center justify-between text-[9px] text-[#8C8278] dark:text-[#A6998C] shrink-0">
            <span className="inline-flex items-center gap-1">
              <GripHorizontal className="w-3 h-3" />
              Drag chat button to move
            </span>
            <span>{getInitials(profile.full_name)} • Ready</span>
          </div>
        </div>
      )}
    </>,
    document.body
  );
};
