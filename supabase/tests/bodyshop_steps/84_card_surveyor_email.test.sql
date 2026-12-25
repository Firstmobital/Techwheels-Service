-- DBL-0300: the surveyor's email saved on the car comes first in bodyshop_surveyor_email_suggestion; without a
-- (valid) saved address the old order is kept (surveyor list, then the last address used).
-- Run with supabase/tests/bodyshop_steps/run_local.sh. One transaction, rolled back.
\set ON_ERROR_STOP 1
\o /dev/null
BEGIN;

CREATE TEMP TABLE _results (n serial, name text, passed boolean);
CREATE OR REPLACE FUNCTION pg_temp.ok(p boolean, p_name text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO _results (name, passed) VALUES (p_name, coalesce(p, false));
  IF NOT coalesce(p, false) THEN RAISE EXCEPTION 'FAILED: %', p_name; END IF;
END $$;

-- The local stub has no insurer list, so the surveyor-list lookup is stood in for (rolled back with the test).
CREATE OR REPLACE FUNCTION public.bodyshop_surveyor_email_pick(p_name text, p_phone text, p_insurer text)
RETURNS TABLE (email text, confident boolean) LANGUAGE sql STABLE AS $$
  SELECT 'list@surveyors.in'::text, true WHERE p_name = 'LISTED'
$$;

INSERT INTO bodyshop_repair_cards (id, job_card_no, reg_number, customer_name, branch, current_stage, payment_type, customer_group, customer_type, received_at,
  surveyor_name, surveyor_contact, surveyor_email, insurance_company)
VALUES (841, 'JC-MBTPLT-JP1-2627-084101', 'RJ14DB0841', 'A', 'JP1', 9, 'insurance', 'individual', 'individual', now(), 'LISTED', '9000000841', ' Saved@Mail.com ', 'X'),
       (842, 'JC-MBTPLT-JP1-2627-084201', 'RJ14DB0842', 'B', 'JP1', 9, 'insurance', 'individual', 'individual', now(), 'LISTED', '9000000842', NULL, 'X'),
       (843, 'JC-MBTPLT-JP1-2627-084301', 'RJ14DB0843', 'C', 'JP1', 9, 'insurance', 'individual', 'individual', now(), 'LISTED', '9000000843', 'not an email', 'X'),
       (844, 'JC-MBTPLT-JP1-2627-084401', 'RJ14DB0844', 'D', 'JP1', 9, 'insurance', 'individual', 'individual', now(), 'OTHER', '9000000844', '', 'X'),
       (845, 'JC-MBTPLT-JP1-2627-084501', 'RJ14DB0845', 'E', 'JP1', 9, 'insurance', 'individual', 'individual', now(), 'OTHER', '9000000844', NULL, 'X');
INSERT INTO public.bodyshop_surveyor_emails (repair_card_id, kind, status, to_emails, subject, surveyor_name, surveyor_contact)
VALUES (845, 'reinspection', 'sent', ARRAY['used@before.in'], 'Re-inspection', 'OTHER', '9000000844');

SELECT pg_temp.ok((SELECT email = 'Saved@Mail.com' AND source = 'card' FROM public.bodyshop_surveyor_email_suggestion(841)),
  'saved address on the car comes first (trimmed), even when the list has one');
SELECT pg_temp.ok((SELECT email = 'list@surveyors.in' AND source = 'surveyor_list' FROM public.bodyshop_surveyor_email_suggestion(842)),
  'no saved address: surveyor list as before');
SELECT pg_temp.ok((SELECT email = 'list@surveyors.in' AND source = 'surveyor_list' FROM public.bodyshop_surveyor_email_suggestion(843)),
  'a saved value that is not an email is ignored');
SELECT pg_temp.ok((SELECT email = 'used@before.in' AND source = 'last_used' FROM public.bodyshop_surveyor_email_suggestion(844)),
  'blank saved address: last address used for the same surveyor and insurer, as before');
SELECT pg_temp.ok((SELECT count(*) = 0 FROM public.bodyshop_surveyor_email_suggestion(999999)), 'unknown card: no row');

\o
SELECT count(*) AS card_surveyor_email_checks_passed FROM _results WHERE passed;
ROLLBACK;
