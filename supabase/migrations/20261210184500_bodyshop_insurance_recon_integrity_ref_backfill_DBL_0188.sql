-- DBL-0188: P2 postable net (mail_do-aligned MAIN+TDS semantics), governed MAIN reference backfill,
-- integrity refresh. Dot / payloads / excluded_from_post unchanged.

CREATE OR REPLACE FUNCTION public.insurance_recon_partial_authority_revision()
RETURNS text
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT '20261210-dbl-0188';
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_postable_net_inr_for_integrity(p_match_key text)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT coalesce(sum(
    CASE
      WHEN coalesce(e.tds_inr, 0) > 0.01
        AND upper(btrim(coalesce(e.payment_component, ''))) = 'MAIN'
        AND coalesce(e.gst_inr, 0) <= 0.01
        AND abs(coalesce(e.net_inr, 0) - coalesce(cs.mail_do_inr, -999999999)) <= 0.05
      THEN coalesce(e.net_inr, 0) - coalesce(e.tds_inr, 0)
      ELSE coalesce(e.net_inr, 0)
    END
  ), 0)
  FROM public.insurance_recon_events e
  INNER JOIN public.insurance_recon_claim_status cs ON cs.match_key = e.match_key
  WHERE e.match_key = btrim(p_match_key)
    AND e.event_type = 'payment_advisory'
    AND e.effective_status = 'active'
    AND NOT coalesce(e.excluded_from_post, false);
$$;

COMMENT ON FUNCTION public.insurance_recon_postable_net_inr_for_integrity(text) IS
  'Postable PA net_inr for P2 integrity: when MAIN row net matches mail_do, net excludes row TDS (Royal-style); else raw net_inr.';

CREATE OR REPLACE FUNCTION public.insurance_recon_advised_net_inr_for_integrity(p_match_key text)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
DECLARE
  v_postable_raw numeric;
  v_postable_net numeric;
  v_partial_main numeric;
  v_partial_gst numeric;
  v_eff_gst numeric;
BEGIN
  SELECT coalesce(sum(e.net_inr), 0) INTO v_postable_raw
  FROM public.insurance_recon_events e
  WHERE e.match_key = btrim(p_match_key)
    AND e.event_type = 'payment_advisory'
    AND e.effective_status = 'active'
    AND NOT coalesce(e.excluded_from_post, false);

  v_postable_net := coalesce(public.insurance_recon_postable_net_inr_for_integrity(btrim(p_match_key)), 0);

  IF NOT public.insurance_recon_cumulative_partial_payment_active() THEN
    RETURN round(v_postable_net, 2);
  END IF;

  v_partial_main := coalesce(
    public.sum_insurance_recon_partial_advisory_component(btrim(p_match_key), 'MAIN'),
    0
  );
  v_partial_gst := coalesce(
    public.sum_insurance_recon_partial_advisory_component(btrim(p_match_key), 'GST'),
    0
  );
  v_eff_gst := coalesce(public.sum_insurance_recon_effective_component(btrim(p_match_key), 'GST'), 0);

  IF v_partial_main > 0.01 AND coalesce(v_postable_raw, 0) <= 0.01 THEN
    RETURN round(v_partial_main + coalesce(v_eff_gst, v_partial_gst, 0), 2);
  END IF;

  IF v_partial_main > 0.01 AND v_postable_net > 0.01 THEN
    RETURN round(v_postable_net + v_partial_main, 2);
  END IF;

  RETURN round(coalesce(v_postable_net, 0), 2);
END;
$$;

CREATE OR REPLACE FUNCTION public.prevent_bodyshop_settlement_line_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'bodyshop_settlement_lines are append-only; reverse via RPC'
      USING ERRCODE = '25006';
  END IF;

  IF coalesce(current_setting('bodyshop.settlement_reference_backfill', true), '') = '1'
     AND NEW.id IS NOT DISTINCT FROM OLD.id
     AND NEW.settlement_id IS NOT DISTINCT FROM OLD.settlement_id
     AND NEW.repair_card_id IS NOT DISTINCT FROM OLD.repair_card_id
     AND NEW.party IS NOT DISTINCT FROM OLD.party
     AND NEW.line_type IS NOT DISTINCT FROM OLD.line_type
     AND NEW.component IS NOT DISTINCT FROM OLD.component
     AND NEW.amount IS NOT DISTINCT FROM OLD.amount
     AND NEW.txn_date IS NOT DISTINCT FROM OLD.txn_date
     AND NEW.reverses_line_id IS NOT DISTINCT FROM OLD.reverses_line_id
     AND NEW.is_reversed IS NOT DISTINCT FROM OLD.is_reversed
     AND NEW.actor_id IS NOT DISTINCT FROM OLD.actor_id
     AND NEW.actor_email IS NOT DISTINCT FROM OLD.actor_email
     AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
     AND NEW.import_row_token IS NOT DISTINCT FROM OLD.import_row_token
     AND NEW.payment_mode IS NOT DISTINCT FROM OLD.payment_mode
     AND NEW.voucher_no IS NOT DISTINCT FROM OLD.voucher_no
     AND coalesce(nullif(btrim(OLD.reference), ''), '') = ''
     AND coalesce(nullif(btrim(NEW.reference), ''), '') <> ''
  THEN
    RETURN NEW;
  END IF;

  IF OLD.voucher_no IS NULL
     AND NEW.voucher_no IS NOT NULL
     AND NEW.id IS NOT DISTINCT FROM OLD.id
     AND NEW.settlement_id IS NOT DISTINCT FROM OLD.settlement_id
     AND NEW.repair_card_id IS NOT DISTINCT FROM OLD.repair_card_id
     AND NEW.party IS NOT DISTINCT FROM OLD.party
     AND NEW.line_type IS NOT DISTINCT FROM OLD.line_type
     AND NEW.component IS NOT DISTINCT FROM OLD.component
     AND NEW.amount IS NOT DISTINCT FROM OLD.amount
     AND NEW.txn_date IS NOT DISTINCT FROM OLD.txn_date
     AND NEW.reference IS NOT DISTINCT FROM OLD.reference
     AND NEW.remarks IS NOT DISTINCT FROM OLD.remarks
     AND NEW.reverses_line_id IS NOT DISTINCT FROM OLD.reverses_line_id
     AND NEW.is_reversed IS NOT DISTINCT FROM OLD.is_reversed
     AND NEW.actor_id IS NOT DISTINCT FROM OLD.actor_id
     AND NEW.actor_email IS NOT DISTINCT FROM OLD.actor_email
     AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
     AND NEW.import_row_token IS NOT DISTINCT FROM OLD.import_row_token
     AND NEW.payment_mode IS NOT DISTINCT FROM OLD.payment_mode
  THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'bodyshop_settlement_lines are append-only; reverse via RPC'
    USING ERRCODE = '25006';
END;
$$;

COMMENT ON FUNCTION public.prevent_bodyshop_settlement_line_mutation() IS
  'Append-only settlement lines. DBL-0080 voucher_no NULL→value. DBL-0188 reference backfill when session bodyshop.settlement_reference_backfill=1.';

CREATE OR REPLACE FUNCTION public.bodyshop_insurance_recon_backfill_main_line_reference(p_dry_run boolean DEFAULT true)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_rec record;
  v_utr text;
  v_n integer := 0;
  v_updated integer := 0;
  v_skipped integer := 0;
BEGIN
  PERFORM set_config('bodyshop.settlement_reference_backfill', '1', true);
  FOR v_rec IN
    SELECT cs.match_key, cs.repair_card_id, l.id AS line_id, l.amount
    FROM public.insurance_recon_claim_status cs
    INNER JOIN public.bodyshop_settlement_lines l
      ON l.repair_card_id = cs.repair_card_id
      AND l.party = 'insurance'
      AND l.line_type = 'do_component'
      AND l.component = 'MAIN'
      AND NOT l.is_reversed
    WHERE cs.action_code = 'OK'
      AND cs.repair_card_id IS NOT NULL
      AND coalesce(nullif(btrim(l.reference), ''), '') = ''
      AND (
        SELECT count(*)
        FROM public.bodyshop_settlement_lines l2
        WHERE l2.repair_card_id = cs.repair_card_id
          AND l2.party = 'insurance'
          AND l2.component = 'MAIN'
          AND NOT l2.is_reversed
      ) = 1
  LOOP
    v_utr := public.insurance_recon_resolve_advice_utr(v_rec.match_key);
    IF v_utr IS NULL OR btrim(v_utr) = '' THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;
    v_n := v_n + 1;
    IF NOT p_dry_run THEN
      UPDATE public.bodyshop_settlement_lines
      SET reference = v_utr,
          remarks = coalesce(nullif(btrim(remarks), ''), 'Mail recon (MAIN)')
            || ' · ref backfill ' || public.insurance_recon_partial_authority_revision()
      WHERE id = v_rec.line_id
        AND coalesce(nullif(btrim(reference), ''), '') = '';
      IF FOUND THEN
        v_updated := v_updated + 1;
      END IF;
    END IF;
  END LOOP;
  PERFORM set_config('bodyshop.settlement_reference_backfill', '0', true);
  RETURN jsonb_build_object(
    'dry_run', p_dry_run,
    'eligible', v_n,
    'updated', v_updated,
    'skipped', v_skipped,
    'revision', public.insurance_recon_partial_authority_revision()
  );
END;
$$;

SELECT public.refresh_insurance_recon_gst_risk_population();
SELECT public.refresh_insurance_recon_stale_integrity_population();
SELECT public.bodyshop_insurance_recon_backfill_main_line_reference(false);