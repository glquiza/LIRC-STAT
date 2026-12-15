import React from 'react';
import { SupabaseClient } from '@supabase/supabase-js';
import { UserProfile } from '../types/lirc';
import { isNativeEndpointUnavailable, markNativeEndpointUnavailable, withTimeout } from './supabasePagination';

export type SnakeSkinId =
  | 'classic'
  | 'citrus_splash'
  | 'coral_lagoon'
  | 'berry_pop'
  | 'neon_arcade'
  | 'sunset_blaze'
  | 'aurora_prism'
  | 'cosmic_nebula'
  | 'mythic_prismatic';

export interface SnakeSkinDefinition {
  id: SnakeSkinId;
  name: string;
  milestoneScore: number;
  tagline: string;
  tierLabel: string;
  palette: string[];
  accentColor: string;
  headGlow: string;
  previewGradient: string;
  pattern: 'solid' | 'stripe' | 'tri' | 'gradient' | 'neon' | 'flame' | 'aurora' | 'cosmic' | 'prismatic';
}

export const SNAKE_SKINS: readonly SnakeSkinDefinition[] = [
  {
    id: 'classic',
    name: 'Library Leaf',
    milestoneScore: 0,
    tagline: 'Original garden-fresh bookworm look',
    tierLabel: 'Starter',
    palette: ['#84C419', '#9ED926', '#C5F046'],
    accentColor: '#679E16',
    headGlow: 'rgba(132, 196, 25, 0.25)',
    previewGradient: 'linear-gradient(90deg, #84C419, #9ED926, #C5F046)',
    pattern: 'solid',
  },
  {
    id: 'citrus_splash',
    name: 'Citrus Splash',
    milestoneScore: 25,
    tagline: 'Zesty tangerine & golden lemon stripes',
    tierLabel: '25 Pts',
    palette: ['#F97316', '#FACC15', '#FB923C'],
    accentColor: '#EA580C',
    headGlow: 'rgba(249, 115, 22, 0.45)',
    previewGradient: 'linear-gradient(90deg, #EA580C, #F97316, #FACC15)',
    pattern: 'stripe',
  },
  {
    id: 'coral_lagoon',
    name: 'Coral Lagoon',
    milestoneScore: 50,
    tagline: 'Tropical aqua, sky & sunset coral bands',
    tierLabel: '50 Pts',
    palette: ['#14B8A6', '#38BDF8', '#FB7185'],
    accentColor: '#0D9488',
    headGlow: 'rgba(20, 184, 166, 0.5)',
    previewGradient: 'linear-gradient(90deg, #14B8A6, #38BDF8, #FB7185)',
    pattern: 'tri',
  },
  {
    id: 'berry_pop',
    name: 'Berry Fizz',
    milestoneScore: 75,
    tagline: 'Glossy magenta, orchid & violet swirl',
    tierLabel: '75 Pts',
    palette: ['#EC4899', '#A855F7', '#F472B6'],
    accentColor: '#DB2777',
    headGlow: 'rgba(236, 72, 153, 0.55)',
    previewGradient: 'linear-gradient(90deg, #DB2777, #A855F7, #F472B6)',
    pattern: 'gradient',
  },
  {
    id: 'neon_arcade',
    name: 'Neon Cyber',
    milestoneScore: 100,
    tagline: 'Electric cyan, magenta & hyper-lime pulse',
    tierLabel: '100 Pts',
    palette: ['#06B6D4', '#EC4899', '#84CC16'],
    accentColor: '#22D3EE',
    headGlow: 'rgba(34, 211, 238, 0.7)',
    previewGradient: 'linear-gradient(90deg, #06B6D4, #EC4899, #84CC16)',
    pattern: 'neon',
  },
  {
    id: 'sunset_blaze',
    name: 'Solar Flare',
    milestoneScore: 125,
    tagline: 'Molten crimson, ember orange & solar gold',
    tierLabel: '125 Pts',
    palette: ['#EF4444', '#F97316', '#FACC15', '#FB7185'],
    accentColor: '#F59E0B',
    headGlow: 'rgba(245, 158, 11, 0.72)',
    previewGradient: 'linear-gradient(90deg, #DC2626, #F97316, #FACC15, #FB7185)',
    pattern: 'flame',
  },
  {
    id: 'aurora_prism',
    name: 'Aurora Frost',
    milestoneScore: 150,
    tagline: 'Shimmering polar emerald, ice-cyan & orchid',
    tierLabel: '150 Pts',
    palette: ['#34D399', '#22D3EE', '#818CF8', '#E879F9'],
    accentColor: '#818CF8',
    headGlow: 'rgba(129, 140, 248, 0.75)',
    previewGradient: 'linear-gradient(90deg, #34D399, #22D3EE, #818CF8, #E879F9)',
    pattern: 'aurora',
  },
  {
    id: 'cosmic_nebula',
    name: 'Cosmic Nebula',
    milestoneScore: 175,
    tagline: 'Deep astral indigo, supernova pink & starlight',
    tierLabel: '175 Pts',
    palette: ['#4F46E5', '#9333EA', '#EC4899', '#38BDF8', '#FDE047'],
    accentColor: '#C084FC',
    headGlow: 'rgba(192, 132, 252, 0.8)',
    previewGradient: 'linear-gradient(90deg, #4338CA, #9333EA, #EC4899, #38BDF8)',
    pattern: 'cosmic',
  },
  {
    id: 'mythic_prismatic',
    name: 'Prismatic Crown',
    milestoneScore: 200,
    tagline: 'Legendary 7-spectrum rainbow shimmer & gold halo',
    tierLabel: '200 Pts',
    palette: ['#EF4444', '#F97316', '#FACC15', '#22C55E', '#06B6D4', '#6366F1', '#EC4899'],
    accentColor: '#FACC15',
    headGlow: 'rgba(250, 204, 21, 0.9)',
    previewGradient: 'linear-gradient(90deg, #EF4444, #F97316, #FACC15, #22C55E, #06B6D4, #6366F1, #EC4899)',
    pattern: 'prismatic',
  },
];

const VALID_SKIN_IDS = new Set<string>(SNAKE_SKINS.map((s) => s.id));
const SKIN_STORAGE_KEY_PREFIX = 'lirc_snake_skins_v1_';

export interface StoredSnakeSkinState {
  unlockedSkins: SnakeSkinId[];
  selectedSkin: SnakeSkinId;
}

export function getSkinById(id?: string | null): SnakeSkinDefinition {
  if (id && VALID_SKIN_IDS.has(id)) {
    return SNAKE_SKINS.find((s) => s.id === id) || SNAKE_SKINS[0];
  }
  return SNAKE_SKINS[0];
}

export function normalizeSkinList(raw?: string[] | null, highScore = 0): SnakeSkinId[] {
  const set = new Set<SnakeSkinId>(['classic']);
  if (Array.isArray(raw)) {
    for (const id of raw) {
      if (VALID_SKIN_IDS.has(id)) {
        set.add(id as SnakeSkinId);
      }
    }
  }
  for (const skin of SNAKE_SKINS) {
    if (highScore >= skin.milestoneScore) {
      set.add(skin.id);
    }
  }
  return SNAKE_SKINS.filter((s) => set.has(s.id)).map((s) => s.id);
}

export function readLocalSkinState(userId?: string, highScore = 0): StoredSnakeSkinState {
  const fallback: StoredSnakeSkinState = {
    unlockedSkins: normalizeSkinList(['classic'], highScore),
    selectedSkin: 'classic',
  };
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(`${SKIN_STORAGE_KEY_PREFIX}${userId || 'guest'}`);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    const unlocked = normalizeSkinList(parsed?.unlockedSkins, highScore);
    const sel =
      parsed?.selectedSkin && unlocked.includes(parsed.selectedSkin)
        ? (parsed.selectedSkin as SnakeSkinId)
        : 'classic';
    return { unlockedSkins: unlocked, selectedSkin: sel };
  } catch {
    return fallback;
  }
}

export function writeLocalSkinState(
  userId: string | undefined,
  state: StoredSnakeSkinState
): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(
      `${SKIN_STORAGE_KEY_PREFIX}${userId || 'guest'}`,
      JSON.stringify(state)
    );
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Computes visual styles for a specific body segment based on the active skin tier.
 */
export function getSnakeSegmentStyle(
  skin: SnakeSkinDefinition,
  segIdx: number,
  isTail: boolean
): React.CSSProperties {
  const palette = skin.palette;
  const c1 = palette[segIdx % palette.length];
  const c2 = palette[(segIdx + 1) % palette.length];
  const c3 = palette[(segIdx + 2) % palette.length];

  switch (skin.pattern) {
    case 'solid':
      return {
        backgroundColor: segIdx % 2 === 1 ? '#9ED926' : isTail ? '#C5F046' : '#84C419',
        border: '1px solid rgba(103, 158, 22, 0.45)',
      };
    case 'stripe':
      return {
        backgroundColor: c1,
        border: `1px solid ${skin.accentColor}88`,
        boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.35)',
      };
    case 'tri':
      return {
        background: `linear-gradient(135deg, ${c1}, ${c2})`,
        border: '1px solid rgba(255,255,255,0.45)',
        boxShadow: '0 1px 3px rgba(13, 148, 136, 0.25)',
      };
    case 'gradient':
      return {
        background: `linear-gradient(135deg, ${c1} 0%, ${c2} 100%)`,
        border: '1px solid rgba(255,255,255,0.5)',
        boxShadow: `0 0 6px ${c1}55, inset 0 1px 2px rgba(255,255,255,0.45)`,
      };
    case 'neon':
      return {
        background: `linear-gradient(135deg, ${c1}, ${c2})`,
        border: '1px solid rgba(255,255,255,0.7)',
        boxShadow: `0 0 8px ${c1}AA, inset 0 0 3px rgba(255,255,255,0.6)`,
      };
    case 'flame':
      return {
        background: `linear-gradient(145deg, ${c1}, ${c2}, ${c3})`,
        border: '1px solid rgba(254, 240, 138, 0.65)',
        boxShadow: `0 0 8px ${c2}99, inset 0 1px 2px rgba(255,255,255,0.45)`,
      };
    case 'aurora':
      return {
        background: `linear-gradient(135deg, ${c1} 0%, ${c2} 55%, ${c3} 100%)`,
        border: '1px solid rgba(224, 242, 254, 0.75)',
        boxShadow: `0 0 9px ${c2}99, inset 0 1px 2px rgba(255,255,255,0.55)`,
      };
    case 'cosmic':
      return {
        background: `radial-gradient(circle at 30% 30%, #FFFFFF 0%, ${c1} 28%, ${c2} 70%, ${c3} 100%)`,
        border: '1px solid rgba(233, 213, 255, 0.75)',
        boxShadow: `0 0 10px ${c2}AA`,
      };
    case 'prismatic':
      return {
        background: `linear-gradient(${(segIdx * 36) % 360}deg, ${c1}, ${c2}, ${c3})`,
        border: '1.5px solid rgba(253, 224, 71, 0.9)',
        boxShadow: `0 0 11px ${c2}CC, 0 0 4px rgba(250, 204, 21, 0.85)`,
      };
  }
}

/**
 * Persists ONLY newly unlocked skin IDs or a newly changed equipped skin via minimal RPC.
 */
export async function persistWormSkinProgress(
  supabase: SupabaseClient,
  profile: UserProfile | undefined,
  options: {
    newSkins?: SnakeSkinId[];
    selectedSkin?: SnakeSkinId;
  }
): Promise<boolean> {
  if (!profile?.id) return false;
  const hasNewSkins = Boolean(options.newSkins && options.newSkins.length > 0);
  const hasSelection = Boolean(options.selectedSkin);
  if (!hasNewSkins && !hasSelection) return true;

  if (isNativeEndpointUnavailable('save_worm_skin_progress')) {
    return false;
  }

  try {
    const res = await withTimeout(
      supabase.rpc('save_worm_skin_progress', {
        p_new_skins: hasNewSkins ? options.newSkins : null,
        p_selected_skin: options.selectedSkin || null,
      }),
      6000
    );

    if (res?.error) {
      markNativeEndpointUnavailable('save_worm_skin_progress', res.error);
      return false;
    }
    return true;
  } catch {
    return false;
  }
}
