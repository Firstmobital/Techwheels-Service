-- ai_os_activity.actor_type allows human/agent/system/runner; the browser/vault
-- functions logged 'user', which made every credential save, delete and browser
-- command fail (and roll back). Re-create those functions with 'human'.
do $$
declare
  f regprocedure;
  def text;
begin
  for f in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('ai_os_credential_save', 'ai_os_credential_delete', 'ai_os_browser_command')
  loop
    def := pg_get_functiondef(f);
    if position($q$'user', auth.uid()$q$ in def) > 0 then
      execute replace(def, $q$'user', auth.uid()$q$, $q$'human', auth.uid()$q$);
    end if;
  end loop;
end $$;
