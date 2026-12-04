-- BODYSHOP-INS-RECON-001 E1 / DBL-0121 — versioned corrections + audit history
-- Corrections NEVER UPDATE financial columns on immutable ingested rows in-place;
-- they INSERT correction rows or append audit records.

CREATE TABLE IF NOT EXISTS public.insurance_recon_corrections (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  target_event_id bigint NOT NULL REFERENCES public.insurance_recon_events (id),
  correction_kind text NOT NULL,
  supersedes_event_id bigint REFERENCES public.insurance_recon_events (id),
  payload_before jsonb NOT NULL DEFAULT '{}'::jsonb,
  payload_after jsonb NOT NULL DEFAULT '{}'::jsonb,
  reason text NOT NULL,
  evidence_ref text,
  idempotency_key text NOT NULL,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  verification_status text NOT NULL DEFAULT 'pending',
  verification_json jsonb,
  CONSTRAINT insurance_recon_corrections_kind_check CHECK (
    correction_kind = ANY (
      ARRAY[
        'classification'::text,
        'financial_field'::text,
        'supersede_liability'::text,
        'exclude_from_post'::text,
        'duplicate_evidence'::text
      ]
    )
  ),
  CONSTRAINT insurance_recon_corrections_verification_check CHECK (
    verification_status = ANY (ARRAY['pending'::text, 'verified'::text, 'rejected'::text])
  ),
  CONSTRAINT insurance_recon_corrections_idempotency_key_key UNIQUE (idempotency_key)
);

COMMENT ON TABLE public.insurance_recon_corrections IS
  'E1: Append-only human or MCP corrections; ties to closed-loop verification contracts.';

CREATE OR REPLACE FUNCTION public.insurance_recon_can_correct()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT public.is_admin() OR public.has_module_modify('bodyshop_recovery');
$$;

CREATE OR REPLACE FUNCTION public.apply_insurance_recon_correction(p jsonb)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_id bigint;
  v_key text;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.insurance_recon_can_correct() THEN
    RAISE EXCEPTION 'insurance_recon correction forbidden' USING ERRCODE = '42501';
  END IF;

  v_key := nullif(btrim(p->>'idempotency_key'), '');
  IF v_key IS NULL THEN
    RAISE EXCEPTION 'idempotency_key required';
  END IF;

  INSERT INTO public.insurance_recon_corrections (
    target_event_id,
    correction_kind,
    supersedes_event_id,
    payload_before,
    payload_after,
    reason,
    evidence_ref,
    idempotency_key
  )
  VALUES (
    (p->>'target_event_id')::bigint,
    p->>'correction_kind',
    nullif(p->>'supersedes_event_id', '')::bigint,
    COALESCE(p->'payload_before', '{}'::jsonb),
    COALESCE(p->'payload_after', '{}'::jsonb),
    COALESCE(p->>'reason', ''),
    p->>'evidence_ref',
    v_key
  )
  ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    SELECT id INTO v_id FROM public.insurance_recon_corrections WHERE idempotency_key = v_key;
  END IF;

  RETURN v_id;
END;
$$;