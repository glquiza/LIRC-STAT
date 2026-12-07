-- Ensure real-time Postgres Changes publication is enabled for monitoring_sessions and occupancy_records
alter table if exists public.monitoring_sessions replica identity full;
alter table if exists public.occupancy_records replica identity full;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'monitoring_sessions'
    ) then
      alter publication supabase_realtime add table public.monitoring_sessions;
    end if;

    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'occupancy_records'
    ) then
      alter publication supabase_realtime add table public.occupancy_records;
    end if;
  end if;
end $$;
