-- Read-only checks for 20261202160000_staff_task_whatsapp_notify.sql

-- Expect: 1
SELECT count(*) AS template_should_be_1
FROM public.wa_templates
WHERE name = 'staff_task_assigned_v1';

-- Expect: true / true
SELECT
  (SELECT count(*) FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'wa_agent_config' AND column_name = 'staff_task_notify_enabled') = 1
    AS enabled_col_should_be_1,
  (SELECT count(*) FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'wa_agent_config' AND column_name = 'staff_task_template_id') = 1
    AS template_id_col_should_be_1;
