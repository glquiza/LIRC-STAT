-- =============================================================================
-- Migration: Real-Time Staff Chat (Librarians & Student Assistants)
-- =============================================================================
-- Free-Tier Optimization Principles:
-- 1. Minimal 1-table schema (`staff_chat_messages`) reusing existing
--    `private.is_active_staff()`, `private.is_librarian()`, `user_profiles(id)`,
--    and the single existing `supabase_realtime` WebSocket publication.
-- 2. Strictly bounded message size (1..500 chars) + append-only (`bigint` PK)
--    for fast O(log N) keyset pagination (`WHERE id < cursor ORDER BY id DESC`).
-- 3. Built-in anti-spam rate limiting (max 8 messages / 10s per user) and
--    automatic retention pruning (keeps latest 300 messages / max 14 days)
--    so storage stays under ~50 KB with zero external cron jobs required.
-- =============================================================================

create table if not exists public.staff_chat_messages (
  id bigint generated always as identity primary key,
  sender_id uuid not null references public.user_profiles(id) on delete cascade,
  sender_name text not null,
  sender_role text not null check (sender_role in ('librarian', 'student_assistant')),
  body text not null check (char_length(trim(body)) between 1 and 500),
  created_at timestamptz not null default now()
);

create index if not exists staff_chat_messages_created_at_idx
  on public.staff_chat_messages (created_at);

alter table public.staff_chat_messages enable row level security;

drop policy if exists "staff_chat_select_active_staff" on public.staff_chat_messages;
create policy "staff_chat_select_active_staff"
  on public.staff_chat_messages
  for select
  to authenticated
  using ((select private.is_active_staff()));

drop policy if exists "staff_chat_insert_self_active_staff" on public.staff_chat_messages;
create policy "staff_chat_insert_self_active_staff"
  on public.staff_chat_messages
  for insert
  to authenticated
  with check (
    (select private.is_active_staff())
    and sender_id = (select auth.uid())
  );

drop policy if exists "staff_chat_delete_self_or_librarian" on public.staff_chat_messages;
create policy "staff_chat_delete_self_or_librarian"
  on public.staff_chat_messages
  for delete
  to authenticated
  using (
    sender_id = (select auth.uid())
    or (select private.is_librarian())
  );

revoke all on table public.staff_chat_messages from anon;
revoke update on table public.staff_chat_messages from authenticated;
grant select, insert, delete on table public.staff_chat_messages to authenticated;

-- Atomic send RPC with rate-limiting & automatic retention pruning
create or replace function public.send_staff_chat_message(p_body text)
returns public.staff_chat_messages
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_profile public.user_profiles;
  v_clean_body text := regexp_replace(trim(coalesce(p_body, '')), E'[\r\n]{3,}', E'\n\n', 'g');
  v_recent_count integer := 0;
  v_row public.staff_chat_messages;
  v_cutoff_id bigint;
begin
  if v_uid is null then
    raise exception 'Authentication required.';
  end if;

  select * into v_profile
  from public.user_profiles
  where id = v_uid
    and is_active = true
    and role in ('librarian', 'student_assistant')
    and shift_schedule <> 'REMOVED';

  if not found then
    raise exception 'Active staff account required to send messages.';
  end if;

  if char_length(v_clean_body) < 1 or char_length(v_clean_body) > 500 then
    raise exception 'Message must be between 1 and 500 characters.';
  end if;

  -- Anti-spam rate limit: max 8 messages per 10 seconds per user
  select count(*) into v_recent_count
  from public.staff_chat_messages
  where sender_id = v_uid
    and created_at >= now() - interval '10 seconds';

  if v_recent_count >= 8 then
    raise exception 'RATE_LIMIT: Please wait a few seconds before sending more messages.';
  end if;

  insert into public.staff_chat_messages (sender_id, sender_name, sender_role, body)
  values (
    v_uid,
    coalesce(nullif(trim(v_profile.full_name), ''), 'Library Staff'),
    v_profile.role,
    v_clean_body
  )
  returning * into v_row;

  -- Periodic retention cleanup (every ~20th message) to cap DB storage at <= 300 rows / 14 days
  if v_row.id % 20 = 0 then
    select id into v_cutoff_id
    from public.staff_chat_messages
    order by id desc
    offset 300
    limit 1;

    delete from public.staff_chat_messages
    where created_at < now() - interval '14 days'
       or (v_cutoff_id is not null and id <= v_cutoff_id);
  end if;

  return v_row;
end;
$$;

revoke all on function public.send_staff_chat_message(text) from public, anon;
grant execute on function public.send_staff_chat_message(text) to authenticated;

-- Add to existing supabase_realtime publication
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'staff_chat_messages'
    ) then
      alter publication supabase_realtime add table public.staff_chat_messages;
    end if;
  end if;
end $$;

notify pgrst, 'reload schema';
