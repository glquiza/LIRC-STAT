-- =============================================================================
-- Migration: Dynamic Time Slots in submit_occupancy_record RPC
-- Ensures any time interval configured in Advanced Settings (public.library_time_slots)
-- automatically governs operating hours, interval completion checks, and valid slot keys.
-- =============================================================================

create or replace function public.submit_occupancy_record(
  p_area_id bigint,
  p_occupancy_count integer,
  p_notes text default '',
  p_session_id bigint default null,
  p_fallback_slot text default null
)
returns public.occupancy_records
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_profile public.user_profiles;
  v_area public.library_areas;
  v_now_utc timestamptz := now();
  v_local timestamp := v_now_utc at time zone 'Asia/Manila';
  v_record_date date := v_local::date;
  v_total_minutes int := extract(hour from v_local)::int * 60 + extract(minute from v_local)::int;
  v_min_start_mins int := 480;
  v_max_end_mins int := 1080;
  v_first_end_mins int := 510;
  v_first_range text := '8:00 AM – 8:30 AM';
  v_is_operating boolean := false;
  v_time_slot text;
  v_is_off_hours boolean := false;
  v_existing_id bigint;
  v_record public.occupancy_records;
  v_target_slot_end_mins int;
  v_fallback_valid boolean := false;
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  select * into v_profile from public.user_profiles where id = v_uid and is_active = true;
  if not found then
    raise exception 'Active staff account required.';
  end if;

  if p_occupancy_count is null or p_occupancy_count < 0 or p_occupancy_count > 2000 then
    raise exception 'INVALID_COUNT: Student occupancy count must be an integer between 0 and 2000.';
  end if;

  select * into v_area from public.library_areas where id = p_area_id and is_active = true;
  if not found then
    raise exception 'Selected library area was not found.';
  end if;

  -- Load active operating hours dynamically from library_time_slots
  select
    coalesce(min(substring(start_time, 1, 2)::int * 60 + substring(start_time, 4, 2)::int), 480),
    coalesce(max(substring(end_time, 1, 2)::int * 60 + substring(end_time, 4, 2)::int), 1080)
  into v_min_start_mins, v_max_end_mins
  from public.library_time_slots
  where is_active = true;

  select
    (substring(end_time, 1, 2)::int * 60 + substring(end_time, 4, 2)::int),
    coalesce(range_label, start_time || ' - ' || end_time)
  into v_first_end_mins, v_first_range
  from public.library_time_slots
  where is_active = true
  order by display_order asc, start_time asc
  limit 1;

  v_first_end_mins := coalesce(v_first_end_mins, v_min_start_mins + 30);
  v_is_operating := (v_total_minutes >= v_min_start_mins and v_total_minutes < v_max_end_mins);

  if p_fallback_slot is not null then
    select exists(
      select 1 from public.library_time_slots
      where is_active = true and slot_key = p_fallback_slot
    ) into v_fallback_valid;

    if not v_fallback_valid and not exists(select 1 from public.library_time_slots where is_active = true) then
      v_fallback_valid := (p_fallback_slot ~ '^([0-1][0-9]|2[0-3]):[0-5][0-9]$');
    end if;
  end if;

  -- Schedule Interval Enforcement:
  if v_is_operating then
    if p_fallback_slot is not null and v_fallback_valid then
      v_time_slot := p_fallback_slot;

      select (substring(end_time, 1, 2)::int * 60 + substring(end_time, 4, 2)::int)
      into v_target_slot_end_mins
      from public.library_time_slots
      where is_active = true and slot_key = v_time_slot
      limit 1;

      if v_target_slot_end_mins is null then
        v_target_slot_end_mins := (split_part(v_time_slot, ':', 1)::int * 60 + split_part(v_time_slot, ':', 2)::int) + 30;
      end if;

      if v_total_minutes < v_target_slot_end_mins then
        raise exception 'INTERVAL_NOT_COMPLETED: Interval % has not completed yet. Headcounts can only be submitted once the interval concludes at %:% PHT.',
          v_time_slot,
          lpad(((v_target_slot_end_mins / 60) % 24)::text, 2, '0'),
          lpad((v_target_slot_end_mins % 60)::text, 2, '0');
      end if;
    else
      if v_total_minutes < v_first_end_mins then
        raise exception 'INTERVAL_IN_PROGRESS: The % interval is currently underway. Headcount entry automatically unlocks once completed.',
          v_first_range;
      end if;

      select slot_key into v_time_slot
      from public.library_time_slots
      where is_active = true
        and (substring(end_time, 1, 2)::int * 60 + substring(end_time, 4, 2)::int) <= v_total_minutes
      order by display_order desc, start_time desc
      limit 1;

      if v_time_slot is null then
        v_time_slot := lpad((((v_total_minutes / 30) - 1) * 30 / 60)::text, 2, '0') || ':' || lpad((((v_total_minutes / 30) - 1) * 30 % 60)::text, 2, '0');
      end if;
    end if;
    v_is_off_hours := false;
  else
    if p_fallback_slot is null or not v_fallback_valid then
      raise exception 'OFF_HOURS_SLOT_REQUIRED: Outside library operating hours. Select an active configured time interval for off-hours recording.';
    end if;
    v_time_slot := p_fallback_slot;
    v_is_off_hours := true;
  end if;

  -- Strict duplicate prevention
  select id into v_existing_id
  from public.occupancy_records
  where record_date = v_record_date
    and time_slot = v_time_slot
    and area_id = p_area_id;

  if v_existing_id is not null then
    raise exception 'DUPLICATE_RECORD: An occupancy record already exists for % at % on %. Duplicate submissions are blocked; contact the Librarian for authorized corrections.',
      v_area.name, v_time_slot, to_char(v_record_date, 'Mon DD, YYYY');
  end if;

  insert into public.occupancy_records (
    record_date,
    time_slot,
    area_id,
    occupancy_count,
    recorded_by,
    recorded_by_name,
    session_id,
    notes,
    recorded_at,
    is_off_hours_entry,
    created_at,
    updated_at
  ) values (
    v_record_date,
    v_time_slot,
    p_area_id,
    p_occupancy_count,
    v_uid,
    coalesce(v_profile.full_name, 'Staff'),
    p_session_id,
    trim(p_notes),
    v_now_utc,
    v_is_off_hours,
    v_now_utc,
    v_now_utc
  )
  returning * into v_record;

  -- Audit Log
  insert into public.activity_logs (
    action_type,
    actor_id,
    actor_name,
    actor_role,
    area_id,
    area_name,
    target_type,
    target_id,
    description,
    metadata
  ) values (
    'record_created',
    v_uid,
    coalesce(v_profile.full_name, 'Staff'),
    coalesce(v_profile.role, 'student_assistant'),
    p_area_id,
    v_area.name,
    'occupancy_record',
    v_record.id::text,
    format('%s recorded %s students in %s for interval %s',
      coalesce(v_profile.full_name, 'Staff'),
      p_occupancy_count,
      v_area.name,
      v_time_slot
    ),
    jsonb_build_object(
      'occupancy_count', p_occupancy_count,
      'time_slot', v_time_slot,
      'record_date', v_record_date,
      'is_off_hours', v_is_off_hours,
      'session_id', p_session_id
    )
  );

  return v_record;
end;
$$;

revoke all on function public.submit_occupancy_record(bigint, integer, text, bigint, text) from public;
grant execute on function public.submit_occupancy_record(bigint, integer, text, bigint, text) to authenticated;
