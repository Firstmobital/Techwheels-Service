-- DBL-0182: Partial stated gross-base MAIN net-of-TDS (DO bridge); block live sync during matcher refresh in sync txn.

CREATE OR REPLACE FUNCTION public.insurance_recon_partial_payment_revision()
RETURNS text
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT '20261210-dbl-0182';
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_partial_gross_base_main_inr(
  p_net_inr numeric,
  p_net_advised_inr numeric,
  p_tds_inr numeric,
  p_gst_inr numeric,
  p_evidence_type text,
  p_payment_notes text,
  p_gmail text
)
RETURNS numeric
LANGUAGE plpgsql
IMMUTABLE PARALLEL SAFE
SET search_path TO 'public'
AS $$
DECLARE
  v_base numeric;
  v_notes text := lower(coalesce(p_payment_notes, '') || ' ' || coalesce(p_gmail, '') || ' ' || coalesce(p_evidence_type, ''));
BEGIN
  IF coalesce(p_gst_inr, 0) > 0.01 OR coalesce(p_tds_inr, 0) <= 0.01 THEN
    RETURN NULL;
  END IF;
  v_base := coalesce(nullif(p_net_advised_inr, 0), p_net_inr);
  IF v_base IS NULL OR v_base <= 0.01 OR v_base <= coalesce(p_tds_inr, 0) + 0.01 THEN
    RETURN NULL;
  END IF;
  IF NOT (
    v_notes LIKE '%stated base%'
    OR v_notes LIKE '%base amount paid%'
    OR coalesce(p_evidence_type, '') ILIKE '%stated base%'
  ) THEN
    RETURN NULL;
  END IF;
  RETURN round(v_base - p_tds_inr, 2);
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_derive_mailbox_extract_semantics(
  p_extracted jsonb,
  p_evidence_type text DEFAULT NULL,
  p_gmail text DEFAULT NULL,
  p_mail_do_inr numeric DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE PARALLEL SAFE
SET search_path TO 'public'
AS $$
DECLARE
  v_out jsonb;
  v_main numeric;
  v_tds numeric;
  v_base numeric;
  v_def numeric;
  v_status text;
  v_mail_do numeric;
BEGIN
  IF p_extracted IS NULL THEN
    RETURN NULL;
  END IF;

  v_out := p_extracted;
  v_main := nullif(btrim(v_out->>'main_inr'), '')::numeric;
  v_tds := nullif(btrim(v_out->>'tds_inr'), '')::numeric;
  v_def := coalesce(
    nullif(btrim(v_out->>'deferred_gst_liability_inr'), '')::numeric,
    nullif(btrim(v_out->>'deferred_gst_raw'), '')::numeric
  );
  v_status := lower(btrim(coalesce(v_out->>'gst_payment_status', '')));
  v_mail_do := p_mail_do_inr;

  IF v_main IS NOT NULL AND v_main > 0.01 THEN
    NULL;
  ELSIF nullif(btrim(v_out->>'base_amount_paid_labeled_raw'), '')::numeric IS NOT NULL
    AND v_def IS NOT NULL AND v_def > 0.01 THEN
    v_base := nullif(btrim(v_out->>'base_amount_paid_labeled_raw'), '')::numeric;
    IF v_mail_do IS NOT NULL AND v_mail_do > 0.01
      AND abs((v_base + v_def) - v_mail_do) <= 1.00 THEN
      v_main := v_base;
      v_out := v_out || jsonb_build_object(
        'deferred_gst_liability_inr', v_def,
        'gst_payment_status', coalesce(nullif(v_status, ''), 'deferred_liability_only'),
        'engine_semantics_rule', 'icici_base_plus_deferred_corroborates_mail_do'
      );
    ELSE
      RETURN v_out;
    END IF;
  ELSE
    RETURN v_out;
  END IF;

  IF v_tds IS NULL OR v_tds <= 0 THEN
    v_tds := nullif(btrim(v_out->>'tds_raw'), '')::numeric;
  END IF;
  IF v_tds IS NOT NULL AND v_tds > 0.01 THEN
    v_out := v_out || jsonb_build_object('tds_inr', v_tds);
    IF v_main IS NOT NULL AND v_main > v_tds + 0.01
      AND nullif(btrim(v_out->>'base_amount_paid_labeled_raw'), '') IS NOT NULL THEN
      v_main := round(v_main - v_tds, 2);
      v_out := v_out || jsonb_build_object(
        'main_inr', v_main,
        'engine_semantics_rule',
        coalesce(v_out->>'engine_semantics_rule', 'icici_base_plus_deferred_corroborates_mail_do') || ';main_net_of_tds_on_tranche'
      );
    ELSIF v_main IS NOT NULL AND v_main > 0.01 THEN
      v_out := v_out || jsonb_build_object('main_inr', v_main);
    END IF;
  ELSIF v_main IS NOT NULL AND v_main > 0.01 THEN
    v_out := v_out || jsonb_build_object('main_inr', v_main);
  END IF;

  RETURN v_out;
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_event_partial_component_inr(
  p_component text,
  p_event_type text,
  p_excluded_from_post boolean,
  p_evidence_type text,
  p_net_inr numeric,
  p_net_advised_inr numeric,
  p_gst_inr numeric,
  p_tds_inr numeric,
  p_payment_component text,
  p_gmail_references text,
  p_payment_notes text,
  p_payload jsonb,
  p_utr text,
  p_p2_inferred text,
  p_p5_on boolean
)
RETURNS numeric
LANGUAGE plpgsql
IMMUTABLE PARALLEL SAFE
SET search_path TO 'public'
AS $$
DECLARE
  v_comp text := upper(btrim(p_component));
  v_notes text := lower(coalesce(p_payment_notes, '') || ' ' || coalesce(p_gmail_references, '') || ' ' || coalesce(p_evidence_type, ''));
  v_xp jsonb;
  v_main_net numeric;
BEGIN
  IF NOT public.insurance_recon_cumulative_partial_payment_active() THEN
    RETURN NULL;
  END IF;

  IF p_event_type = 'payment_advisory' AND coalesce(p_excluded_from_post, false) THEN
    IF v_comp = 'MAIN' THEN
      v_main_net := public.insurance_recon_partial_gross_base_main_inr(
        p_net_inr, p_net_advised_inr, p_tds_inr, p_gst_inr,
        p_evidence_type, p_payment_notes, p_gmail_references
      );
      IF v_main_net IS NOT NULL THEN
        RETURN v_main_net;
      END IF;
      IF coalesce(p_net_inr, 0) > 0.01
        AND coalesce(p_gst_inr, 0) <= 0.01
        AND (
          v_notes LIKE '%stated base%'
          OR v_notes LIKE '%base amount paid%'
          OR v_notes LIKE '%defers gst%'
          OR v_notes LIKE '%deferred gst%'
          OR coalesce(p_evidence_type, '') ILIKE '%stated base%'
        ) THEN
        RETURN round(coalesce(p_net_advised_inr, p_net_inr), 2);
      END IF;
      IF coalesce(p_net_inr, 0) > 0.01
        AND coalesce(p_gst_inr, 0) <= 0.01
        AND nullif(btrim(p_utr), '') IS NOT NULL
        AND NOT (v_notes LIKE '%not an exact verified main net%') THEN
        RETURN round(coalesce(p_net_advised_inr, p_net_inr), 2);
      END IF;
      RETURN NULL;
    ELSIF v_comp = 'TDS' THEN
      IF coalesce(p_tds_inr, 0) > 0.01 THEN
        RETURN round(p_tds_inr, 2);
      END IF;
      RETURN NULL;
    ELSIF v_comp = 'GST' THEN
      RETURN NULL;
    END IF;
    RETURN NULL;
  END IF;

  IF p_event_type IN ('mailbox_evidence', 'exception') THEN
    v_xp := public.insurance_recon_derive_mailbox_extract_semantics(
      public.insurance_recon_normalize_extracted_payment(p_payload),
      p_evidence_type,
      p_gmail_references,
      NULL
    );
    IF v_xp IS NULL THEN
      RETURN NULL;
    END IF;
    IF v_comp = 'MAIN' THEN
      IF nullif(btrim(v_xp->>'main_inr'), '')::numeric > 0.01 THEN
        RETURN round((v_xp->>'main_inr')::numeric, 2);
      END IF;
    ELSIF v_comp = 'TDS' THEN
      IF nullif(btrim(v_xp->>'tds_inr'), '')::numeric > 0.01 THEN
        RETURN round((v_xp->>'tds_inr')::numeric, 2);
      END IF;
    ELSIF v_comp = 'GST' THEN
      RETURN public.insurance_recon_extracted_gst_effective_inr(v_xp);
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public._insurance_recon_post_ingest_card_sync(p_match_key text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_card integer;
BEGIN
  IF coalesce(current_setting('bodyshop.insurance_recon_skip_auto_sync', true), '') = '1' THEN
    RETURN;
  END IF;
  IF coalesce(current_setting('bodyshop.insurance_recon_sync_depth', true), '') = '1' THEN
    RETURN;
  END IF;
  IF nullif(btrim(p_match_key), '') IS NULL THEN
    RETURN;
  END IF;
  SELECT cs.repair_card_id INTO v_card
    FROM public.insurance_recon_claim_status cs
   WHERE cs.match_key = btrim(p_match_key)
   ORDER BY cs.updated_at DESC
   LIMIT 1;
  IF v_card IS NOT NULL THEN
    PERFORM public.sync_bodyshop_insurance_recon_for_card(v_card, false, false);
    PERFORM public._bodyshop_insurance_recon_try_clear_accounts_review(v_card);
  END IF;
END;
$$;

COMMENT ON FUNCTION public._insurance_recon_post_ingest_card_sync(text) IS
  'Live auto-sync after matcher refresh; skipped when skip_auto_sync=1 or sync_depth=1 (DBL-0182: no live post during dry-run refresh_first).';

CREATE OR REPLACE FUNCTION public.insurance_recon_partial_do_bridge_excess_inr(p_match_key text)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  WITH adv AS (
    SELECT
      public.bodyshop_recon_scoped_advice_target(p_match_key, 'MAIN') AS main_tgt,
      public.bodyshop_recon_scoped_advice_target(p_match_key, 'GST') AS gst_tgt,
      public.bodyshop_recon_scoped_advice_target(p_match_key, 'TDS') AS tds_tgt,
      public._insurance_recon_effective_mail_do(p_match_key) AS mail_do
  )
  SELECT round(
    coalesce(a.main_tgt, 0) + coalesce(a.gst_tgt, 0) + coalesce(a.tds_tgt, 0) - coalesce(a.mail_do, 0),
    2
  )
  FROM adv a
  WHERE coalesce(a.mail_do, 0) > 0.01;
$$;

CREATE OR REPLACE FUNCTION public.sync_bodyshop_insurance_recon_partial_safe_live_backfill(p_dry_run boolean DEFAULT true)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_key text;
  v_card integer;
  v_n integer := 0;
  v_aligned integer := 0;
  v_synced integer := 0;
  v_flagged integer := 0;
  v_excess numeric;
  v_sync jsonb;
  v_samples jsonb := '[]'::jsonb;
BEGIN
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);

  FOR v_key IN
    SELECT DISTINCT cs.match_key
    FROM public.insurance_recon_claim_status cs
    WHERE cs.match_key IS NOT NULL
      AND cs.repair_card_id IS NOT NULL
      AND (
        public.insurance_recon_partial_do_bridge_excess_inr(cs.match_key) > 0.05
        OR EXISTS (
          SELECT 1 FROM public.insurance_recon_events e
          WHERE e.match_key = cs.match_key AND e.effective_status = 'active'
            AND e.event_type = 'payment_advisory' AND e.excluded_from_post
            AND coalesce(e.evidence_type, '') ILIKE '%stated base%'
        )
      )
    ORDER BY 1
  LOOP
    PERFORM public.refresh_insurance_recon_match(v_key);
    v_n := v_n + 1;

    v_excess := coalesce(public.insurance_recon_partial_do_bridge_excess_inr(v_key), 0);

    SELECT cs.repair_card_id INTO v_card FROM public.insurance_recon_claim_status cs WHERE cs.match_key = v_key;

    IF p_dry_run THEN
      v_sync := public.sync_bodyshop_insurance_recon_for_card(v_card, true, false);
    ELSE
      IF v_excess > 0.05 THEN
        v_sync := public.sync_bodyshop_insurance_recon_for_card(v_card, true, false);
        IF coalesce(v_sync->>'outcome', '') = 'flagged' THEN
          v_flagged := v_flagged + 1;
        END IF;
        CONTINUE;
      END IF;
      v_sync := public.sync_bodyshop_insurance_recon_for_card(v_card, false, false);
    END IF;

    IF coalesce(v_sync->>'ledger_aligned', 'false')::boolean THEN
      v_aligned := v_aligned + 1;
    END IF;
    IF coalesce(v_sync->>'outcome', '') IN ('processed', 'eligible') THEN
      v_synced := v_synced + 1;
    ELSIF coalesce(v_sync->>'outcome', '') = 'flagged' THEN
      v_flagged := v_flagged + 1;
    END IF;

    IF jsonb_array_length(v_samples) < 15 AND (v_key = 'ICICI Lombard|MOT18422616' OR v_excess > 0.01) THEN
      v_samples := v_samples || jsonb_build_array(jsonb_build_object(
        'match_key', v_key,
        'repair_card_id', v_card,
        'do_bridge_excess', v_excess,
        'sync', v_sync
      ));
    END IF;
  END LOOP;

  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '0', true);

  RETURN jsonb_build_object(
    'keys_refreshed', v_n,
    'dry_run', p_dry_run,
    'sync_processed_or_eligible', v_synced,
    'ledger_aligned', v_aligned,
    'flagged', v_flagged,
    'revision', public.insurance_recon_partial_payment_revision(),
    'samples', v_samples
  );
END;
$$;

REVOKE ALL ON FUNCTION public.insurance_recon_partial_gross_base_main_inr(numeric, numeric, numeric, numeric, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.insurance_recon_partial_gross_base_main_inr(numeric, numeric, numeric, numeric, text, text, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.sync_bodyshop_insurance_recon_partial_safe_live_backfill(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_bodyshop_insurance_recon_partial_safe_live_backfill(boolean) TO authenticated, service_role;

-- Dry-run: SELECT public.sync_bodyshop_insurance_recon_partial_safe_live_backfill(true);