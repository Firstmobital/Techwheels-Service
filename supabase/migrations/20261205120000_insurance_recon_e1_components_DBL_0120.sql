-- BODYSHOP-INS-RECON-001 E1 / DBL-0120 — payment component + field semantics (backward compatible)
--
-- Backward compatibility:
-- - All new columns NULLABLE with safe defaults
-- - ingest_insurance_recon_event unchanged behavior when new keys omitted
-- - Matcher v2 continues until feature flag enables v3

ALTER TABLE public.insurance_recon_events
  ADD COLUMN IF NOT EXISTS payment_component text,
  ADD COLUMN IF NOT EXISTS liability_amount_inr numeric(14,2),
  ADD COLUMN IF NOT EXISTS gross_advised_inr numeric(14,2),
  ADD COLUMN IF NOT EXISTS net_advised_inr numeric(14,2),
  ADD COLUMN IF NOT EXISTS record_version smallint NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS effective_status text NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS supersedes_event_id bigint REFERENCES public.insurance_recon_events (id),
  ADD COLUMN IF NOT EXISTS idempotency_key text,
  ADD COLUMN IF NOT EXISTS source_email_date date,
  ADD COLUMN IF NOT EXISTS verification_json jsonb;

COMMENT ON COLUMN public.insurance_recon_events.payment_component IS
  'E1: MAIN | GST_ONLY | TDS_ONLY | LIABILITY | OTHER — drives matcher v3 channel sums.';

COMMENT ON COLUMN public.insurance_recon_events.liability_amount_inr IS
  'E1: Authorised liability (DO) before TDS; parallels do_amount_inr for insurance_do events.';

COMMENT ON COLUMN public.insurance_recon_events.net_advised_inr IS
  'E1: Insurer-stated net remittance; may differ from net_inr when net_inr stores MAIN base.';

COMMENT ON COLUMN public.insurance_recon_events.gross_advised_inr IS
  'E1: Pre-deduction gross where disclosed separately from net_inr.';

COMMENT ON COLUMN public.insurance_recon_events.effective_status IS
  'E1: active | superseded | corrected — original rows preserved.';

ALTER TABLE public.insurance_recon_events
  DROP CONSTRAINT IF EXISTS insurance_recon_events_payment_component_check;

ALTER TABLE public.insurance_recon_events
  ADD CONSTRAINT insurance_recon_events_payment_component_check CHECK (
    payment_component IS NULL
    OR payment_component = ANY (
      ARRAY['MAIN'::text, 'GST_ONLY'::text, 'TDS_ONLY'::text, 'LIABILITY'::text, 'OTHER'::text]
    )
  );

ALTER TABLE public.insurance_recon_events
  DROP CONSTRAINT IF EXISTS insurance_recon_events_effective_status_check;

ALTER TABLE public.insurance_recon_events
  ADD CONSTRAINT insurance_recon_events_effective_status_check CHECK (
    effective_status = ANY (ARRAY['active'::text, 'superseded'::text, 'corrected'::text])
  );

CREATE UNIQUE INDEX IF NOT EXISTS idx_insurance_recon_events_idempotency_key
  ON public.insurance_recon_events (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_insurance_recon_events_effective_match
  ON public.insurance_recon_events (match_key, effective_status)
  WHERE effective_status = 'active';

-- Optional ingest v2: map legacy columns when payment_component omitted
CREATE OR REPLACE FUNCTION public.insurance_recon_infer_payment_component(
  p_event_type text,
  p_net numeric,
  p_gst numeric,
  p_excluded boolean
)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_event_type = 'insurance_do' THEN 'LIABILITY'
    WHEN p_event_type = 'exception' THEN 'OTHER'
    WHEN COALESCE(p_gst, 0) > 0.01
      AND abs(COALESCE(p_net, 0) - COALESCE(p_gst, 0)) <= 0.02 THEN 'GST_ONLY'
    WHEN COALESCE(p_excluded, false) THEN 'OTHER'
    ELSE 'MAIN'
  END;
$$;