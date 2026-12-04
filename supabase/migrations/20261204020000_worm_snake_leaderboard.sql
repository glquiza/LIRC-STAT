-- =============================================================================
-- Migration: Worm Snake Game Leaderboard (Student Assistants High Scores)
-- Creates public.worm_snake_scores, upsert_worm_snake_score RPC, and excludes
-- fallback SNAKE_SCORE:: carriers from activity_logs.
-- =============================================================================

create table if not exists public.worm_snake_scores (
  user_id uuid primary key references public.user_profiles(id) on delete cascade,
  full_name text not null,
  staff_code text default '',
  highest_score integer not null default 0 check (highest_score >= 0),
  updated_at timestamptz not null default now()
);

alter table public.worm_snake_scores enable row level security;

drop policy if exists "worm_snake_scores_select_staff" on public.worm_snake_scores;
create policy "worm_snake_scores_select_staff"
  on public.worm_snake_scores
  for select
  to authenticated
  using (true);

grant select on public.worm_snake_scores to authenticated;

create or replace function public.upsert_worm_snake_score(p_score integer)
returns public.worm_snake_scores
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_profile public.user_profiles;
  v_clean_score integer := greatest(0, coalesce(p_score, 0));
  v_row public.worm_snake_scores;
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  select * into v_profile from public.user_profiles where id = v_uid and is_active = true;
  if not found then
    raise exception 'Active staff profile required.';
  end if;

  insert into public.worm_snake_scores (user_id, full_name, staff_code, highest_score, updated_at)
  values (
    v_uid,
    coalesce(v_profile.full_name, 'Student Assistant'),
    coalesce(v_profile.staff_code, ''),
    v_clean_score,
    now()
  )
  on conflict (user_id) do update
  set
    full_name = excluded.full_name,
    staff_code = excluded.staff_code,
    highest_score = greatest(public.worm_snake_scores.highest_score, excluded.highest_score),
    updated_at = now()
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.upsert_worm_snake_score(integer) from public;
grant execute on function public.upsert_worm_snake_score(integer) to authenticated;

-- Clean any fallback snake score carrier entries from activity_logs
delete from public.activity_logs
where
  actor_name like 'SNAKE_SCORE::%'
  or description like '%SNAKE_SCORE::%'
  or description like '%(@snake_%'
  or coalesce(metadata->>'staff_code', '') like 'SNAKE_SC::%';
