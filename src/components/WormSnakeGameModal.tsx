import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Award,
  Medal,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Trophy,
  X,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { UserProfile } from '../types/lirc';
import {
  fetchWormLeaderboard,
  getPersonalStoredHighScore,
  savePersonalStoredHighScore,
  submitWormHighScore,
  WormLeaderboardEntry,
} from '../utils/wormLeaderboard';

interface WormSnakeGameModalProps {
  isOpen: boolean;
  onClose: () => void;
  onBack?: () => void;
  profile?: UserProfile;
}

interface GridPoint {
  x: number;
  y: number;
}

type Direction = 'UP' | 'DOWN' | 'LEFT' | 'RIGHT';
type GameStatus = 'ready' | 'playing' | 'paused' | 'gameover';

const GRID_SIZE = 18;

const INITIAL_SNAKE: GridPoint[] = [
  { x: 6, y: 9 },
  { x: 5, y: 9 },
  { x: 4, y: 9 },
];

const INITIAL_DIRECTION: Direction = 'RIGHT';

const OPPOSITE_DIR: Record<Direction, Direction> = {
  UP: 'DOWN',
  DOWN: 'UP',
  LEFT: 'RIGHT',
  RIGHT: 'LEFT',
};

const DIR_DELTA: Record<Direction, GridPoint> = {
  UP: { x: 0, y: -1 },
  DOWN: { x: 0, y: 1 },
  LEFT: { x: -1, y: 0 },
  RIGHT: { x: 1, y: 0 },
};

function spawnFood(occupied: GridPoint[]): GridPoint {
  const occupiedKeys = new Set(occupied.map((p) => `${p.x},${p.y}`));
  const available: GridPoint[] = [];
  for (let y = 0; y < GRID_SIZE; y++) {
    for (let x = 0; x < GRID_SIZE; x++) {
      if (!occupiedKeys.has(`${x},${y}`)) {
        available.push({ x, y });
      }
    }
  }
  if (available.length === 0) return { x: 0, y: 0 };
  return available[Math.floor(Math.random() * available.length)];
}

export const WormSnakeGameModal: React.FC<WormSnakeGameModalProps> = ({
  isOpen,
  onClose,
  onBack,
  profile,
}) => {
  const [snake, setSnake] = useState<GridPoint[]>(INITIAL_SNAKE);
  const [food, setFood] = useState<GridPoint>(() => spawnFood(INITIAL_SNAKE));
  const [direction, setDirection] = useState<Direction>(INITIAL_DIRECTION);
  const [status, setStatus] = useState<GameStatus>('ready');
  const [score, setScore] = useState<number>(0);
  const [highScore, setHighScore] = useState<number>(() =>
    getPersonalStoredHighScore(profile?.id)
  );
  const [beatHighScore, setBeatHighScore] = useState<boolean>(false);

  // Leaderboard state
  const [showLeaderboard, setShowLeaderboard] = useState<boolean>(false);
  const [leaderboardEntries, setLeaderboardEntries] = useState<WormLeaderboardEntry[]>([]);
  const [loadingLeaderboard, setLoadingLeaderboard] = useState<boolean>(false);

  const dirQueueRef = useRef<Direction[]>([]);
  const currentDirRef = useRef<Direction>(INITIAL_DIRECTION);
  const snakeRef = useRef<GridPoint[]>(INITIAL_SNAKE);
  const foodRef = useRef<GridPoint>(food);
  const scoreRef = useRef<number>(0);
  const highScoreRef = useRef<number>(highScore);
  const persistedHighScoreRef = useRef<number>(highScore);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  const loadLeaderboard = useCallback(async () => {
    setLoadingLeaderboard(true);
    try {
      const ranked = await fetchWormLeaderboard(supabase, profile);
      setLeaderboardEntries(ranked);
      if (profile?.id) {
        const selfEntry = ranked.find((e) => e.userId === profile.id);
        if (selfEntry && selfEntry.highestScore > persistedHighScoreRef.current) {
          persistedHighScoreRef.current = selfEntry.highestScore;
        }
        if (selfEntry && selfEntry.highestScore > highScoreRef.current) {
          highScoreRef.current = selfEntry.highestScore;
          setHighScore(selfEntry.highestScore);
        }
      }
    } finally {
      setLoadingLeaderboard(false);
    }
  }, [profile]);

  const flushHighScoreIfNeeded = useCallback(
    (refreshLeaderboardAfter = false) => {
      const best = highScoreRef.current;
      if (best > 0 && best > persistedHighScoreRef.current) {
        persistedHighScoreRef.current = best;
        void submitWormHighScore(supabase, profile, best).then(() => {
          if (refreshLeaderboardAfter) {
            void loadLeaderboard();
          }
        });
      }
    },
    [profile, loadLeaderboard]
  );

  const resetGame = useCallback(
    (autoStart = false) => {
      flushHighScoreIfNeeded(false);
      const freshSnake = [...INITIAL_SNAKE];
      const freshFood = spawnFood(freshSnake);
      snakeRef.current = freshSnake;
      foodRef.current = freshFood;
      scoreRef.current = 0;
      currentDirRef.current = INITIAL_DIRECTION;
      dirQueueRef.current = [];
      setSnake(freshSnake);
      setFood(freshFood);
      setDirection(INITIAL_DIRECTION);
      setScore(0);
      setBeatHighScore(false);
      setStatus(autoStart ? 'playing' : 'ready');
    },
    [flushHighScoreIfNeeded]
  );

  // Reset board & sync high scores cleanly each time the modal opens
  useEffect(() => {
    if (isOpen) {
      const storedBest = getPersonalStoredHighScore(profile?.id);
      highScoreRef.current = storedBest;
      persistedHighScoreRef.current = storedBest;
      setHighScore(storedBest);
      setShowLeaderboard(false);
      resetGame(false);
      loadLeaderboard();
    } else {
      flushHighScoreIfNeeded(false);
    }
  }, [isOpen, profile?.id, resetGame, loadLeaderboard, flushHighScoreIfNeeded]);

  const queueDirection = useCallback(
    (nextDir: Direction) => {
      if (showLeaderboard || status === 'gameover') return;
      if (status === 'ready') {
        if (nextDir !== OPPOSITE_DIR[INITIAL_DIRECTION]) {
          dirQueueRef.current = [nextDir];
        }
        setStatus('playing');
        return;
      }
      if (status === 'paused') {
        setStatus('playing');
      }

      const lastPlanned =
        dirQueueRef.current.length > 0
          ? dirQueueRef.current[dirQueueRef.current.length - 1]
          : currentDirRef.current;

      if (nextDir === lastPlanned || nextDir === OPPOSITE_DIR[lastPlanned]) {
        return;
      }
      if (dirQueueRef.current.length < 2) {
        dirQueueRef.current.push(nextDir);
      }
    },
    [showLeaderboard, status]
  );

  // Keyboard controls: W/A/S/D & Arrow keys, Space to start/pause/restart, Escape to close
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const key = e.key;
      if (key === 'Escape') {
        e.preventDefault();
        if (showLeaderboard) {
          setShowLeaderboard(false);
        } else {
          onClose();
        }
        return;
      }

      if (showLeaderboard) return;

      if (key === 'ArrowUp' || key === 'w' || key === 'W') {
        e.preventDefault();
        queueDirection('UP');
      } else if (key === 'ArrowDown' || key === 's' || key === 'S') {
        e.preventDefault();
        queueDirection('DOWN');
      } else if (key === 'ArrowLeft' || key === 'a' || key === 'A') {
        e.preventDefault();
        queueDirection('LEFT');
      } else if (key === 'ArrowRight' || key === 'd' || key === 'D') {
        e.preventDefault();
        queueDirection('RIGHT');
      } else if (key === ' ' || key === 'Enter') {
        e.preventDefault();
        if (status === 'ready') setStatus('playing');
        else if (status === 'playing') setStatus('paused');
        else if (status === 'paused') setStatus('playing');
        else if (status === 'gameover') resetGame(true);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose, queueDirection, resetGame, showLeaderboard, status]);

  // Core Snake Game Loop
  useEffect(() => {
    if (!isOpen || showLeaderboard || status !== 'playing') return;

    const speedMs = Math.max(80, 140 - Math.floor(score / 2) * 4);
    const timer = window.setInterval(() => {
      const nextDir = dirQueueRef.current.shift() || currentDirRef.current;
      currentDirRef.current = nextDir;
      setDirection(nextDir);

      const prevSnake = snakeRef.current;
      const currentFood = foodRef.current;
      const head = prevSnake[0];
      const delta = DIR_DELTA[nextDir];
      const nextHead: GridPoint = { x: head.x + delta.x, y: head.y + delta.y };

      // Wall collision check
      if (
        nextHead.x < 0 ||
        nextHead.x >= GRID_SIZE ||
        nextHead.y < 0 ||
        nextHead.y >= GRID_SIZE
      ) {
        setStatus('gameover');
        flushHighScoreIfNeeded(true);
        return;
      }

      const ateFood = nextHead.x === currentFood.x && nextHead.y === currentFood.y;
      const bodyToCheck = ateFood ? prevSnake : prevSnake.slice(0, -1);
      const hitSelf = bodyToCheck.some((seg) => seg.x === nextHead.x && seg.y === nextHead.y);
      if (hitSelf) {
        setStatus('gameover');
        flushHighScoreIfNeeded(true);
        return;
      }

      const nextSnake = ateFood ? [nextHead, ...prevSnake] : [nextHead, ...prevSnake.slice(0, -1)];
      snakeRef.current = nextSnake;
      setSnake(nextSnake);

      if (ateFood) {
        const nextScore = scoreRef.current + 1;
        scoreRef.current = nextScore;
        setScore(nextScore);

        if (nextScore > highScoreRef.current) {
          highScoreRef.current = nextScore;
          setHighScore(nextScore);
          setBeatHighScore(true);
          savePersonalStoredHighScore(nextScore, profile?.id);
        }

        const nextFood = spawnFood(nextSnake);
        foodRef.current = nextFood;
        setFood(nextFood);
      }
    }, speedMs);

    return () => window.clearInterval(timer);
  }, [isOpen, showLeaderboard, status, score, profile?.id, flushHighScoreIfNeeded]);

  const handleToggleLeaderboard = () => {
    if (!showLeaderboard) {
      if (status === 'playing') {
        setStatus('paused');
      }
      flushHighScoreIfNeeded(false);
      setShowLeaderboard(true);
      loadLeaderboard();
    } else {
      setShowLeaderboard(false);
    }
  };

  const handleBoardTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    touchStartRef.current = { x: t.clientX, y: t.clientY };
  };

  const handleBoardTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!touchStartRef.current || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - touchStartRef.current.x;
    const dy = t.clientY - touchStartRef.current.y;
    const threshold = 18;
    if (Math.abs(dx) < threshold && Math.abs(dy) < threshold) return;

    if (Math.abs(dx) > Math.abs(dy)) {
      queueDirection(dx > 0 ? 'RIGHT' : 'LEFT');
    } else {
      queueDirection(dy > 0 ? 'DOWN' : 'UP');
    }
    touchStartRef.current = { x: t.clientX, y: t.clientY };
  };

  const handleBoardTouchEnd = () => {
    touchStartRef.current = null;
  };

  if (!isOpen || typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[9999] bg-[#332F2B]/70 dark:bg-black/80 backdrop-blur-[2px] flex items-center justify-center p-2.5 sm:p-4 overscroll-contain animate-literary-fade"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[480px] bg-[#FFFFFF] dark:bg-[#1E1914] rounded-2xl border border-[#E6D7C3] dark:border-[#383028] shadow-2xl overflow-hidden max-h-[94dvh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Worm Snake Game"
      >
        <div className="h-1.5 w-full bg-gradient-to-r from-[#B8E638] via-[#6DAE11] to-[#A83232] shrink-0" />

        {/* Header */}
        <div className="px-3.5 sm:px-5 py-2.5 sm:py-3.5 border-b border-[#E6D7C3] dark:border-[#383028] flex items-center justify-between gap-2 bg-[#FAF5EE]/80 dark:bg-[#241E18] shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {onBack && (
              <button
                type="button"
                onClick={() => {
                  flushHighScoreIfNeeded(false);
                  onBack();
                }}
                className="p-1.5 rounded-lg hover:bg-[#E6D7C3]/60 dark:hover:bg-[#383028] text-[#6E665E] dark:text-[#A6998C] cursor-pointer transition shrink-0"
                aria-label="Back to Mini-Games"
                title="Back to Mini-Games"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            )}
            <div className="w-8 h-8 rounded-xl bg-[#F1F5EE] dark:bg-[#1A2616] border border-[#71865A]/40 flex items-center justify-center shrink-0">
              <svg width="18" height="12" viewBox="0 0 24 14" fill="none">
                <circle cx="4.5" cy="7.5" r="2.8" fill="#B8E638" />
                <circle cx="9.5" cy="7" r="3.1" fill="#9ED926" />
                <circle cx="14.5" cy="7.2" r="3" fill="#84C419" />
                <ellipse cx="19.2" cy="7.2" rx="3.5" ry="3.1" fill="#6DAE11" />
                <circle cx="20.6" cy="6.2" r="0.8" fill="#FAF5EE" />
                <circle cx="20.85" cy="6.2" r="0.4" fill="#1E1914" />
              </svg>
            </div>
            <div className="min-w-0">
              <h3 className="text-xs sm:text-sm font-heading font-bold text-[#332F2B] dark:text-[#F0E8DE] leading-snug truncate">
                Library Worm
              </h3>
              <p className="text-[10px] sm:text-[11px] text-[#6E665E] dark:text-[#A6998C] leading-snug truncate">
                {showLeaderboard ? 'SA High Scores' : 'Snake Game'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleToggleLeaderboard}
              className={`px-2 sm:px-2.5 py-1.5 rounded-xl text-[11px] font-bold inline-flex items-center gap-1 sm:gap-1.5 border cursor-pointer transition shadow-2xs ${
                showLeaderboard
                  ? 'bg-[#A83232] text-white border-[#A83232]'
                  : 'bg-[#FEF9EC] dark:bg-[#2A2212] text-[#7D5B06] dark:text-[#F5D075] border-[#E7B84B]/60 hover:bg-[#F5EBDD]'
              }`}
              title={showLeaderboard ? 'Back to Snake Game' : 'View Student Assistants Leaderboard'}
            >
              <Trophy className="w-3.5 h-3.5" />
              <span>{showLeaderboard ? 'Game' : 'Leaderboard'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-[#E6D7C3]/60 dark:hover:bg-[#383028] text-[#6E665E] dark:text-[#A6998C] cursor-pointer transition"
              aria-label="Close Snake Game"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="overflow-y-auto overscroll-contain flex-1">
          {/* Scores Bar */}
          <div className="px-3.5 sm:px-5 pt-2.5 sm:pt-3.5 pb-1.5 sm:pb-2 grid grid-cols-2 gap-2 sm:gap-2.5">
            <div className="px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-xl bg-[#FAF5EE] dark:bg-[#25201A] border border-[#E6D7C3] dark:border-[#383028] flex items-center justify-between gap-1.5">
              <span className="text-[10px] sm:text-[11px] font-semibold text-[#6E665E] dark:text-[#A6998C] uppercase tracking-wider">
                Current
              </span>
              <span className="text-sm sm:text-base font-stat font-extrabold text-[#332F2B] dark:text-[#FFFFFF]">
                {score}
              </span>
            </div>

            <div className="px-2.5 sm:px-3 py-1.5 sm:py-2 rounded-xl bg-[#FEF9EC] dark:bg-[#2A2212] border border-[#E7B84B]/50 flex items-center justify-between gap-1.5">
              <span className="text-[10px] sm:text-[11px] font-semibold text-[#7D5B06] dark:text-[#F5D075] uppercase tracking-wider flex items-center gap-1">
                <Trophy className="w-3 h-3 sm:w-3.5 sm:h-3.5 text-[#E7B84B] shrink-0" />
                <span>Highest</span>
              </span>
              <span className="text-sm sm:text-base font-stat font-extrabold text-[#7D5B06] dark:text-[#F5D075]">
                {highScore}
              </span>
            </div>
          </div>

          {showLeaderboard ? (
          /* ================================================================
             STUDENT ASSISTANTS LEADERBOARD VIEW
          ================================================================ */
          <div className="px-4 sm:px-5 py-2.5 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Award className="w-4 h-4 text-[#A83232] dark:text-[#E25D5D]" />
                <h4 className="text-xs font-heading font-bold uppercase tracking-wider text-[#332F2B] dark:text-[#F0E8DE]">
                  Student Assistants Ranking
                </h4>
              </div>
              <button
                type="button"
                disabled={loadingLeaderboard}
                onClick={loadLeaderboard}
                className="px-2.5 py-1 rounded-lg border border-[#D6C3A9] dark:border-[#383028] bg-[#FAF5EE] dark:bg-[#25201A] hover:bg-[#EFE6D8] text-[11px] font-semibold text-[#332F2B] dark:text-[#F0E8DE] inline-flex items-center gap-1 cursor-pointer transition disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${loadingLeaderboard ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>

            <div className="rounded-2xl border border-[#E6D7C3] dark:border-[#383028] bg-[#FAF5EE]/50 dark:bg-[#171310] overflow-hidden max-h-[300px] overflow-y-auto divide-y divide-[#E6D7C3]/60 dark:divide-[#383028]">
              {loadingLeaderboard && leaderboardEntries.length === 0 ? (
                <div className="py-10 text-center text-xs text-[#6E665E] dark:text-[#A6998C]">
                  <RefreshCw className="w-5 h-5 animate-spin mx-auto text-[#A83232] mb-2" />
                  Loading rankings...
                </div>
              ) : leaderboardEntries.length === 0 ? (
                <div className="py-10 text-center text-xs text-[#6E665E] dark:text-[#A6998C]">
                  No Student Assistant scores recorded yet. Play to claim #1!
                </div>
              ) : (
                leaderboardEntries.map((entry, idx) => {
                  const rank = idx + 1;
                  const isSelf = Boolean(profile?.id && entry.userId === profile.id);
                  return (
                    <div
                      key={entry.userId}
                      className={`px-3.5 py-2.5 flex items-center justify-between gap-3 ${
                        isSelf
                          ? 'bg-[#FEF9EC]/85 dark:bg-[#2A2212]/70'
                          : 'bg-white/80 dark:bg-[#1B1714]'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          className={`w-7 h-7 rounded-lg font-stat font-extrabold text-xs flex items-center justify-center shrink-0 border ${
                            rank === 1
                              ? 'bg-[#FEF3C7] text-[#92400E] border-[#F59E0B]/60'
                              : rank === 2
                              ? 'bg-[#F3F4F6] text-[#374151] border-[#9CA3AF]/60'
                              : rank === 3
                              ? 'bg-[#FFEDD5] text-[#9A3412] border-[#EA580C]/50'
                              : 'bg-[#FAF5EE] dark:bg-[#25201A] text-[#6E665E] dark:text-[#A6998C] border-[#E6D7C3] dark:border-[#383028]'
                          }`}
                        >
                          {rank <= 3 ? <Medal className="w-3.5 h-3.5" /> : `#${rank}`}
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-xs font-bold text-[#332F2B] dark:text-[#F0E8DE] truncate">
                              {entry.fullName}
                            </span>
                            {isSelf && (
                              <span className="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-[#6DAE11]/20 text-[#455436] dark:text-[#B8E638] border border-[#6DAE11]/40">
                                You
                              </span>
                            )}
                          </div>
                          {entry.staffCode && (
                            <span className="text-[10px] font-mono text-[#6E665E] dark:text-[#A6998C]">
                              {entry.staffCode}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <span className="font-stat font-extrabold text-sm text-[#A83232] dark:text-[#F5D075]">
                          {entry.highestScore}
                        </span>
                        <span className="block text-[9px] uppercase tracking-wider text-[#6E665E] dark:text-[#A6998C]">
                          pts
                        </span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <div className="pt-1 pb-2 flex items-center justify-end">
              <button
                type="button"
                onClick={() => setShowLeaderboard(false)}
                className="px-4 py-2 rounded-xl bg-[#6DAE11] hover:bg-[#5B940D] text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-2xs cursor-pointer transition"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>Back to Game</span>
              </button>
            </div>
          </div>
        ) : (
          /* ================================================================
             PLAYABLE SNAKE GAME BOARD VIEW
          ================================================================ */
          <>
            {/* Game Board (supports Touch Swipe & Keyboard) */}
            <div className="px-3.5 sm:px-5 py-1.5 sm:py-2 flex flex-col items-center">
              <div
                onTouchStart={handleBoardTouchStart}
                onTouchMove={handleBoardTouchMove}
                onTouchEnd={handleBoardTouchEnd}
                className="relative w-full max-w-[min(80vw,300px)] sm:max-w-[330px] aspect-square rounded-2xl bg-[#F7F1E7] dark:bg-[#14110E] border-2 border-[#D6C3A9] dark:border-[#3D3329] shadow-inner overflow-hidden touch-none select-none"
              >
                {/* Subtle academic grid */}
                <div
                  className="w-full h-full grid"
                  style={{
                    gridTemplateColumns: `repeat(${GRID_SIZE}, minmax(0, 1fr))`,
                    gridTemplateRows: `repeat(${GRID_SIZE}, minmax(0, 1fr))`,
                  }}
                >
                  {Array.from({ length: GRID_SIZE * GRID_SIZE }).map((_, idx) => {
                    const x = idx % GRID_SIZE;
                    const y = Math.floor(idx / GRID_SIZE);
                    const isFood = food.x === x && food.y === y;
                    const segIdx = snake.findIndex((s) => s.x === x && s.y === y);
                    const isHead = segIdx === 0;
                    const isBody = segIdx > 0;
                    const isTail = segIdx === snake.length - 1 && segIdx > 0;
                    const isChecker = (x + y) % 2 === 0;

                    return (
                      <div
                        key={idx}
                        className={`relative flex items-center justify-center ${
                          isChecker ? 'bg-[#FAF5EE]/45 dark:bg-[#191512]/60' : ''
                        }`}
                      >
                        {isFood && (
                          <span
                            className="w-[74%] h-[74%] rounded-full bg-[#C9413B] border border-[#7E211D] shadow-xs animate-pulse"
                            title="Snack"
                          />
                        )}
                        {isHead && (
                          <div
                            className="w-[90%] h-[90%] rounded-[5px] bg-[#6DAE11] border border-[#497B07] shadow-2xs relative flex items-center justify-center"
                            data-dir={direction}
                          >
                            <span
                              className={`absolute w-1 h-1 rounded-full bg-[#FAF5EE] ${
                                direction === 'LEFT'
                                  ? 'left-0.5 top-0.5'
                                  : direction === 'RIGHT'
                                  ? 'right-0.5 top-0.5'
                                  : direction === 'UP'
                                  ? 'top-0.5 left-0.5'
                                  : 'bottom-0.5 left-0.5'
                              }`}
                            />
                            <span
                              className={`absolute w-1 h-1 rounded-full bg-[#FAF5EE] ${
                                direction === 'LEFT'
                                  ? 'left-0.5 bottom-0.5'
                                  : direction === 'RIGHT'
                                  ? 'right-0.5 bottom-0.5'
                                  : direction === 'UP'
                                  ? 'top-0.5 right-0.5'
                                  : 'bottom-0.5 right-0.5'
                              }`}
                            />
                          </div>
                        )}
                        {isBody && (
                          <div
                            className={`${isTail ? 'w-[70%] h-[70%]' : 'w-[82%] h-[82%]'} rounded-[4px] border border-[#679E16]/40`}
                            style={{
                              backgroundColor:
                                segIdx % 2 === 1 ? '#9ED926' : isTail ? '#C5F046' : '#84C419',
                            }}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Overlay for Ready / Paused / Game Over */}
                {status !== 'playing' && (
                  <div className="absolute inset-0 bg-[#1A1613]/55 dark:bg-black/70 backdrop-blur-[2px] flex flex-col items-center justify-center p-4 text-center">
                    {status === 'ready' && (
                      <>
                        <p className="text-sm font-heading font-bold text-white mb-1">
                          Ready to Play!
                        </p>
                        <p className="text-[11px] text-[#E6D7C3] mb-3.5 max-w-[230px]">
                          <span className="sm:hidden">Swipe on board or tap arrows to steer.</span>
                          <span className="hidden sm:inline">Use <strong>W A S D</strong> or <strong>Arrow Keys</strong> to steer.</span>
                        </p>
                        <button
                          type="button"
                          onClick={() => setStatus('playing')}
                          className="px-4 py-2 rounded-xl bg-[#6DAE11] hover:bg-[#5B940D] text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-md cursor-pointer transition"
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                          <span>Start Game</span>
                        </button>
                      </>
                    )}

                    {status === 'paused' && (
                      <>
                        <p className="text-sm font-heading font-bold text-white mb-3">
                          Game Paused
                        </p>
                        <button
                          type="button"
                          onClick={() => setStatus('playing')}
                          className="px-4 py-2 rounded-xl bg-[#6DAE11] hover:bg-[#5B940D] text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-md cursor-pointer transition"
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                          <span>Resume</span>
                        </button>
                      </>
                    )}

                    {status === 'gameover' && (
                      <>
                        <p className="text-base font-heading font-extrabold text-white mb-1">
                          Game Over!
                        </p>
                        <p className="text-xs text-[#F5EBDD] mb-1">
                          Score: <strong className="font-stat text-white">{score}</strong>
                        </p>
                        {beatHighScore && score > 0 && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-[#E7B84B] text-[#332F2B] mb-2.5">
                            <Trophy className="w-3 h-3" />
                            New Highest Score!
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={() => resetGame(true)}
                          className="mt-1 px-4 py-2 rounded-xl bg-[#A83232] hover:bg-[#8E2828] text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-md cursor-pointer transition"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Play Again</span>
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Footer Controls + Ergonomic Touch D-Pad */}
            <div className="px-3.5 sm:px-5 pt-2.5 pb-4 flex flex-col-reverse sm:flex-row items-center justify-between gap-3 border-t border-[#E6D7C3]/60 dark:border-[#383028] mt-1">
              <div className="w-full sm:w-auto text-[11px] text-[#6E665E] dark:text-[#A6998C] space-y-1.5 text-center sm:text-left">
                <div className="hidden sm:block">
                  Controls: <strong className="text-[#332F2B] dark:text-[#F0E8DE]">W A S D</strong> or{' '}
                  <strong className="text-[#332F2B] dark:text-[#F0E8DE]">Arrow Keys</strong>
                </div>
                <div className="sm:hidden text-[10px]">
                  Tip: Swipe directly on the board or use arrows above
                </div>
                <div className="flex items-center justify-center sm:justify-start gap-2">
                  {status === 'playing' ? (
                    <button
                      type="button"
                      onClick={() => setStatus('paused')}
                      className="flex-1 sm:flex-initial justify-center px-3 py-2 sm:py-1 rounded-xl sm:rounded-lg border border-[#D6C3A9] dark:border-[#383028] bg-[#FAF5EE] dark:bg-[#25201A] hover:bg-[#EFE6D8] text-[#332F2B] dark:text-[#F0E8DE] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition touch-manipulation"
                    >
                      <Pause className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                      <span>Pause</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() =>
                        status === 'gameover' ? resetGame(true) : setStatus('playing')
                      }
                      className="flex-1 sm:flex-initial justify-center px-3 py-2 sm:py-1 rounded-xl sm:rounded-lg bg-[#6DAE11] hover:bg-[#5B940D] text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer transition touch-manipulation"
                    >
                      <Play className="w-3.5 h-3.5 sm:w-3 sm:h-3 fill-current" />
                      <span>{status === 'paused' ? 'Resume' : 'Play'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => resetGame(true)}
                    className="flex-1 sm:flex-initial justify-center px-3 py-2 sm:py-1 rounded-xl sm:rounded-lg border border-[#D6C3A9] dark:border-[#383028] bg-white dark:bg-[#201B17] hover:bg-[#FAF5EE] text-[#332F2B] dark:text-[#F0E8DE] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition touch-manipulation"
                  >
                    <RotateCcw className="w-3.5 h-3.5 sm:w-3 sm:h-3" />
                    <span>Restart</span>
                  </button>
                </div>
              </div>

              {/* Touch-friendly D-Pad (large tap targets on mobile, compact on desktop) */}
              <div className="grid grid-cols-3 gap-2 sm:gap-1 w-[176px] sm:w-[116px] shrink-0 select-none touch-manipulation">
                <div />
                <button
                  type="button"
                  onPointerDown={(e) => {
                    e.preventDefault();
                    queueDirection('UP');
                  }}
                  className="h-11 sm:h-8 rounded-xl sm:rounded-lg bg-[#FAF5EE] dark:bg-[#25201A] border border-[#D6C3A9] dark:border-[#383028] hover:bg-[#EFE6D8] active:bg-[#E7B84B]/30 active:scale-95 flex items-center justify-center text-[#332F2B] dark:text-[#F0E8DE] cursor-pointer shadow-2xs touch-manipulation"
                  aria-label="Move Up"
                >
                  <ArrowUp className="w-5 h-5 sm:w-3.5 sm:h-3.5" />
                </button>
                <div />
                <button
                  type="button"
                  onPointerDown={(e) => {
                    e.preventDefault();
                    queueDirection('LEFT');
                  }}
                  className="h-11 sm:h-8 rounded-xl sm:rounded-lg bg-[#FAF5EE] dark:bg-[#25201A] border border-[#D6C3A9] dark:border-[#383028] hover:bg-[#EFE6D8] active:bg-[#E7B84B]/30 active:scale-95 flex items-center justify-center text-[#332F2B] dark:text-[#F0E8DE] cursor-pointer shadow-2xs touch-manipulation"
                  aria-label="Move Left"
                >
                  <ArrowLeft className="w-5 h-5 sm:w-3.5 sm:h-3.5" />
                </button>
                <button
                  type="button"
                  onPointerDown={(e) => {
                    e.preventDefault();
                    queueDirection('DOWN');
                  }}
                  className="h-11 sm:h-8 rounded-xl sm:rounded-lg bg-[#FAF5EE] dark:bg-[#25201A] border border-[#D6C3A9] dark:border-[#383028] hover:bg-[#EFE6D8] active:bg-[#E7B84B]/30 active:scale-95 flex items-center justify-center text-[#332F2B] dark:text-[#F0E8DE] cursor-pointer shadow-2xs touch-manipulation"
                  aria-label="Move Down"
                >
                  <ArrowDown className="w-5 h-5 sm:w-3.5 sm:h-3.5" />
                </button>
                <button
                  type="button"
                  onPointerDown={(e) => {
                    e.preventDefault();
                    queueDirection('RIGHT');
                  }}
                  className="h-11 sm:h-8 rounded-xl sm:rounded-lg bg-[#FAF5EE] dark:bg-[#25201A] border border-[#D6C3A9] dark:border-[#383028] hover:bg-[#EFE6D8] active:bg-[#E7B84B]/30 active:scale-95 flex items-center justify-center text-[#332F2B] dark:text-[#F0E8DE] cursor-pointer shadow-2xs touch-manipulation"
                  aria-label="Move Right"
                >
                  <ArrowRight className="w-5 h-5 sm:w-3.5 sm:h-3.5" />
                </button>
              </div>
            </div>
          </>
        )}
        </div>
      </div>
    </div>,
    document.body
  );
};
