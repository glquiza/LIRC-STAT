-- =============================================================================
-- Migration: XOX (Tic-Tac-Toe) Multiplayer Leaderboard & Match Ledger
-- =============================================================================
-- Design principles (Free-Tier Optimal):
-- 1. Live availability, invitations, game moves, and rematch handshakes run
--    over Supabase Realtime Presence + Broadcast (zero DB writes mid-game).
-- 2. `public.xox_player_stats` stores 1 aggregated row per participating SA
--    (never recomputed from historical match logs when loading leaderboard).
-- 3. `public.xox_completed_matches` serves as a minimal deduplication ledger
--    (no per-move history stored) so `record_xox_match_result()` guarantees each
--    completed match increments stats for both players strictly once.
-- 4. Direct client INSERT/UPDATE/DELETE on stats tables is revoked so users
--    cannot tamper with scores manually.
-- =============================================================================

create table if not exists public.xox_player_stats (
  user_id uuid primary key references public.user_profiles(id) on delete cascade,
  full_name text not null,
  staff_code text default '',
  total_matches integer not null default 0 check (total_matches >= 0),
  wins integer not null default 0 check (wins >= 0),
  losses integer not null default 0 check (losses >= 0),
  draws integer not null default 0 check (draws >= 0),
  updated_at timestamptz not null default now()
);

create index if not exists xox_player_stats_ranking_idx
  on public.xox_player_stats (wins desc, losses asc, total_matches desc, full_name asc);

alter table public.xox_player_stats enable row level security;

drop policy if exists "xox_player_stats_select_staff" on public.xox_player_stats;
create policy "xox_player_stats_select_staff"
  on public.xox_player_stats
  for select
  to authenticated
  using (true);

revoke insert, update, delete on table public.xox_player_stats from anon, authenticated;
grant select on table public.xox_player_stats to authenticated;

create table if not exists public.xox_completed_matches (
  id uuid primary key,
  player_x_id uuid not null references public.user_profiles(id) on delete cascade,
  player_o_id uuid not null references public.user_profiles(id) on delete cascade,
  winner_id uuid references public.user_profiles(id) on delete set null,
  result text not null check (result in ('x_win', 'o_win', 'draw')),
  completed_at timestamptz not null default now(),
  constraint xox_distinct_players check (player_x_id <> player_o_id)
);

create index if not exists xox_completed_matches_completed_at_idx
  on public.xox_completed_matches (completed_at desc);

alter table public.xox_completed_matches enable row level security;

drop policy if exists "xox_completed_matches_select_staff" on public.xox_completed_matches;
create policy "xox_completed_matches_select_staff"
  on public.xox_completed_matches
  for select
  to authenticated
  using (true);

revoke insert, update, delete on table public.xox_completed_matches from anon, authenticated;
grant select on table public.xox_completed_matches to authenticated;

create or replace function public.record_xox_match_result(
  p_match_id uuid,
  p_player_x_id uuid,
  p_player_o_id uuid,
  p_result text,
  p_player_x_name text default '',
  p_player_x_code text default '',
  p_player_o_name text default '',
  p_player_o_code text default ''
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_inserted_id uuid;
  v_winner_id uuid;
  v_x_name text;
  v_x_code text;
  v_o_name text;
  v_o_code text;
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  if p_match_id is null or p_player_x_id is null or p_player_o_id is null then
    raise exception 'Match ID and player IDs are required.';
  end if;

  if p_player_x_id = p_player_o_id then
    raise exception 'Players must be distinct.';
  end if;

  if v_uid <> p_player_x_id and v_uid <> p_player_o_id then
    raise exception 'Unauthorized: caller is not a participant in this match.';
  end if;

  if p_result not in ('x_win', 'o_win', 'draw') then
    raise exception 'Invalid match result.';
  end if;

  v_winner_id := case
    when p_result = 'x_win' then p_player_x_id
    when p_result = 'o_win' then p_player_o_id
    else null
  end;

  -- Idempotent guard: only the first caller to insert this match_id updates stats
  insert into public.xox_completed_matches (
    id, player_x_id, player_o_id, winner_id, result, completed_at
  ) values (
    p_match_id, p_player_x_id, p_player_o_id, v_winner_id, p_result, now()
  )
  on conflict (id) do nothing
  returning id into v_inserted_id;

  if v_inserted_id is null then
    return false;
  end if;

  select coalesce(nullif(trim(full_name), ''), nullif(trim(p_player_x_name), ''), 'Student Assistant'),
         coalesce(nullif(trim(p_player_x_code), ''), nullif(trim(staff_code), ''), '')
  into v_x_name, v_x_code
  from public.user_profiles
  where id = p_player_x_id;

  select coalesce(nullif(trim(full_name), ''), nullif(trim(p_player_o_name), ''), 'Student Assistant'),
         coalesce(nullif(trim(p_player_o_code), ''), nullif(trim(staff_code), ''), '')
  into v_o_name, v_o_code
  from public.user_profiles
  where id = p_player_o_id;

  v_x_name := coalesce(v_x_name, nullif(trim(p_player_x_name), ''), 'Student Assistant');
  v_o_name := coalesce(v_o_name, nullif(trim(p_player_o_name), ''), 'Student Assistant');

  -- Update Player X stats
  insert into public.xox_player_stats (
    user_id, full_name, staff_code, total_matches, wins, losses, draws, updated_at
  ) values (
    p_player_x_id,
    v_x_name,
    coalesce(v_x_code, ''),
    1,
    case when p_result = 'x_win' then 1 else 0 end,
    case when p_result = 'o_win' then 1 else 0 end,
    case when p_result = 'draw' then 1 else 0 end,
    now()
  )
  on conflict (user_id) do update set
    full_name = excluded.full_name,
    staff_code = coalesce(nullif(excluded.staff_code, ''), public.xox_player_stats.staff_code),
    wins = public.xox_player_stats.wins + (case when p_result = 'x_win' then 1 else 0 end),
    losses = public.xox_player_stats.losses + (case when p_result = 'o_win' then 1 else 0 end),
    draws = public.xox_player_stats.draws + (case when p_result = 'draw' then 1 else 0 end),
    total_matches = (
      public.xox_player_stats.wins
      + public.xox_player_stats.losses
      + public.xox_player_stats.draws
      + 1
    ),
    updated_at = now();

  -- Update Player O stats
  insert into public.xox_player_stats (
    user_id, full_name, staff_code, total_matches, wins, losses, draws, updated_at
  ) values (
    p_player_o_id,
    v_o_name,
    coalesce(v_o_code, ''),
    1,
    case when p_result = 'o_win' then 1 else 0 end,
    case when p_result = 'x_win' then 1 else 0 end,
    case when p_result = 'draw' then 1 else 0 end,
    now()
  )
  on conflict (user_id) do update set
    full_name = excluded.full_name,
    staff_code = coalesce(nullif(excluded.staff_code, ''), public.xox_player_stats.staff_code),
    wins = public.xox_player_stats.wins + (case when p_result = 'o_win' then 1 else 0 end),
    losses = public.xox_player_stats.losses + (case when p_result = 'x_win' then 1 else 0 end),
    draws = public.xox_player_stats.draws + (case when p_result = 'draw' then 1 else 0 end),
    total_matches = (
      public.xox_player_stats.wins
      + public.xox_player_stats.losses
      + public.xox_player_stats.draws
      + 1
    ),
    updated_at = now();

  return true;
end;
$$;

revoke all on function public.record_xox_match_result(uuid, uuid, uuid, text, text, text, text, text) from public;
grant execute on function public.record_xox_match_result(uuid, uuid, uuid, text, text, text, text, text) to authenticated;

notify pgrst, 'reload schema';
