import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Award,
  BookOpen,
  Check,
  HeartHandshake,
  Lock,
  Medal,
  Palette,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trophy,
  X,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { UserProfile } from '../types/lirc';
import { drawRandomBibleVerse, BibleVerseEntry } from '../utils/bibleVerses';
import { getCleanDisplayStaffCode } from '../utils/invitationWorkflow';
import {
  fetchWormLeaderboard,
  getPersonalStoredHighScore,
  savePersonalStoredHighScore,
  submitWormHighScore,
  WormLeaderboardEntry,
} from '../utils/wormLeaderboard';
import {
  getSkinById,
  getSnakeSegmentStyle,
  normalizeSkinList,
  persistWormSkinProgress,
  readLocalSkinState,
  SNAKE_SKINS,
  SnakeSkinDefinition,
  SnakeSkinId,
  writeLocalSkinState,
} from '../utils/snakeSkins';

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
type GameStatus =
  | 'ready'
  | 'playing'
  | 'paused'
  | 'second_chance'
  | 'verse'
  | 'countdown'
  | 'gameover';
type ModalTab = 'game' | 'skins' | 'leaderboard';

const SECOND_CHANCE_MS = 5000;
const BIBLE_VERSE_MS = 10000;
const RESUME_COUNTDOWN_MS = 3000;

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

  // Tab & Leaderboard state
  const [activeTab, setActiveTab] = useState<ModalTab>('game');
  const [leaderboardEntries, setLeaderboardEntries] = useState<WormLeaderboardEntry[]>([]);
  const [loadingLeaderboard, setLoadingLeaderboard] = useState<boolean>(false);

  // Snake Skins state
  const initialSkinState = readLocalSkinState(profile?.id, highScore);
  const [unlockedSkins, setUnlockedSkins] = useState<SnakeSkinId[]>(initialSkinState.unlockedSkins);
  const [selectedSkin, setSelectedSkin] = useState<SnakeSkinId>(initialSkinState.selectedSkin);
  const [previewSkinId, setPreviewSkinId] = useState<SnakeSkinId>(initialSkinState.selectedSkin);
  const [skinUnlockBanner, setSkinUnlockBanner] = useState<SnakeSkinDefinition | null>(null);
  const [runUnlockedSkins, setRunUnlockedSkins] = useState<SnakeSkinDefinition[]>([]);

  // Second Chance state
  const [usedSecondChance, setUsedSecondChance] = useState<boolean>(false);
  const [activeVerse, setActiveVerse] = useState<BibleVerseEntry | null>(null);
  const [phaseRemainingMs, setPhaseRemainingMs] = useState<number>(0);

  const dirQueueRef = useRef<Direction[]>([]);
  const currentDirRef = useRef<Direction>(INITIAL_DIRECTION);
  const snakeRef = useRef<GridPoint[]>(INITIAL_SNAKE);
  const foodRef = useRef<GridPoint>(food);
  const scoreRef = useRef<number>(0);
  const highScoreRef = useRef<number>(highScore);
  const persistedHighScoreRef = useRef<number>(highScore);
  const statusRef = useRef<GameStatus>(status);
  const usedSecondChanceRef = useRef<boolean>(false);
  const unlockedSkinsRef = useRef<SnakeSkinId[]>(initialSkinState.unlockedSkins);
  const selectedSkinRef = useRef<SnakeSkinId>(initialSkinState.selectedSkin);
  const persistedSelectedSkinRef = useRef<SnakeSkinId>(initialSkinState.selectedSkin);
  const unlockToastTimerRef = useRef<number | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  statusRef.current = status;
  usedSecondChanceRef.current = usedSecondChance;
  unlockedSkinsRef.current = unlockedSkins;
  selectedSkinRef.current = selectedSkin;

  const activeSkin = getSkinById(selectedSkin);
  const previewSkin = getSkinById(previewSkinId);

  const loadLeaderboard = useCallback(async () => {
    setLoadingLeaderboard(true);
    try {
      const ranked = await fetchWormLeaderboard(supabase, profile);
      setLeaderboardEntries(ranked);
      if (profile?.id) {
        const selfEntry = ranked.find((e) => e.userId === profile.id);
        const dbBest = selfEntry ? selfEntry.highestScore : 0;
        const effectiveBest = Math.max(scoreRef.current, dbBest);
        persistedHighScoreRef.current = effectiveBest;
        highScoreRef.current = effectiveBest;
        setHighScore(effectiveBest);

        // Merge account-persisted skins with local & score-earned skins
        const dbSkins = Array.isArray(selfEntry?.unlockedSkins) ? selfEntry.unlockedSkins : [];
        const mergedUnlocked = normalizeSkinList(
          [...unlockedSkinsRef.current, ...dbSkins],
          effectiveBest
        );
        const missingInDb = mergedUnlocked.filter((id) => !dbSkins.includes(id));

        const dbSelected = selfEntry?.selectedSkin;
        const resolvedSelected =
          dbSelected && mergedUnlocked.includes(dbSelected as SnakeSkinId)
            ? (dbSelected as SnakeSkinId)
            : mergedUnlocked.includes(selectedSkinRef.current)
            ? selectedSkinRef.current
            : 'classic';

        unlockedSkinsRef.current = mergedUnlocked;
        selectedSkinRef.current = resolvedSelected;
        persistedSelectedSkinRef.current =
          dbSelected && mergedUnlocked.includes(dbSelected as SnakeSkinId)
            ? (dbSelected as SnakeSkinId)
            : 'classic';

        setUnlockedSkins(mergedUnlocked);
        setSelectedSkin(resolvedSelected);
        setPreviewSkinId(resolvedSelected);
        writeLocalSkinState(profile.id, {
          unlockedSkins: mergedUnlocked,
          selectedSkin: resolvedSelected,
        });

        if (missingInDb.length > 0 && selfEntry) {
          void persistWormSkinProgress(supabase, profile, {
            newSkins: missingInDb,
          });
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

  const handleEquipSkin = useCallback(
    (skinId: SnakeSkinId) => {
      setPreviewSkinId(skinId);
      if (!unlockedSkinsRef.current.includes(skinId)) return;

      setSelectedSkin(skinId);
      selectedSkinRef.current = skinId;
      writeLocalSkinState(profile?.id, {
        unlockedSkins: unlockedSkinsRef.current,
        selectedSkin: skinId,
      });

      if (skinId !== persistedSelectedSkinRef.current) {
        persistedSelectedSkinRef.current = skinId;
        void persistWormSkinProgress(supabase, profile, { selectedSkin: skinId });
      }
    },
    [profile]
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
      usedSecondChanceRef.current = false;
      setUsedSecondChance(false);
      setActiveVerse(null);
      setPhaseRemainingMs(0);
      setSnake(freshSnake);
      setFood(freshFood);
      setDirection(INITIAL_DIRECTION);
      setScore(0);
      setBeatHighScore(false);
      setRunUnlockedSkins([]);
      setStatus(autoStart ? 'playing' : 'ready');
    },
    [flushHighScoreIfNeeded]
  );

  // Choose a safe direction (or unwrap snake if boxed in) before resuming after Second Chance
  const prepareSafeResumeState = useCallback(() => {
    const prevSnake = snakeRef.current;
    const curDir = currentDirRef.current;
    const head = prevSnake[0];
    const bodyOccupied = new Set(prevSnake.slice(0, -1).map((s) => `${s.x},${s.y}`));

    const isSafeCell = (pt: GridPoint) =>
      pt.x >= 0 &&
      pt.x < GRID_SIZE &&
      pt.y >= 0 &&
      pt.y < GRID_SIZE &&
      !bodyOccupied.has(`${pt.x},${pt.y}`);

    const perpendiculars: Direction[] =
      curDir === 'UP' || curDir === 'DOWN' ? ['RIGHT', 'LEFT'] : ['UP', 'DOWN'];
    const candidates: Direction[] = [curDir, ...perpendiculars];

    let chosenDir: Direction | null = null;
    for (const dir of candidates) {
      const delta = DIR_DELTA[dir];
      const step1 = { x: head.x + delta.x, y: head.y + delta.y };
      if (!isSafeCell(step1)) continue;
      // Prefer a direction that also has room to move on step 2
      const step2 = { x: step1.x + delta.x, y: step1.y + delta.y };
      if (isSafeCell(step2) || !chosenDir) {
        chosenDir = dir;
        if (isSafeCell(step2)) break;
      }
    }

    if (chosenDir) {
      currentDirRef.current = chosenDir;
      dirQueueRef.current = [];
      setDirection(chosenDir);
      return;
    }

    // Fallback if completely boxed in: safely unwrap same-length snake near center while keeping score
    const targetLen = Math.min(prevSnake.length, GRID_SIZE - 4);
    const startX = Math.min(GRID_SIZE - 5, Math.max(targetLen - 1, Math.floor(GRID_SIZE / 2)));
    const safeSnake: GridPoint[] = [];
    for (let i = 0; i < targetLen; i++) {
      safeSnake.push({ x: Math.max(0, startX - i), y: 9 });
    }
    snakeRef.current = safeSnake;
    currentDirRef.current = 'RIGHT';
    dirQueueRef.current = [];
    setSnake(safeSnake);
    setDirection('RIGHT');
    const curFood = foodRef.current;
    if (safeSnake.some((s) => s.x === curFood.x && s.y === curFood.y)) {
      const nextFood = spawnFood(safeSnake);
      foodRef.current = nextFood;
      setFood(nextFood);
    }
  }, []);

  const handleAcceptSecondChance = useCallback(() => {
    if (statusRef.current !== 'second_chance') return;
    usedSecondChanceRef.current = true;
    setUsedSecondChance(true);
    setActiveVerse(drawRandomBibleVerse());
    setPhaseRemainingMs(BIBLE_VERSE_MS);
    setStatus('verse');
  }, []);

  // Reset board & sync high scores + skin progress each time the modal opens
  useEffect(() => {
    if (isOpen) {
      const storedBest = getPersonalStoredHighScore(profile?.id);
      highScoreRef.current = storedBest;
      persistedHighScoreRef.current = storedBest;
      setHighScore(storedBest);
      const localSkins = readLocalSkinState(profile?.id, storedBest);
      unlockedSkinsRef.current = localSkins.unlockedSkins;
      selectedSkinRef.current = localSkins.selectedSkin;
      setUnlockedSkins(localSkins.unlockedSkins);
      setSelectedSkin(localSkins.selectedSkin);
      setPreviewSkinId(localSkins.selectedSkin);
      setSkinUnlockBanner(null);
      setActiveTab('game');
      resetGame(false);
      loadLeaderboard();
    } else {
      if (unlockToastTimerRef.current) {
        window.clearTimeout(unlockToastTimerRef.current);
        unlockToastTimerRef.current = null;
      }
      flushHighScoreIfNeeded(false);
    }
  }, [isOpen, profile?.id, resetGame, loadLeaderboard, flushHighScoreIfNeeded]);

  const queueDirection = useCallback(
    (nextDir: Direction) => {
      if (
        activeTab !== 'game' ||
        status === 'gameover' ||
        status === 'second_chance' ||
        status === 'verse' ||
        status === 'countdown'
      ) {
        return;
      }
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
    [activeTab, status]
  );

  // Keyboard controls: W/A/S/D & Arrow keys, Space to start/pause/restart, Escape to close
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const key = e.key;
      if (key === 'Escape') {
        e.preventDefault();
        if (activeTab !== 'game') {
          setActiveTab('game');
        } else {
          onClose();
        }
        return;
      }

      if (activeTab !== 'game') return;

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
        else if (status === 'second_chance') handleAcceptSecondChance();
        else if (status === 'gameover') resetGame(true);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeTab, handleAcceptSecondChance, isOpen, onClose, queueDirection, resetGame, status]);

  // Single state-machine timer for Second Chance (5s) -> Bible Verse (10s) -> Countdown (3s) -> Resume
  useEffect(() => {
    if (!isOpen || activeTab !== 'game') return;
    if (status !== 'second_chance' && status !== 'verse' && status !== 'countdown') return;

    const totalMs =
      status === 'second_chance'
        ? SECOND_CHANCE_MS
        : status === 'verse'
        ? BIBLE_VERSE_MS
        : RESUME_COUNTDOWN_MS;

    const deadline = Date.now() + totalMs;
    setPhaseRemainingMs(totalMs);

    const timer = window.setInterval(() => {
      const rem = Math.max(0, deadline - Date.now());
      setPhaseRemainingMs(rem);

      if (rem <= 0) {
        window.clearInterval(timer);
        if (status === 'second_chance') {
          setStatus('gameover');
          flushHighScoreIfNeeded(true);
        } else if (status === 'verse') {
          setPhaseRemainingMs(RESUME_COUNTDOWN_MS);
          setStatus('countdown');
        } else if (status === 'countdown') {
          prepareSafeResumeState();
          setPhaseRemainingMs(0);
          setStatus('playing');
        }
      }
    }, 100);

    return () => window.clearInterval(timer);
  }, [activeTab, flushHighScoreIfNeeded, isOpen, prepareSafeResumeState, status]);

  // Core Snake Game Loop
  useEffect(() => {
    if (!isOpen || activeTab !== 'game' || status !== 'playing') return;

    const speedMs = Math.max(80, 140 - Math.floor(score / 2) * 4);
    const timer = window.setInterval(() => {
      if (statusRef.current !== 'playing') return;
      const nextDir = dirQueueRef.current.shift() || currentDirRef.current;
      currentDirRef.current = nextDir;
      setDirection(nextDir);

      const prevSnake = snakeRef.current;
      const currentFood = foodRef.current;
      const head = prevSnake[0];
      const delta = DIR_DELTA[nextDir];
      const nextHead: GridPoint = { x: head.x + delta.x, y: head.y + delta.y };

      // Wall collision check
      const hitWall =
        nextHead.x < 0 ||
        nextHead.x >= GRID_SIZE ||
        nextHead.y < 0 ||
        nextHead.y >= GRID_SIZE;

      const ateFood = !hitWall && nextHead.x === currentFood.x && nextHead.y === currentFood.y;
      const bodyToCheck = ateFood ? prevSnake : prevSnake.slice(0, -1);
      const hitSelf =
        !hitWall && bodyToCheck.some((seg) => seg.x === nextHead.x && seg.y === nextHead.y);

      if (hitWall || hitSelf) {
        if (!usedSecondChanceRef.current) {
          setPhaseRemainingMs(SECOND_CHANCE_MS);
          setStatus('second_chance');
        } else {
          setStatus('gameover');
          flushHighScoreIfNeeded(true);
        }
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

        // Check milestone unlocks & persist ONLY newly unlocked skins
        const newlyUnlocked = SNAKE_SKINS.filter(
          (skin) =>
            skin.milestoneScore > 0 &&
            nextScore >= skin.milestoneScore &&
            !unlockedSkinsRef.current.includes(skin.id)
        );
        if (newlyUnlocked.length > 0) {
          const newIds = newlyUnlocked.map((s) => s.id);
          const merged = normalizeSkinList([...unlockedSkinsRef.current, ...newIds], nextScore);
          unlockedSkinsRef.current = merged;
          setUnlockedSkins(merged);
          writeLocalSkinState(profile?.id, {
            unlockedSkins: merged,
            selectedSkin: selectedSkinRef.current,
          });

          const latestUnlock = newlyUnlocked[newlyUnlocked.length - 1];
          setRunUnlockedSkins((prev) => [
            ...prev,
            ...newlyUnlocked.filter((s) => !prev.some((p) => p.id === s.id)),
          ]);
          setSkinUnlockBanner(latestUnlock);
          if (unlockToastTimerRef.current) {
            window.clearTimeout(unlockToastTimerRef.current);
          }
          unlockToastTimerRef.current = window.setTimeout(() => {
            setSkinUnlockBanner(null);
          }, 5000);

          void persistWormSkinProgress(supabase, profile, {
            newSkins: newIds,
          });
        }

        const nextFood = spawnFood(nextSnake);
        foodRef.current = nextFood;
        setFood(nextFood);
      }
    }, speedMs);

    return () => window.clearInterval(timer);
  }, [activeTab, isOpen, status, score, profile, flushHighScoreIfNeeded]);

  const handleSwitchTab = (target: ModalTab) => {
    const nextTab: ModalTab = activeTab === target ? 'game' : target;
    if (nextTab !== 'game') {
      if (status === 'playing') {
        setStatus('paused');
      } else if (status === 'second_chance') {
        setStatus('gameover');
      }
      flushHighScoreIfNeeded(false);
    }
    if (nextTab === 'leaderboard') {
      void loadLeaderboard();
    } else if (nextTab === 'skins') {
      setPreviewSkinId(selectedSkin);
    }
    setActiveTab(nextTab);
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
                {activeTab === 'leaderboard'
                  ? 'SA High Scores'
                  : activeTab === 'skins'
                  ? `Snake Skins · ${unlockedSkins.length}/${SNAKE_SKINS.length} Unlocked`
                  : activeSkin.name}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => handleSwitchTab('skins')}
              className={`px-2 sm:px-2.5 py-1.5 rounded-xl text-[11px] font-bold inline-flex items-center gap-1 border cursor-pointer transition shadow-2xs ${
                activeTab === 'skins'
                  ? 'bg-[#6DAE11] text-white border-[#6DAE11]'
                  : 'bg-[#F1F5EE] dark:bg-[#1E2B18] text-[#455436] dark:text-[#B8E638] border-[#71865A]/45 hover:bg-[#E4EDD9]'
              }`}
              title="Customize & Unlock Snake Skins"
            >
              <Palette className="w-3.5 h-3.5" />
              <span>Skins</span>
              <span className="px-1 py-0.2 rounded-full text-[9px] font-stat bg-black/10 dark:bg-white/10">
                {unlockedSkins.length}/{SNAKE_SKINS.length}
              </span>
            </button>
            <button
              type="button"
              onClick={() => handleSwitchTab('leaderboard')}
              className={`px-2 sm:px-2.5 py-1.5 rounded-xl text-[11px] font-bold inline-flex items-center gap-1 sm:gap-1.5 border cursor-pointer transition shadow-2xs ${
                activeTab === 'leaderboard'
                  ? 'bg-[#A83232] text-white border-[#A83232]'
                  : 'bg-[#FEF9EC] dark:bg-[#2A2212] text-[#7D5B06] dark:text-[#F5D075] border-[#E7B84B]/60 hover:bg-[#F5EBDD]'
              }`}
              title={activeTab === 'leaderboard' ? 'Back to Snake Game' : 'View Student Assistants Leaderboard'}
            >
              <Trophy className="w-3.5 h-3.5" />
              <span>{activeTab === 'leaderboard' ? 'Game' : 'Ranks'}</span>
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

          {activeTab === 'leaderboard' ? (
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
                              {getCleanDisplayStaffCode(entry.staffCode)}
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
                onClick={() => setActiveTab('game')}
                className="px-4 py-2 rounded-xl bg-[#6DAE11] hover:bg-[#5B940D] text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-2xs cursor-pointer transition"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>Back to Game</span>
              </button>
            </div>
          </div>
        ) : activeTab === 'skins' ? (
          /* ================================================================
             SNAKE SKINS UNLOCK & SELECTION VIEW
          ================================================================ */
          <div className="px-3.5 sm:px-5 py-2.5 space-y-3">
            {/* Live Skin Preview Stage */}
            <div className="rounded-2xl border border-[#D6C3A9] dark:border-[#383028] bg-gradient-to-br from-[#FAF5EE] to-[#F2E9DA] dark:from-[#221C16] dark:to-[#181410] p-3 space-y-2.5 shadow-2xs">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-xs font-heading font-bold text-[#332F2B] dark:text-[#F0E8DE] truncate">
                      {previewSkin.name}
                    </span>
                    <span
                      className="px-2 py-0.5 rounded-full text-[9px] font-extrabold text-white shadow-2xs"
                      style={{ background: previewSkin.previewGradient }}
                    >
                      {previewSkin.tierLabel}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#6E665E] dark:text-[#A6998C] truncate mt-0.5">
                    {previewSkin.tagline}
                  </p>
                </div>

                {unlockedSkins.includes(previewSkin.id) ? (
                  selectedSkin === previewSkin.id ? (
                    <span className="px-2.5 py-1 rounded-lg bg-[#6DAE11]/15 text-[#455436] dark:text-[#B8E638] border border-[#6DAE11]/40 text-[10px] font-bold inline-flex items-center gap-1 shrink-0">
                      <Check className="w-3 h-3" />
                      Equipped
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleEquipSkin(previewSkin.id)}
                      className="px-3 py-1.5 rounded-lg bg-[#A83232] hover:bg-[#8E2828] text-white text-[11px] font-bold cursor-pointer transition shrink-0 shadow-2xs"
                    >
                      Use Skin
                    </button>
                  )
                ) : (
                  <span className="px-2.5 py-1 rounded-lg bg-[#EFE6D8] dark:bg-[#2A231C] text-[#6E665E] dark:text-[#A6998C] border border-[#D6C3A9] dark:border-[#383028] text-[10px] font-bold inline-flex items-center gap-1 shrink-0">
                    <Lock className="w-3 h-3" />
                    {highScore}/{previewSkin.milestoneScore} pts
                  </span>
                )}
              </div>

              {/* Mini Board Snake Preview */}
              <div className="h-12 rounded-xl bg-[#F7F1E7] dark:bg-[#14110E] border border-[#E6D7C3] dark:border-[#383028] px-3 flex items-center justify-between overflow-hidden">
                <div className="flex items-center gap-1">
                  {[5, 4, 3, 2, 1].map((segIdx) => (
                    <div
                      key={segIdx}
                      className={`${segIdx === 5 ? 'w-3.5 h-3.5' : 'w-4 h-4'} rounded-[4px] transition-all`}
                      style={getSnakeSegmentStyle(previewSkin, segIdx, segIdx === 5)}
                    />
                  ))}
                  <div className="relative w-6 h-6 flex items-center justify-center ml-0.5">
                    <img
                      src="/snake-head.png"
                      alt="Preview Head"
                      draggable={false}
                      className="w-7 h-7 max-w-none object-contain"
                      style={{ filter: `drop-shadow(0 0 6px ${previewSkin.headGlow})` }}
                    />
                  </div>
                </div>
                <span className="w-3.5 h-3.5 rounded-full bg-[#C9413B] border border-[#7E211D] shadow-xs" />
              </div>
            </div>

            {/* Milestone Skins Grid */}
            <div className="grid grid-cols-3 gap-2 max-h-[250px] overflow-y-auto pr-0.5">
              {SNAKE_SKINS.map((skin) => {
                const isUnlocked = unlockedSkins.includes(skin.id);
                const isEquipped = selectedSkin === skin.id;
                const isPreviewed = previewSkinId === skin.id;
                const pct =
                  skin.milestoneScore > 0
                    ? Math.min(100, Math.round((highScore / skin.milestoneScore) * 100))
                    : 100;

                return (
                  <button
                    key={skin.id}
                    type="button"
                    onClick={() => {
                      if (isUnlocked) {
                        handleEquipSkin(skin.id);
                      } else {
                        setPreviewSkinId(skin.id);
                      }
                    }}
                    className={`relative rounded-xl p-2 text-left border transition cursor-pointer flex flex-col justify-between gap-1.5 ${
                      isEquipped
                        ? 'bg-[#F1F5EE] dark:bg-[#1E2917] border-[#6DAE11] ring-2 ring-[#6DAE11]/30'
                        : isPreviewed
                        ? 'bg-[#FEF9EC] dark:bg-[#2A2212] border-[#E7B84B] ring-1 ring-[#E7B84B]/50'
                        : isUnlocked
                        ? 'bg-white dark:bg-[#1B1714] border-[#E6D7C3] dark:border-[#383028] hover:border-[#A83232]/50'
                        : 'bg-[#FAF5EE]/75 dark:bg-[#171310] border-[#E6D7C3]/70 dark:border-[#2E2720] opacity-85 hover:opacity-100'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span
                        className="h-2.5 flex-1 rounded-full border border-black/10"
                        style={{ background: skin.previewGradient }}
                      />
                      {isEquipped ? (
                        <Check className="w-3.5 h-3.5 text-[#6DAE11] shrink-0" />
                      ) : !isUnlocked ? (
                        <Lock className="w-3 h-3 text-[#8C8278] shrink-0" />
                      ) : null}
                    </div>

                    <div className="min-w-0">
                      <div className="text-[11px] font-bold text-[#332F2B] dark:text-[#F0E8DE] truncate">
                        {skin.name}
                      </div>
                      <div className="text-[9px] font-stat font-semibold text-[#6E665E] dark:text-[#A6998C]">
                        {skin.milestoneScore === 0 ? 'Starter' : `Reach ${skin.milestoneScore} pts`}
                      </div>
                    </div>

                    {!isUnlocked && (
                      <div className="h-1 w-full rounded-full bg-[#E6D7C3] dark:bg-[#2F2821] overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{ width: `${pct}%`, background: skin.previewGradient }}
                        />
                      </div>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="pt-0.5 pb-1.5 flex items-center justify-between gap-2">
              <span className="text-[10px] text-[#6E665E] dark:text-[#A6998C]">
                Unlocked skins save permanently to your account.
              </span>
              <button
                type="button"
                onClick={() => setActiveTab('game')}
                className="px-4 py-1.5 rounded-xl bg-[#6DAE11] hover:bg-[#5B940D] text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-2xs cursor-pointer transition shrink-0"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>Play</span>
              </button>
            </div>
          </div>
        ) : (
          /* ================================================================
             PLAYABLE SNAKE GAME BOARD VIEW
          ================================================================ */
          <>
            {/* Game Board (supports Touch Swipe & Keyboard) */}
            <div className="px-3.5 sm:px-5 py-1.5 sm:py-2 flex flex-col items-center relative">
              {/* Non-blocking Celebratory Skin Unlock Toast */}
              {skinUnlockBanner && (
                <div className="mb-1.5 w-full max-w-[330px] px-2.5 py-1.5 rounded-xl bg-gradient-to-r from-[#332F2B] via-[#4A3828] to-[#332F2B] border border-[#E7B84B] text-white shadow-lg flex items-center justify-between gap-2 animate-bounce">
                  <div className="flex items-center gap-2 min-w-0">
                    <Sparkles className="w-4 h-4 text-[#FACC15] shrink-0" />
                    <span
                      className="w-3 h-3 rounded-full shrink-0 border border-white/60"
                      style={{ background: skinUnlockBanner.previewGradient }}
                    />
                    <div className="min-w-0">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-[#FACC15] leading-none">
                        Skin Unlocked! ({skinUnlockBanner.milestoneScore} pts)
                      </div>
                      <div className="text-xs font-heading font-bold truncate">
                        {skinUnlockBanner.name}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      handleEquipSkin(skinUnlockBanner.id);
                      setSkinUnlockBanner(null);
                    }}
                    className="px-2 py-1 rounded-lg bg-[#E7B84B] hover:bg-[#D9A73A] text-[#332F2B] text-[10px] font-extrabold cursor-pointer transition shrink-0"
                  >
                    Equip
                  </button>
                </div>
              )}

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
                        } ${isHead ? 'z-10 overflow-visible' : ''}`}
                      >
                        {isFood && (
                          <span
                            className="w-[74%] h-[74%] rounded-full bg-[#C9413B] border border-[#7E211D] shadow-xs animate-pulse"
                            title="Snack"
                          />
                        )}
                        {isHead && (
                          <img
                            src="/snake-head.png"
                            alt="Snake Head"
                            data-dir={direction}
                            draggable={false}
                            style={{
                              filter: `drop-shadow(0 2px ${
                                activeSkin.milestoneScore >= 100 ? '6px' : '3px'
                              } ${activeSkin.headGlow})`,
                            }}
                            className={`pointer-events-none select-none w-[145%] h-[145%] max-w-none object-contain transition-transform duration-75 ${
                              direction === 'LEFT' ? '-scale-x-100' : ''
                            }`}
                          />
                        )}
                        {isBody && (
                          <div
                            className={`${isTail ? 'w-[70%] h-[70%]' : 'w-[84%] h-[84%]'} rounded-[4px] flex items-center justify-center`}
                            style={getSnakeSegmentStyle(activeSkin, segIdx, isTail)}
                          >
                            {activeSkin.id === 'mythic_prismatic' && segIdx % 2 === 0 && !isTail && (
                              <span className="w-1 h-1 rounded-full bg-white/85" />
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Overlay for Ready / Paused / Game Over */}
                {status !== 'playing' && (
                  <div className="absolute inset-0 z-20 bg-[#1A1613]/55 dark:bg-black/70 backdrop-blur-[2px] flex flex-col items-center justify-center p-4 text-center">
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

                    {status === 'second_chance' && (
                      <div className="w-full max-w-[260px] rounded-2xl bg-[#FFFFFF] dark:bg-[#1E1914] border border-[#E6D7C3] dark:border-[#383028] p-4 shadow-2xl text-center space-y-3 animate-literary-fade">
                        <div className="w-11 h-11 rounded-full bg-[#F1F5EE] dark:bg-[#1E2E17] border border-[#6DAE11]/40 text-[#6DAE11] flex items-center justify-center mx-auto">
                          <HeartHandshake className="w-5 h-5" />
                        </div>
                        <div>
                          <h4 className="text-base font-heading font-extrabold text-[#332F2B] dark:text-[#F0E8DE]">
                            Second Chance?
                          </h4>
                          <p className="text-[11px] text-[#6E665E] dark:text-[#A6998C] mt-0.5">
                            Keep your score ({score}) with a short verse.
                          </p>
                        </div>

                        <div className="space-y-1">
                          <div className="flex items-center justify-between text-[10px] font-stat font-bold text-[#A83232] dark:text-[#E7B84B]">
                            <span>Time left</span>
                            <span>{Math.max(1, Math.ceil(phaseRemainingMs / 1000))}s</span>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-[#EFE6D8] dark:bg-[#2F2821] overflow-hidden">
                            <div
                              className="h-full rounded-full bg-gradient-to-r from-[#6DAE11] to-[#E7B84B] transition-[width] duration-100"
                              style={{
                                width: `${Math.min(100, Math.max(0, (phaseRemainingMs / SECOND_CHANCE_MS) * 100))}%`,
                              }}
                            />
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={handleAcceptSecondChance}
                          className="w-full py-2 px-4 rounded-xl bg-[#6DAE11] hover:bg-[#5B940D] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 shadow-sm cursor-pointer transition"
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                          <span>Continue</span>
                        </button>
                      </div>
                    )}

                    {status === 'verse' && activeVerse && (
                      <div className="w-full max-w-[308px] rounded-2xl bg-[#FAF5EE] dark:bg-[#1E1914] border border-[#E6D7C3] dark:border-[#383028] overflow-hidden shadow-2xl text-left animate-literary-fade">
                        <div className="h-1 w-full bg-gradient-to-r from-[#A83232] via-[#E7B84B] to-[#6DAE11]" />
                        <div className="p-3.5 sm:p-4 space-y-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#FDF2F2] dark:bg-[#2D1A1A] text-[#A83232] dark:text-[#F59E9E] border border-[#A83232]/25">
                              <BookOpen className="w-3 h-3" />
                              {activeVerse.theme}
                            </span>
                            <span className="text-xs font-stat font-extrabold text-[#7D5B06] dark:text-[#F5D075]">
                              {Math.max(1, Math.ceil(phaseRemainingMs / 1000))}s
                            </span>
                          </div>

                          <p className="text-sm sm:text-[15px] leading-relaxed font-medium text-[#332F2B] dark:text-[#F0E8DE] italic max-h-[175px] overflow-y-auto pr-0.5">
                            &ldquo;{activeVerse.text}&rdquo;
                          </p>

                          <div className="text-xs sm:text-[13px] font-heading font-bold text-[#A83232] dark:text-[#E7B84B] text-right">
                            — {activeVerse.reference}
                          </div>

                          <div className="h-1.5 w-full rounded-full bg-[#E6D7C3] dark:bg-[#2F2821] overflow-hidden pt-0">
                            <div
                              className="h-full rounded-full bg-[#6DAE11] transition-[width] duration-100"
                              style={{
                                width: `${Math.min(100, Math.max(0, (phaseRemainingMs / BIBLE_VERSE_MS) * 100))}%`,
                              }}
                            />
                          </div>
                        </div>
                      </div>
                    )}

                    {status === 'countdown' && (
                      <div className="flex flex-col items-center justify-center space-y-2 animate-literary-fade">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-[#F5EBDD]">
                          Get Ready to Resume
                        </span>
                        <div className="w-16 h-16 rounded-full bg-[#6DAE11] border-4 border-[#E7B84B] text-white font-stat font-extrabold text-3xl flex items-center justify-center shadow-xl animate-pulse">
                          {Math.max(1, Math.ceil(phaseRemainingMs / 1000))}
                        </div>
                        <span className="text-[11px] text-[#E6D7C3]">
                          Score preserved: <strong className="text-white font-stat">{score}</strong>
                        </span>
                      </div>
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
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-[#E7B84B] text-[#332F2B] mb-2">
                            <Trophy className="w-3 h-3" />
                            New Highest Score!
                          </span>
                        )}
                        {runUnlockedSkins.length > 0 && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-[#6DAE11] text-white mb-2">
                            <Sparkles className="w-3 h-3" />
                            Unlocked: {runUnlockedSkins.map((s) => s.name).join(', ')}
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
                      disabled={status === 'second_chance' || status === 'verse' || status === 'countdown'}
                      onClick={() =>
                        status === 'gameover' ? resetGame(true) : setStatus('playing')
                      }
                      className="flex-1 sm:flex-initial justify-center px-3 py-2 sm:py-1 rounded-xl sm:rounded-lg bg-[#6DAE11] hover:bg-[#5B940D] disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold inline-flex items-center gap-1.5 cursor-pointer transition touch-manipulation"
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
