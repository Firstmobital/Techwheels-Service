-- DBL-0187: Mixed-advisory integrity compare, stale matcher refresh, MAIN line reference backfill.

CREATE OR REPLACE FUNCTION public.insurance_recon_partial_authority_revision()
RETURNS text
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT '20261210-dbl-0187';
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_advised_net_inr_for_integrity(p_match_key text)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
DECLARE
  v_postable_net numeric;
  v_partial_main numeric;
  v_partial_gst numeric;
  v_eff_gst numeric;
BEGIN
  SELECT coalesce(sum(e.net_inr), 0) INTO v_postable_net
  FROM public.insurance_recon_events e
  WHERE e.match_key = btrim(p_match_key)
    AND e.event_type = 'payment_advisory'
    AND e.effective_status = 'active'
    AND NOT coalesce(e.excluded_from_post, false);

  IF NOT public.insurance_recon_cumulative_partial_payment_active() THEN
    RETURN round(coalesce(v_postable_net, 0), 2);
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

  IF v_partial_main > 0.01 AND coalesce(v_postable_net, 0) <= 0.01 THEN
    RETURN round(v_partial_main + coalesce(v_eff_gst, v_partial_gst, 0), 2);
  END IF;

  -- Mixed tranche: postable PA net_inr (e.g. GST tranche) + DBL-0183 partial MAIN (excluded, validated).
  IF v_partial_main > 0.01 AND v_postable_net > 0.01 THEN
    RETURN round(v_postable_net + v_partial_main, 2);
  END IF;

  RETURN round(coalesce(v_postable_net, 0), 2);
END;
$$;

COMMENT ON FUNCTION public.insurance_recon_advised_net_inr_for_integrity(text) IS
  'P2 integrity compare input: postable net_inr sum, or partial MAIN (+GST), or mixed postable+partial MAIN (DBL-0187).';

CREATE OR REPLACE FUNCTION public.insurance_recon_integrity_live_matches_cached(p_match_key text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  WITH cs AS (
    SELECT effective_main, effective_gst, integrity_flags
    FROM public.insurance_recon_claim_status
    WHERE match_key = btrim(p_match_key)
  )
  SELECT abs(
    coalesce(public.insurance_recon_advised_net_inr_for_integrity(btrim(p_match_key)), 0)
    - (coalesce((SELECT effective_main FROM cs), 0) + coalesce((SELECT effective_gst FROM cs), 0))
  ) <= 0.05
  FROM cs;
$$;

CREATE OR REPLACE FUNCTION public.refresh_insurance_recon_stale_integrity_population()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_key text;
  v_n integer := 0;
  v_refreshed integer := 0;
BEGIN
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);
  FOR v_key IN
    SELECT cs.match_key
    FROM public.insurance_recon_claim_status cs
    WHERE coalesce((cs.integrity_flags->>'gst_double_count_risk')::boolean, false)
      AND public.insurance_recon_integrity_live_matches_cached(cs.match_key)
    ORDER BY cs.match_key
  LOOP
    v_n := v_n + 1;
    PERFORM public.refresh_insurance_recon_match(v_key);
    v_refreshed := v_refreshed + 1;
  END LOOP;
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '0', true);
  RETURN jsonb_build_object(
    'revision', public.insurance_recon_partial_authority_revision(),
    'candidates', v_n,
    'refreshed', v_refreshed
  );
END;
$$;

REVOKE ALL ON FUNCTION public.refresh_insurance_recon_stale_integrity_population() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.refresh_insurance_recon_stale_integrity_population() TO service_role;

CREATE OR REPLACE FUNCTION public.refresh_insurance_recon_gst_risk_population()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_key text;
  v_n integer := 0;
BEGIN
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);
  FOR v_key IN
    SELECT cs.match_key
    FROM public.insurance_recon_claim_status cs
    WHERE coalesce((cs.integrity_flags->>'gst_double_count_risk')::boolean, false)
    ORDER BY cs.match_key
  LOOP
    v_n := v_n + 1;
    PERFORM public.refresh_insurance_recon_match(v_key);
  END LOOP;
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '0', true);
  RETURN jsonb_build_object('refreshed', v_n);
END;
$$;

REVOKE ALL ON FUNCTION public.refresh_insurance_recon_gst_risk_population() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.refresh_insurance_recon_gst_risk_population() TO service_role;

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
  RETURN jsonb_build_object(
    'dry_run', p_dry_run,
    'eligible', v_n,
    'updated', v_updated,
    'skipped', v_skipped,
    'revision', public.insurance_recon_partial_authority_revision()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.bodyshop_insurance_recon_backfill_main_line_reference(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bodyshop_insurance_recon_backfill_main_line_reference(boolean) TO service_role;

-- Recompute integrity flags after advised_net fix; refresh stale then remaining gst_risk.
SELECT public.refresh_insurance_recon_gst_risk_population();
SELECT public.refresh_insurance_recon_stale_integrity_population();