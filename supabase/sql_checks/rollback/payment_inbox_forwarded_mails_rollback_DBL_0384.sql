-- Rollback for DBL-0384. The Payment Inbox shows the forwarding date again and reads one claim per DO mail.
-- The DO of an old file is taken off only where no payment is posted; undo the payments in Payment Inbox first for the rest.
BEGIN;

DO $do$
DECLARE f text; d text; n text;
BEGIN
  FOREACH f IN ARRAY ARRAY['_payment_inbox_do_rows()', '_payment_inbox_disbursement_rows(boolean)', '_payment_inbox_clear_matches(boolean)', 'payment_inbox_file_do_mail(integer)'] LOOP
    d := pg_get_functiondef(('public.' || f)::regprocedure);
    n := regexp_replace(d, 'public\._payment_inbox_sent_at\((e|ev)\.email_subject, (?:e|ev)\.payload, ', 'public._payment_inbox_mail_at(\1.', 'g');
    n := replace(replace(n, '_mail_at(e.e.', '_mail_at(e.'), '_mail_at(ev.ev.', '_mail_at(ev.');
    IF f = '_payment_inbox_do_rows()' THEN
      n := regexp_replace(n, '  WITH parts AS MATERIALIZED \(.*?\n  \), mails AS MATERIALIZED \(', '  WITH ev AS MATERIALIZED (');
      n := regexp_replace(n, '  \), ev AS MATERIALIZED \(\n    SELECT \* FROM mails m.*?\n  \), keyed AS \(', '  ), keyed AS (');
      n := replace(n, 'coalesce(max(nullif(reg_norm, '''')) OVER (PARTITION BY k), cc.reg) AS any_reg', 'max(nullif(reg_norm, '''')) OVER (PARTITION BY k) AS any_reg');
      n := replace(n, 'coalesce(max(nullif(vehicle, ''NEW'')) OVER (PARTITION BY k), cc.reg) AS any_vehicle', 'max(vehicle) OVER (PARTITION BY k) AS any_vehicle');
      n := replace(n, ' LEFT JOIN claim_cars cc ON cc.claim_norm = keyed.claim_norm', '');
      IF n ~ '(claim_cars|parts|mails)' THEN RAISE EXCEPTION '_payment_inbox_do_rows was not restored'; END IF;
    END IF;
    IF n ~ '_payment_inbox_sent_at' THEN RAISE EXCEPTION '% was not restored', f; END IF;
    EXECUTE n;
  END LOOP;
END $do$;
DROP FUNCTION public._payment_inbox_sent_at(text, jsonb, timestamptz, date, text);
DROP FUNCTION public._payment_inbox_forward_date(text, jsonb);

DO $do$
DECLARE x record;
BEGIN
  PERFORM set_config('bodyshop.bypass_operational_write_guard', '1', true);
  PERFORM set_config('bodyshop.insurance_recon_defer', '1', true);
  PERFORM set_config('bodyshop.stage_reconcile_active', '1', true);
  FOR x IN SELECT o.id, s.id AS sid, o.claim_no FROM public.bodyshop_old_job_files o JOIN public.bodyshop_settlements s ON s.repair_card_id = o.repair_card_id
            WHERE o.do_from_payments AND NOT EXISTS (SELECT 1 FROM public.bodyshop_settlement_lines l WHERE l.settlement_id = s.id AND NOT l.is_reversed AND l.line_type <> 'reversal') LOOP
    UPDATE public.bodyshop_settlements SET do_amount = NULL, do_status = 'pending', do_reference = NULL, updated_at = now() WHERE id = x.sid;
    PERFORM public.recalc_bodyshop_settlement(x.sid);
    UPDATE public.bodyshop_old_job_files SET do_amount = NULL, do_from_payments = false WHERE id = x.id;
  END LOOP;
END $do$;

SELECT public._payment_inbox_refresh_do_list_cache();
COMMIT;
