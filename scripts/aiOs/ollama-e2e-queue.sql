-- Queue read-only e2e tasks for Ollama clones (priority 9, watch + read_only).
UPDATE public.ai_control_agent_registry SET status = 'idle' WHERE id::text LIKE 'c10c0000%';

INSERT INTO public.ai_os_tasks (title, instruction, agent_id, priority, input) VALUES
('E2E EV JC search screen',
 (SELECT instruction FROM public.ai_os_tasks WHERE agent_id = 'e7a0c0de-0310-4000-a000-000000000001' AND title = 'EV job card search screen (read only)' ORDER BY finished_at DESC LIMIT 1),
 'c10c0000-0000-4000-8000-000000000001', 9, '{"read_only":"true","watch":{}}'::jsonb),
('E2E PV JC search screen',
 (SELECT instruction FROM public.ai_os_tasks WHERE agent_id = 'e7a0c0de-0322-4000-a000-000000000001' AND title = 'PV job card search screen (read only)' ORDER BY finished_at DESC LIMIT 1),
 'c10c0000-0000-4000-8000-000000000002', 9, '{"read_only":"true","watch":{}}'::jsonb),
('E2E EV Estimate read-only tools',
 'READ ONLY e2e for repair_card_id 1992. Call read_estimate_car, see_estimate_pictures (one image), find_ev_parts for one line you see, find_ev_labour if applicable. Do NOT save_estimate_draft or save lines.',
 'c10c0000-0000-4000-8000-000000000003', 9, '{"read_only":"true","watch":{},"repair_card_id":1992}'::jsonb),
('E2E PV Estimate read-only tools',
 'READ ONLY e2e: if tools exist, read_estimate_car for repair_card_id 1992 only. No saves.',
 'c10c0000-0000-4000-8000-000000000004', 9, '{"read_only":"true","watch":{},"repair_card_id":1992}'::jsonb);