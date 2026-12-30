-- DBL-0346. The old insurance recon posting stays off for signed-in people too, while the DBL-0277 switch is on.
-- DBL-0277 stopped it only for jobs without a login. Opening a file's payment box, uploading a claim report or saving a receipt
-- still ran sync_bodyshop_insurance_recon_for_card() in that person's session, and it wrote, reversed and rebooked insurer lines
-- (and could change the DO) as insurance-recon-auto@system.
-- Every path that books, reverses or changes the DO by itself goes through this one function, so the stop is here.
-- As before: matching a mail to its file, clearing a review flag, dry runs, Payment Inbox (also its own 6 am posting) and entries typed by staff.
-- No line, DO or setting is changed. To use the old posting again, both this and the DBL-0277 switch have to be undone.
-- Rollback: supabase/sql_checks/rollback/20261231770000_insurance_recon_stop_signed_in_auto_posting_rollback_DBL_0346.sql
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $mig$
DECLARE d text; o text;
BEGIN
  d := pg_get_functiondef('public.sync_bodyshop_insurance_recon_for_card(integer,boolean,boolean)'::regprocedure); o := d;
  IF position('DBL-0346' in d) > 0 THEN RAISE EXCEPTION 'DBL-0346 is already in this function'; END IF;
  d := replace(d, $a$    PERFORM public.bodyshop_insurance_recon_refresh_match_keys_for_card(p_repair_card_id, NULL);
  END IF;

  SELECT public.insurance_recon_distinct_claim_identities_for_card(p_repair_card_id)
$a$, $b$    PERFORM public.bodyshop_insurance_recon_refresh_match_keys_for_card(p_repair_card_id, NULL);
  END IF;

  -- DBL-0346: while the automation is off, a signed-in person's action books nothing by itself either.
  IF public.insurance_recon_production_automation_suspended() AND NOT coalesce(p_dry_run, false) THEN
    PERFORM set_config('bodyshop.insurance_recon_sync_depth', '0', true);
    PERFORM public._bodyshop_insurance_recon_try_clear_accounts_review(p_repair_card_id);
    RETURN jsonb_build_object(
      'outcome', 'automation_suspended',
      'repair_card_id', p_repair_card_id,
      'revision', public.insurance_recon_automation_suspension_revision()
    );
  END IF;

  SELECT public.insurance_recon_distinct_claim_identities_for_card(p_repair_card_id)
$b$);
  IF d = o THEN RAISE EXCEPTION 'anchor missing: sync'; END IF;
  EXECUTE d;
END $mig$;
COMMIT;
