-- =============================================================================
-- Migration: Direct Messages (1-on-1) for Real-Time Staff Chat
-- =============================================================================
-- Free-Tier Optimization & Security Principles:
-- 1. Reuses existing `public.staff_chat_messages` table & `supabase_realtime`
--    publication by adding a single nullable `recipient_id` column:
--      - recipient_id IS NULL     -> Group Chat (all active staff)
--      - recipient_id IS NOT NULL -> Private Direct Message (sender <-> recipient)
-- 2. Strict RLS + Realtime filtering: DMs are visible ONLY to sender & recipient.
-- 3. Partial B-tree indexes keep Group Chat and DM keyset pagination O(log N).
-- 4. Narrow `get_chat_staff_directory()` RPC returns only minimal fields
--    (id, full_name, role, staff_code) for active non-carrier staff (~1 KB).
-- 5. Separate retention pruning keeps <= 300 group messages and <= 500 DMs
--    (max 14 days) to guarantee tiny DB storage without external cron jobs.
-- =============================================================================

alter table public.staff_chat_messages
  add column if not exists recipient_id uuid references public.user_profiles(id) on delete cascade;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'staff_chat_messages_no_self_dm'
      and conrelid = 'public.staff_chat_messages'::regclass
  ) then
    alter table public.staff_chat_messages
      add constraint staff_chat_messages_no_self_dm
      check (recipient_id is null or recipient_id <> sender_id);
  end if;
end $$;

-- Partial indexes for Group Chat and 1-on-1 Direct Message keyset pagination
create index if not exists staff_chat_messages_group_id_idx
  on public.staff_chat_messages (id desc)
  where recipient_id is null;

create index if not exists staff_chat_messages_dm_sender_recipient_id_idx
  on public.staff_chat_messages (sender_id, recipient_id, id desc)
  where recipient_id is not null;

create index if not exists staff_chat_messages_dm_recipient_sender_id_idx
  on public.staff_chat_messages (recipient_id, sender_id, id desc)
  where recipient_id is not null;

-- Update RLS policies so Direct Messages stay private to sender & recipient
drop policy if exists "staff_chat_select_active_staff" on public.staff_chat_messages;
create policy "staff_chat_select_active_staff"
  on public.staff_chat_messages
  for select
  to authenticated
  using (
    (select private.is_active_staff())
    and (
      recipient_id is null
      or sender_id = (select auth.uid())
      or recipient_id = (select auth.uid())
    )
  );

drop policy if exists "staff_chat_insert_self_active_staff" on public.staff_chat_messages;
create policy "staff_chat_insert_self_active_staff"
  on public.staff_chat_messages
  for insert
  to authenticated
  with check (
    (select private.is_active_staff())
    and sender_id = (select auth.uid())
    and (recipient_id is null or recipient_id <> (select auth.uid()))
  );

drop policy if exists "staff_chat_delete_self_or_librarian" on public.staff_chat_messages;
create policy "staff_chat_delete_self_or_librarian"
  on public.staff_chat_messages
  for delete
  to authenticated
  using (
    sender_id = (select auth.uid())
    or (recipient_id is null and (select private.is_librarian()))
  );

-- Narrow staff directory RPC so both SAs and Librarians can start DMs securely
create or replace function public.get_chat_staff_directory()
returns table (
  id uuid,
  full_name text,
  role text,
  staff_code text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if v_uid is null or not (select private.is_active_staff()) then
    raise exception 'Active staff account required.';
  end if;

  return query
  select
    up.id,
    coalesce(nullif(trim(up.full_name), ''), 'Library Staff') as full_name,
    up.role,
    coalesce(up.staff_code, '') as staff_code
  from public.user_profiles up
  where up.id <> v_uid
    and up.is_active = true
    and up.role in ('librarian', 'student_assistant')
    and coalesce(up.shift_schedule, '') <> 'REMOVED'
    and coalesce(up.full_name, '') !~ '^(VIOLATION_|CALENDAR_|INSTITUTIONAL_|INST_|SNAKE_|REMOVED_)'
  order by (up.role = 'librarian') desc, lower(coalesce(up.full_name, '')) asc;
end;
$$;

revoke all on function public.get_chat_staff_directory() from public, anon;
grant execute on function public.get_chat_staff_directory() to authenticated;

-- Replace send_staff_chat_message to support optional p_recipient_id for Direct Messages
drop function if exists public.send_staff_chat_message(text);

create or replace function public.send_staff_chat_message(
  p_body text,
  p_recipient_id uuid default null
)
returns public.staff_chat_messages
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_profile public.user_profiles;
  v_recipient_exists boolean := false;
  v_clean_body text := regexp_replace(trim(coalesce(p_body, '')), E'[\r\n]{3,}', E'\n\n', 'g');
  v_recent_count integer := 0;
  v_row public.staff_chat_messages;
  v_group_cutoff_id bigint;
  v_dm_cutoff_id bigint;
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  select * into v_profile
  from public.user_profiles
  where id = v_uid
    and is_active = true
    and role in ('librarian', 'student_assistant')
    and coalesce(shift_schedule, '') <> 'REMOVED';

  if not found then
    raise exception 'Active staff account required to send messages.';
  end if;

  if char_length(v_clean_body) < 1 or char_length(v_clean_body) > 500 then
    raise exception 'Message must be between 1 and 500 characters.';
  end if;

  if p_recipient_id is not null then
    if p_recipient_id = v_uid then
      raise exception 'Cannot send a direct message to yourself.';
    end if;

    select exists (
      select 1
      from public.user_profiles up
      where up.id = p_recipient_id
        and up.is_active = true
        and up.role in ('librarian', 'student_assistant')
        and coalesce(up.shift_schedule, '') <> 'REMOVED'
        and coalesce(up.full_name, '') !~ '^(VIOLATION_|CALENDAR_|INSTITUTIONAL_|INST_|SNAKE_|REMOVED_)'
    ) into v_recipient_exists;

    if not v_recipient_exists then
      raise exception 'Recipient staff account not found or inactive.';
    end if;
  end if;

  -- Anti-spam rate limit: max 8 messages per 10 seconds per user
  select count(*) into v_recent_count
  from public.staff_chat_messages
  where sender_id = v_uid
    and created_at >= now() - interval '10 seconds';

  if v_recent_count >= 8 then
    raise exception 'RATE_LIMIT: Please wait a few seconds before sending more messages.';
  end if;

  insert into public.staff_chat_messages (sender_id, sender_name, sender_role, recipient_id, body)
  values (
    v_uid,
    coalesce(nullif(trim(v_profile.full_name), ''), 'Library Staff'),
    v_profile.role,
    p_recipient_id,
    v_clean_body
  )
  returning * into v_row;

  -- Periodic retention cleanup (every ~20th message):
  -- Keep <= 300 group messages and <= 500 DM messages (max 14 days)
  if v_row.id % 20 = 0 then
    select id into v_group_cutoff_id
    from public.staff_chat_messages
    where recipient_id is null
    order by id desc
    offset 300
    limit 1;

    select id into v_dm_cutoff_id
    from public.staff_chat_messages
    where recipient_id is not null
    order by id desc
    offset 500
    limit 1;

    delete from public.staff_chat_messages
    where created_at < now() - interval '14 days'
       or (recipient_id is null and v_group_cutoff_id is not null and id <= v_group_cutoff_id)
       or (recipient_id is not null and v_dm_cutoff_id is not null and id <= v_dm_cutoff_id);
  end if;

  return v_row;
end;
$$;

revoke all on function public.send_staff_chat_message(text, uuid) from public, anon;
grant execute on function public.send_staff_chat_message(text, uuid) to authenticated;

notify pgrst, 'reload schema';
