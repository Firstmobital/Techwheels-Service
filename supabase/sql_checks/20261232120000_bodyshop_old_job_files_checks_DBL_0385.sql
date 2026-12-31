-- Checks for DBL-0385 (read only). Every row must say true.
WITH o AS (
  SELECT o.*, s.do_amount AS sd, s.do_released_amount AS rel, c.overall_status, c.current_stage
    FROM public.bodyshop_old_job_files o
    JOIN public.bodyshop_settlements s ON s.repair_card_id = o.repair_card_id
    JOIN public.bodyshop_repair_cards c ON c.id = o.repair_card_id
   WHERE o.batch LIKE 'DBL-0385%' AND o.undone_at IS NULL)
SELECT 'no old repair without a file' AS check_name, NOT EXISTS (SELECT 1 FROM public._payment_inbox_do_rows() WHERE state = 'old') AS ok
UNION ALL SELECT 'every job has its file, delivered, stage 17', NOT EXISTS (SELECT 1 FROM o WHERE overall_status <> 'delivered' OR current_stage <> 17)
UNION ALL SELECT 'no DO above the DMS bill', NOT EXISTS (SELECT 1 FROM o WHERE do_amount > bill_amount)
UNION ALL SELECT 'nothing received above the DO', NOT EXISTS (SELECT 1 FROM o WHERE rel > sd + 1.5)
UNION ALL SELECT 'no customer message', NOT EXISTS (SELECT 1 FROM public.bodyshop_alert_log a JOIN o ON o.repair_card_id = a.repair_card_id)
UNION ALL SELECT 'no app access', NOT has_function_privilege('authenticated', 'public._bodyshop_make_old_job_file(bigint)', 'EXECUTE');
