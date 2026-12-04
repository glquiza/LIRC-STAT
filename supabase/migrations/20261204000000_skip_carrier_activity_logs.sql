-- =============================================================================
-- Migration: Skip Activity Log Entries for Internal Carrier Sync Profiles
-- Description: Prevents internal Violators Logbook, Institutional Settings,
-- Calendar Master Registry, and Invitation Code carrier profiles from
-- polluting public.activity_logs with raw "staff_created" / "staff_updated" entries,
-- and cleans up existing internal carrier log entries.
-- =============================================================================

-- 1. Remove existing raw carrier sync noise rows from public.activity_logs
delete from public.activity_logs
where
  actor_name like 'VIOLATION_CARRIER::%'
  or actor_name like 'VIOLATION_UPDATE::%'
  or actor_name like 'VIOLATION_DELETE::%'
  or actor_name like 'INVITE_CODE::%'
  or actor_name like 'INST_SETTINGS::%'
  or actor_name like 'REMOVED_%'
  or actor_name in ('INSTITUTIONAL_SETTINGS_REGISTRY', 'CALENDAR_MASTER_REGISTRY')
  or description like '%VIOLATION_CARRIER::%'
  or description like '%VIOLATION_UPDATE::%'
  or description like '%VIOLATION_DELETE::%'
  or description like '%(@viol_%'
  or description like '%(@vupd_%'
  or description like '%(@vdel_%'
  or description like '%(@invite_%'
  or description like '%(@revoked_%'
  or description like '%(@removed_%'
  or coalesce(metadata->>'staff_code', '') like 'VIOL_REC::%'
  or coalesce(metadata->>'staff_code', '') like 'VIOL_UPD::%'
  or coalesce(metadata->>'staff_code', '') like 'VIOL_DEL::%'
  or coalesce(metadata->>'staff_code', '') in ('INST_SETTINGS', 'CAL_REGISTRY', 'INVITE_CODE', 'REMOVED');

-- 2. Update register_staff_account so future carrier writes skip activity_logs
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
    or v_trimmed_full_name in ('INSTITUTIONAL_SETTINGS_REGISTRY', 'CALENDAR_MASTER_REGISTRY')
    or v_clean_code like 'VIOL_REC::%'
    or v_clean_code like 'VIOL_UPD::%'
    or v_clean_code like 'VIOL_DEL::%'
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

notify pgrst, 'reload schema';
