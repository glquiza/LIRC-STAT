-- =============================================================================
-- Migration: Snake Skin Unlock & Persistence System
-- =============================================================================
-- Free-Tier Optimal Design:
-- 1. Reuses existing `public.worm_snake_scores` table (0 new tables/channels).
-- 2. Adds `unlocked_skins text[]` and `selected_skin text` with strict checks.
-- 3. `save_worm_skin_progress()` updates ONLY when new skins are unlocked or
--    when `selected_skin` actually changes (avoiding redundant DB writes).
-- 4. Also exposes `backfill_worm_unlocked_skins_from_score()` logic inside
--    `upsert_worm_snake_score()` so milestone unlocks persist permanently.
-- =============================================================================

alter table public.worm_snake_scores
  add column if not exists unlocked_skins text[] not null default array['classic']::text[];

alter table public.worm_snake_scores
  add column if not exists selected_skin text not null default 'classic';

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'worm_snake_scores_valid_selected_skin'
      and conrelid = 'public.worm_snake_scores'::regclass
  ) then
    alter table public.worm_snake_scores
      add constraint worm_snake_scores_valid_selected_skin
      check (
        selected_skin in (
          'classic',
          'citrus_splash',
          'coral_lagoon',
          'berry_pop',
          'neon_arcade',
          'sunset_blaze',
          'aurora_prism',
          'cosmic_nebula',
          'mythic_prismatic'
        )
      );
  end if;
end $$;

-- Ensure existing rows with high scores >= 25 automatically get their earned milestone skins
update public.worm_snake_scores
set unlocked_skins = (
  select array_agg(distinct s)
  from unnest(
    coalesce(unlocked_skins, array['classic']::text[])
    || array['classic']::text[]
    || case when highest_score >= 25  then array['citrus_splash']::text[] else array[]::text[] end
    || case when highest_score >= 50  then array['coral_lagoon']::text[] else array[]::text[] end
    || case when highest_score >= 75  then array['berry_pop']::text[] else array[]::text[] end
    || case when highest_score >= 100 then array['neon_arcade']::text[] else array[]::text[] end
    || case when highest_score >= 125 then array['sunset_blaze']::text[] else array[]::text[] end
    || case when highest_score >= 150 then array['aurora_prism']::text[] else array[]::text[] end
    || case when highest_score >= 175 then array['cosmic_nebula']::text[] else array[]::text[] end
    || case when highest_score >= 200 then array['mythic_prismatic']::text[] else array[]::text[] end
  ) as s
)
where highest_score >= 25
   or unlocked_skins is null
   or not ('classic' = any(unlocked_skins));

-- Update upsert_worm_snake_score to also auto-unlock earned skins permanently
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
  v_clean_code text;
  v_earned text[];
  v_row public.worm_snake_scores;
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  select * into v_profile from public.user_profiles where id = v_uid and is_active = true;
  if not found then
    raise exception 'Active staff profile required.';
  end if;

  -- Strip internal encoding from staff_code if present
  v_clean_code := split_part(
    regexp_replace(coalesce(v_profile.staff_code, ''), '^(APPROVED_REQ|PENDING_REQ|REJECTED_REQ)::', ''),
    '::',
    1
  );

  v_earned := array['classic']::text[]
    || case when v_clean_score >= 25  then array['citrus_splash']::text[] else array[]::text[] end
    || case when v_clean_score >= 50  then array['coral_lagoon']::text[] else array[]::text[] end
    || case when v_clean_score >= 75  then array['berry_pop']::text[] else array[]::text[] end
    || case when v_clean_score >= 100 then array['neon_arcade']::text[] else array[]::text[] end
    || case when v_clean_score >= 125 then array['sunset_blaze']::text[] else array[]::text[] end
    || case when v_clean_score >= 150 then array['aurora_prism']::text[] else array[]::text[] end
    || case when v_clean_score >= 175 then array['cosmic_nebula']::text[] else array[]::text[] end
    || case when v_clean_score >= 200 then array['mythic_prismatic']::text[] else array[]::text[] end;

  insert into public.worm_snake_scores (
    user_id, full_name, staff_code, highest_score, unlocked_skins, selected_skin, updated_at
  )
  values (
    v_uid,
    coalesce(v_profile.full_name, 'Student Assistant'),
    v_clean_code,
    v_clean_score,
    v_earned,
    'classic',
    now()
  )
  on conflict (user_id) do update
  set
    full_name = excluded.full_name,
    staff_code = excluded.staff_code,
    highest_score = greatest(public.worm_snake_scores.highest_score, excluded.highest_score),
    unlocked_skins = (
      select array_agg(distinct s)
      from unnest(coalesce(public.worm_snake_scores.unlocked_skins, array['classic']::text[]) || excluded.unlocked_skins) as s
    ),
    updated_at = now()
  returning * into v_row;

  return v_row;
end;
$$;

-- Lightweight RPC to save ONLY newly unlocked skins or a changed equipped skin
create or replace function public.save_worm_skin_progress(
  p_new_skins text[] default null,
  p_selected_skin text default null
)
returns public.worm_snake_scores
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_profile public.user_profiles;
  v_clean_code text;
  v_allowed text[] := array[
    'classic',
    'citrus_splash',
    'coral_lagoon',
    'berry_pop',
    'neon_arcade',
    'sunset_blaze',
    'aurora_prism',
    'cosmic_nebula',
    'mythic_prismatic'
  ];
  v_valid_new text[] := array[]::text[];
  v_existing public.worm_snake_scores;
  v_merged_skins text[];
  v_next_selected text;
  v_row public.worm_snake_scores;
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  select * into v_profile from public.user_profiles where id = v_uid and is_active = true;
  if not found then
    raise exception 'Active staff profile required.';
  end if;

  if p_new_skins is not null then
    select coalesce(array_agg(distinct s), array[]::text[])
    into v_valid_new
    from unnest(p_new_skins) as s
    where s = any(v_allowed);
  end if;

  select * into v_existing from public.worm_snake_scores where user_id = v_uid;

  if not found then
    v_clean_code := split_part(
      regexp_replace(coalesce(v_profile.staff_code, ''), '^(APPROVED_REQ|PENDING_REQ|REJECTED_REQ)::', ''),
      '::',
      1
    );
    v_merged_skins := (
      select array_agg(distinct s)
      from unnest(array['classic']::text[] || v_valid_new) as s
    );
    v_next_selected := case
      when p_selected_skin is not null and p_selected_skin = any(v_merged_skins) then p_selected_skin
      else 'classic'
    end;

    insert into public.worm_snake_scores (
      user_id, full_name, staff_code, highest_score, unlocked_skins, selected_skin, updated_at
    )
    values (
      v_uid,
      coalesce(v_profile.full_name, 'Student Assistant'),
      v_clean_code,
      0,
      v_merged_skins,
      v_next_selected,
      now()
    )
    returning * into v_row;

    return v_row;
  end if;

  v_merged_skins := (
    select array_agg(distinct s)
    from unnest(coalesce(v_existing.unlocked_skins, array['classic']::text[]) || v_valid_new) as s
  );

  v_next_selected := case
    when p_selected_skin is not null and p_selected_skin = any(v_merged_skins) then p_selected_skin
    else v_existing.selected_skin
  end;

  -- Skip write completely if nothing actually changed
  if v_merged_skins @> coalesce(v_existing.unlocked_skins, array[]::text[])
     and coalesce(v_existing.unlocked_skins, array[]::text[]) @> v_merged_skins
     and v_next_selected = v_existing.selected_skin then
    return v_existing;
  end if;

  update public.worm_snake_scores
  set
    unlocked_skins = v_merged_skins,
    selected_skin = v_next_selected,
    updated_at = now()
  where user_id = v_uid
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.save_worm_skin_progress(text[], text) from public, anon;
grant execute on function public.save_worm_skin_progress(text[], text) to authenticated;

notify pgrst, 'reload schema';
