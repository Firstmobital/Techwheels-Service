DELETE FROM public.ai_os_tasks WHERE agent_id::text LIKE 'c10c0000%';
UPDATE public.ai_control_agent_registry SET archived = true, status = 'paused' WHERE id::text LIKE 'c10c0000%';