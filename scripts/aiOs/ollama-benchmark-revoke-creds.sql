-- Remove temp E2E clone agents from DMS credential allow-lists.
UPDATE public.ai_os_credentials c SET agent_ids = (
  SELECT coalesce(array_agg(x), '{}') FROM unnest(c.agent_ids) x
  WHERE x::text NOT LIKE 'c10c0000%')
WHERE c.name IN ('tata-ev-dms-workshop', 'tata-pv-dms-workshop');