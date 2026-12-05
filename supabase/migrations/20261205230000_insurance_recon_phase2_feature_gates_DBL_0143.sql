-- DBL-0143: Phase 2 production-safe infrastructure + feature gates (no financial rule activation by default).

INSERT INTO public.insurance_recon_settings (key, value)
VALUES
  ('phase2_p2_classification_active', 'false'),
  ('phase2_p3_liability_version_active', 'false'),
  ('phase2_p4_outstanding_authoritative_active', 'false'),
  ('phase2_p5_split_payment_rules_active', 'false'),
  ('phase2_p6_recalc_queue_active', 'false'),
  ('phase2_p7_accounts_gate_active', 'false'),
  ('phase2_p8_managed_exceptions_active', 'false')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION public.insurance_recon_phase2_setting_enabled(p_key text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public'
AS $$
  SELECT coalesce(
    (SELECT lower(trim(value)) IN ('true', '1', 'yes', 'on')
     FROM public.insurance_recon_settings WHERE key = p_key),
    false
  );
$$;

-- B: versioned evidence revision (immutable originals; supersedes via new event + link).
CREATE TABLE IF NOT EXISTS public.insurance_recon_evidence_revisions (
  id bigserial PRIMARY KEY,
  prior_event_id bigint NOT NULL REFERENCES public.insurance_recon_events (id),
  replacement_event_id bigint REFERENCES public.insurance_recon_events (id),
  revision_kind text NOT NULL CHECK (revision_kind IN ('source_correction', 'classification', 'metadata')),
  reason text NOT NULL,
  authorized_by uuid,
  evidence_ref text,
  payload_before jsonb NOT NULL,
  payload_after jsonb NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'rejected')),
  created_at timestamptz NOT NULL DEFAULT now(),
  applied_at timestamptz
);

COMMENT ON TABLE public.insurance_recon_evidence_revisions IS
  'Controlled re-ingest / correction proposals; does not delete original events.';

CREATE OR REPLACE FUNCTION public.submit_insurance_recon_evidence_revision(p_body jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_prior bigint;
  v_key text;
  v_id bigint;
  v_dry boolean := true;
BEGIN
  v_prior := (p_body->>'prior_event_id')::bigint;
  v_key := nullif(btrim(p_body->>'idempotency_key'), '');
  IF v_prior IS NULL OR v_key IS NULL THEN
    RAISE EXCEPTION 'prior_event_id and idempotency_key required' USING ERRCODE = '23514';
  END IF;
  IF auth.uid() IS NOT NULL AND NOT public.insurance_recon_can_correct() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF p_body ? 'dry_run' THEN
    v_dry := coalesce((p_body->>'dry_run')::boolean, true);
  END IF;
  IF v_dry THEN
    RETURN jsonb_build_object('status', 'dry_run', 'prior_event_id', v_prior, 'proposed', p_body->'payload_after');
  END IF;
  IF NOT public.insurance_recon_phase2_setting_enabled('phase2_p2_classification_active')
     AND NOT public.insurance_recon_can_correct() THEN
    RAISE EXCEPTION 'evidence revision apply gate closed' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.insurance_recon_evidence_revisions (
    prior_event_id, revision_kind, reason, authorized_by, evidence_ref, payload_before, payload_after, idempotency_key, status
  )
  SELECT
    v_prior,
    coalesce(nullif(btrim(p_body->>'revision_kind'), ''), 'source_correction'),
    coalesce(nullif(btrim(p_body->>'reason'), ''), 'revision'),
    auth.uid(),
    nullif(btrim(p_body->>'evidence_ref'), ''),
    to_jsonb(e.*),
    p_body->'payload_after',
    v_key,
    'pending'
  FROM public.insurance_recon_events e WHERE e.id = v_prior
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('status', 'pending', 'revision_id', v_id);
END;
$$;

-- P6: resumable recalc queue (local/dev until gate on).
CREATE TABLE IF NOT EXISTS public.insurance_recon_recalc_queue (
  match_key text PRIMARY KEY,
  reason text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  completed_at timestamptz,
  attempt_count int NOT NULL DEFAULT 0,
  last_error text
);

CREATE OR REPLACE FUNCTION public.insurance_recon_enqueue_recalc(p_match_key text, p_reason text DEFAULT 'evidence_change')
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  INSERT INTO public.insurance_recon_recalc_queue (match_key, reason)
  VALUES (p_match_key, coalesce(nullif(btrim(p_reason), ''), 'evidence_change'))
  ON CONFLICT (match_key) DO UPDATE SET
    requested_at = now(),
    reason = EXCLUDED.reason,
    completed_at = NULL;
  IF public.insurance_recon_phase2_setting_enabled('phase2_p6_recalc_queue_active') THEN
  PERFORM public.refresh_insurance_recon_match(p_match_key);
  UPDATE public.insurance_recon_recalc_queue
  SET completed_at = now(), attempt_count = attempt_count + 1, last_error = NULL
  WHERE match_key = p_match_key;
  END IF;
END;
$$;

-- Gate P4 authoritative outstanding behind setting.
CREATE OR REPLACE FUNCTION public.insurance_recon_outstanding_authoritative(p_match_key text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NOT public.insurance_recon_phase2_setting_enabled('phase2_p4_outstanding_authoritative_active') THEN
    RETURN jsonb_build_object(
      'match_key', p_match_key,
      'status', 'gate_off',
      'advised_main_inr', public.sum_insurance_recon_effective_component(p_match_key, 'MAIN'),
      'advised_gst_inr', public.sum_insurance_recon_effective_component(p_match_key, 'GST'),
      'advised_tds_inr', public.sum_insurance_recon_effective_component(p_match_key, 'TDS'),
      'effective_liability_inr', public.insurance_recon_effective_liability_inr(p_match_key)
    );
  END IF;
  RETURN (
    WITH adv AS (
      SELECT
        public.sum_insurance_recon_effective_component(p_match_key, 'MAIN') AS main_inr,
        public.sum_insurance_recon_effective_component(p_match_key, 'GST') AS gst_inr,
        public.sum_insurance_recon_effective_component(p_match_key, 'TDS') AS tds_inr
    ),
    liab AS (
      -- P3 version graph (DBL-0142+) wired only after that migration and gate are deployed.
      SELECT public.insurance_recon_effective_liability_inr(p_match_key) AS effective_liability_inr
    )
    SELECT jsonb_build_object(
      'match_key', p_match_key,
      'status', 'authoritative',
      'effective_liability_inr', (SELECT effective_liability_inr FROM liab),
      'advised_main_inr', (SELECT main_inr FROM adv),
      'advised_gst_inr', (SELECT gst_inr FROM adv),
      'advised_tds_inr', (SELECT tds_inr FROM adv),
      'net_advised_payment_inr', (SELECT main_inr + gst_inr FROM adv),
      'outstanding_vs_advice_inr',
        CASE WHEN (SELECT effective_liability_inr FROM liab) IS NULL THEN NULL
        ELSE (SELECT effective_liability_inr FROM liab) - (SELECT main_inr + gst_inr FROM adv)
        END
    )
  );
END;
$$;

-- RLS: infrastructure tables — read via recovery role; writes service_role / corrections only.
ALTER TABLE public.insurance_recon_payment_component_classifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.insurance_recon_liability_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.insurance_recon_accounts_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.insurance_recon_evidence_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.insurance_recon_recalc_queue ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS insurance_recon_p2_classifications_select ON public.insurance_recon_payment_component_classifications;
CREATE POLICY insurance_recon_p2_classifications_select ON public.insurance_recon_payment_component_classifications
  FOR SELECT TO authenticated USING (public.insurance_recon_can_view());

DROP POLICY IF EXISTS insurance_recon_liability_versions_select ON public.insurance_recon_liability_versions;
CREATE POLICY insurance_recon_liability_versions_select ON public.insurance_recon_liability_versions
  FOR SELECT TO authenticated USING (public.insurance_recon_can_view());

DROP POLICY IF EXISTS insurance_recon_accounts_approvals_select ON public.insurance_recon_accounts_approvals;
CREATE POLICY insurance_recon_accounts_approvals_select ON public.insurance_recon_accounts_approvals
  FOR SELECT TO authenticated USING (public.insurance_recon_can_view());

DROP POLICY IF EXISTS insurance_recon_evidence_revisions_select ON public.insurance_recon_evidence_revisions;
CREATE POLICY insurance_recon_evidence_revisions_select ON public.insurance_recon_evidence_revisions
  FOR SELECT TO authenticated USING (public.insurance_recon_can_view());

DROP POLICY IF EXISTS insurance_recon_recalc_queue_select ON public.insurance_recon_recalc_queue;
CREATE POLICY insurance_recon_recalc_queue_select ON public.insurance_recon_recalc_queue
  FOR SELECT TO authenticated USING (public.insurance_recon_can_view());

GRANT SELECT ON public.insurance_recon_payment_component_classifications TO authenticated;
GRANT SELECT ON public.insurance_recon_liability_versions TO authenticated;
GRANT SELECT ON public.insurance_recon_accounts_approvals TO authenticated;
GRANT SELECT ON public.insurance_recon_evidence_revisions TO authenticated;
GRANT SELECT ON public.insurance_recon_recalc_queue TO authenticated;

GRANT EXECUTE ON FUNCTION public.insurance_recon_phase2_setting_enabled(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.insurance_recon_outstanding_authoritative(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_insurance_recon_evidence_revision(jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.insurance_recon_enqueue_recalc(text, text) TO authenticated, service_role;