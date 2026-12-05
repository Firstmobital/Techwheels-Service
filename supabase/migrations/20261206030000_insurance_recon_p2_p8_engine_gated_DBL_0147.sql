-- P2–P8 gated financial engine. All behaviour changes behind phase2_* settings (default false).
-- Safe on production with gates off: identical effective sums to P1.

CREATE OR REPLACE FUNCTION public.insurance_recon_p2_infer_payment_component(
  p_payment_component text,
  p_source_event_id text,
  p_net_inr numeric,
  p_gst_inr numeric,
  p_gmail_references text,
  p_payment_notes text,
  p_payload jsonb
)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO 'public'
AS $$
  SELECT CASE
    WHEN coalesce(nullif(btrim(p_payment_component), ''), '') = 'GST_ONLY' THEN 'GST_ONLY'
    WHEN coalesce(p_source_event_id, '') ~ 'approval-[0-9]+G$' THEN 'GST_ONLY'
    WHEN coalesce(p_gmail_references, '') || ' ' || coalesce(p_payment_notes, '') ILIKE '%GST PAID%' THEN 'GST_ONLY'
    WHEN coalesce(p_gst_inr, 0) > 0
      AND abs(coalesce(p_net_inr, 0) - coalesce(p_gst_inr, 0)) <= 0.02 THEN 'GST_ONLY'
    ELSE 'MAIN'
  END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_p2_event_main_inr(
  p_inferred text,
  p_net_inr numeric,
  p_net_advised_inr numeric,
  p_gst_inr numeric
)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN p_inferred = 'GST_ONLY' THEN 0
    WHEN coalesce(p_gst_inr, 0) > 0.01 AND abs(coalesce(p_net_inr, 0) - coalesce(p_gst_inr, 0)) > 0.02
      THEN greatest(coalesce(p_net_inr, 0) - coalesce(p_gst_inr, 0), 0)
    ELSE coalesce(p_net_advised_inr, p_net_inr, 0)
  END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_p2_event_gst_inr(
  p_inferred text,
  p_net_inr numeric,
  p_gst_inr numeric,
  p_payload jsonb
)
RETURNS numeric
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN p_inferred = 'GST_ONLY' THEN coalesce(nullif(p_gst_inr, 0), p_net_inr, 0)
    WHEN p_inferred = 'MAIN'
      AND coalesce(p_gst_inr, 0) > 0.01
      AND abs(coalesce(p_net_inr, 0) - coalesce(p_gst_inr, 0)) > 0.02
      THEN coalesce(p_gst_inr, 0)
    WHEN p_inferred = 'MAIN'
      AND coalesce(p_gst_inr, 0) = 0
      AND coalesce((p_payload->'source_workbook'->>'service_tax_gst_inr')::numeric, 0) > 0
      THEN 0
    ELSE coalesce(p_gst_inr, 0)
  END;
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
      e.id,
      e.event_type,
      e.payment_component,
      e.net_inr,
      e.net_advised_inr,
      e.gst_inr,
      e.tds_inr,
      e.liability_amount_inr,
      e.do_amount_inr,
      e.excluded_from_post,
      e.source_event_id,
      e.gmail_references,
      e.payment_notes,
      e.payload,
      public.insurance_recon_financial_duplicate_fingerprint(
        e.utr, e.net_inr, e.gst_inr, e.payment_component, e.payment_date
      ) AS fin_fp,
      CASE WHEN public.insurance_recon_phase2_setting_enabled('phase2_p2_classification_active') THEN
        public.insurance_recon_p2_infer_payment_component(
          e.payment_component, e.source_event_id, e.net_inr, e.gst_inr,
          e.gmail_references, e.payment_notes, e.payload
        )
      ELSE NULL END AS p2_inferred
    FROM public.insurance_recon_events e
    WHERE e.match_key = p_match_key
      AND e.effective_status = 'active'
      AND public.insurance_recon_event_is_operational(e.source_event_id)
      AND NOT (
        e.event_type = 'exception'
        OR (e.event_type = 'payment_advisory' AND COALESCE(e.excluded_from_post, false))
      )
  ),
  deduped AS (
    SELECT b.*
    FROM base b
    WHERE NOT public.insurance_recon_financial_duplicate_dedup_enabled()
      OR b.fin_fp IS NULL
      OR b.id = (SELECT min(b2.id) FROM base b2 WHERE b2.fin_fp = b.fin_fp)
  )
  SELECT COALESCE(sum(
    CASE p_component
      WHEN 'MAIN' THEN
        CASE
          WHEN deduped.event_type = 'insurance_do' THEN 0
          WHEN deduped.p2_inferred IS NOT NULL THEN
            public.insurance_recon_p2_event_main_inr(
              deduped.p2_inferred, deduped.net_inr, deduped.net_advised_inr, deduped.gst_inr
            )
          WHEN deduped.payment_component = 'GST_ONLY' THEN 0
          WHEN deduped.payment_component = 'MAIN' THEN COALESCE(deduped.net_advised_inr, deduped.net_inr)
          WHEN deduped.payment_component IS NULL AND deduped.event_type = 'payment_advisory'
            AND NOT (COALESCE(deduped.gst_inr, 0) > 0.01
              AND abs(COALESCE(deduped.net_inr, 0) - COALESCE(deduped.gst_inr, 0)) <= 0.02)
            THEN deduped.net_inr
          ELSE 0
        END
      WHEN 'GST' THEN
        CASE
          WHEN deduped.event_type <> 'payment_advisory' THEN 0
          WHEN deduped.p2_inferred IS NOT NULL THEN
            public.insurance_recon_p2_event_gst_inr(
              deduped.p2_inferred, deduped.net_inr, deduped.gst_inr, deduped.payload
            )
          ELSE COALESCE(deduped.gst_inr, 0)
        END
      WHEN 'TDS' THEN
        CASE
          WHEN deduped.event_type = 'insurance_do' THEN 0
          ELSE COALESCE(deduped.tds_inr, 0)
        END
      WHEN 'LIABILITY' THEN
        COALESCE(deduped.liability_amount_inr, deduped.do_amount_inr,
          CASE WHEN deduped.event_type = 'insurance_do' THEN deduped.net_inr END)
      ELSE 0
    END
  ), 0)
  FROM deduped;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_effective_liability_inr_legacy(p_match_key text)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT COALESCE(
    (
      SELECT COALESCE(
        e.liability_amount_inr,
        e.do_amount_inr,
        CASE WHEN e.event_type = 'insurance_do' THEN e.net_inr END
      )
      FROM public.insurance_recon_events e
      WHERE e.match_key = p_match_key
        AND e.event_type = 'insurance_do'
        AND e.effective_status = 'active'
        AND public.insurance_recon_event_is_operational(e.source_event_id)
      ORDER BY
        COALESCE(e.source_email_date, e.email_date_ist, e.payment_date, e.ingested_at::date) DESC NULLS LAST,
        e.id DESC
      LIMIT 1
    ),
    0
  );
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_p3_effective_liability_version_inr(p_match_key text)
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT COALESCE(
    (
      SELECT lv.liability_inr
      FROM public.insurance_recon_liability_versions lv
      WHERE lv.match_key = p_match_key AND lv.effective_status = 'active'
      ORDER BY
        CASE lv.version_kind WHEN 'revised_do' THEN 3 WHEN 'original_do' THEN 2 ELSE 1 END DESC,
        lv.created_at DESC
      LIMIT 1
    ),
    public.insurance_recon_effective_liability_inr_legacy(p_match_key)
  );
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_effective_liability_inr(p_match_key text)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
DECLARE v numeric;
BEGIN
  IF NOT public.insurance_recon_phase2_setting_enabled('phase2_p3_liability_version_active') THEN
    RETURN public.insurance_recon_effective_liability_inr_legacy(p_match_key);
  END IF;
  PERFORM public.insurance_recon_p3_backfill_liability_versions(p_match_key);
  SELECT public.insurance_recon_p3_effective_liability_version_inr(p_match_key) INTO v;
  RETURN coalesce(v, 0);
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_p3_backfill_liability_versions(p_match_key text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE r record; v_n int := 0;
BEGIN
  FOR r IN
    SELECT e.id FROM public.insurance_recon_events e
    WHERE e.match_key = p_match_key AND e.event_type = 'insurance_do'
      AND e.effective_status = 'active'
  LOOP
    IF NOT EXISTS (SELECT 1 FROM public.insurance_recon_liability_versions lv WHERE lv.source_event_id = r.id) THEN
      PERFORM public.insurance_recon_p3_record_liability_from_event(r.id);
      v_n := v_n + 1;
    END IF;
  END LOOP;
  RETURN v_n;
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_p2_shadow_classify_batch(p_limit integer DEFAULT 500)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.insurance_recon_phase2_setting_enabled('phase2_p2_classification_active') THEN
    RETURN jsonb_build_object('skipped', true, 'reason', 'gate_off');
  END IF;
  RETURN public.insurance_recon_p2_shadow_classify_batch_write(p_limit);
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_p2_shadow_classify_batch_write(p_limit integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE r record; v_cls jsonb; v_n int := 0;
BEGIN
  FOR r IN
    SELECT id FROM public.insurance_recon_events
    WHERE event_type = 'payment_advisory' AND coalesce(excluded_from_post, false) = false
      AND effective_status = 'active'
    ORDER BY id DESC LIMIT greatest(1, least(p_limit, 5000))
  LOOP
    v_cls := public.insurance_recon_p2_classify_event(r.id);
    IF coalesce((v_cls->>'skipped')::boolean, false) THEN CONTINUE; END IF;
    PERFORM public.insurance_recon_record_payment_classification(
      r.id, v_cls->>'rule_id', v_cls->>'inferred_component', v_cls->>'confidence', v_cls
    );
    v_n := v_n + 1;
  END LOOP;
  RETURN jsonb_build_object('classified', v_n);
END;
$$;

CREATE TABLE IF NOT EXISTS public.insurance_recon_historical_repair_batches (
  id bigserial PRIMARY KEY,
  batch_key text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending',
  match_keys jsonb NOT NULL DEFAULT '[]'::jsonb,
  snapshot_before jsonb,
  snapshot_after jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE OR REPLACE FUNCTION public.insurance_recon_historical_repair_plan_batch(
  p_batch_key text,
  p_match_keys text[],
  p_dry_run boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE v_snap jsonb := '[]'::jsonb; k text;
BEGIN
  IF NOT public.insurance_recon_phase2_setting_enabled('phase2_p6_recalc_queue_active') AND NOT p_dry_run THEN
    RAISE EXCEPTION 'historical repair requires phase2_p6_recalc_queue_active or dry_run' USING ERRCODE = '42501';
  END IF;
  FOREACH k IN ARRAY p_match_keys LOOP
    v_snap := v_snap || jsonb_build_object(
      'match_key', k,
      'before', jsonb_build_object(
        'main', public.sum_insurance_recon_effective_component(k, 'MAIN'),
        'gst', public.sum_insurance_recon_effective_component(k, 'GST'),
        'tds', public.sum_insurance_recon_effective_component(k, 'TDS')
      )
    );
    IF NOT p_dry_run THEN
      PERFORM public.refresh_insurance_recon_match(k);
      PERFORM public.insurance_recon_enqueue_recalc(k, 'historical_repair');
    END IF;
  END LOOP;
  INSERT INTO public.insurance_recon_historical_repair_batches (batch_key, status, match_keys, snapshot_before)
  VALUES (p_batch_key, CASE WHEN p_dry_run THEN 'dry_run' ELSE 'executed' END, to_jsonb(p_match_keys), v_snap)
  ON CONFLICT (batch_key) DO UPDATE SET status = EXCLUDED.status, snapshot_before = EXCLUDED.snapshot_before;
  RETURN jsonb_build_object('batch_key', p_batch_key, 'dry_run', p_dry_run, 'keys', cardinality(p_match_keys), 'snapshot', v_snap);
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_phase2_claim_status_hooks()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF public.insurance_recon_phase2_setting_enabled('phase2_p8_managed_exceptions_active') THEN
    PERFORM public.insurance_recon_p8_sync_match_exceptions(NEW.match_key);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS insurance_recon_claim_status_phase2_hooks ON public.insurance_recon_claim_status;
CREATE TRIGGER insurance_recon_claim_status_phase2_hooks
  AFTER INSERT OR UPDATE ON public.insurance_recon_claim_status
  FOR EACH ROW
  EXECUTE FUNCTION public.insurance_recon_phase2_claim_status_hooks();

CREATE OR REPLACE FUNCTION public.insurance_recon_p8_sync_match_exceptions(p_match_key text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE cs public.insurance_recon_claim_status%ROWTYPE;
  c text;
BEGIN
  SELECT * INTO cs FROM public.insurance_recon_claim_status WHERE match_key = p_match_key;
  IF NOT FOUND THEN RETURN; END IF;
  IF (cs.integrity_flags->>'gst_double_count_risk')::boolean IS TRUE THEN
    PERFORM public.insurance_recon_p8_upsert_exception(
      p_match_key, 'GST_DOUBLE_COUNT_RISK',
      p_match_key || ':GST_DOUBLE_COUNT_RISK',
      jsonb_build_object('effective_gst', cs.effective_gst, 'effective_main', cs.effective_main),
      'review'
    );
  END IF;
  IF cs.exception_codes IS NOT NULL THEN
    FOREACH c IN ARRAY cs.exception_codes LOOP
      PERFORM public.insurance_recon_p8_upsert_exception(
        p_match_key, c, p_match_key || ':' || c,
        jsonb_build_object('action_code', cs.action_code), 'review'
      );
    END LOOP;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_p7_require_accounts_for_posting()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.insurance_recon_phase2_setting_enabled('phase2_p7_accounts_gate_active') THEN
    RETURN;
  END IF;
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'posting requires authentication' USING ERRCODE = '42501';
  END IF;
  IF NOT public.insurance_recon_can_correct() THEN
    RAISE EXCEPTION 'posting requires Accounts authorization' USING ERRCODE = '42501';
  END IF;
END;
$$;

ALTER TABLE public.insurance_recon_managed_exceptions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS insurance_recon_managed_exceptions_select ON public.insurance_recon_managed_exceptions;
CREATE POLICY insurance_recon_managed_exceptions_select ON public.insurance_recon_managed_exceptions
  FOR SELECT TO authenticated USING (public.insurance_recon_can_view());
GRANT SELECT ON public.insurance_recon_managed_exceptions TO authenticated;

GRANT EXECUTE ON FUNCTION public.insurance_recon_shadow_classify_event(bigint) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.insurance_recon_historical_repair_plan_batch(text, text[], boolean) TO service_role;