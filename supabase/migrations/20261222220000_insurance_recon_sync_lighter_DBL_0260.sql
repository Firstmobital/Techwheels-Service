-- DBL-0260: insurance card sync job does the same work with far fewer repeated calculations.
-- Same results as before; no table, grant or schedule change.
--  1. bodyshop_recon_advised_components: works out MAIN/GST/TDS once (was twice).
--  2. _bodyshop_insurance_recon_has_scoped_component_underpost: asks for the advice once (was four times).
--  3. insurance_recon_auto_apply_post_missing_batch: walks cards in the same order and stops
--     as soon as it has p_limit cards (was: checked every claim, then took the first p_limit).
-- Rollback: supabase/sql_checks/rollback/20261222220000_insurance_recon_sync_lighter_rollback_DBL_0260.sql

CREATE OR REPLACE FUNCTION public.bodyshop_recon_advised_components(p_match_key text)
 RETURNS TABLE(main_inr numeric, gst_inr numeric, tds_inr numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
 SET row_security TO 'off'
AS $function$
DECLARE
  v_main numeric;
  v_gst numeric;
  v_tds numeric;
  v_main_eff numeric;
  v_gst_eff numeric;
  v_tds_eff numeric;
  v_main_floor numeric;
  v_valid boolean;
  v_s record;
  v_if jsonb;
BEGIN
  v_main_eff := coalesce(public.sum_insurance_recon_effective_component(p_match_key, 'MAIN'), 0);
  v_gst_eff := coalesce(public.sum_insurance_recon_effective_component(p_match_key, 'GST'), 0);
  v_tds_eff := coalesce(public.sum_insurance_recon_effective_component(p_match_key, 'TDS'), 0);

  -- Same rule as bodyshop_recon_has_validated_payment_advice, on the sums just read.
  IF p_match_key = btrim(p_match_key) THEN
    v_valid := v_main_eff > 0.01 OR v_gst_eff > 0.01 OR v_tds_eff > 0.01;
  ELSE
    v_valid := public.bodyshop_recon_has_validated_payment_advice(p_match_key);
  END IF;

  IF NOT v_valid THEN
    main_inr := NULL;
    gst_inr := NULL;
    tds_inr := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  v_main_eff := round(v_main_eff, 2);
  v_main_floor := 0;
  IF v_main_eff < 0.01 THEN
    v_main_floor := round(coalesce(public.bodyshop_recon_mail_main_tranche_authority_inr(p_match_key), 0), 2);
  END IF;
  v_main := nullif(round(greatest(v_main_eff, v_main_floor), 2), 0);
  v_gst := nullif(round(v_gst_eff, 2), 0);
  v_tds := nullif(round(v_tds_eff, 2), 0);

  IF v_main IS NOT NULL OR v_gst IS NOT NULL OR v_tds IS NOT NULL THEN
    main_inr := v_main;
    gst_inr := v_gst;
    tds_inr := v_tds;
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT cs.integrity_flags, cs.suggested_main, cs.suggested_gst, cs.suggested_tds,
         cs.effective_main, cs.effective_gst, cs.effective_tds
    INTO v_s
    FROM public.insurance_recon_claim_status cs
   WHERE cs.match_key = btrim(p_match_key);

  IF NOT FOUND THEN
    main_inr := NULL;
    gst_inr := NULL;
    tds_inr := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  v_if := coalesce(v_s.integrity_flags, '{}'::jsonb);
  IF coalesce(v_if ->> 'financial_duplicate_dedup', 'false') = 'true'
     OR coalesce(v_if ->> 'p2_classification_active', 'false') = 'true' THEN
    main_inr := v_s.effective_main;
    gst_inr := v_s.effective_gst;
    tds_inr := v_s.effective_tds;
  ELSE
    main_inr := coalesce(v_s.suggested_main, v_s.effective_main);
    gst_inr := coalesce(v_s.suggested_gst, v_s.effective_gst);
    tds_inr := coalesce(v_s.suggested_tds, v_s.effective_tds);
  END IF;
  RETURN NEXT;
END;
$function$;

CREATE OR REPLACE FUNCTION public._bodyshop_insurance_recon_has_scoped_component_underpost(p_repair_card_id integer, p_match_key text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
 SET row_security TO 'off'
AS $function$
DECLARE
  v_tm numeric;
  v_tg numeric;
  v_tt numeric;
  v_pm numeric;
  v_pg numeric;
  v_pt numeric;
BEGIN
  IF p_repair_card_id IS NULL OR p_repair_card_id <= 0 THEN
    RETURN false;
  END IF;

  -- All three are NULL when the claim has no validated payment advice.
  SELECT a.main_inr, a.gst_inr, a.tds_inr
    INTO v_tm, v_tg, v_tt
    FROM public.bodyshop_recon_advised_components(btrim(p_match_key)) a;

  IF v_tm IS NULL AND v_tg IS NULL AND v_tt IS NULL THEN
    RETURN false;
  END IF;

  v_pm := coalesce(public._bodyshop_insurance_recon_posted_component(p_repair_card_id, 'MAIN'), 0);
  v_pg := coalesce(public._bodyshop_insurance_recon_posted_component(p_repair_card_id, 'GST'), 0);
  v_pt := coalesce(public._bodyshop_insurance_recon_posted_component(p_repair_card_id, 'TDS'), 0);

  IF (v_tm IS NOT NULL AND v_pm > v_tm + 0.01)
     OR (v_tg IS NOT NULL AND v_pg > v_tg + 0.01)
     OR (v_tt IS NOT NULL AND v_pt > v_tt + 0.01) THEN
    RETURN false;
  END IF;

  RETURN (v_tm IS NOT NULL AND v_pm < v_tm - 0.01)
    OR (v_tg IS NOT NULL AND v_pg < v_tg - 0.01)
    OR (v_tt IS NOT NULL AND v_pt < v_tt - 0.01);
END;
$function$;

CREATE OR REPLACE FUNCTION public.insurance_recon_auto_apply_post_missing_batch(p_limit integer DEFAULT 12, p_after_repair_card_id integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET row_security TO 'off'
AS $function$
DECLARE
  v_card integer;
  v_key text;
  v_action text;
  v_hit boolean;
  v_cards integer[] := '{}';
  v_keys text[] := '{}';
  v_i integer;
  v_n integer := 0;
  v_ok integer := 0;
  v_samples jsonb := '[]'::jsonb;
  v_sync jsonb;
  v_lim integer := greatest(coalesce(p_limit, 12), 1);
BEGIN
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '0', true);

  -- Pick the cards first (nothing is written here), and stop at the limit.
  FOR v_card, v_key, v_action IN
    SELECT cs.repair_card_id, cs.match_key, cs.action_code
    FROM public.insurance_recon_claim_status cs
    WHERE cs.repair_card_id IS NOT NULL
      AND (p_after_repair_card_id IS NULL OR cs.repair_card_id > p_after_repair_card_id)
    ORDER BY cs.repair_card_id
  LOOP
    IF v_action IN ('POST_MISSING', 'AMOUNT_MISMATCH') THEN
      v_hit := public.bodyshop_recon_has_validated_payment_advice(v_key);
    ELSE
      v_hit := public._bodyshop_insurance_recon_has_scoped_component_underpost(v_card, v_key);
    END IF;
    IF v_hit THEN
      v_cards := v_cards || v_card;
      v_keys := v_keys || v_key;
      EXIT WHEN cardinality(v_cards) >= v_lim;
    END IF;
  END LOOP;

  FOR v_i IN 1 .. cardinality(v_cards) LOOP
    v_card := v_cards[v_i];
    v_key := v_keys[v_i];
    v_n := v_n + 1;
    BEGIN
      v_sync := public.sync_bodyshop_insurance_recon_for_card(v_card, false, true);
      IF coalesce(v_sync->>'outcome', '') IN ('processed', 'eligible') THEN
        v_ok := v_ok + 1;
      END IF;
      IF jsonb_array_length(v_samples) < 12 THEN
        v_samples := v_samples || jsonb_build_array(jsonb_build_object(
          'repair_card_id', v_card,
          'match_key', v_key,
          'outcome', v_sync->>'outcome',
          'reason', v_sync->>'reason'
        ));
      END IF;
    EXCEPTION
      WHEN OTHERS THEN
        IF jsonb_array_length(v_samples) < 12 THEN
          v_samples := v_samples || jsonb_build_array(jsonb_build_object(
            'repair_card_id', v_card,
            'match_key', v_key,
            'outcome', 'error',
            'reason', left(SQLERRM, 200)
          ));
        END IF;
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'revision', public.insurance_recon_auto_apply_revision(),
    'attempted', v_n,
    'processed_ok', v_ok,
    'samples', v_samples
  );
END;
$function$;
