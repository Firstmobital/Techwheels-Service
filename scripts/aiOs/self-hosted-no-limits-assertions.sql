-- Assertions for DBL-0393 (run by testMigration.sh).
do $$
declare u uuid := (select a.created_by from public.ai_control_agent_registry a where a.created_by is not null limit 1);
begin
  insert into public.ai_control_agent_registry(name, department, provider, created_by, instructions) values ('No limit test', 'Service', 'Self-Hosted AI / Ollama', u, repeat('long rule ', 9000));
  begin
    insert into public.ai_control_agent_registry(name, department, provider, created_by, instructions) values ('Limit test', 'Service', 'Cursor', u, repeat('long rule ', 900));
    raise exception 'assertion failed: other providers keep 8,000 characters';
  exception when check_violation then null; end;
  delete from public.ai_control_agent_registry where name = 'No limit test';
end $$;
