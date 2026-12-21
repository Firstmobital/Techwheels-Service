-- DBL-0247: Payment-advisory reconciliation identity + MAIN tranche preservation.
-- 1) mail_claim_conflicts: judge against match_key claim authority, not workshop intimation alone.
-- 2) GST_ONLY postable advisories do not supersede excluded MAIN tranches (same UTR fingerprint).
-- 3) Advised MAIN target includes cumulative MAIN tranche floor (incl. excluded MAIN advisories).

CREATE OR REPLACE FUNCTION public.insurance_recon_auto_apply_revision()
RETURNS text
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT '20261221-dbl-0247';
$$;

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
      e.event_type,
      e.payment_component,
      e.net_inr,
      e.net_advised_inr,
      e.gst_inr,
      e.tds_inr,
      e.evidence_type,
      e.gmail_references,
      e.payment_notes,
      public.insurance_recon_financial_duplicate_fingerprint(
        e.utr, e.net_inr, e.gst_inr, e.payment_component, e.payment_date
      ) AS fin_fp,
      CASE
        WHEN coalesce(e.payment_component, '') = 'GST_ONLY' THEN 0::numeric
        ELSE public.insurance_recon_finalize_main_component_inr(
          btrim(p_match_key),
          coalesce(e.net_advised_inr, e.net_inr),
          e.net_inr,
          e.net_advised_inr,
          e.tds_inr,
          e.gst_inr,
          e.evidence_type,
          e.payment_notes,
          e.gmail_references
        )
      END AS main_inr
    FROM public.insurance_recon_events e
    WHERE e.match_key = btrim(p_match_key)
      AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND e.event_type = 'payment_advisory'
  ),
  positive AS (
    SELECT * FROM ev WHERE main_inr IS NOT NULL AND main_inr > 0.01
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
  'DBL-0247: cumulative MAIN authority across payment advisories (incl. excluded); GST_ONLY rows contribute zero MAIN.';

CREATE OR REPLACE FUNCTION public._bodyshop_insurance_recon_mail_claim_conflicts_card(
  p_match_key text,
  p_repair_card_id integer
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_mail text;
  v_key_claim text;
BEGIN
  SELECT nullif(btrim(public.normalize_insurance_claim_no(e.claim_raw)), '')
    INTO v_mail
    FROM public.insurance_recon_events e
   WHERE e.match_key = btrim(p_match_key)
     AND e.effective_status = 'active'
     AND NOT e.excluded_from_post
   ORDER BY e.email_date_ist DESC NULLS LAST, e.ingested_at DESC NULLS LAST
   LIMIT 1;

  v_key_claim := nullif(
    btrim(public.normalize_insurance_claim_no(split_part(btrim(p_match_key), '|', 2))),
    ''
  );

  IF v_mail IS NULL OR v_key_claim IS NULL THEN
    RETURN false;
  END IF;

  IF v_mail = v_key_claim THEN
    RETURN false;
  END IF;

  IF public.insurance_recon_repair_card_claim_compatible(p_repair_card_id, v_mail) THEN
    RETURN false;
  END IF;

  RETURN true;
END;
$$;

COMMENT ON FUNCTION public._bodyshop_insurance_recon_mail_claim_conflicts_card(text, integer) IS
  'DBL-0247: true only when latest postable mail claim contradicts match_key claim and is not card-compatible.';

CREATE OR REPLACE FUNCTION public.insurance_recon_excluded_payment_superseded_by_postable(
  p_match_key text,
  p_event_id bigint
)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.insurance_recon_events ex
    INNER JOIN public.insurance_recon_events post
      ON post.match_key = btrim(p_match_key)
      AND post.id <> ex.id
      AND post.event_type = 'payment_advisory'
      AND post.effective_status = 'active'
      AND NOT coalesce(post.excluded_from_post, false)
      AND public.insurance_recon_event_is_operational(post.source_event_id)
    WHERE ex.id = p_event_id
      AND ex.match_key = btrim(p_match_key)
      AND ex.event_type = 'payment_advisory'
      AND coalesce(ex.excluded_from_post, false)
      AND ex.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(ex.source_event_id)
      AND public.insurance_recon_financial_tranche_fingerprint(ex.utr, ex.net_inr, ex.gst_inr)
        IS NOT DISTINCT FROM public.insurance_recon_financial_tranche_fingerprint(post.utr, post.net_inr, post.gst_inr)
      AND public.insurance_recon_financial_tranche_fingerprint(ex.utr, ex.net_inr, ex.gst_inr) IS NOT NULL
      AND NOT (
        coalesce(ex.payment_component, '') NOT IN ('GST_ONLY')
        AND coalesce(post.payment_component, '') = 'GST_ONLY'
      )
      AND NOT (
        coalesce(post.payment_component, '') NOT IN ('GST_ONLY')
        AND coalesce(ex.payment_component, '') = 'GST_ONLY'
      )
  );
$$;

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
  v_main_floor := round(coalesce(public.bodyshop_recon_mail_main_tranche_authority_inr(p_match_key), 0), 2);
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