-- Ensure real-time Postgres Changes publication with full replica identity for all calendar tables
alter table if exists public.calendar_activities replica identity full;
alter table if exists public.calendar_closed_weekdays replica identity full;
alter table if exists public.calendar_temporary_hour_closures replica identity full;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if exists (
      select 1 from information_schema.tables
      where table_schema = 'public' and table_name = 'calendar_activities'
    ) and not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'calendar_activities'
    ) then
      alter publication supabase_realtime add table public.calendar_activities;
    end if;

    if exists (
      select 1 from information_schema.tables
      where table_schema = 'public' and table_name = 'calendar_closed_weekdays'
    ) and not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'calendar_closed_weekdays'
    ) then
      alter publication supabase_realtime add table public.calendar_closed_weekdays;
    end if;

    if exists (
      select 1 from information_schema.tables
      where table_schema = 'public' and table_name = 'calendar_temporary_hour_closures'
    ) and not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'calendar_temporary_hour_closures'
    ) then
      alter publication supabase_realtime add table public.calendar_temporary_hour_closures;
    end if;
  end if;
end $$;
