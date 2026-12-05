-- Controlled multi-insurer pilot: P2/P3/P8 rules apply per match_key without global financial activation.

INSERT INTO public.insurance_recon_settings (key, value)
VALUES
  ('phase2_pilot_active', 'false'),
  ('phase2_pilot_match_keys', '[]'),
  ('phase2_pilot_run_id', ''),
  ('phase2_pilot_revision', '20261205-dbl-0148-pilot')
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.insurance_recon_pilot_claim_snapshots (
  id bigserial PRIMARY KEY,
  pilot_run_id text NOT NULL,
  match_key text NOT NULL,
  snapshot_kind text NOT NULL CHECK (snapshot_kind IN ('before', 'after', 'rollback')),
  claim_status jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS insurance_recon_pilot_snapshots_run_idx
  ON public.insurance_recon_pilot_claim_snapshots (pilot_run_id, match_key);

CREATE OR REPLACE FUNCTION public.insurance_recon_pilot_match_keys()
RETURNS setof text
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT jsonb_array_elements_text(
    coalesce(
      (SELECT value::jsonb FROM public.insurance_recon_settings WHERE key = 'phase2_pilot_match_keys'),
      '[]'::jsonb
    )
  );
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_pilot_key_in_scope(p_match_key text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT public.insurance_recon_phase2_setting_enabled('phase2_pilot_active')
    AND EXISTS (
      SELECT 1 FROM public.insurance_recon_pilot_match_keys() k WHERE k = p_match_key
    );
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_p2_classification_active_for_key(p_match_key text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT public.insurance_recon_phase2_setting_enabled('phase2_p2_classification_active')
    OR public.insurance_recon_pilot_key_in_scope(p_match_key);
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_p3_liability_active_for_key(p_match_key text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT public.insurance_recon_phase2_setting_enabled('phase2_p3_liability_version_active')
    OR public.insurance_recon_pilot_key_in_scope(p_match_key);
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_p8_exceptions_active_for_key(p_match_key text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT public.insurance_recon_phase2_setting_enabled('phase2_p8_managed_exceptions_active')
    OR public.insurance_recon_pilot_key_in_scope(p_match_key);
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
      CASE WHEN public.insurance_recon_p2_classification_active_for_key(p_match_key) THEN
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

CREATE OR REPLACE FUNCTION public.insurance_recon_effective_liability_inr(p_match_key text)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SET search_path TO 'public'
AS $$
DECLARE v numeric;
BEGIN
  IF NOT public.insurance_recon_p3_liability_active_for_key(p_match_key) THEN
    RETURN public.insurance_recon_effective_liability_inr_legacy(p_match_key);
  END IF;
  PERFORM public.insurance_recon_p3_backfill_liability_versions(p_match_key);
  SELECT public.insurance_recon_p3_effective_liability_version_inr(p_match_key) INTO v;
  RETURN coalesce(v, 0);
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_p2_shadow_classify_batch(p_limit integer DEFAULT 500)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_pilot boolean := public.insurance_recon_phase2_setting_enabled('phase2_pilot_active');
  v_global boolean := public.insurance_recon_phase2_setting_enabled('phase2_p2_classification_active');
BEGIN
  IF NOT v_global AND NOT v_pilot THEN
    RETURN jsonb_build_object('skipped', true, 'reason', 'gate_off');
  END IF;
  RETURN public.insurance_recon_p2_shadow_classify_batch_scoped(p_limit, v_pilot AND NOT v_global);
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_p2_shadow_classify_batch_scoped(
  p_limit integer,
  p_pilot_only boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE r record; v_cls jsonb; v_n int := 0;
BEGIN
  FOR r IN
    SELECT e.id
    FROM public.insurance_recon_events e
    WHERE e.event_type = 'payment_advisory' AND coalesce(e.excluded_from_post, false) = false
      AND e.effective_status = 'active'
      AND (
        NOT p_pilot_only
        OR e.match_key IN (SELECT public.insurance_recon_pilot_match_keys())
      )
    ORDER BY e.id DESC
    LIMIT greatest(1, least(p_limit, 5000))
  LOOP
    IF NOT public.insurance_recon_p2_classification_active_for_key(
      (SELECT match_key FROM public.insurance_recon_events WHERE id = r.id)
    ) THEN
      CONTINUE;
    END IF;
    v_cls := public.insurance_recon_p2_classify_event(r.id);
    IF coalesce((v_cls->>'skipped')::boolean, false) THEN CONTINUE; END IF;
    PERFORM public.insurance_recon_record_payment_classification(
      r.id, v_cls->>'rule_id', v_cls->>'inferred_component', v_cls->>'confidence', v_cls
    );
    v_n := v_n + 1;
  END LOOP;
  RETURN jsonb_build_object('classified', v_n, 'pilot_only', p_pilot_only);
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_pilot_snapshot_claim_status(
  p_run_id text,
  p_match_key text,
  p_kind text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE v_cs jsonb;
BEGIN
  SELECT to_jsonb(cs.*) INTO v_cs
  FROM public.insurance_recon_claim_status cs
  WHERE cs.match_key = p_match_key;
  IF v_cs IS NULL THEN
    v_cs := jsonb_build_object('match_key', p_match_key, 'missing', true);
  END IF;
  INSERT INTO public.insurance_recon_pilot_claim_snapshots (pilot_run_id, match_key, snapshot_kind, claim_status)
  VALUES (p_run_id, p_match_key, p_kind, v_cs);
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_pilot_effective_bundle(p_match_key text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT jsonb_build_object(
    'match_key', p_match_key,
    'p2_active_for_key', public.insurance_recon_p2_classification_active_for_key(p_match_key),
    'main_inr', public.sum_insurance_recon_effective_component(p_match_key, 'MAIN'),
    'gst_inr', public.sum_insurance_recon_effective_component(p_match_key, 'GST'),
    'tds_inr', public.sum_insurance_recon_effective_component(p_match_key, 'TDS'),
    'liability_inr', public.insurance_recon_effective_liability_inr(p_match_key)
  );
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_pilot_begin_run(
  p_run_id text,
  p_match_keys text[],
  p_control_keys text[] DEFAULT ARRAY[]::text[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE k text;
BEGIN
  UPDATE public.insurance_recon_settings SET value = 'false' WHERE key = 'phase2_pilot_active';
  UPDATE public.insurance_recon_settings SET value = to_jsonb(p_match_keys)::text WHERE key = 'phase2_pilot_match_keys';
  UPDATE public.insurance_recon_settings SET value = p_run_id WHERE key = 'phase2_pilot_run_id';

  FOREACH k IN ARRAY p_match_keys LOOP
    PERFORM public.insurance_recon_pilot_snapshot_claim_status(p_run_id, k, 'before');
  END LOOP;
  FOREACH k IN ARRAY p_control_keys LOOP
    PERFORM public.insurance_recon_pilot_snapshot_claim_status(p_run_id, k, 'before');
  END LOOP;

  UPDATE public.insurance_recon_settings SET value = 'true' WHERE key = 'phase2_pilot_active';

  RETURN jsonb_build_object(
    'run_id', p_run_id,
    'pilot_keys', cardinality(p_match_keys),
    'control_keys', cardinality(p_control_keys)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_pilot_refresh_keys(p_match_keys text[])
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  k text;
  v_run text;
  v_n int := 0;
BEGIN
  SELECT value INTO v_run FROM public.insurance_recon_settings WHERE key = 'phase2_pilot_run_id';
  PERFORM public.insurance_recon_p2_shadow_classify_batch_scoped(5000, true);
  FOREACH k IN ARRAY p_match_keys LOOP
    PERFORM public.refresh_insurance_recon_match(k);
    IF v_run IS NOT NULL AND btrim(v_run) <> '' THEN
      PERFORM public.insurance_recon_pilot_snapshot_claim_status(v_run, k, 'after');
    END IF;
    v_n := v_n + 1;
  END LOOP;
  RETURN jsonb_build_object('refreshed', v_n);
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_pilot_rollback(p_run_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE r record; v_n int := 0;
BEGIN
  UPDATE public.insurance_recon_settings SET value = 'false' WHERE key = 'phase2_pilot_active';
  UPDATE public.insurance_recon_settings SET value = '[]' WHERE key = 'phase2_pilot_match_keys';

  FOR r IN
    SELECT DISTINCT match_key FROM public.insurance_recon_pilot_claim_snapshots
    WHERE pilot_run_id = p_run_id AND snapshot_kind = 'before'
  LOOP
    PERFORM public.refresh_insurance_recon_match(r.match_key);
    PERFORM public.insurance_recon_pilot_snapshot_claim_status(p_run_id, r.match_key, 'rollback');
    v_n := v_n + 1;
  END LOOP;

  RETURN jsonb_build_object('rolled_back_keys', v_n, 'run_id', p_run_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_phase2_claim_status_hooks()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF public.insurance_recon_p8_exceptions_active_for_key(NEW.match_key) THEN
    PERFORM public.insurance_recon_p8_sync_match_exceptions(NEW.match_key);
  END IF;
  RETURN NEW;
END;
$$;

GRANT EXECUTE ON FUNCTION public.insurance_recon_pilot_effective_bundle(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.insurance_recon_pilot_begin_run(text, text[], text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.insurance_recon_pilot_refresh_keys(text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.insurance_recon_pilot_rollback(text) TO service_role;
GRANT SELECT ON public.insurance_recon_pilot_claim_snapshots TO service_role;