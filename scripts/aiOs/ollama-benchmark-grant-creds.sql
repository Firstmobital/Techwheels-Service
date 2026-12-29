-- Temporarily allow Ollama E2E clone agents to use existing DMS credentials (vault unchanged).
-- Rollback: scripts/aiOs/ollama-benchmark-revoke-creds.sql
UPDATE public.ai_os_credentials c SET agent_ids = (
  SELECT array_agg(DISTINCT x) FROM unnest(c.agent_ids || ARRAY[
    'c10c0000-0000-4000-8000-000000000001'::uuid,
    'c10c0000-0000-4000-8000-000000000002'::uuid,
    'c10c0000-0000-4000-8000-000000000003'::uuid,
    'c10c0000-0000-4000-8000-000000000004'::uuid
  ]) x)
WHERE c.name IN ('tata-ev-dms-workshop', 'tata-pv-dms-workshop');