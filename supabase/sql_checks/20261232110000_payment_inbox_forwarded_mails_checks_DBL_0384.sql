-- Paired read-only checks for DBL-0384 (forwarded mails in Payment Inbox; DO from the payments on old files).
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.

-- 1. No DO row is without both claim no. and car no. Expected: 0. A later mail that names neither can add to it.
SELECT count(*) AS no_claim_no_car FROM public._payment_inbox_do_rows() WHERE claim_norm IS NULL AND coalesce(reg_norm, '') = '';

-- 2. One row per DO. Expected: 0.
SELECT count(*) - count(DISTINCT do_key) AS double_rows FROM public._payment_inbox_do_rows();

-- 3. A forwarded mail is never dated after it came in. Expected: 0.
SELECT count(*) AS too_late FROM public.insurance_recon_events e
 WHERE e.email_subject ~* '^\s*fwd?\s*:'
   AND public._payment_inbox_sent_at(e.email_subject, e.payload, e.source_email_received_at, e.email_date_ist, e.gmail_references) > e.source_email_received_at;

-- 4. Old files with the DO from the payments. Expected right after apply: 74 files, 0 paid above the DO.
SELECT count(*) AS files, count(*) FILTER (WHERE s.do_released_amount > s.do_amount + 2) AS over_do
  FROM public.bodyshop_old_job_files o JOIN public.bodyshop_settlements s ON s.repair_card_id = o.repair_card_id WHERE o.do_from_payments;

-- 5. The app roles cannot run the new functions. Expected: false, false.
SELECT has_function_privilege('authenticated', 'public._payment_inbox_forward_date(text, jsonb)', 'EXECUTE') AS forward_date,
       has_function_privilege('authenticated', 'public._payment_inbox_sent_at(text, jsonb, timestamptz, date, text)', 'EXECUTE') AS sent_at;
