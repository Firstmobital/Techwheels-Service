-- Paired read-only checks for DBL-0383 (repair files for old jobs named in insurer payment mails).
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.

-- 1. RLS is on and the app roles cannot read the tables or run the functions. Expected: true, false per table; false, false.
SELECT c.relname, c.relrowsecurity AS rls, has_table_privilege('authenticated', c.oid, 'SELECT') AS authenticated_can_read
  FROM pg_class c WHERE c.oid IN ('public.bodyshop_old_job_files'::regclass, 'public.bodyshop_card_other_claims'::regclass);
SELECT has_function_privilege('authenticated', 'public._bodyshop_make_old_job_file(bigint)', 'EXECUTE') AS make,
       has_function_privilege('authenticated', 'public._bodyshop_undo_old_job_file(bigint)', 'EXECUTE') AS undo;

-- 2. Every row has its own delivered card. Expected right after apply: 323, 323, 323.
SELECT count(*) AS rows, count(DISTINCT o.repair_card_id) AS cards, count(*) FILTER (WHERE c.overall_status = 'delivered' AND c.closed_by_migration_at IS NOT NULL) AS delivered
  FROM public.bodyshop_old_job_files o LEFT JOIN public.bodyshop_repair_cards c ON c.id = o.repair_card_id WHERE o.undone_at IS NULL;

-- 3. No customer message for these cards, and no claim no. on two cards. Expected: 0, 0.
SELECT (SELECT count(*) FROM public.bodyshop_alert_log a JOIN public.bodyshop_old_job_files o ON o.repair_card_id = a.repair_card_id WHERE a.recipients = 'customer') AS messages,
       (SELECT count(*) FROM public.bodyshop_card_other_claims x JOIN public._payment_inbox_cards() c ON c.claim_norm = x.claim_norm AND c.card_id <> x.repair_card_id) AS claim_twice;

-- 4. No card got more than its DO. Expected: 0.
SELECT count(*) AS over_do FROM public.bodyshop_old_job_files o JOIN public.bodyshop_settlements s ON s.repair_card_id = o.repair_card_id WHERE s.do_released_amount > s.do_amount + 2;

-- 5. Insurer payments by state.
SELECT state, is_batch, count(*) AS payments, sum(net_amount) AS amount FROM public._payment_inbox_disbursement_rows() GROUP BY 1, 2 ORDER BY 1, 2;
