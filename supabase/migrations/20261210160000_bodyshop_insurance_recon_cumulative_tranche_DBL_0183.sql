-- DBL-0183: Cumulative tranche dedup (excluded vs postable same UTR/net) + DO-aligned MAIN net-of-TDS.

CREATE OR REPLACE FUNCTION public.insurance_recon_cumulative_tranche_revision()
RETURNS text
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT '20261210-dbl-0183';
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_financial_tranche_fingerprint(
  p_utr text,
  p_net numeric,
  p_gst numeric
)
RETURNS text
LANGUAGE sql
IMMUTABLE PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN nullif(btrim(p_utr), '') IS NULL THEN NULL
    ELSE upper(btrim(p_utr)) || '|'
      || coalesce(round(p_net, 2)::text, '') || '|'
      || coalesce(round(p_gst, 2)::text, '')
  END;
$$;

COMMENT ON FUNCTION public.insurance_recon_financial_tranche_fingerprint(text, numeric, numeric) IS
  'UTR + net + gst tranche key (no payment_component) for excluded/postable duplicate collapse (DBL-0183).';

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
  );
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_finalize_main_component_inr(
  p_match_key text,
  p_candidate_main numeric,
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
STABLE
SET search_path TO 'public'
AS $$
DECLARE
  v_mail_do numeric;
  v_net numeric;
  v_gross_base numeric;
BEGIN
  IF p_candidate_main IS NULL OR p_candidate_main <= 0.01 THEN
    RETURN NULL;
  END IF;

  v_gross_base := public.insurance_recon_partial_gross_base_main_inr(
    p_net_inr, p_net_advised_inr, p_tds_inr, p_gst_inr,
    p_evidence_type, p_payment_notes, p_gmail
  );
  IF v_gross_base IS NOT NULL THEN
    RETURN v_gross_base;
  END IF;

  v_mail_do := public._insurance_recon_effective_mail_do(p_match_key);
  v_net := coalesce(nullif(p_net_inr, 0), p_candidate_main);

  IF coalesce(p_gst_inr, 0) <= 0.01
    AND coalesce(p_tds_inr, 0) > 0.01
    AND coalesce(v_mail_do, 0) > 0.01
    AND abs(coalesce(v_net, 0) - v_mail_do) <= 1.00 THEN
    RETURN round(v_net - p_tds_inr, 2);
  END IF;

  RETURN round(p_candidate_main, 2);
END;
$$;

COMMENT ON FUNCTION public.insurance_recon_finalize_main_component_inr(text, numeric, numeric, numeric, numeric, numeric, text, text, text) IS
  'Ledger MAIN: stated gross-base net-of-TDS (0182) then full-DO net-of-TDS when net≈mail DO (DBL-0183).';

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
STABLE PARALLEL SAFE
SET search_path TO 'public'
AS $$
DECLARE
  v_comp text := upper(btrim(p_component));
  v_match text;
  v_notes text := lower(coalesce(p_payment_notes, '') || ' ' || coalesce(p_gmail_references, '') || ' ' || coalesce(p_evidence_type, ''));
  v_xp jsonb;
  v_main_net numeric;
  v_cand numeric;
BEGIN
  IF NOT public.insurance_recon_cumulative_partial_payment_active() THEN
    RETURN NULL;
  END IF;

  IF p_event_type = 'payment_advisory' AND coalesce(p_excluded_from_post, false) THEN
    IF v_comp = 'MAIN' THEN
      v_cand := NULL;
      IF coalesce(p_net_inr, 0) > 0.01 AND coalesce(p_gst_inr, 0) <= 0.01
        AND (
          v_notes LIKE '%stated base%'
          OR v_notes LIKE '%base amount paid%'
          OR v_notes LIKE '%defers gst%'
          OR v_notes LIKE '%deferred gst%'
          OR coalesce(p_evidence_type, '') ILIKE '%stated base%'
          OR nullif(btrim(p_utr), '') IS NOT NULL
        )
        AND NOT (v_notes LIKE '%not an exact verified main net%') THEN
        v_cand := coalesce(p_net_advised_inr, p_net_inr);
      END IF;
      IF v_cand IS NOT NULL THEN
        v_match := nullif(btrim(p_payload->>'match_key'), '');
        IF v_match IS NOT NULL THEN
          RETURN public.insurance_recon_finalize_main_component_inr(
            v_match, v_cand, p_net_inr, p_net_advised_inr, p_tds_inr, p_gst_inr,
            p_evidence_type, p_payment_notes, p_gmail_references
          );
        END IF;
        v_main_net := public.insurance_recon_partial_gross_base_main_inr(
          p_net_inr, p_net_advised_inr, p_tds_inr, p_gst_inr,
          p_evidence_type, p_payment_notes, p_gmail_references
        );
        IF v_main_net IS NOT NULL THEN
          RETURN v_main_net;
        END IF;
        RETURN round(v_cand, 2);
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

CREATE OR REPLACE FUNCTION public.sum_insurance_recon_partial_advisory_component(
  p_match_key text,
  p_component text
)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  WITH ev AS (
    SELECT
      e.id,
      e.event_type,
      e.excluded_from_post,
      e.evidence_type,
      e.net_inr,
      e.net_advised_inr,
      e.gst_inr,
      e.tds_inr,
      e.payment_component,
      e.gmail_references,
      e.payment_notes,
      e.payload,
      e.utr,
      e.payment_date,
      public.insurance_recon_financial_duplicate_fingerprint(
        e.utr, e.net_inr, e.gst_inr, e.payment_component, e.payment_date
      ) AS fin_fp,
      public.insurance_recon_event_partial_component_inr(
        p_component,
        e.event_type,
        e.excluded_from_post,
        e.evidence_type,
        e.net_inr,
        e.net_advised_inr,
        e.gst_inr,
        e.tds_inr,
        e.payment_component,
        e.gmail_references,
        e.payment_notes,
        e.payload || jsonb_build_object('match_key', e.match_key),
        e.utr,
        NULL,
        false
      ) AS comp_inr
    FROM public.insurance_recon_events e
    WHERE e.match_key = btrim(p_match_key)
      AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND e.event_type = 'payment_advisory'
      AND coalesce(e.excluded_from_post, false)
      AND NOT public.insurance_recon_excluded_payment_superseded_by_postable(p_match_key, e.id)
  ),
  positive AS (
    SELECT * FROM ev WHERE comp_inr IS NOT NULL AND comp_inr > 0.01
  ),
  deduped AS (
    SELECT p.*
    FROM positive p
    WHERE NOT public.insurance_recon_financial_duplicate_dedup_enabled()
      OR p.fin_fp IS NULL
      OR p.id = (SELECT min(p2.id) FROM positive p2 WHERE p2.fin_fp IS NOT DISTINCT FROM p.fin_fp)
  )
  SELECT coalesce(sum(comp_inr), 0) FROM deduped;
$$;

CREATE OR REPLACE FUNCTION public.sum_insurance_recon_effective_component(
  p_match_key text,
  p_component text
)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  WITH base AS (
    SELECT
      e.id, e.event_type, e.payment_component, e.net_inr, e.net_advised_inr, e.gst_inr, e.tds_inr,
      e.liability_amount_inr, e.do_amount_inr, e.excluded_from_post, e.source_event_id,
      e.gmail_references, e.payment_notes, e.payload, e.utr, e.evidence_type,
      public.insurance_recon_financial_duplicate_fingerprint(
        e.utr, e.net_inr, e.gst_inr, e.payment_component, e.payment_date
      ) AS fin_fp,
      CASE WHEN public.insurance_recon_p2_classification_active_for_key(p_match_key) THEN
        public.insurance_recon_p2_infer_payment_component(
          e.payment_component, e.source_event_id, e.net_inr, e.gst_inr,
          e.gmail_references, e.payment_notes, e.payload
        )
      ELSE NULL END AS p2_inferred,
      public.insurance_recon_p5_split_rules_active_for_key(p_match_key) AS p5_on
    FROM public.insurance_recon_events e
    WHERE e.match_key = p_match_key
      AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND NOT (
        e.event_type = 'exception'
        OR e.event_type = 'mailbox_evidence'
        OR (e.event_type = 'payment_advisory' AND coalesce(e.excluded_from_post, false))
      )
  ),
  deduped AS (
    SELECT b.* FROM base b
    WHERE NOT public.insurance_recon_financial_duplicate_dedup_enabled()
      OR b.fin_fp IS NULL
      OR b.id = (SELECT min(b2.id) FROM base b2 WHERE b2.fin_fp = b.fin_fp)
  ),
  core AS (
    SELECT coalesce(sum(
      CASE p_component
        WHEN 'MAIN' THEN
          CASE
            WHEN deduped.event_type = 'insurance_do' THEN 0
            WHEN deduped.p2_inferred IS NOT NULL THEN
              public.insurance_recon_finalize_main_component_inr(
                p_match_key,
                public.insurance_recon_p2_event_main_inr(
                  deduped.p2_inferred, deduped.net_inr, deduped.net_advised_inr, deduped.gst_inr, deduped.p5_on
                ),
                deduped.net_inr, deduped.net_advised_inr, deduped.tds_inr, deduped.gst_inr,
                deduped.evidence_type, deduped.payment_notes, deduped.gmail_references
              )
            WHEN deduped.payment_component = 'GST_ONLY' THEN 0
            WHEN deduped.payment_component = 'MAIN' THEN
              public.insurance_recon_finalize_main_component_inr(
                p_match_key, coalesce(deduped.net_advised_inr, deduped.net_inr),
                deduped.net_inr, deduped.net_advised_inr, deduped.tds_inr, deduped.gst_inr,
                deduped.evidence_type, deduped.payment_notes, deduped.gmail_references
              )
            WHEN deduped.payment_component IS NULL AND deduped.event_type = 'payment_advisory'
              AND NOT (coalesce(deduped.gst_inr, 0) > 0.01
                AND abs(coalesce(deduped.net_inr, 0) - coalesce(deduped.gst_inr, 0)) <= 0.02)
              THEN public.insurance_recon_finalize_main_component_inr(
                p_match_key, coalesce(deduped.net_advised_inr, deduped.net_inr),
                deduped.net_inr, deduped.net_advised_inr, deduped.tds_inr, deduped.gst_inr,
                deduped.evidence_type, deduped.payment_notes, deduped.gmail_references
              )
            ELSE 0
          END
        WHEN 'GST' THEN
          CASE
            WHEN deduped.event_type <> 'payment_advisory' THEN 0
            WHEN deduped.p2_inferred IS NOT NULL THEN
              public.insurance_recon_p2_event_gst_inr(
                deduped.p2_inferred, deduped.net_inr, deduped.gst_inr, deduped.payload
              )
            ELSE coalesce(deduped.gst_inr, 0)
          END
        WHEN 'TDS' THEN
          CASE WHEN deduped.event_type = 'insurance_do' THEN 0 ELSE coalesce(deduped.tds_inr, 0) END
        WHEN 'LIABILITY' THEN
          coalesce(deduped.liability_amount_inr, deduped.do_amount_inr,
            CASE WHEN deduped.event_type = 'insurance_do' THEN deduped.net_inr END)
        ELSE 0
      END
    ), 0) AS amt
    FROM deduped
  ),
  partial_postable AS (
    SELECT public.sum_insurance_recon_partial_advisory_component(p_match_key, p_component) AS amt
  ),
  engine_x AS (
    SELECT public.sum_insurance_recon_engine_extracted_component(p_match_key, p_component) AS amt
  )
  SELECT round(
    coalesce((SELECT amt FROM core), 0)
    + coalesce((SELECT amt FROM partial_postable), 0)
    + coalesce((SELECT amt FROM engine_x), 0),
    2
  );
$$;

-- refresh_insurance_recon_cumulative_tranche_backfill: see DBL-0183b scoped implementation.

CREATE OR REPLACE FUNCTION public.sync_bodyshop_insurance_recon_validated_gap_apply(
  p_dry_run boolean DEFAULT true,
  p_only_with_gaps boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_card integer;
  v_n integer := 0;
  v_synced integer := 0;
  v_flagged integer := 0;
  v_aligned integer := 0;
  v_gap_total numeric := 0;
  v_sync jsonb;
  v_excess numeric;
  v_key text;
  v_rec record;
BEGIN
  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '1', true);

  FOR v_rec IN
    SELECT DISTINCT cs.repair_card_id AS rid, cs.match_key AS mk
    FROM public.insurance_recon_claim_status cs
    INNER JOIN public.bodyshop_repair_cards c ON c.id = cs.repair_card_id
    WHERE cs.repair_card_id IS NOT NULL
      AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
      AND coalesce(c.overall_status, 'active') <> 'cancelled'
      AND NOT public.bodyshop_recon_card_is_cash_or_foc(cs.repair_card_id)
    ORDER BY 1
  LOOP
    v_card := v_rec.rid;
    v_key := v_rec.mk;
    v_n := v_n + 1;
    PERFORM public.refresh_insurance_recon_match(v_key);

    v_excess := coalesce(public.insurance_recon_partial_do_bridge_excess_inr(v_key), 0);
    IF v_excess > 0.05 THEN
      v_flagged := v_flagged + 1;
      CONTINUE;
    END IF;

    v_sync := public.sync_bodyshop_insurance_recon_for_card(v_card, p_dry_run, false);

    IF coalesce(v_sync->>'outcome', '') = 'flagged' THEN
      v_flagged := v_flagged + 1;
    ELSIF coalesce(v_sync->>'outcome', '') IN ('eligible', 'processed') THEN
      IF p_only_with_gaps THEN
        IF coalesce((v_sync->'gaps'->>'main')::numeric, 0)
          + coalesce((v_sync->'gaps'->>'gst')::numeric, 0)
          + coalesce((v_sync->'gaps'->>'tds')::numeric, 0) > 0.005
          OR coalesce((v_sync->>'ledger_aligned')::boolean, false) THEN
          v_synced := v_synced + 1;
          v_gap_total := v_gap_total
            + coalesce((v_sync->'gaps'->>'main')::numeric, 0)
            + coalesce((v_sync->'gaps'->>'gst')::numeric, 0)
            + coalesce((v_sync->'gaps'->>'tds')::numeric, 0);
        END IF;
      ELSE
        v_synced := v_synced + 1;
      END IF;
      IF coalesce((v_sync->>'ledger_aligned')::boolean, false) THEN
        v_aligned := v_aligned + 1;
      END IF;
    END IF;
  END LOOP;

  PERFORM set_config('bodyshop.insurance_recon_skip_auto_sync', '0', true);

  RETURN jsonb_build_object(
    'dry_run', p_dry_run,
    'cards_considered', v_n,
    'sync_eligible_or_processed', v_synced,
    'ledger_aligned', v_aligned,
    'flagged_or_excess', v_flagged,
    'scoped_gap_inr_sum', round(v_gap_total, 2),
    'only_with_gaps', p_only_with_gaps
  );
END;
$$;

REVOKE ALL ON FUNCTION public.insurance_recon_financial_tranche_fingerprint(text, numeric, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.insurance_recon_financial_tranche_fingerprint(text, numeric, numeric) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.refresh_insurance_recon_cumulative_tranche_backfill() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.refresh_insurance_recon_cumulative_tranche_backfill() TO service_role;

REVOKE ALL ON FUNCTION public.sync_bodyshop_insurance_recon_validated_gap_apply(boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_bodyshop_insurance_recon_validated_gap_apply(boolean, boolean) TO service_role;