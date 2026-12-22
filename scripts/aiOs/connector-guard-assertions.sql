-- Connector config is approve-only after creation (20261215190500).
do $$
begin
  if has_column_privilege('authenticated', 'public.ai_os_connectors', 'config', 'update') then
    raise exception 'FAIL: authenticated can still update connector config directly';
  end if;
  if not has_column_privilege('authenticated', 'public.ai_os_connectors', 'name', 'update') then
    raise exception 'FAIL: authenticated lost the right to rename connectors';
  end if;
  if not has_column_privilege('authenticated', 'public.ai_os_connectors', 'config', 'insert') then
    raise exception 'FAIL: authenticated can no longer create connectors with an initial config';
  end if;
  if not has_function_privilege('authenticated', 'public.ai_os_configure_connector(uuid,jsonb)', 'execute') then
    raise exception 'FAIL: configure_connector not callable by authenticated';
  end if;
  raise notice 'connector guard assertions passed';
end $$;
