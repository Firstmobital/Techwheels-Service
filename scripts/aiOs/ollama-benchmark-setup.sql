-- Queue benchmark tasks (read-only). Run ollama-e2e-clones.sql and grant-creds first.
-- EV/PV JC: historical read-only search screen instructions (same as Claude audits).
INSERT INTO public.ai_os_tasks (title, instruction, agent_id, priority, input) VALUES
('Bench JC EV ctx',
 (SELECT instruction FROM public.ai_os_tasks WHERE agent_id = 'e7a0c0de-0310-4000-a000-000000000001' AND title = 'EV job card search screen (read only)' ORDER BY finished_at DESC LIMIT 1),
 'c10c0000-0000-4000-8000-000000000001', 9, '{"read_only":"true","watch":{},"bench":"jc-ev"}'::jsonb),
('Bench JC PV ctx',
 (SELECT instruction FROM public.ai_os_tasks WHERE agent_id = 'e7a0c0de-0322-4000-a000-000000000001' AND title = 'PV job card search screen (read only)' ORDER BY finished_at DESC LIMIT 1),
 'c10c0000-0000-4000-8000-000000000002', 9, '{"read_only":"true","watch":{},"bench":"jc-pv"}'::jsonb),
('Bench EV est tools',
 'READ ONLY repair_card_id 1992. Call read_estimate_car, see_estimate_pictures once, find_ev_parts for one line you see. Never save_estimate_draft or save lines.',
 'c10c0000-0000-4000-8000-000000000003', 9, '{"read_only":"true","watch":{},"repair_card_id":1992,"bench":"ev-est"}'::jsonb),
('Bench PV est tools',
 'READ ONLY repair_card_id 1992. Call read_estimate_car only. No saves.',
 'c10c0000-0000-4000-8000-000000000004', 9, '{"read_only":"true","watch":{},"repair_card_id":1992,"bench":"pv-est"}'::jsonb),
('Bench qwen3-4b-instruct tools',
 'Use search_knowledge query "COMPAT gate" on agent b10c0000-0000-4000-8000-000000000001 knowledge if any; else reply OK. Single sentence.',
 'b10c0000-0000-4000-8000-000000000001', 7, '{"read_only":"true","watch":{},"bench":"4b-instruct"}'::jsonb);

UPDATE public.ai_control_agent_registry SET status = 'idle', archived = false WHERE id::text LIKE 'c10c0000%';