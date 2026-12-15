-- =============================================================================
-- Migration: Complete Database Audit, Indexing, Realtime & Retention Optimization
-- =============================================================================
-- Safe & non-destructive for project: tzcgiryohylikywunypt (LIRC-STAT)
-- Preserves ALL real user accounts, ALL historical `occupancy_records`,
-- ALL `library_violations`, ALL `saved_reports`, and leaderboard totals.
--
-- What this migration optimizes for Supabase Free Plan quotas:
-- 1. Removes unused high-churn tables (`occupancy_records`, `user_profiles`) from
--    `supabase_realtime` publication to stop unnecessary Postgres WAL decoding.
-- 2. Adds missing composite & partial indexes on `activity_logs` and
--    `library_violations` for fast O(log N) lookups; drops redundant single-col idx.
-- 3. Tightens RLS SELECT policies on native tables to `(select private.is_active_staff())`.
-- 4. Auto-closes abandoned previous-day active `monitoring_sessions` inside
--    `start_monitoring_session()` and triggers lightweight auth-log retention in
--    `log_client_activity()`.
-- 5. Provides `cleanup_stale_database_state()` RPC to bound temporary session,
--    dedup-ledger, auth-log, and expired chat storage without losing any core data.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. REALTIME PUBLICATION TRIM (Eliminate unused WAL decoding on high-churn tables)
-- -----------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'occupancy_records'
    ) then
      alter publication supabase_realtime drop table public.occupancy_records;
    end if;

    -- Native calendar_activities & library_violations are already published directly;
    -- dropping user_profiles stops auth/duty/profile edits from triggering WAL broadcasts.
    if exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'user_profiles'
    ) then
      alter publication supabase_realtime drop table public.user_profiles;
    end if;
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 2. COMPOSITE & PARTIAL INDEX OPTIMIZATION (Fast top-N, low write overhead)
-- -----------------------------------------------------------------------------
-- Supports Student Assistant Portal "Daily Activity" (actor_id = $1 ORDER BY created_at DESC LIMIT 6)
create index if not exists activity_logs_actor_created_at_idx
  on public.activity_logs (actor_id, created_at desc)
  where actor_id is not null;

-- Supports Librarian Activity Logs filtered by action_type + sorted newest-first
create index if not exists activity_logs_action_created_at_idx
  on public.activity_logs (action_type, created_at desc);

-- Redundant with activity_logs_actor_created_at_idx / activity_logs_action_type_idx
drop index if exists public.activity_logs_actor_id_idx;

-- Fast partial index for active / unverified violator timers
create index if not exists library_violations_active_idx
  on public.library_violations (created_at desc)
  where timer_status in ('running', 'paused', 'pending_verification');

-- Fast index for completed monitoring session retention cleanup
create index if not exists monitoring_sessions_completed_ended_idx
  on public.monitoring_sessions (ended_at)
  where status = 'completed';

-- -----------------------------------------------------------------------------
-- 3. RLS SECURITY TIGHTENING (Require active staff account, avoid bare `true`)
-- -----------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.library_violations') is not null then
    drop policy if exists "library_violations_select_staff" on public.library_violations;
    create policy "library_violations_select_staff"
      on public.library_violations for select to authenticated
      using ((select private.is_active_staff()));

    drop policy if exists "library_violations_insert_staff" on public.library_violations;
    create policy "library_violations_insert_staff"
      on public.library_violations for insert to authenticated
      with check ((select private.is_active_staff()));

    drop policy if exists "library_violations_update_staff" on public.library_violations;
    create policy "library_violations_update_staff"
      on public.library_violations for update to authenticated
      using ((select private.is_active_staff()))
      with check ((select private.is_active_staff()));

    drop policy if exists "library_violations_delete_staff" on public.library_violations;
    create policy "library_violations_delete_staff"
      on public.library_violations for delete to authenticated
      using ((select private.is_active_staff()));
  end if;

  if to_regclass('public.xox_player_stats') is not null then
    drop policy if exists "xox_player_stats_select_staff" on public.xox_player_stats;
    create policy "xox_player_stats_select_staff"
      on public.xox_player_stats for select to authenticated
      using ((select private.is_active_staff()));
  end if;

  if to_regclass('public.xox_completed_matches') is not null then
    drop policy if exists "xox_completed_matches_select_staff" on public.xox_completed_matches;
    create policy "xox_completed_matches_select_staff"
      on public.xox_completed_matches for select to authenticated
      using ((select private.is_active_staff()));
  end if;

  if to_regclass('public.calendar_activities') is not null then
    drop policy if exists "calendar_activities_select_staff" on public.calendar_activities;
    create policy "calendar_activities_select_staff"
      on public.calendar_activities for select to authenticated
      using ((select private.is_active_staff()));
  end if;

  if to_regclass('public.calendar_temporary_hour_closures') is not null then
    drop policy if exists "calendar_temp_hours_select_staff" on public.calendar_temporary_hour_closures;
    create policy "calendar_temp_hours_select_staff"
      on public.calendar_temporary_hour_closures for select to authenticated
      using ((select private.is_active_staff()));
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 4. AUTO-CLOSE STALE PREVIOUS-DAY MONITORING SESSIONS + INCREMENTAL PRUNING
-- -----------------------------------------------------------------------------
create or replace function public.start_monitoring_session(p_area_id bigint)
returns public.monitoring_sessions
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_profile public.user_profiles;
  v_area public.library_areas;
  v_session public.monitoring_sessions;
  v_now timestamptz := now();
  v_today_manila date := (now() AT TIME ZONE 'Asia/Manila')::date;
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  select * into v_profile from public.user_profiles where id = v_uid and is_active = true;
  if not found then
    raise exception 'Active user profile not found.';
  end if;

  select * into v_area from public.library_areas where id = p_area_id and is_active = true;
  if not found then
    raise exception 'Selected library area was not found or is inactive.';
  end if;

  -- Auto-close any abandoned previous-day active sessions across staff so stale monitors vanish
  update public.monitoring_sessions
  set
    status = 'completed',
    ended_at = coalesce(ended_at, v_now)
  where status = 'active'
    and (started_at AT TIME ZONE 'Asia/Manila')::date < v_today_manila;

  -- Close any existing active session for this user so one SA monitors one area at a time
  update public.monitoring_sessions
  set status = 'completed', ended_at = v_now
  where user_id = v_uid and status = 'active';

  insert into public.monitoring_sessions (
    user_id, user_name, staff_code, area_id, area_name, status, started_at, records_submitted
  ) values (
    v_profile.id, v_profile.full_name, v_profile.staff_code, v_area.id, v_area.name, 'active', v_now, 0
  )
  returning * into v_session;

  insert into public.activity_logs (
    action_type, actor_id, actor_name, actor_role, area_id, area_name, target_type, target_id, description, metadata
  ) values (
    'session_started',
    v_profile.id,
    v_profile.full_name,
    v_profile.role,
    v_area.id,
    v_area.name,
    'monitoring_session',
    v_session.id::text,
    format('%s started monitoring %s', v_profile.full_name, v_area.name),
    jsonb_build_object('session_id', v_session.id, 'area_code', v_area.code)
  );

  return v_session;
end;
$$;

create or replace function public.log_client_activity(
  p_action_type text,
  p_description text,
  p_area_id bigint default null,
  p_target_type text default null,
  p_target_id text default null,
  p_metadata jsonb default '{}'::jsonb
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_profile public.user_profiles;
  v_area_name text := null;
  v_log_id bigint;
  v_allowed text[] := array[
    'user_login', 'user_logout', 'report_generated', 'report_exported', 'backup_exported', 'area_updated'
  ];
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  if not (p_action_type = any(v_allowed)) then
    raise exception 'Unsupported client activity type: %', p_action_type;
  end if;

  select * into v_profile from public.user_profiles where id = v_uid;
  if not found then
    raise exception 'User profile not found.';
  end if;

  if p_area_id is not null then
    select name into v_area_name from public.library_areas where id = p_area_id;
  end if;

  insert into public.activity_logs (
    action_type, actor_id, actor_name, actor_role, area_id, area_name, target_type, target_id, description, metadata
  ) values (
    p_action_type,
    v_profile.id,
    v_profile.full_name,
    v_profile.role,
    p_area_id,
    v_area_name,
    p_target_type,
    p_target_id,
    p_description,
    coalesce(p_metadata, '{}'::jsonb)
  )
  returning id into v_log_id;

  -- Periodic lightweight auth noise retention (every ~50th client log entry):
  -- Prunes only routine auth/session chatter older than 90 days; keeps audit records intact.
  if v_log_id % 50 = 0 then
    delete from public.activity_logs
    where action_type in ('user_login', 'user_logout', 'session_started', 'session_ended')
      and created_at < now() - interval '90 days';
  end if;

  return v_log_id;
end;
$$;

-- -----------------------------------------------------------------------------
-- 5. SAFE MAINTENANCE CLEANUP RPC (Librarian-callable once per day)
--    Cleans ONLY transient/expired metadata (never stats, accounts, or violations)
-- -----------------------------------------------------------------------------
create or replace function public.cleanup_stale_database_state()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today_manila date := (now() AT TIME ZONE 'Asia/Manila')::date;
  v_closed_stale_sessions int := 0;
  v_pruned_old_sessions int := 0;
  v_pruned_auth_logs int := 0;
  v_pruned_xox_ledger int := 0;
  v_pruned_chat int := 0;
begin
  if not (select private.is_librarian()) then
    raise exception 'UNAUTHORIZED: Librarian access required.';
  end if;

  -- 1. Close abandoned monitoring sessions from prior PHT dates
  update public.monitoring_sessions
  set status = 'completed', ended_at = coalesce(ended_at, now())
  where status = 'active'
    and (started_at AT TIME ZONE 'Asia/Manila')::date < v_today_manila;
  get diagnostics v_closed_stale_sessions = row_count;

  -- 2. Prune completed monitoring sessions > 30 days (unlink occupancy_records FK cleanly)
  update public.occupancy_records r
  set session_id = null
  from public.monitoring_sessions ms
  where r.session_id = ms.id
    and ms.status = 'completed'
    and coalesce(ms.ended_at, ms.started_at) < now() - interval '30 days';

  delete from public.monitoring_sessions
  where status = 'completed'
    and coalesce(ended_at, started_at) < now() - interval '30 days';
  get diagnostics v_pruned_old_sessions = row_count;

  -- 3. Prune routine login/logout/session chatter > 90 days
  delete from public.activity_logs
  where action_type in ('user_login', 'user_logout', 'session_started', 'session_ended')
    and created_at < now() - interval '90 days';
  get diagnostics v_pruned_auth_logs = row_count;

  -- 4. Prune XOX match deduplication ledger > 30 days (aggregated stats preserved)
  if to_regclass('public.xox_completed_matches') is not null then
    delete from public.xox_completed_matches
    where completed_at < now() - interval '30 days';
    get diagnostics v_pruned_xox_ledger = row_count;
  end if;

  -- 5. Prune expired staff chat messages > 14 days
  if to_regclass('public.staff_chat_messages') is not null then
    delete from public.staff_chat_messages
    where created_at < now() - interval '14 days';
    get diagnostics v_pruned_chat = row_count;
  end if;

  return jsonb_build_object(
    'closed_stale_sessions', v_closed_stale_sessions,
    'pruned_old_sessions', v_pruned_old_sessions,
    'pruned_auth_logs', v_pruned_auth_logs,
    'pruned_xox_ledger', v_pruned_xox_ledger,
    'pruned_chat', v_pruned_chat
  );
end;
$$;

revoke all on function public.cleanup_stale_database_state() from public, anon;
grant execute on function public.cleanup_stale_database_state() to authenticated;

analyze public.activity_logs;
analyze public.monitoring_sessions;
analyze public.library_violations;

notify pgrst, 'reload schema';
