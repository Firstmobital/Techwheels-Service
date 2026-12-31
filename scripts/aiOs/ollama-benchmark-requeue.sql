-- Re-queue failed/read-only benchmarks after context or model updates.
UPDATE public.ai_os_provider_accounts SET context_tokens = 40960 WHERE id = 'a10c0000-0000-4000-8000-0000000000f1';

UPDATE public.ai_control_agent_registry SET status = 'idle', archived = false
WHERE id::text LIKE 'c10c0000%' OR id = 'b10c0000-0000-4000-8000-000000000001';

UPDATE public.ai_control_agent_registry SET model = 'qwen3-vl:4b-instruct'
WHERE id IN (
  'c10c0000-0000-4000-8000-000000000003'::uuid,
  'c10c0000-0000-4000-8000-000000000004'::uuid
);

UPDATE public.ai_control_agent_registry SET model = 'qwen3:4b-instruct'
WHERE id = 'b10c0000-0000-4000-8000-000000000001';

INSERT INTO public.ai_os_tasks (title, instruction, agent_id, priority, input) VALUES
('Bench JC EV ctx 32k',
 (SELECT instruction FROM public.ai_os_tasks WHERE agent_id = 'e7a0c0de-0310-4000-a000-000000000001' AND title = 'EV job card search screen (read only)' ORDER BY finished_at DESC LIMIT 1),
 'c10c0000-0000-4000-8000-000000000001', 9, '{"read_only":"true","watch":{},"bench":"jc-ev-32k"}'::jsonb),
('Bench JC PV ctx 32k',
 (SELECT instruction FROM public.ai_os_tasks WHERE agent_id = 'e7a0c0de-0322-4000-a000-000000000001' AND title = 'PV job card search screen (read only)' ORDER BY finished_at DESC LIMIT 1),
 'c10c0000-0000-4000-8000-000000000002', 9, '{"read_only":"true","watch":{},"bench":"jc-pv-32k"}'::jsonb),
('Bench JC EV ctx 16k',
 (SELECT instruction FROM public.ai_os_tasks WHERE agent_id = 'e7a0c0de-0310-4000-a000-000000000001' AND title = 'EV job card search screen (read only)' ORDER BY finished_at DESC LIMIT 1),
 'c10c0000-0000-4000-8000-000000000001', 8, '{"read_only":"true","watch":{},"bench":"jc-ev-16k"}'::jsonb),
('Bench JC PV ctx 16k',
 (SELECT instruction FROM public.ai_os_tasks WHERE agent_id = 'e7a0c0de-0322-4000-a000-000000000001' AND title = 'PV job card search screen (read only)' ORDER BY finished_at DESC LIMIT 1),
 'c10c0000-0000-4000-8000-000000000002', 8, '{"read_only":"true","watch":{},"bench":"jc-pv-16k"}'::jsonb),
('Bench EV est tools v2',
 'READ ONLY repair_card_id 1992. Your first tool call MUST be read_estimate_car with repair_card_id 1992. Then see_estimate_pictures once. Then find_ev_parts for one damaged panel you see. Never save_estimate_draft or save lines. If read_estimate_car fails, report the exact tool error.',
 'c10c0000-0000-4000-8000-000000000003', 9, '{"read_only":"true","watch":{},"repair_card_id":1992,"bench":"ev-est-v2"}'::jsonb),
('Bench PV est tools v2',
 'READ ONLY repair_card_id 1992. Your first tool call MUST be read_estimate_car with repair_card_id 1992. Report registration and model from tool output only. No saves.',
 'c10c0000-0000-4000-8000-000000000004', 9, '{"read_only":"true","watch":{},"repair_card_id":1992,"bench":"pv-est-v2"}'::jsonb),
('Bench qwen3-4b-instruct tools v2',
 'Call search_knowledge with query "COMPAT gate". If no hit, reply exactly: OK. Do not invent knowledge.',
 'b10c0000-0000-4000-8000-000000000001', 7, '{"read_only":"true","watch":{},"bench":"4b-instruct-v2"}'::jsonb);