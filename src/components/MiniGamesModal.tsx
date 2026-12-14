import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Gamepad2, Play, Swords, Trophy, Users, X } from 'lucide-react';
import { UserProfile } from '../types/lirc';
import { getPersonalStoredHighScore } from '../utils/wormLeaderboard';
import { WormSnakeGameModal } from './WormSnakeGameModal';
import { XoxGameModal } from './XoxGameModal';

interface MiniGamesModalProps {
  isOpen: boolean;
  onClose: () => void;
  profile: UserProfile;
}

type SelectedMiniGame = 'menu' | 'snake' | 'xox';

export const MiniGamesModal: React.FC<MiniGamesModalProps> = ({
  isOpen,
  onClose,
  profile,
}) => {
  const [selectedGame, setSelectedGame] = useState<SelectedMiniGame>('menu');

  useEffect(() => {
    if (isOpen) {
      setSelectedGame('menu');
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || selectedGame !== 'menu') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, selectedGame, onClose]);

  if (!isOpen || typeof document === 'undefined') return null;

  if (selectedGame === 'snake') {
    return (
      <WormSnakeGameModal
        isOpen
        onClose={onClose}
        onBack={() => setSelectedGame('menu')}
        profile={profile}
      />
    );
  }

  if (selectedGame === 'xox') {
    return (
      <XoxGameModal
        isOpen
        onClose={onClose}
        onBack={() => setSelectedGame('menu')}
        profile={profile}
      />
    );
  }

  const snakeHighScore = getPersonalStoredHighScore(profile?.id);

  return createPortal(
    <div
      className="fixed inset-0 z-[9999] bg-[#332F2B]/70 dark:bg-black/80 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-4 overscroll-contain animate-literary-fade"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[540px] bg-[#FFFFFF] dark:bg-[#1E1914] rounded-2xl border border-[#E6D7C3] dark:border-[#383028] shadow-2xl overflow-hidden max-h-[92dvh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Mini-Games"
      >
        <div className="h-1.5 w-full bg-gradient-to-r from-[#B8E638] via-[#E7B84B] to-[#A83232] shrink-0" />

        {/* Header */}
        <div className="px-4 sm:px-5 py-3 border-b border-[#E6D7C3] dark:border-[#383028] flex items-center justify-between gap-2 bg-[#FAF5EE]/85 dark:bg-[#241E18] shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-[#FDF2F2] dark:bg-[#2D1A1A] border border-[#A83232]/25 flex items-center justify-center shrink-0">
              <Gamepad2 className="w-4 h-4 text-[#A83232] dark:text-[#E25D5D]" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-heading font-bold text-[#332F2B] dark:text-[#F0E8DE] truncate">
                Mini-Games
              </h3>
              <p className="text-[11px] text-[#6E665E] dark:text-[#A6998C] truncate">
                Choose a game
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-[#E6D7C3]/60 dark:hover:bg-[#383028] text-[#6E665E] dark:text-[#A6998C] cursor-pointer transition shrink-0"
            aria-label="Close Mini-Games"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Game Cards */}
        <div className="p-4 sm:p-5 grid grid-cols-1 sm:grid-cols-2 gap-3.5 overflow-y-auto">
          {/* Card 1: Library Worm – Snake Game */}
          <div className="rounded-2xl border border-[#E6D7C3] dark:border-[#383028] bg-[#FAF5EE]/65 dark:bg-[#241E18] p-4 flex flex-col justify-between gap-4 hover:border-[#6DAE11]/60 transition">
            <div className="space-y-3">
              <div className="h-24 rounded-xl bg-[#F3EFE6] dark:bg-[#17130F] border border-[#E6D7C3] dark:border-[#383028] flex items-center justify-center relative overflow-hidden">
                <svg width="88" height="44" viewBox="0 0 88 44" fill="none" aria-hidden="true">
                  <rect x="6" y="18" width="12" height="12" rx="4" fill="#B8E638" />
                  <rect x="20" y="18" width="12" height="12" rx="4" fill="#9ED926" />
                  <rect x="34" y="18" width="12" height="12" rx="4" fill="#84C419" />
                  <rect x="48" y="14" width="14" height="14" rx="5" fill="#6DAE11" />
                  <circle cx="57" cy="19" r="2" fill="#FAF5EE" />
                  <circle cx="57.7" cy="19" r="1" fill="#1E1914" />
                  <circle cx="74" cy="21" r="5" fill="#A83232" />
                  <path d="M74 14C75.5 12.5 77 12.5 77.5 14" stroke="#6DAE11" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
                {snakeHighScore > 0 && (
                  <span className="absolute top-2 right-2 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#FEF9EC] dark:bg-[#2A2212] border border-[#E7B84B]/60 text-[#7D5B06] dark:text-[#F5D075] inline-flex items-center gap-1">
                    <Trophy className="w-2.5 h-2.5" />
                    {snakeHighScore}
                  </span>
                )}
              </div>

              <div>
                <h4 className="text-sm font-heading font-bold text-[#332F2B] dark:text-[#F0E8DE] leading-snug">
                  Library Worm – Snake Game
                </h4>
                <p className="text-[11px] text-[#6E665E] dark:text-[#A6998C] mt-1">
                  Solo Arcade
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setSelectedGame('snake')}
              className="w-full py-2.5 px-3 rounded-xl bg-[#6DAE11] hover:bg-[#5B940D] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 shadow-xs cursor-pointer transition"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>Play Snake</span>
            </button>
          </div>

          {/* Card 2: XOX (Tic-Tac-Toe) */}
          <div className="rounded-2xl border border-[#E6D7C3] dark:border-[#383028] bg-[#FAF5EE]/65 dark:bg-[#241E18] p-4 flex flex-col justify-between gap-4 hover:border-[#A83232]/50 transition">
            <div className="space-y-3">
              <div className="h-24 rounded-xl bg-[#F3EFE6] dark:bg-[#17130F] border border-[#E6D7C3] dark:border-[#383028] flex items-center justify-center relative overflow-hidden">
                <div className="grid grid-cols-3 gap-1.5 w-16 h-16 p-1.5 rounded-lg bg-white/80 dark:bg-[#241E18] border border-[#D6C3A9] dark:border-[#383028]">
                  <div className="flex items-center justify-center text-[11px] font-black text-[#A83232]">X</div>
                  <div className="flex items-center justify-center text-[11px] font-black text-[#5B940D]">O</div>
                  <div />
                  <div />
                  <div className="flex items-center justify-center text-[11px] font-black text-[#A83232]">X</div>
                  <div className="flex items-center justify-center text-[11px] font-black text-[#5B940D]">O</div>
                  <div />
                  <div />
                  <div className="flex items-center justify-center text-[11px] font-black text-[#A83232]">X</div>
                </div>
                <span className="absolute top-2 right-2 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#FDF2F2] dark:bg-[#2D1A1A] border border-[#A83232]/30 text-[#A83232] dark:text-[#F59E9E] inline-flex items-center gap-1">
                  <Users className="w-2.5 h-2.5" />
                  1v1
                </span>
              </div>

              <div>
                <h4 className="text-sm font-heading font-bold text-[#332F2B] dark:text-[#F0E8DE] leading-snug">
                  XOX (Tic-Tac-Toe)
                </h4>
                <p className="text-[11px] text-[#6E665E] dark:text-[#A6998C] mt-1">
                  Online SA Multiplayer
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setSelectedGame('xox')}
              className="w-full py-2.5 px-3 rounded-xl bg-[#A83232] hover:bg-[#8E2828] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 shadow-xs cursor-pointer transition"
            >
              <Swords className="w-3.5 h-3.5" />
              <span>Enter XOX</span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
