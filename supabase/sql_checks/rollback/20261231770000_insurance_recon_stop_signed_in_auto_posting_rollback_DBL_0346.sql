-- Rollback of DBL-0346: the old recon posting runs again when a signed-in person opens or saves a file.
BEGIN;
DO $rb$
DECLARE d text; o text;
BEGIN
  d := pg_get_functiondef('public.sync_bodyshop_insurance_recon_for_card(integer,boolean,boolean)'::regprocedure); o := d;
  d := replace(d, $b$  -- DBL-0346: while the automation is off, a signed-in person's action books nothing by itself either.
  IF public.insurance_recon_production_automation_suspended() AND NOT coalesce(p_dry_run, false) THEN
    PERFORM set_config('bodyshop.insurance_recon_sync_depth', '0', true);
    PERFORM public._bodyshop_insurance_recon_try_clear_accounts_review(p_repair_card_id);
    RETURN jsonb_build_object(
      'outcome', 'automation_suspended',
      'repair_card_id', p_repair_card_id,
      'revision', public.insurance_recon_automation_suspension_revision()
    );
  END IF;

$b$, '');
  IF d = o THEN RAISE EXCEPTION 'DBL-0346 is not in this function'; END IF;
  EXECUTE d;
END $rb$;
COMMIT;
