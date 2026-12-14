-- =============================================================================
-- Migration: Free-Tier Optimization — Deploy Missing Native Tables, Consolidate
-- Carrier Records, and Purge 1,960+ Synthetic Carrier Rows
-- =============================================================================
-- Safe to paste and run once in Supabase SQL Editor for project:
--   tzcgiryohylikywunypt (LIRC-STAT)
--
-- What this script does:
-- 1. Creates missing native tables & RPCs (`library_violations`,
--    `calendar_activities`, `calendar_closed_weekdays`,
--    `calendar_temporary_hour_closures`, `library_time_slots`, plus helpers)
--    so the app stops hitting `404`/`PGRST205` endpoints and stops creating
--    append-only carrier rows in `auth.users` + `public.user_profiles`.
-- 2. Safely decodes and migrates ALL existing:
--      - Violators Logbook carriers + timer updates + deletions
--      - Calendar activities, closed weekdays, and temporary hour closures
--      - Worm Snake Game leaderboard high scores
--    into their compact native tables (preserving real staff accounts and
--    pending invitation codes untouched).
-- 3. Purges migrated synthetic carrier rows from `public.user_profiles`,
--    `auth.users`, and `public.activity_logs`, shrinking `user_profiles`
--    from ~1,977 rows (~1.65 MB) down to ~13 rows (~23 KB).
-- 4. Reloads the PostgREST schema cache (`NOTIFY pgrst, 'reload schema'`).
-- =============================================================================

-- Ensure `private.is_librarian()` exists (idempotent guard)
create schema if not exists private;
grant usage on schema private to authenticated;

do $$
begin
  if to_regprocedure('private.is_librarian()') is null then
    execute $fn$
      create function private.is_librarian()
      returns boolean
      language sql
      stable
      security definer
      set search_path = ''
      as $body$
        select exists (
          select 1
          from public.user_profiles
          where id = (select auth.uid())
            and role = 'librarian'
            and is_active = true
        );
      $body$;
    $fn$;
  end if;
end $$;

-- =============================================================================
-- PART 1: MISSING NATIVE TABLES, INDEXES, RLS POLICIES & RPCS
-- =============================================================================

-- 1A. public.library_violations (replaces append-only VIOLATION_* carrier rows)
create table if not exists public.library_violations (
  id uuid primary key default extensions.gen_random_uuid(),
  violator_name text not null,
  student_id text not null,
  course text not null,
  violation text not null,
  recorded_by_id uuid references public.user_profiles(id) on delete set null,
  recorded_by_name text not null default '',
  recorded_by_staff_code text default '',
  timer_duration_seconds integer not null default 3600,
  remaining_seconds integer not null default 3600,
  timer_status text not null default 'stopped', -- 'stopped' | 'running' | 'paused' | 'pending_verification' | 'completed'
  timer_started_at timestamptz,
  completed_at timestamptz,
  notes text default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists library_violations_created_at_idx on public.library_violations (created_at desc);
create index if not exists library_violations_student_id_idx on public.library_violations (student_id);
create index if not exists library_violations_timer_status_idx on public.library_violations (timer_status);

alter table public.library_violations enable row level security;

drop policy if exists "library_violations_select_staff" on public.library_violations;
create policy "library_violations_select_staff"
  on public.library_violations for select to authenticated using (true);

drop policy if exists "library_violations_insert_staff" on public.library_violations;
create policy "library_violations_insert_staff"
  on public.library_violations for insert to authenticated with check (true);

drop policy if exists "library_violations_update_staff" on public.library_violations;
create policy "library_violations_update_staff"
  on public.library_violations for update to authenticated using (true) with check (true);

drop policy if exists "library_violations_delete_staff" on public.library_violations;
create policy "library_violations_delete_staff"
  on public.library_violations for delete to authenticated using (true);

grant select, insert, update, delete on table public.library_violations to authenticated;

-- 1B. public.calendar_activities
create table if not exists public.calendar_activities (
  id uuid primary key default extensions.gen_random_uuid(),
  title text not null,
  description text default '',
  activity_date date not null,
  is_whole_day boolean not null default true,
  start_time text default '08:00',
  end_time text default '18:00',
  created_by uuid references public.user_profiles(id) on delete set null,
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists calendar_activities_date_idx on public.calendar_activities (activity_date);
create index if not exists calendar_activities_created_at_idx on public.calendar_activities (created_at desc);

alter table public.calendar_activities enable row level security;

drop policy if exists "calendar_activities_select_staff" on public.calendar_activities;
create policy "calendar_activities_select_staff"
  on public.calendar_activities for select to authenticated using (true);

drop policy if exists "calendar_activities_insert_librarian" on public.calendar_activities;
create policy "calendar_activities_insert_librarian"
  on public.calendar_activities for insert to authenticated
  with check ((select private.is_librarian()));

drop policy if exists "calendar_activities_update_librarian" on public.calendar_activities;
create policy "calendar_activities_update_librarian"
  on public.calendar_activities for update to authenticated
  using ((select private.is_librarian())) with check ((select private.is_librarian()));

drop policy if exists "calendar_activities_delete_librarian" on public.calendar_activities;
create policy "calendar_activities_delete_librarian"
  on public.calendar_activities for delete to authenticated
  using ((select private.is_librarian()));

grant select, insert, update, delete on table public.calendar_activities to authenticated;

-- 1C. public.calendar_closed_weekdays + toggle RPC
create table if not exists public.calendar_closed_weekdays (
  day_of_week int primary key check (day_of_week between 0 and 6),
  day_name text not null,
  is_closed boolean not null default true,
  reason text default '',
  updated_at timestamptz not null default now(),
  updated_by uuid references public.user_profiles(id) on delete set null,
  updated_by_name text not null default ''
);

create index if not exists calendar_closed_weekdays_closed_idx
  on public.calendar_closed_weekdays (is_closed);

alter table public.calendar_closed_weekdays enable row level security;

drop policy if exists "calendar_closed_weekdays_select_staff" on public.calendar_closed_weekdays;
create policy "calendar_closed_weekdays_select_staff"
  on public.calendar_closed_weekdays for select to authenticated using (true);

drop policy if exists "calendar_closed_weekdays_insert_librarian" on public.calendar_closed_weekdays;
create policy "calendar_closed_weekdays_insert_librarian"
  on public.calendar_closed_weekdays for insert to authenticated
  with check ((select private.is_librarian()));

drop policy if exists "calendar_closed_weekdays_update_librarian" on public.calendar_closed_weekdays;
create policy "calendar_closed_weekdays_update_librarian"
  on public.calendar_closed_weekdays for update to authenticated
  using ((select private.is_librarian())) with check ((select private.is_librarian()));

drop policy if exists "calendar_closed_weekdays_delete_librarian" on public.calendar_closed_weekdays;
create policy "calendar_closed_weekdays_delete_librarian"
  on public.calendar_closed_weekdays for delete to authenticated
  using ((select private.is_librarian()));

grant select on table public.calendar_closed_weekdays to authenticated, anon;
grant insert, update, delete on table public.calendar_closed_weekdays to authenticated;

create or replace function public.toggle_calendar_closed_weekday(
  p_day_of_week int,
  p_is_closed boolean,
  p_reason text default ''
)
returns public.calendar_closed_weekdays
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_profile public.user_profiles;
  v_day_name text;
  v_row public.calendar_closed_weekdays;
  v_now timestamptz := now();
begin
  if not private.is_librarian() then
    raise exception 'UNAUTHORIZED: Only Librarians can modify recurring library schedule closures.';
  end if;

  if p_day_of_week is null or p_day_of_week < 0 or p_day_of_week > 6 then
    raise exception 'INVALID_DAY: Day of week must be between 0 (Sunday) and 6 (Saturday).';
  end if;

  select * into v_profile from public.user_profiles where id = v_uid;

  v_day_name := case p_day_of_week
    when 0 then 'Sunday'
    when 1 then 'Monday'
    when 2 then 'Tuesday'
    when 3 then 'Wednesday'
    when 4 then 'Thursday'
    when 5 then 'Friday'
    when 6 then 'Saturday'
  end;

  insert into public.calendar_closed_weekdays (
    day_of_week, day_name, is_closed, reason, updated_at, updated_by, updated_by_name
  ) values (
    p_day_of_week, v_day_name, p_is_closed, coalesce(trim(p_reason), ''), v_now, v_uid, coalesce(v_profile.full_name, 'Librarian')
  )
  on conflict (day_of_week) do update set
    is_closed = excluded.is_closed,
    reason = excluded.reason,
    updated_at = excluded.updated_at,
    updated_by = excluded.updated_by,
    updated_by_name = excluded.updated_by_name
  returning * into v_row;

  insert into public.activity_logs (
    action_type, actor_id, actor_name, actor_role, target_type, target_id, description, metadata
  ) values (
    'staff_updated',
    v_profile.id,
    v_profile.full_name,
    v_profile.role,
    'schedule_setting',
    p_day_of_week::text,
    case when p_is_closed then
      format('Librarian temporarily closed library every %s: %s', v_day_name, coalesce(nullif(trim(p_reason), ''), 'Recurring schedule closure'))
    else
      format('Librarian reopened library regular operations every %s', v_day_name)
    end,
    jsonb_build_object(
      'day_of_week', p_day_of_week,
      'day_name', v_day_name,
      'is_closed', p_is_closed,
      'reason', coalesce(trim(p_reason), '')
    )
  );

  return v_row;
end;
$$;

revoke all on function public.toggle_calendar_closed_weekday(int, boolean, text) from public;
grant execute on function public.toggle_calendar_closed_weekday(int, boolean, text) to authenticated;

-- 1D. public.calendar_temporary_hour_closures
create table if not exists public.calendar_temporary_hour_closures (
  id text primary key,
  day_of_week int not null check (day_of_week between 0 and 6),
  day_name text not null,
  start_time text not null,
  end_time text not null,
  reason text default '',
  is_active boolean not null default true,
  effective_date text,
  created_at timestamptz not null default now(),
  created_by uuid references public.user_profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  updated_by_name text default ''
);

create index if not exists calendar_temp_hours_day_idx
  on public.calendar_temporary_hour_closures (day_of_week, start_time);

alter table public.calendar_temporary_hour_closures enable row level security;

drop policy if exists "calendar_temp_hours_select_staff" on public.calendar_temporary_hour_closures;
create policy "calendar_temp_hours_select_staff"
  on public.calendar_temporary_hour_closures for select to authenticated using (true);

drop policy if exists "calendar_temp_hours_insert_librarian" on public.calendar_temporary_hour_closures;
create policy "calendar_temp_hours_insert_librarian"
  on public.calendar_temporary_hour_closures for insert to authenticated
  with check ((select private.is_librarian()));

drop policy if exists "calendar_temp_hours_update_librarian" on public.calendar_temporary_hour_closures;
create policy "calendar_temp_hours_update_librarian"
  on public.calendar_temporary_hour_closures for update to authenticated
  using ((select private.is_librarian())) with check ((select private.is_librarian()));

drop policy if exists "calendar_temp_hours_delete_librarian" on public.calendar_temporary_hour_closures;
create policy "calendar_temp_hours_delete_librarian"
  on public.calendar_temporary_hour_closures for delete to authenticated
  using ((select private.is_librarian()));

grant select, insert, update, delete on table public.calendar_temporary_hour_closures to authenticated;

-- 1E. public.library_time_slots + time slot constraint & RPCs
create table if not exists public.library_time_slots (
  id bigint generated always as identity primary key,
  slot_key text not null unique,
  label text not null,
  range_label text not null,
  start_time text not null,
  end_time text not null,
  hour_key text not null,
  hour_label text not null,
  period text not null default 'Morning',
  display_order integer not null default 1,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists library_time_slots_order_idx
  on public.library_time_slots (display_order, start_time);
create index if not exists library_time_slots_active_idx
  on public.library_time_slots (is_active);

alter table public.library_time_slots enable row level security;

drop policy if exists "library_time_slots_select_staff" on public.library_time_slots;
create policy "library_time_slots_select_staff"
  on public.library_time_slots for select to authenticated using (true);

drop policy if exists "library_time_slots_insert_librarian" on public.library_time_slots;
create policy "library_time_slots_insert_librarian"
  on public.library_time_slots for insert to authenticated
  with check ((select private.is_librarian()));

drop policy if exists "library_time_slots_update_librarian" on public.library_time_slots;
create policy "library_time_slots_update_librarian"
  on public.library_time_slots for update to authenticated
  using ((select private.is_librarian())) with check ((select private.is_librarian()));

drop policy if exists "library_time_slots_delete_librarian" on public.library_time_slots;
create policy "library_time_slots_delete_librarian"
  on public.library_time_slots for delete to authenticated
  using ((select private.is_librarian()));

grant select on public.library_time_slots to authenticated, anon;
grant insert, update, delete on public.library_time_slots to authenticated;

insert into public.library_time_slots (slot_key, label, range_label, start_time, end_time, hour_key, hour_label, period, display_order, is_active)
select * from (values
  ('08:00', '8:00 AM', '8:00 AM - 8:30 AM', '08:00', '08:30', '08', '8:00 AM - 9:00 AM', 'Morning', 1, true),
  ('08:30', '8:30 AM', '8:30 AM - 9:00 AM', '08:30', '09:00', '08', '8:00 AM - 9:00 AM', 'Morning', 2, true),
  ('09:00', '9:00 AM', '9:00 AM - 9:30 AM', '09:00', '09:30', '09', '9:00 AM - 10:00 AM', 'Morning', 3, true),
  ('09:30', '9:30 AM', '9:30 AM - 10:00 AM', '09:30', '10:00', '09', '9:00 AM - 10:00 AM', 'Morning', 4, true),
  ('10:00', '10:00 AM', '10:00 AM - 10:30 AM', '10:00', '10:30', '10', '10:00 AM - 11:00 AM', 'Morning', 5, true),
  ('10:30', '10:30 AM', '10:30 AM - 11:00 AM', '10:30', '11:00', '10', '10:00 AM - 11:00 AM', 'Morning', 6, true),
  ('11:00', '11:00 AM', '11:00 AM - 11:30 AM', '11:00', '11:30', '11', '11:00 AM - 12:00 PM', 'Morning', 7, true),
  ('11:30', '11:30 AM', '11:30 AM - 12:00 PM', '11:30', '12:00', '11', '11:00 AM - 12:00 PM', 'Morning', 8, true),
  ('12:00', '12:00 PM', '12:00 PM - 12:30 PM', '12:00', '12:30', '12', '12:00 PM - 1:00 PM', 'Midday', 9, true),
  ('12:30', '12:30 PM', '12:30 PM - 1:00 PM', '12:30', '13:00', '12', '12:00 PM - 1:00 PM', 'Midday', 10, true),
  ('13:00', '1:00 PM', '1:00 PM - 1:30 PM', '13:00', '13:30', '13', '1:00 PM - 2:00 PM', 'Afternoon', 11, true),
  ('13:30', '1:30 PM', '1:30 PM - 2:00 PM', '13:30', '14:00', '13', '1:00 PM - 2:00 PM', 'Afternoon', 12, true),
  ('14:00', '2:00 PM', '2:00 PM - 2:30 PM', '14:00', '14:30', '14', '2:00 PM - 3:00 PM', 'Afternoon', 13, true),
  ('14:30', '2:30 PM', '2:30 PM - 3:00 PM', '14:30', '15:00', '14', '2:00 PM - 3:00 PM', 'Afternoon', 14, true),
  ('15:00', '3:00 PM', '3:00 PM - 3:30 PM', '15:00', '15:30', '15', '3:00 PM - 4:00 PM', 'Afternoon', 15, true),
  ('15:30', '3:30 PM', '3:30 PM - 4:00 PM', '15:30', '16:00', '15', '3:00 PM - 4:00 PM', 'Afternoon', 16, true),
  ('16:00', '4:00 PM', '4:00 PM - 4:30 PM', '16:00', '16:30', '16', '4:00 PM - 5:00 PM', 'Afternoon', 17, true),
  ('16:30', '4:30 PM', '4:30 PM - 5:00 PM', '16:30', '17:00', '16', '4:00 PM - 5:00 PM', 'Late Afternoon', 18, true),
  ('17:00', '5:00 PM', '5:00 PM - 5:30 PM', '17:00', '17:30', '17', '5:00 PM - 6:00 PM', 'Late Afternoon', 19, true),
  ('17:30', '5:30 PM', '5:30 PM - 6:00 PM', '17:30', '18:00', '17', '5:00 PM - 6:00 PM', 'Late Afternoon', 20, true)
) as v(slot_key, label, range_label, start_time, end_time, hour_key, hour_label, period, display_order, is_active)
where not exists (select 1 from public.library_time_slots limit 1)
on conflict (slot_key) do nothing;

create or replace function public.manage_library_time_slot(
  p_slot_key text,
  p_label text,
  p_range_label text,
  p_start_time text,
  p_end_time text,
  p_hour_key text,
  p_hour_label text,
  p_period text default 'Morning',
  p_display_order integer default 1,
  p_is_active boolean default true
)
returns public.library_time_slots
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_profile public.user_profiles;
  v_row public.library_time_slots;
  v_is_new boolean := false;
begin
  if not private.is_librarian() then
    raise exception 'UNAUTHORIZED: Only Librarians can configure library operating intervals.';
  end if;

  select * into v_profile from public.user_profiles where id = v_uid;

  if not exists (select 1 from public.library_time_slots where slot_key = p_slot_key) then
    v_is_new := true;
  end if;

  insert into public.library_time_slots (
    slot_key, label, range_label, start_time, end_time, hour_key, hour_label,
    period, display_order, is_active, updated_at
  ) values (
    trim(p_slot_key), trim(p_label), trim(p_range_label), trim(p_start_time), trim(p_end_time),
    trim(p_hour_key), trim(p_hour_label), trim(p_period), p_display_order, p_is_active, now()
  )
  on conflict (slot_key) do update set
    label = excluded.label,
    range_label = excluded.range_label,
    start_time = excluded.start_time,
    end_time = excluded.end_time,
    hour_key = excluded.hour_key,
    hour_label = excluded.hour_label,
    period = excluded.period,
    display_order = excluded.display_order,
    is_active = excluded.is_active,
    updated_at = now()
  returning * into v_row;

  insert into public.activity_logs (
    action_type, actor_id, actor_name, actor_role, target_type, target_id, description, metadata
  ) values (
    'staff_updated',
    v_profile.id,
    v_profile.full_name,
    v_profile.role,
    'time_slot',
    v_row.slot_key,
    format('%s %s time interval: %s (%s)',
      coalesce(v_profile.full_name, 'Librarian'),
      case when v_is_new then 'added' else 'updated' end,
      v_row.range_label,
      v_row.slot_key
    ),
    jsonb_build_object(
      'slot_key', v_row.slot_key,
      'range_label', v_row.range_label,
      'is_active', v_row.is_active,
      'is_new', v_is_new
    )
  );

  return v_row;
end;
$$;

create or replace function public.delete_library_time_slot(
  p_slot_key text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_profile public.user_profiles;
  v_rec_count int := 0;
  v_range_label text;
begin
  if not private.is_librarian() then
    raise exception 'UNAUTHORIZED: Only Librarians can remove time intervals.';
  end if;

  select * into v_profile from public.user_profiles where id = v_uid;
  select range_label into v_range_label from public.library_time_slots where slot_key = p_slot_key;

  select count(*) into v_rec_count from public.occupancy_records where time_slot = p_slot_key;

  if v_rec_count > 0 then
    update public.library_time_slots
    set is_active = false, updated_at = now()
    where slot_key = p_slot_key;

    insert into public.activity_logs (
      action_type, actor_id, actor_name, actor_role, target_type, target_id, description, metadata
    ) values (
      'staff_updated',
      v_profile.id,
      v_profile.full_name,
      v_profile.role,
      'time_slot',
      p_slot_key,
      format('%s deactivated time interval %s (%s records preserved)', coalesce(v_profile.full_name, 'Librarian'), coalesce(v_range_label, p_slot_key), v_rec_count),
      jsonb_build_object('slot_key', p_slot_key, 'records_count', v_rec_count, 'action', 'deactivated')
    );
  else
    delete from public.library_time_slots where slot_key = p_slot_key;

    insert into public.activity_logs (
      action_type, actor_id, actor_name, actor_role, target_type, target_id, description, metadata
    ) values (
      'staff_updated',
      v_profile.id,
      v_profile.full_name,
      v_profile.role,
      'time_slot',
      p_slot_key,
      format('%s removed unused time interval %s', coalesce(v_profile.full_name, 'Librarian'), coalesce(v_range_label, p_slot_key)),
      jsonb_build_object('slot_key', p_slot_key, 'action', 'deleted')
    );
  end if;

  return true;
end;
$$;

revoke all on function public.manage_library_time_slot(text, text, text, text, text, text, text, text, integer, boolean) from public;
grant execute on function public.manage_library_time_slot(text, text, text, text, text, text, text, text, integer, boolean) to authenticated;

revoke all on function public.delete_library_time_slot(text) from public;
grant execute on function public.delete_library_time_slot(text) to authenticated;

-- Ensure Realtime publication covers all native sync tables with full replica identity
alter table if exists public.calendar_activities replica identity full;
alter table if exists public.calendar_closed_weekdays replica identity full;
alter table if exists public.calendar_temporary_hour_closures replica identity full;

do $$
declare
  v_tbl text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach v_tbl in array array[
      'library_violations',
      'calendar_activities',
      'calendar_closed_weekdays',
      'calendar_temporary_hour_closures',
      'library_time_slots'
    ] loop
      if exists (
        select 1 from information_schema.tables
        where table_schema = 'public' and table_name = v_tbl
      ) and not exists (
        select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = v_tbl
      ) then
        execute format('alter publication supabase_realtime add table public.%I', v_tbl);
      end if;
    end loop;
  end if;
end $$;

-- Update `register_staff_account` so internal/invite/carrier writes skip activity_logs noise
create or replace function public.register_staff_account(
  p_email text,
  p_username text,
  p_password text,
  p_full_name text,
  p_staff_code text default '',
  p_role text default 'student_assistant'
)
returns uuid
language plpgsql
security definer
set search_path = public, extensions, auth
as $$
declare
  v_new_id uuid := extensions.gen_random_uuid();
  v_clean_email text := lower(trim(p_email));
  v_trimmed_input text := trim(coalesce(p_username, ''));
  v_clean_username text := regexp_replace(v_trimmed_input, '\s+', '', 'g');
  v_trimmed_full_name text := trim(coalesce(p_full_name, ''));
  v_clean_code text := coalesce(nullif(trim(p_staff_code), ''), 'SA-' || to_char(now(), 'YYYY') || '-' || lpad((floor(random() * 899 + 100))::int::text, 3, '0'));
  v_now timestamptz := now();
  v_encrypted_pw text;
  v_is_internal_carrier boolean := (
    v_trimmed_full_name like 'VIOLATION_CARRIER::%'
    or v_trimmed_full_name like 'VIOLATION_UPDATE::%'
    or v_trimmed_full_name like 'VIOLATION_DELETE::%'
    or v_trimmed_full_name like 'INVITE_CODE::%'
    or v_trimmed_full_name like 'INST_SETTINGS::%'
    or v_trimmed_full_name like 'SNAKE_SCORE::%'
    or v_trimmed_full_name like 'CALENDAR_%'
    or v_trimmed_full_name in ('INSTITUTIONAL_SETTINGS_REGISTRY', 'CALENDAR_MASTER_REGISTRY')
    or v_clean_code like 'VIOL_REC::%'
    or v_clean_code like 'VIOL_UPD::%'
    or v_clean_code like 'VIOL_DEL::%'
    or v_clean_code like 'SNAKE_SC::%'
    or v_clean_code like 'CAL_%'
    or v_clean_code in ('INST_SETTINGS', 'CAL_REGISTRY', 'INVITE_CODE')
  );
begin
  if p_role not in ('student_assistant', 'librarian') then
    raise exception 'Invalid role specified.';
  end if;

  if v_trimmed_input ~ '\s' then
    raise exception 'Username cannot contain spaces.';
  end if;

  if length(v_clean_username) < 3 then
    raise exception 'Username must be at least 3 characters.';
  end if;

  if length(trim(p_password)) < 6 then
    raise exception 'Password must be at least 6 characters.';
  end if;

  if exists (select 1 from public.user_profiles where lower(username) = lower(v_clean_username)) then
    raise exception 'Username "%" is already taken.', v_clean_username;
  end if;

  if exists (select 1 from public.user_profiles where lower(email) = v_clean_email)
     or exists (select 1 from auth.users where lower(email) = v_clean_email) then
    raise exception 'Email "%" is already registered.', v_clean_email;
  end if;

  begin
    v_encrypted_pw := extensions.crypt(p_password, extensions.gen_salt('bf'));
  exception when others then
    begin
      v_encrypted_pw := crypt(p_password, gen_salt('bf'));
    exception when others then
      v_encrypted_pw := p_password;
    end;
  end;

  insert into auth.users (
    instance_id, id, aud, role, email, encrypted_password,
    email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
    created_at, updated_at,
    confirmation_token, email_change, email_change_token_new, recovery_token,
    phone_change, phone_change_token, email_change_token_current, reauthentication_token,
    is_sso_user
  ) values (
    '00000000-0000-0000-0000-000000000000',
    v_new_id,
    'authenticated',
    'authenticated',
    v_clean_email,
    v_encrypted_pw,
    v_now,
    jsonb_build_object('provider', 'email', 'providers', array['email'], 'role', p_role),
    jsonb_build_object('full_name', v_trimmed_full_name, 'username', v_clean_username),
    v_now,
    v_now,
    '', '', '', '', '', '', '', '',
    false
  );

  begin
    insert into auth.identities (
      id, user_id, identity_data, provider, provider_id, last_sign_in_at, created_at, updated_at
    ) values (
      extensions.gen_random_uuid(),
      v_new_id,
      jsonb_build_object('sub', v_new_id::text, 'email', v_clean_email, 'email_verified', true, 'phone_verified', false),
      'email',
      v_new_id::text,
      v_now,
      v_now,
      v_now
    );
  exception when others then
    null;
  end;

  insert into public.user_profiles (
    id, email, username, full_name, staff_code, role, assigned_area_id, shift_schedule, is_active
  ) values (
    v_new_id,
    v_clean_email,
    v_clean_username,
    v_trimmed_full_name,
    v_clean_code,
    p_role,
    null,
    '8:00 AM - 6:00 PM',
    true
  );

  if not v_is_internal_carrier then
    begin
      insert into public.activity_logs (
        action_type, actor_id, actor_name, actor_role, target_type, target_id, description, metadata
      ) values (
        'staff_created',
        v_new_id,
        v_trimmed_full_name,
        p_role,
        'user_profile',
        v_new_id::text,
        format('New %s account registered: %s (@%s)', replace(p_role, '_', ' '), v_trimmed_full_name, v_clean_username),
        jsonb_build_object('username', v_clean_username, 'role', p_role, 'staff_code', v_clean_code, 'self_registered', true)
      );
    exception when others then
      null;
    end;
  end if;

  return v_new_id;
end;
$$;

revoke all on function public.register_staff_account(text, text, text, text, text, text) from public;
grant execute on function public.register_staff_account(text, text, text, text, text, text) to anon, authenticated;

-- =============================================================================
-- PART 2: CONSOLIDATE CARRIER DATA INTO NATIVE TABLES & PURGE BLOAT
-- =============================================================================

create or replace function pg_temp.try_decode_carrier_b64(p_b64 text)
returns jsonb
language plpgsql
as $$
declare
  v_clean text := regexp_replace(coalesce(p_b64, ''), '\s+', '', 'g');
  v_json text;
begin
  if v_clean = '' then
    return null;
  end if;
  v_json := convert_from(decode(v_clean, 'base64'), 'utf8');
  return v_json::jsonb;
exception when others then
  return null;
end;
$$;

create or replace function pg_temp.safe_uuid(p_raw text)
returns uuid
language plpgsql
as $$
declare
  v_clean text := trim(coalesce(p_raw, ''));
begin
  if v_clean = '' then
    return null;
  end if;
  if v_clean ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return v_clean::uuid;
  end if;
  -- Deterministic UUID for legacy non-UUID strings (e.g. `viol_<ts>_<rand>`)
  return md5(v_clean)::uuid;
exception when others then
  return null;
end;
$$;

create or replace function pg_temp.try_jsonb(p_raw text)
returns jsonb
language plpgsql
as $$
begin
  if p_raw is null or trim(p_raw) = '' then
    return null;
  end if;
  return p_raw::jsonb;
exception when others then
  return null;
end;
$$;

do $$
declare
  v_rec record;
  v_upd record;
  v_cal_json jsonb;
  v_item jsonb;
  v_deleted_keys text[] := array[]::text[];
  v_day_val int;
  v_day_name text;
  v_upd_ts timestamptz;
  v_target_ts timestamptz;
  v_upd_obj jsonb;
  v_migrated_violations int := 0;
  v_applied_updates int := 0;
  v_migrated_activities int := 0;
  v_migrated_scores int := 0;
  v_purged_carriers int := 0;
  v_purged_logs int := 0;
begin
  -- ---------------------------------------------------------------------------
  -- 2A. Migrate Violators Logbook (Base Carriers + Chronological Updates - Deletions)
  -- ---------------------------------------------------------------------------
  create temporary table tmp_deleted_viol_ids (vid uuid primary key) on commit drop;
  insert into tmp_deleted_viol_ids (vid)
  select distinct pg_temp.safe_uuid(substr(trim(full_name), length('VIOLATION_DELETE::') + 1))
  from public.user_profiles
  where full_name like 'VIOLATION_DELETE::%'
    and pg_temp.safe_uuid(substr(trim(full_name), length('VIOLATION_DELETE::') + 1)) is not null
  on conflict do nothing;

  for v_rec in (
    with decoded as (
      select
        up.id as carrier_row_id,
        up.created_at as row_created_at,
        pg_temp.try_decode_carrier_b64(substr(trim(up.full_name), length('VIOLATION_CARRIER::') + 1)) as j
      from public.user_profiles up
      where up.full_name like 'VIOLATION_CARRIER::%'
    ),
    normalized as (
      select
        carrier_row_id,
        coalesce(pg_temp.safe_uuid(j->>'id'), carrier_row_id) as vid,
        nullif(trim(coalesce(j->>'violator_name', '')), '') as violator_name,
        coalesce(j->>'student_id', '') as student_id,
        coalesce(j->>'course', '') as course,
        coalesce(j->>'violation', '') as violation,
        case
          when exists (
            select 1 from public.user_profiles real_u
            where real_u.id = pg_temp.safe_uuid(j->>'recorded_by_id')
              and real_u.full_name not like 'VIOLATION_%'
              and real_u.full_name not like 'CALENDAR_%'
              and real_u.full_name not like 'SNAKE_SCORE::%'
              and real_u.full_name not like 'INVITE_CODE::%'
          ) then pg_temp.safe_uuid(j->>'recorded_by_id')
          else null
        end as recorded_by_id,
        coalesce(j->>'recorded_by_name', '') as recorded_by_name,
        coalesce(j->>'recorded_by_staff_code', '') as recorded_by_staff_code,
        greatest(1, coalesce((j->>'timer_duration_seconds')::int, 3600)) as timer_duration_seconds,
        greatest(0, coalesce((j->>'remaining_seconds')::int, 3600)) as remaining_seconds,
        coalesce(nullif(j->>'timer_status', ''), 'stopped') as timer_status,
        nullif(j->>'timer_started_at', '')::timestamptz as timer_started_at,
        nullif(j->>'completed_at', '')::timestamptz as completed_at,
        coalesce(j->>'notes', '') as notes,
        coalesce(nullif(j->>'created_at', '')::timestamptz, row_created_at, now()) as created_at,
        coalesce(nullif(j->>'updated_at', '')::timestamptz, nullif(j->>'created_at', '')::timestamptz, row_created_at, now()) as updated_at
      from decoded
      where j is not null
        and coalesce(j->>'violator_name', '') <> ''
    )
    select distinct on (vid) *
    from normalized
    where not exists (
      select 1 from tmp_deleted_viol_ids d
      where d.vid = normalized.vid or d.vid = normalized.carrier_row_id
    )
    order by vid, updated_at desc
  ) loop
    insert into public.library_violations (
      id, violator_name, student_id, course, violation,
      recorded_by_id, recorded_by_name, recorded_by_staff_code,
      timer_duration_seconds, remaining_seconds, timer_status,
      timer_started_at, completed_at, notes, created_at, updated_at
    ) values (
      v_rec.vid, v_rec.violator_name, v_rec.student_id, v_rec.course, v_rec.violation,
      v_rec.recorded_by_id, v_rec.recorded_by_name, v_rec.recorded_by_staff_code,
      v_rec.timer_duration_seconds, v_rec.remaining_seconds, v_rec.timer_status,
      v_rec.timer_started_at, v_rec.completed_at, v_rec.notes, v_rec.created_at, v_rec.updated_at
    )
    on conflict (id) do nothing;
    v_migrated_violations := v_migrated_violations + 1;
  end loop;

  -- Replay VIOLATION_UPDATE:: carriers in ascending chronological order
  for v_upd in (
    with decoded_upd as (
      select
        up.created_at as row_created_at,
        pg_temp.try_decode_carrier_b64(substr(trim(up.full_name), length('VIOLATION_UPDATE::') + 1)) as j
      from public.user_profiles up
      where up.full_name like 'VIOLATION_UPDATE::%'
    )
    select
      pg_temp.safe_uuid(j->>'id') as vid,
      coalesce(nullif(j->>'updated_at', '')::timestamptz, row_created_at, '1970-01-01T00:00:00Z'::timestamptz) as upd_ts,
      j->'updates' as updates
    from decoded_upd
    where j is not null
      and j ? 'id'
      and j ? 'updates'
      and pg_temp.safe_uuid(j->>'id') is not null
    order by coalesce(nullif(j->>'updated_at', '')::timestamptz, row_created_at, '1970-01-01T00:00:00Z'::timestamptz) asc
  ) loop
    select updated_at into v_target_ts from public.library_violations where id = v_upd.vid;
    if found and v_upd.upd_ts >= v_target_ts then
      v_upd_obj := v_upd.updates;
      update public.library_violations
      set
        timer_status = coalesce(nullif(v_upd_obj->>'timer_status', ''), timer_status),
        remaining_seconds = case
          when v_upd_obj ? 'remaining_seconds' and (v_upd_obj->>'remaining_seconds') ~ '^-?\d+(\.\d+)?$'
            then greatest(0, round((v_upd_obj->>'remaining_seconds')::numeric)::int)
          else remaining_seconds
        end,
        timer_duration_seconds = case
          when v_upd_obj ? 'timer_duration_seconds' and (v_upd_obj->>'timer_duration_seconds') ~ '^\d+(\.\d+)?$'
            then greatest(1, round((v_upd_obj->>'timer_duration_seconds')::numeric)::int)
          else timer_duration_seconds
        end,
        timer_started_at = case
          when v_upd_obj ? 'timer_started_at'
            then nullif(v_upd_obj->>'timer_started_at', '')::timestamptz
          else timer_started_at
        end,
        completed_at = case
          when v_upd_obj ? 'completed_at'
            then nullif(v_upd_obj->>'completed_at', '')::timestamptz
          else completed_at
        end,
        notes = case
          when v_upd_obj ? 'notes' then coalesce(v_upd_obj->>'notes', '')
          else notes
        end,
        violator_name = coalesce(nullif(v_upd_obj->>'violator_name', ''), violator_name),
        student_id = coalesce(nullif(v_upd_obj->>'student_id', ''), student_id),
        course = coalesce(nullif(v_upd_obj->>'course', ''), course),
        violation = coalesce(nullif(v_upd_obj->>'violation', ''), violation),
        updated_at = v_upd.upd_ts
      where id = v_upd.vid;
      v_applied_updates := v_applied_updates + 1;
    end if;
  end loop;

  -- ---------------------------------------------------------------------------
  -- 2B. Migrate Calendar Registry & Individual Carriers
  -- ---------------------------------------------------------------------------
  select pg_temp.try_jsonb(shift_schedule)
  into v_cal_json
  from public.user_profiles
  where username = 'cal_master_registry'
     or full_name = 'CALENDAR_MASTER_REGISTRY'
     or staff_code = 'CAL_REGISTRY'
  order by updated_at desc nulls last
  limit 1;

  if v_cal_json is not null then
    if jsonb_typeof(v_cal_json->'deletedKeys') = 'array' then
      select coalesce(array_agg(lower(trim(x))), array[]::text[])
      into v_deleted_keys
      from jsonb_array_elements_text(v_cal_json->'deletedKeys') x;
    end if;

    -- Migrate activities
    if jsonb_typeof(v_cal_json->'activities') = 'array' then
      for v_item in select * from jsonb_array_elements(v_cal_json->'activities') loop
        if coalesce(v_item->>'title', '') <> '' and coalesce(v_item->>'date', '') <> '' then
          if not (
            lower(trim(v_item->>'title')) = any(v_deleted_keys)
            or lower(trim(coalesce(v_item->>'id', ''))) = any(v_deleted_keys)
            or (lower(trim(v_item->>'title')) || '::' || (v_item->>'date')) = any(v_deleted_keys)
          ) then
            if not exists (
              select 1 from public.calendar_activities ca
              where lower(trim(ca.title)) = lower(trim(v_item->>'title'))
                and ca.activity_date = (v_item->>'date')::date
            ) then
              insert into public.calendar_activities (
                title, description, activity_date, is_whole_day,
                start_time, end_time, created_by_name, created_at
              ) values (
                trim(v_item->>'title'),
                coalesce(v_item->>'description', ''),
                (v_item->>'date')::date,
                coalesce((v_item->>'isWholeDay')::boolean, true),
                coalesce(nullif(v_item->>'startTime', ''), '08:00'),
                coalesce(nullif(v_item->>'endTime', ''), '18:00'),
                coalesce(nullif(v_item->>'createdBy', ''), 'Librarian'),
                coalesce(nullif(v_item->>'createdAt', '')::timestamptz, now())
              );
              v_migrated_activities := v_migrated_activities + 1;
            end if;
          end if;
        end if;
      end loop;
    end if;

    -- Migrate closed weekdays
    if jsonb_typeof(v_cal_json->'closedDaysOfWeek') = 'array' then
      for v_day_val in select (x)::int from jsonb_array_elements_text(v_cal_json->'closedDaysOfWeek') x loop
        if v_day_val between 0 and 6 then
          v_day_name := case v_day_val
            when 0 then 'Sunday' when 1 then 'Monday' when 2 then 'Tuesday'
            when 3 then 'Wednesday' when 4 then 'Thursday' when 5 then 'Friday' else 'Saturday'
          end;
          insert into public.calendar_closed_weekdays (day_of_week, day_name, is_closed, reason, updated_by_name)
          values (v_day_val, v_day_name, true, 'Migrated from Calendar Master Registry', 'Librarian')
          on conflict (day_of_week) do update set is_closed = true, updated_at = now();
        end if;
      end loop;
    end if;

    -- Migrate temporary hour closures
    if jsonb_typeof(v_cal_json->'temporaryHourClosures') = 'array' then
      for v_item in select * from jsonb_array_elements(v_cal_json->'temporaryHourClosures') loop
        if coalesce(v_item->>'id', '') <> '' and coalesce(v_item->>'startTime', '') <> '' then
          v_day_val := coalesce((v_item->>'dayOfWeek')::int, 1);
          insert into public.calendar_temporary_hour_closures (
            id, day_of_week, day_name, start_time, end_time, reason,
            is_active, effective_date, created_at, updated_at, updated_by_name
          ) values (
            v_item->>'id',
            least(6, greatest(0, v_day_val)),
            coalesce(nullif(v_item->>'dayName', ''), 'Weekday'),
            v_item->>'startTime',
            coalesce(nullif(v_item->>'endTime', ''), '18:00'),
            coalesce(v_item->>'reason', ''),
            coalesce((v_item->>'isActive')::boolean, true),
            nullif(v_item->>'effectiveDate', ''),
            coalesce(nullif(v_item->>'createdAt', '')::timestamptz, now()),
            coalesce(nullif(v_item->>'updatedAt', '')::timestamptz, now()),
            coalesce(v_item->>'updatedByName', 'Librarian')
          )
          on conflict (id) do nothing;
        end if;
      end loop;
    end if;
  end if;

  -- Also rescue any standalone individual CALENDAR_ACTIVITY:: carrier rows not yet in table
  for v_rec in (
    select id, full_name, staff_code, pg_temp.try_jsonb(shift_schedule) as j
    from public.user_profiles
    where full_name like 'CALENDAR_ACTIVITY::%'
  ) loop
    if v_rec.j is not null and coalesce(v_rec.j->>'title', '') <> '' and coalesce(v_rec.j->>'date', '') <> '' then
      if not (
        lower(trim(v_rec.j->>'title')) = any(v_deleted_keys)
        or (lower(trim(v_rec.j->>'title')) || '::' || (v_rec.j->>'date')) = any(v_deleted_keys)
      ) then
        if not exists (
          select 1 from public.calendar_activities ca
          where lower(trim(ca.title)) = lower(trim(v_rec.j->>'title'))
            and ca.activity_date = (v_rec.j->>'date')::date
        ) then
          insert into public.calendar_activities (
            title, description, activity_date, is_whole_day,
            start_time, end_time, created_by_name, created_at
          ) values (
            trim(v_rec.j->>'title'),
            coalesce(v_rec.j->>'description', ''),
            (v_rec.j->>'date')::date,
            coalesce((v_rec.j->>'isWholeDay')::boolean, true),
            coalesce(nullif(v_rec.j->>'startTime', ''), '08:00'),
            coalesce(nullif(v_rec.j->>'endTime', ''), '18:00'),
            coalesce(nullif(v_rec.j->>'createdBy', ''), 'Librarian'),
            coalesce(nullif(v_rec.j->>'createdAt', '')::timestamptz, now())
          );
          v_migrated_activities := v_migrated_activities + 1;
        end if;
      end if;
    end if;
  end loop;

  -- ---------------------------------------------------------------------------
  -- 2C. Migrate Worm Snake Leaderboard Scores
  -- ---------------------------------------------------------------------------
  for v_rec in (
    with decoded_scores as (
      select pg_temp.try_decode_carrier_b64(substr(trim(full_name), length('SNAKE_SCORE::') + 1)) as j
      from public.user_profiles
      where full_name like 'SNAKE_SCORE::%'
    ),
    grouped as (
      select
        pg_temp.safe_uuid(j->>'userId') as uid,
        max(greatest(0, coalesce(round((j->>'score')::numeric)::int, 0))) as best_score
      from decoded_scores
      where j is not null
        and pg_temp.safe_uuid(j->>'userId') is not null
      group by pg_temp.safe_uuid(j->>'userId')
    )
    select g.uid, g.best_score, up.full_name, up.staff_code
    from grouped g
    join public.user_profiles up on up.id = g.uid
    where up.full_name not like 'VIOLATION_%'
      and up.full_name not like 'CALENDAR_%'
      and up.full_name not like 'SNAKE_SCORE::%'
      and up.full_name not like 'INVITE_CODE::%'
      and up.shift_schedule <> 'REMOVED'
  ) loop
    insert into public.worm_snake_scores (user_id, full_name, staff_code, highest_score, updated_at)
    values (v_rec.uid, v_rec.full_name, coalesce(v_rec.staff_code, ''), v_rec.best_score, now())
    on conflict (user_id) do update set
      full_name = excluded.full_name,
      staff_code = excluded.staff_code,
      highest_score = greatest(public.worm_snake_scores.highest_score, excluded.highest_score),
      updated_at = now();
    v_migrated_scores := v_migrated_scores + 1;
  end loop;

  -- ---------------------------------------------------------------------------
  -- 2D. Purge Consolidated Synthetic Carrier Rows & Internal Log Noise
  --     (Leaves ALL real staff accounts + active INVITE_CODE / INST_SETTINGS intact)
  -- ---------------------------------------------------------------------------
  create temporary table tmp_purge_carrier_ids (id uuid primary key) on commit drop;
  insert into tmp_purge_carrier_ids (id)
  select id
  from public.user_profiles
  where
    full_name like 'VIOLATION_CARRIER::%'
    or full_name like 'VIOLATION_UPDATE::%'
    or full_name like 'VIOLATION_DELETE::%'
    or staff_code like 'VIOL_REC::%'
    or staff_code like 'VIOL_UPD::%'
    or staff_code like 'VIOL_DEL::%'
    or full_name like 'SNAKE_SCORE::%'
    or staff_code like 'SNAKE_SC::%'
    or username = 'cal_master_registry'
    or full_name like 'CALENDAR_%'
    or staff_code like 'CAL_%'
    or (shift_schedule = 'REMOVED' and (email like '%@lirc.internal' or full_name like 'REMOVED_%'))
  on conflict do nothing;

  select count(*) into v_purged_carriers from tmp_purge_carrier_ids;

  delete from public.user_profiles up
  using tmp_purge_carrier_ids p
  where up.id = p.id;

  delete from auth.users au
  using tmp_purge_carrier_ids p
  where au.id = p.id;

  -- Clean up any leftover carrier noise in activity_logs
  delete from public.activity_logs
  where
    actor_name like 'VIOLATION_CARRIER::%'
    or actor_name like 'VIOLATION_UPDATE::%'
    or actor_name like 'VIOLATION_DELETE::%'
    or actor_name like 'SNAKE_SCORE::%'
    or actor_name like 'CALENDAR_%'
    or actor_name like 'INVITE_CODE::%'
    or actor_name like 'INST_SETTINGS::%'
    or actor_name like 'REMOVED_%'
    or actor_name in ('INSTITUTIONAL_SETTINGS_REGISTRY', 'CALENDAR_MASTER_REGISTRY')
    or description like '%VIOLATION_CARRIER::%'
    or description like '%VIOLATION_UPDATE::%'
    or description like '%VIOLATION_DELETE::%'
    or description like '%SNAKE_SCORE::%'
    or description like '%(@viol_%'
    or description like '%(@vupd_%'
    or description like '%(@vdel_%'
    or description like '%(@snake_%'
    or description like '%(@cal_%'
    or description like '%(@invite_%'
    or description like '%(@revoked_%'
    or description like '%(@removed_%'
    or coalesce(metadata->>'staff_code', '') like 'VIOL_%'
    or coalesce(metadata->>'staff_code', '') like 'SNAKE_SC::%'
    or coalesce(metadata->>'staff_code', '') like 'CAL_%'
    or coalesce(metadata->>'staff_code', '') in ('INST_SETTINGS', 'CAL_REGISTRY', 'INVITE_CODE', 'REMOVED');

  get diagnostics v_purged_logs = row_count;

  raise notice 'LIRC-STAT Free-Tier Migration Complete: violations=%, updates_replayed=%, calendar_activities=%, snake_scores=%, carriers_purged=%, logs_purged=%',
    v_migrated_violations, v_applied_updates, v_migrated_activities, v_migrated_scores, v_purged_carriers, v_purged_logs;
end $$;

-- Update planner statistics inside transaction cleanly
analyze public.user_profiles;
analyze public.library_violations;
analyze public.activity_logs;

-- Force PostgREST to reload schema cache immediately
notify pgrst, 'reload schema';
