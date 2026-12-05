-- BODYSHOP-INS-RECON-001 Phase 2 local development scaffold (P2–P8).
-- DO NOT apply to production until explicit activation approval per phase.
-- Reuses sum_insurance_recon_effective_component, refresh_insurance_recon_match, ingest hooks.

-- P2: traceable historical payment component classification (evidence-backed).
CREATE TABLE IF NOT EXISTS public.insurance_recon_payment_component_classifications (
  id bigserial PRIMARY KEY,
  event_id bigint NOT NULL REFERENCES public.insurance_recon_events (id) ON DELETE CASCADE,
  match_key text NOT NULL,
  inferred_component text NOT NULL,
  confidence text NOT NULL DEFAULT 'review',
  rule_id text NOT NULL,
  evidence_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (event_id, rule_id)
);

COMMENT ON TABLE public.insurance_recon_payment_component_classifications IS
  'P2 dev: audit trail for GST/Main/combined classification; source events unchanged.';

-- P3: liability version graph (original / revised DO, supersession).
CREATE TABLE IF NOT EXISTS public.insurance_recon_liability_versions (
  id bigserial PRIMARY KEY,
  match_key text NOT NULL,
  source_event_id bigint NOT NULL REFERENCES public.insurance_recon_events (id) ON DELETE CASCADE,
  liability_inr numeric(14,2) NOT NULL,
  version_kind text NOT NULL CHECK (version_kind IN ('original_do', 'revised_do', 'authorization')),
  supersedes_version_id bigint REFERENCES public.insurance_recon_liability_versions (id),
  evidence_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  effective_status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS insurance_recon_liability_versions_match_key_idx
  ON public.insurance_recon_liability_versions (match_key) WHERE effective_status = 'active';

-- P4 preview RPC: created in DBL-0143+ as gated outstanding_authoritative (no change to existing sum/refresh here).

-- P7: Accounts approval audit (server-side gate; no caller-supplied boolean).
CREATE TABLE IF NOT EXISTS public.insurance_recon_accounts_approvals (
  id bigserial PRIMARY KEY,
  match_key text NOT NULL,
  approved_by uuid NOT NULL,
  approval_kind text NOT NULL,
  record_version integer,
  evidence_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.insurance_recon_accounts_approvals IS
  'P7 dev: genuine Accounts authorization history; Dot correct remains disabled.';