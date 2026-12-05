-- BODYSHOP-INS-RECON-001 P2–P8 functional dev (local only until explicit activation).
-- Requires DBL-0140 scaffold (classifications + liability_versions tables).

CREATE OR REPLACE FUNCTION public.insurance_recon_p2_classify_event(p_event_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  e public.insurance_recon_events%ROWTYPE;
  v_component text;
  v_rule text;
  v_confidence text := 'high';
  v_src_gst numeric;
  v_gst_release boolean := false;
  v_main_deferred_gst boolean := false;
  v_evidence jsonb := '{}'::jsonb;
BEGIN
  SELECT * INTO e FROM public.insurance_recon_events WHERE id = p_event_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'event_not_found');
  END IF;
  IF e.event_type <> 'payment_advisory' OR COALESCE(e.excluded_from_post, false) THEN
    RETURN jsonb_build_object('skipped', true, 'reason', 'not_eligible_payment_advisory');
  END IF;

  v_component := COALESCE(
    nullif(btrim(e.payment_component), ''),
    public.insurance_recon_infer_payment_component(e.event_type, e.net_inr, e.gst_inr, e.excluded_from_post)
  );
  v_src_gst := COALESCE(
    e.gst_inr,
    (e.payload->'source_workbook'->>'service_tax_gst_inr')::numeric,
    (e.payload->'source_workbook'->>'gst_inr')::numeric
  );

  -- Bajaj GST PAID release row (approval suffix G, remarks in payload/gmail).
  IF (
    e.source_event_id ~ 'approval-[0-9]+G$'
    OR COALESCE(e.gmail_references, '') ILIKE '%GST PAID%'
    OR COALESCE(e.payment_notes, '') ILIKE '%GST PAID%'
  ) AND COALESCE(e.net_inr, 0) > 0 AND COALESCE(e.gst_inr, e.net_inr, 0) = COALESCE(e.net_inr, 0) THEN
    v_component := 'GST_ONLY';
    v_rule := 'p2:bajaj_gst_paid_release';
    v_gst_release := true;
    v_evidence := v_evidence || jsonb_build_object('gst_paid_layout', true, 'approval_g_suffix', true);
  ELSIF COALESCE(e.payment_component, '') = 'GST_ONLY'
    OR (COALESCE(e.gst_inr, 0) > 0 AND COALESCE(e.net_inr, 0) > 0 AND abs(e.gst_inr - e.net_inr) < 0.02) THEN
    v_component := 'GST_ONLY';
    v_rule := 'p2:icici_gst_only_net_equals_gst';
    v_gst_release := true;
  ELSIF v_component = 'MAIN' AND v_src_gst IS NOT NULL AND v_src_gst > 0 AND COALESCE(e.gst_inr, 0) = 0 THEN
    v_rule := 'p2:main_workbook_gst_metadata_only';
    v_main_deferred_gst := true;
    IF EXISTS (
      SELECT 1 FROM public.insurance_recon_events g
      WHERE g.match_key = e.match_key
        AND g.id <> e.id
        AND g.event_type = 'payment_advisory'
        AND COALESCE(g.excluded_from_post, false) = false
        AND g.effective_status = 'active'
        AND (
          g.source_event_id ~ ('approval-' || regexp_replace(split_part(e.source_event_id, ':', 3), '^approval-', '') || 'G$')
          OR COALESCE(g.gmail_references, '') ILIKE '%GST PAID%'
        )
    ) THEN
      v_evidence := v_evidence || jsonb_build_object('paired_gst_release_on_claim', true);
    END IF;
  ELSE
    v_rule := 'p2:stored_or_inferred_component';
  END IF;

  v_evidence := v_evidence || jsonb_build_object(
    'stored_payment_component', e.payment_component,
    'inferred_component', v_component,
    'source_workbook_gst_inr', v_src_gst,
    'utr', e.utr,
    'insurer', e.insurer
  );

  RETURN jsonb_build_object(
    'event_id', e.id,
    'match_key', e.match_key,
    'rule_id', v_rule,
    'inferred_component', v_component,
    'confidence', v_confidence,
    'gst_release_tranche', v_gst_release,
    'main_with_deferred_gst_metadata', v_main_deferred_gst,
    'original_gst_inr', v_src_gst,
    'effective_gst_contribution_inr',
      CASE WHEN v_component = 'GST_ONLY' THEN COALESCE(e.gst_inr, e.net_inr, 0) ELSE 0 END,
    'effective_main_contribution_inr',
      CASE WHEN v_component = 'MAIN' THEN COALESCE(e.net_advised_inr, e.net_inr, 0) ELSE 0 END,
    'evidence', v_evidence
  );
END;
$$;

COMMENT ON FUNCTION public.insurance_recon_p2_classify_event IS
  'P2 dev: evidence-backed tranche classification; does not mutate insurance_recon_events.';

-- Batch shadow: classify operational payment advisories and persist audit rows.
CREATE OR REPLACE FUNCTION public.insurance_recon_p2_shadow_classify_batch(p_limit integer DEFAULT 500)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  r record;
  v_cls jsonb;
  v_n int := 0;
  v_gst_only int := 0;
  v_main int := 0;
BEGIN
  FOR r IN
    SELECT id FROM public.insurance_recon_events
    WHERE event_type = 'payment_advisory'
      AND COALESCE(excluded_from_post, false) = false
      AND effective_status = 'active'
      AND public.insurance_recon_event_is_operational(source_event_id)
    ORDER BY id DESC
    LIMIT greatest(1, least(p_limit, 5000))
  LOOP
    v_cls := public.insurance_recon_p2_classify_event(r.id);
    IF (v_cls->>'skipped')::boolean IS TRUE THEN
      CONTINUE;
    END IF;
    PERFORM public.insurance_recon_record_payment_classification(
      r.id,
      v_cls->>'rule_id',
      v_cls->>'inferred_component',
      v_cls->>'confidence',
      v_cls
    );
    v_n := v_n + 1;
    IF v_cls->>'inferred_component' = 'GST_ONLY' THEN v_gst_only := v_gst_only + 1;
    ELSIF v_cls->>'inferred_component' = 'MAIN' THEN v_main := v_main + 1;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('classified', v_n, 'gst_only', v_gst_only, 'main', v_main, 'limit', p_limit);
END;
$$;

-- P3: sync liability version row from an insurance_do event (evidence graph).
CREATE OR REPLACE FUNCTION public.insurance_recon_p3_record_liability_from_event(p_event_id bigint)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  e public.insurance_recon_events%ROWTYPE;
  v_kind text;
  v_liab numeric;
  v_id bigint;
BEGIN
  SELECT * INTO e FROM public.insurance_recon_events WHERE id = p_event_id;
  IF NOT FOUND OR e.event_type <> 'insurance_do' OR e.match_key IS NULL THEN
    RAISE EXCEPTION 'invalid liability event' USING ERRCODE = '23514';
  END IF;
  v_liab := COALESCE(e.liability_amount_inr, e.do_amount_inr, e.net_inr);
  IF v_liab IS NULL THEN
    RAISE EXCEPTION 'liability amount missing' USING ERRCODE = '23514';
  END IF;
  v_kind := CASE
    WHEN COALESCE(e.excluded_from_post, false) OR e.effective_status = 'superseded' THEN 'authorization'
    WHEN lower(COALESCE(e.evidence_type, '')) LIKE '%revis%' THEN 'revised_do'
    ELSE 'original_do'
  END;
  INSERT INTO public.insurance_recon_liability_versions (
    match_key, source_event_id, liability_inr, version_kind, evidence_json
  ) VALUES (
    e.match_key, e.id, v_liab, v_kind,
    jsonb_build_object('source_event_id', e.source_event_id, 'ingested_at', e.ingested_at, 'evidence_type', e.evidence_type)
  )
  RETURNING id INTO v_id;
  RETURN v_id;
END;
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
    public.insurance_recon_effective_liability_inr(p_match_key)
  );
$$;

-- P4: authoritative outstanding (advice vs liability; bank credits TBD).
CREATE OR REPLACE FUNCTION public.insurance_recon_outstanding_authoritative(p_match_key text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  WITH adv AS (
    SELECT
      public.sum_insurance_recon_effective_component(p_match_key, 'MAIN') AS main_inr,
      public.sum_insurance_recon_effective_component(p_match_key, 'GST') AS gst_inr,
      public.sum_insurance_recon_effective_component(p_match_key, 'TDS') AS tds_inr
  ),
  liab AS (
    SELECT public.insurance_recon_p3_effective_liability_version_inr(p_match_key) AS effective_liability_inr
  )
  SELECT jsonb_build_object(
    'match_key', p_match_key,
    'effective_liability_inr', (SELECT effective_liability_inr FROM liab),
    'advised_main_inr', (SELECT main_inr FROM adv),
    'advised_gst_inr', (SELECT gst_inr FROM adv),
    'advised_tds_inr', (SELECT tds_inr FROM adv),
    'net_advised_payment_inr', (SELECT main_inr + gst_inr FROM adv),
    'gross_main_ex_gst_inr', (SELECT main_inr + tds_inr FROM adv),
    'confirmed_bank_receipt_inr', NULL,
    'outstanding_vs_advice_inr',
      CASE WHEN (SELECT effective_liability_inr FROM liab) IS NULL THEN NULL
      ELSE (SELECT effective_liability_inr FROM liab) - (SELECT main_inr + gst_inr FROM adv)
      END,
    'outstanding_vs_bank_inr', NULL,
    'liability_known', (SELECT effective_liability_inr FROM liab) IS NOT NULL,
    'formula_revision', 'p4-dbl-0142-dev',
    'status', 'dev_authoritative_not_production_activated'
  );
$$;

CREATE OR REPLACE FUNCTION public.insurance_recon_outstanding_preview(p_match_key text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT public.insurance_recon_outstanding_authoritative(p_match_key);
$$;

-- P8: managed exception lifecycle (distinct from raw exception events).
CREATE TABLE IF NOT EXISTS public.insurance_recon_managed_exceptions (
  id bigserial PRIMARY KEY,
  match_key text,
  exception_code text NOT NULL,
  severity text NOT NULL DEFAULT 'review',
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'reopened')),
  fingerprint text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  resolved_at timestamptz,
  resolved_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (fingerprint)
);

CREATE OR REPLACE FUNCTION public.insurance_recon_p8_upsert_exception(
  p_match_key text,
  p_code text,
  p_fingerprint text,
  p_detail jsonb DEFAULT '{}'::jsonb,
  p_severity text DEFAULT 'review'
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE v_id bigint;
BEGIN
  INSERT INTO public.insurance_recon_managed_exceptions (match_key, exception_code, fingerprint, detail, severity)
  VALUES (p_match_key, p_code, p_fingerprint, coalesce(p_detail, '{}'::jsonb), coalesce(nullif(btrim(p_severity), ''), 'review'))
  ON CONFLICT (fingerprint) DO UPDATE SET
    updated_at = now(),
    detail = insurance_recon_managed_exceptions.detail || EXCLUDED.detail
  WHERE insurance_recon_managed_exceptions.status = 'open'
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

-- P7: server-side Accounts action audit (caller must be authenticated + can_correct).
CREATE OR REPLACE FUNCTION public.insurance_recon_p7_record_accounts_action(
  p_match_key text,
  p_approval_kind text,
  p_evidence jsonb DEFAULT '{}'::jsonb,
  p_record_version integer DEFAULT NULL
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE v_id bigint;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'authentication required' USING ERRCODE = '42501';
  END IF;
  IF NOT public.insurance_recon_can_correct() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.insurance_recon_accounts_approvals (
    match_key, approved_by, approval_kind, record_version, evidence_snapshot
  ) VALUES (
    p_match_key, auth.uid(), p_approval_kind, p_record_version, coalesce(p_evidence, '{}'::jsonb)
  )
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.insurance_recon_p2_classify_event(bigint) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.insurance_recon_p2_shadow_classify_batch(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.insurance_recon_outstanding_authoritative(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.insurance_recon_p7_record_accounts_action(text, text, jsonb, integer) TO authenticated;