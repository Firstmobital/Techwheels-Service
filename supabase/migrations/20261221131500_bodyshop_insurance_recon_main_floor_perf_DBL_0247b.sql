-- DBL-0247b: Lightweight MAIN tranche floor (avoid per-event finalize_main timeout in advised_components).

CREATE OR REPLACE FUNCTION public.bodyshop_recon_mail_main_tranche_authority_inr(p_match_key text)
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
  WITH ev AS (
    SELECT
      e.id,
      CASE
        WHEN coalesce(e.payment_component, '') = 'GST_ONLY' THEN 0::numeric
        WHEN coalesce(e.net_advised_inr, e.net_inr, 0) <= 0.01 THEN 0::numeric
        ELSE round(coalesce(e.net_advised_inr, e.net_inr), 2)
      END AS main_inr,
      public.insurance_recon_financial_duplicate_fingerprint(
        e.utr, e.net_inr, e.gst_inr, e.payment_component, e.payment_date
      ) AS fin_fp
    FROM public.insurance_recon_events e
    WHERE e.match_key = btrim(p_match_key)
      AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND e.event_type = 'payment_advisory'
  ),
  positive AS (
    SELECT * FROM ev WHERE main_inr > 0.01
  ),
  deduped AS (
    SELECT p.*
    FROM positive p
    WHERE NOT public.insurance_recon_financial_duplicate_dedup_enabled()
      OR p.fin_fp IS NULL
      OR p.id = (SELECT min(p2.id) FROM positive p2 WHERE p2.fin_fp IS NOT DISTINCT FROM p.fin_fp)
  )
  SELECT coalesce(sum(main_inr), 0) FROM deduped;
$$;

COMMENT ON FUNCTION public.bodyshop_recon_mail_main_tranche_authority_inr(text) IS
  'DBL-0247b: fast cumulative MAIN authority (net_advised/net); GST_ONLY excluded; incl. excluded advisories.';

CREATE OR REPLACE FUNCTION public.bodyshop_recon_advised_components(p_match_key text)
RETURNS TABLE(main_inr numeric, gst_inr numeric, tds_inr numeric)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_main numeric;
  v_gst numeric;
  v_tds numeric;
  v_main_eff numeric;
  v_main_floor numeric;
  v_s record;
  v_if jsonb;
BEGIN
  IF NOT public.bodyshop_recon_has_validated_payment_advice(p_match_key) THEN
    main_inr := NULL;
    gst_inr := NULL;
    tds_inr := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  v_main_eff := round(coalesce(public.sum_insurance_recon_effective_component(p_match_key, 'MAIN'), 0), 2);
  v_main_floor := 0;
  IF v_main_eff < 0.01 THEN
    v_main_floor := round(coalesce(public.bodyshop_recon_mail_main_tranche_authority_inr(p_match_key), 0), 2);
  END IF;
  v_main := nullif(round(greatest(v_main_eff, v_main_floor), 2), 0);

  v_gst := nullif(round(coalesce(public.sum_insurance_recon_effective_component(p_match_key, 'GST'), 0), 2), 0);
  v_tds := nullif(round(coalesce(public.sum_insurance_recon_effective_component(p_match_key, 'TDS'), 0), 2), 0);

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
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_auto_apply_revision()
RETURNS text
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT '20261221-dbl-0247b';
$$;