-- Remove temporary Ollama compatibility employees and their knowledge.
DELETE FROM public.ai_os_tasks WHERE agent_id IN (
  'b10c0000-0000-4000-8000-000000000001','b10c0000-0000-4000-8000-000000000002');
DELETE FROM public.ai_os_knowledge WHERE agent_id IN (
  'b10c0000-0000-4000-8000-000000000001','b10c0000-0000-4000-8000-000000000002');
UPDATE public.ai_control_agent_registry SET archived = true, status = 'paused'
WHERE id IN ('b10c0000-0000-4000-8000-000000000001','b10c0000-0000-4000-8000-000000000002');