-- =============================================================================
-- Migration: Allow Uppercase Letters & Special Characters in Usernames (No Spaces)
-- Description: Preserves user-chosen casing and special characters in
-- user_profiles.username across registration, account creation, and updates,
-- while rejecting any whitespace and enforcing case-insensitive uniqueness.
-- =============================================================================

-- 1. Resolve username -> internal auth email (supports exact/case-insensitive username match)
create or replace function public.resolve_login_email(p_identifier text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select up.email
  from public.user_profiles up
  where up.is_active = true
    and lower(up.username) = lower(regexp_replace(trim(p_identifier), '\s+', '', 'g'))
  order by (up.username = trim(p_identifier)) desc
  limit 1;
$$;

revoke all on function public.resolve_login_email(text) from public;
grant execute on function public.resolve_login_email(text) to anon, authenticated;

-- 2. Self-Registration RPC: preserve uppercase & special chars, disallow whitespace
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
  v_clean_code text := coalesce(nullif(trim(p_staff_code), ''), 'SA-' || to_char(now(), 'YYYY') || '-' || lpad((floor(random() * 899 + 100))::int::text, 3, '0'));
  v_now timestamptz := now();
  v_encrypted_pw text;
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
    jsonb_build_object('full_name', trim(p_full_name), 'username', v_clean_username),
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
    trim(p_full_name),
    v_clean_code,
    p_role,
    null,
    '8:00 AM - 6:00 PM',
    true
  );

  begin
    insert into public.activity_logs (
      action_type, actor_id, actor_name, actor_role, target_type, target_id, description, metadata
    ) values (
      'staff_created',
      v_new_id,
      trim(p_full_name),
      p_role,
      'user_profile',
      v_new_id::text,
      format('New %s account registered: %s (@%s)', replace(p_role, '_', ' '), trim(p_full_name), v_clean_username),
      jsonb_build_object('username', v_clean_username, 'role', p_role, 'staff_code', v_clean_code, 'self_registered', true)
    );
  exception when others then
    null;
  end;

  return v_new_id;
end;
$$;

revoke all on function public.register_staff_account(text, text, text, text, text, text) from public;
grant execute on function public.register_staff_account(text, text, text, text, text, text) to anon, authenticated;

-- 3. Admin Create Staff Account: preserve uppercase & special chars, disallow spaces
create or replace function public.admin_create_staff_account(
  p_email text,
  p_username text,
  p_password text,
  p_full_name text,
  p_staff_code text,
  p_role text default 'student_assistant',
  p_assigned_area_id bigint default null,
  p_shift_schedule text default '8:00 AM - 6:00 PM'
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_actor public.user_profiles;
  v_new_id uuid := extensions.gen_random_uuid();
  v_clean_email text := lower(trim(p_email));
  v_trimmed_input text := trim(coalesce(p_username, ''));
  v_clean_username text := regexp_replace(v_trimmed_input, '\s+', '', 'g');
  v_now timestamptz := now();
begin
  if not private.is_librarian() then
    raise exception 'UNAUTHORIZED: Only Librarians can create user accounts.';
  end if;

  if p_role not in ('librarian', 'student_assistant') then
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

  select * into v_actor from public.user_profiles where id = v_uid;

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
    extensions.crypt(p_password, extensions.gen_salt('bf')),
    v_now,
    jsonb_build_object('provider', 'email', 'providers', array['email'], 'role', p_role),
    jsonb_build_object('full_name', trim(p_full_name), 'username', v_clean_username),
    v_now,
    v_now,
    '', '', '', '', '', '', '', '',
    false
  );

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

  insert into public.user_profiles (
    id, email, username, full_name, staff_code, role, assigned_area_id, shift_schedule, is_active
  ) values (
    v_new_id,
    v_clean_email,
    v_clean_username,
    trim(p_full_name),
    trim(p_staff_code),
    p_role,
    case when p_role = 'librarian' then null else p_assigned_area_id end,
    coalesce(nullif(trim(p_shift_schedule), ''), '8:00 AM - 6:00 PM'),
    true
  );

  insert into public.activity_logs (
    action_type, actor_id, actor_name, actor_role, target_type, target_id, description, metadata
  ) values (
    'staff_created',
    v_actor.id,
    v_actor.full_name,
    v_actor.role,
    'user_profile',
    v_new_id::text,
    format('%s created %s account for %s (@%s)', v_actor.full_name, p_role, trim(p_full_name), v_clean_username),
    jsonb_build_object('username', v_clean_username, 'role', p_role, 'staff_code', trim(p_staff_code))
  );

  return v_new_id;
end;
$$;

revoke all on function public.admin_create_staff_account(text, text, text, text, text, text, bigint, text) from public;
grant execute on function public.admin_create_staff_account(text, text, text, text, text, text, bigint, text) to authenticated;

-- 4. Admin Update Staff Account: preserve uppercase & special chars, disallow spaces
create or replace function public.admin_update_staff_account(
  p_user_id uuid,
  p_full_name text,
  p_username text,
  p_staff_code text,
  p_role text,
  p_assigned_area_id bigint default null,
  p_shift_schedule text default '8:00 AM - 6:00 PM',
  p_is_active boolean default true,
  p_new_password text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_actor public.user_profiles;
  v_trimmed_input text := trim(coalesce(p_username, ''));
  v_clean_username text := regexp_replace(v_trimmed_input, '\s+', '', 'g');
  v_now timestamptz := now();
begin
  if not private.is_librarian() then
    raise exception 'UNAUTHORIZED: Only Librarians can update user accounts.';
  end if;

  if p_role not in ('librarian', 'student_assistant') then
    raise exception 'Invalid role specified.';
  end if;

  if v_trimmed_input ~ '\s' then
    raise exception 'Username cannot contain spaces.';
  end if;

  if length(v_clean_username) < 3 then
    raise exception 'Username must be at least 3 characters.';
  end if;

  if exists (
    select 1 from public.user_profiles
    where lower(username) = lower(v_clean_username) and id <> p_user_id
  ) then
    raise exception 'Username "%" is already taken.', v_clean_username;
  end if;

  select * into v_actor from public.user_profiles where id = v_uid;

  update public.user_profiles
  set
    full_name = trim(p_full_name),
    username = v_clean_username,
    staff_code = trim(p_staff_code),
    role = p_role,
    assigned_area_id = case when p_role = 'librarian' then null else p_assigned_area_id end,
    shift_schedule = coalesce(nullif(trim(p_shift_schedule), ''), '8:00 AM - 6:00 PM'),
    is_active = p_is_active,
    updated_at = v_now
  where id = p_user_id;

  if p_new_password is not null and length(trim(p_new_password)) >= 6 then
    update auth.users
    set encrypted_password = extensions.crypt(trim(p_new_password), extensions.gen_salt('bf')),
        updated_at = v_now
    where id = p_user_id;
  end if;

  update auth.users
  set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('role', p_role),
      updated_at = v_now
  where id = p_user_id;

  insert into public.activity_logs (
    action_type, actor_id, actor_name, actor_role, target_type, target_id, description, metadata
  ) values (
    'staff_updated',
    v_actor.id,
    v_actor.full_name,
    v_actor.role,
    'user_profile',
    p_user_id::text,
    format('%s updated account settings for %s (@%s)', v_actor.full_name, trim(p_full_name), v_clean_username),
    jsonb_build_object('role', p_role, 'is_active', p_is_active, 'password_reset', (p_new_password is not null and length(trim(p_new_password)) >= 6))
  );

  return true;
end;
$$;

revoke all on function public.admin_update_staff_account(uuid, text, text, text, text, bigint, text, boolean, text) from public;
grant execute on function public.admin_update_staff_account(uuid, text, text, text, text, bigint, text, boolean, text) to authenticated;

notify pgrst, 'reload schema';
