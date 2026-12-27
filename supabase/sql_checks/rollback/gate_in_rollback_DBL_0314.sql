-- Rollback for DBL-0314 (Gate In). Deletes the gate-in entries: export public.gate_in_entries first if they are needed.
BEGIN;
DROP FUNCTION IF EXISTS public.gate_in_set_status(bigint, text);
DROP FUNCTION IF EXISTS public.gate_in_list();
DROP FUNCTION IF EXISTS public.gate_in_save(text, text, text);
DROP FUNCTION IF EXISTS public.gate_in_lookup(text);
DROP FUNCTION IF EXISTS public.gate_in_can_use();
DROP TABLE IF EXISTS public.gate_in_entries;
DELETE FROM public.user_module_permissions WHERE module_id IN (SELECT id FROM public.modules WHERE name = 'gate_in');
DELETE FROM public.modules WHERE name = 'gate_in';
COMMIT;
