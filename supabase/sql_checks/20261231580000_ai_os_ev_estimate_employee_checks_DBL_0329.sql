-- Read-only checks after DBL-0329. Expected: every row says ok = true (before the employee is un-paused).
SELECT 'employee is there and paused' AS check, count(*) = 1 AS ok FROM public.ai_control_agent_registry
 WHERE id = 'e7a0c0de-0329-4000-a000-000000000001' AND status = 'paused' AND NOT archived
UNION ALL SELECT 'employee may only read', access->'operations' = '["read"]'::jsonb FROM public.ai_control_agent_registry WHERE id = 'e7a0c0de-0329-4000-a000-000000000001'
UNION ALL SELECT 'estimates know the employee', ev_agent_id = 'e7a0c0de-0329-4000-a000-000000000001' FROM public.bodyshop_ai_estimate_settings WHERE id = 1
UNION ALL SELECT 'app users cannot call the look-up', NOT has_function_privilege('authenticated', 'public.bodyshop_ai_ev_parts(uuid,text,text[],text)', 'EXECUTE')
UNION ALL SELECT 'the server can', has_function_privilege('service_role', 'public.bodyshop_ai_ev_parts(uuid,text,text[],text)', 'EXECUTE');
