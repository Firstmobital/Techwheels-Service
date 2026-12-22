-- AI OS: this project's default privileges give anon and authenticated every right on new
-- objects. Row level security already protects the tables; this removes the unused grants too.
do $$
declare r record;
begin
  for r in select c.oid::regclass as obj, c.relkind from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relkind in ('r','v','S') and (c.relname like 'ai\_os\_%' or c.relname like 'ai\_control\_%' or c.relname like 'web\_notification\_inbox%') loop
    if r.relkind = 'S' then execute format('revoke all on sequence %s from public, anon', r.obj);
    else
      execute format('revoke all on %s from public, anon', r.obj);
      execute format('revoke truncate, references, trigger on %s from authenticated', r.obj);
    end if;
  end loop;
  -- Written only by the execution server (service_role) and definer functions.
  revoke insert, update, delete on public.ai_os_browser_sessions, public.ai_os_browser_commands, public.ai_os_booking_progress from authenticated;
  for r in select p.oid::regprocedure as fn, has_function_privilege('authenticated', p.oid, 'execute') as auth
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname like 'ai\_os\_%' and has_function_privilege('anon', p.oid, 'execute') loop
    execute format('revoke all on function %s from public, anon', r.fn);
    if r.auth then execute format('grant execute on function %s to authenticated, service_role', r.fn); end if;
  end loop;
end $$;
