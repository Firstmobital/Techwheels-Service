-- Staff task WhatsApp notify: dedicated UTILITY template + config flags.
-- Does not reuse customer reminder templates.
--
-- ROLLBACK:
--   UPDATE public.wa_agent_config SET staff_task_template_id = NULL, staff_task_notify_enabled = true WHERE id = 1;
--   ALTER TABLE public.wa_agent_config DROP COLUMN IF EXISTS staff_task_template_id;
--   ALTER TABLE public.wa_agent_config DROP COLUMN IF EXISTS staff_task_notify_enabled;
--   DELETE FROM public.wa_templates WHERE name = 'staff_task_assigned_v1';

ALTER TABLE public.wa_agent_config
  ADD COLUMN IF NOT EXISTS staff_task_notify_enabled boolean NOT NULL DEFAULT true;

ALTER TABLE public.wa_agent_config
  ADD COLUMN IF NOT EXISTS staff_task_template_id bigint;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'wa_agent_config_staff_task_template_id_fkey'
  ) THEN
    ALTER TABLE public.wa_agent_config
      ADD CONSTRAINT wa_agent_config_staff_task_template_id_fkey
      FOREIGN KEY (staff_task_template_id)
      REFERENCES public.wa_templates(id)
      ON DELETE SET NULL;
  END IF;
END
$$;

COMMENT ON COLUMN public.wa_agent_config.staff_task_notify_enabled IS
  'When true, task create/reassign tries to send WhatsApp to the assignee mobile_no.';
COMMENT ON COLUMN public.wa_agent_config.staff_task_template_id IS
  'Approved wa_templates row used for staff task assignment WhatsApp (staff_task_assigned_v1).';

INSERT INTO public.wa_templates (
  name,
  display_name,
  category,
  language,
  status,
  header_type,
  body_text,
  footer_text,
  buttons,
  variable_examples,
  campaign_type
)
VALUES (
  'staff_task_assigned_v1',
  'Staff task assigned',
  'UTILITY',
  'en',
  'draft',
  NULL,
  $body$Namaste {{1}},

Aapko naya task assign hua hai.

Task: {{2}}
Task No: {{3}}
Priority: {{4}}
Due: {{5}}
Assigned by: {{6}}

Please open Task Management and start this task.$body$,
  'Techwheels Service',
  NULL,
  jsonb_build_array(
    jsonb_build_object('name', '1', 'example_value', 'Rahul'),
    jsonb_build_object('name', '2', 'example_value', 'Collect RC copy'),
    jsonb_build_object('name', '3', 'example_value', 'TSK-0042'),
    jsonb_build_object('name', '4', 'example_value', 'High'),
    jsonb_build_object('name', '5', 'example_value', '03 Dec 2026 6:00 PM'),
    jsonb_build_object('name', '6', 'example_value', 'Manager')
  ),
  'staff_task'
)
ON CONFLICT (name) DO NOTHING;

UPDATE public.wa_agent_config cfg
SET staff_task_template_id = t.id
FROM public.wa_templates t
WHERE cfg.id = 1
  AND t.name = 'staff_task_assigned_v1'
  AND cfg.staff_task_template_id IS NULL;
