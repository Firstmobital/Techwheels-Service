-- Insurance Renewal Accounts (IRA) — standalone edition, WITHOUT bank reconciliation and Payment Inbox sync.
-- Renewal entries, payment receipts (evidence) verified by hand by accounts, discounts on balance
-- (auto-approved up to ira_settings.discount_auto_approve_pct % of premium), refunds, audit trail.
--
-- Access (Admin → Modules):
--   insurance_renewal_accounts       view  = open the module; salesperson sees only own cases
--                                    modify = create entries, upload proofs, request refunds/discounts
--   ira_accounts                     Accounts executive: verify / reject receipts, direct and cash receipts,
--                                    record refund payments
--   ira_accounts_manager             Un-verify receipts, verify and reverse refund payments, reopen cases
--   ira_insurance_manager            Approve refunds and discounts, change owner, cancel cases
--   finance_all_branches (existing)  staff see every branch; otherwise only their own location
--
-- "Verified" means an accounts person (not the one who entered the receipt) checked it against the bank,
-- the insurer portal or the cash book and marked it verified. There is no bank statement import or matching.
--
-- All writes go through SECURITY DEFINER RPCs (ira_*). Tables are read-only to clients (RLS).
-- Money is numeric(14,2). Financial rows are never deleted: they are rejected, cancelled or reversed.
-- Needs from the host database: see 00_host_prerequisites.sql (is_admin, has_module_view, has_module_modify,
-- my_employee_code, employee_master, modules, vehicles, pg_trgm in schema extensions).

BEGIN;

-- ---------------------------------------------------------------------------
-- Modules
-- ---------------------------------------------------------------------------
SELECT setval(pg_get_serial_sequence('public.modules', 'id'), (SELECT COALESCE(MAX(id), 1) FROM public.modules));

INSERT INTO public.modules (name, label, description, icon, route, sort_order, is_active) VALUES
  ('insurance_renewal_accounts', 'Insurance Renewal Accounts', 'Renewal entries, payment verification, discounts, refunds and reports', 'shield', '/insurance-renewal-accounts', 35, true),
  ('ira_accounts', 'IRA: Accounts executive', 'Insurance Renewal Accounts — verify receipts, direct/cash receipts, record refunds', null, null, 35, true),
  ('ira_accounts_manager', 'IRA: Accounts manager', 'Insurance Renewal Accounts — un-verify receipts, verify refunds, reopen cases', null, null, 35, true),
  ('ira_insurance_manager', 'IRA: Insurance manager', 'Insurance Renewal Accounts — approve refunds/discounts, change owner, cancel', null, null, 35, true)
ON CONFLICT (name) DO UPDATE SET label = EXCLUDED.label, description = EXCLUDED.description,
  route = EXCLUDED.route, is_active = true;

-- ---------------------------------------------------------------------------
-- Role helpers
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ira_is_accounts() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.is_admin() OR public.has_module_view('ira_accounts') OR public.has_module_view('ira_accounts_manager');
$$;
CREATE OR REPLACE FUNCTION public.ira_is_accounts_manager() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.is_admin() OR public.has_module_view('ira_accounts_manager');
$$;
CREATE OR REPLACE FUNCTION public.ira_is_insurance_manager() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.is_admin() OR public.has_module_view('ira_insurance_manager');
$$;
CREATE OR REPLACE FUNCTION public.ira_is_staff() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.ira_is_accounts() OR public.ira_is_insurance_manager();
$$;
CREATE OR REPLACE FUNCTION public.ira_can_enter() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.is_admin() OR public.has_module_modify('insurance_renewal_accounts') OR public.ira_is_staff();
$$;
CREATE OR REPLACE FUNCTION public.ira_my_branch() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT em.location FROM public.employee_master em WHERE em.employee_code = public.my_employee_code() LIMIT 1;
$$;
CREATE OR REPLACE FUNCTION public.ira_all_branches() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.is_admin() OR public.has_module_view('finance_all_branches');
$$;
-- Row visibility for a case
CREATE OR REPLACE FUNCTION public.ira_can_see(p_owner text, p_created_by uuid, p_branch text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT
    (public.ira_is_staff() AND (public.ira_all_branches() OR p_branch = public.ira_my_branch()))
    OR (public.has_module_view('insurance_renewal_accounts')
        AND ((p_owner IS NOT NULL AND p_owner = public.my_employee_code()) OR p_created_by = auth.uid()));
$$;

CREATE OR REPLACE FUNCTION public.ira_norm(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT NULLIF(upper(regexp_replace(coalesce(p, ''), '[^A-Za-z0-9]', '', 'g')), '');
$$;

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ira_settings (
  id                    integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  -- a discount is approved at once while the case's total discount stays within this % of the premium (0 = off)
  discount_auto_approve_pct numeric(5,2) NOT NULL DEFAULT 10 CHECK (discount_auto_approve_pct >= 0 AND discount_auto_approve_pct <= 100),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by            uuid
);
INSERT INTO public.ira_settings (id) VALUES (1) ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------
-- Import batches (bulk policy reports)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ira_import_batches (
  id            bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  kind          text NOT NULL CHECK (kind IN ('policy_report', 'historical_policies')),
  file_name     text,
  file_sha256   text,
  counts        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by    uuid DEFAULT auth.uid(),
  created_by_employee_code text DEFAULT public.my_employee_code(),
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Renewals
-- ---------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS public.ira_renewal_no_seq;

CREATE TABLE IF NOT EXISTS public.ira_renewals (
  id                 bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  renewal_no         text NOT NULL UNIQUE DEFAULT ('IR-' || to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYMM') || '-' || lpad(nextval('public.ira_renewal_no_seq')::text, 5, '0')),
  source             text NOT NULL DEFAULT 'upload' CHECK (source IN ('upload', 'manual', 'policy_report', 'historical')),
  status             text NOT NULL DEFAULT 'submitted' CHECK (status IN ('draft', 'submitted', 'closed', 'cancelled', 'replaced')),
  -- policy
  insurer_name       text,
  insurer_key        text GENERATED ALWAYS AS (public.ira_norm(insurer_name)) STORED,
  policy_no          text,
  policy_no_norm     text GENERATED ALWAYS AS (public.ira_norm(policy_no)) STORED,
  previous_policy_no text,
  policy_type        text,
  cover_type         text,
  proposal_type      text,
  issue_date         date,
  start_date         date,
  expiry_date        date,
  -- customer / vehicle
  customer_name      text,
  mobile             text,
  email              text,
  address            text,
  reg_no             text,
  reg_no_norm        text GENERATED ALWAYS AS (public.ira_norm(reg_no)) STORED,
  chassis_no         text,
  chassis_norm       text GENERATED ALWAYS AS (public.ira_norm(chassis_no)) STORED,
  engine_no          text,
  make               text,
  model              text,
  variant            text,
  fuel_type          text,
  mfg_year           integer,
  -- premium
  idv                numeric(14,2),
  od_premium         numeric(14,2),
  tp_premium         numeric(14,2),
  pa_premium         numeric(14,2),
  addon_premium      numeric(14,2),
  ncb_percent        numeric(6,2),
  ncb_amount         numeric(14,2),
  other_discount     numeric(14,2),
  od_discount_percent numeric(6,2),
  net_premium        numeric(14,2),
  cgst               numeric(14,2),
  sgst               numeric(14,2),
  igst               numeric(14,2),
  total_gst          numeric(14,2),
  gross_premium      numeric(14,2) CHECK (gross_premium IS NULL OR gross_premium >= 0),
  expected_collection numeric(14,2) CHECK (expected_collection IS NULL OR expected_collection >= 0),
  premium_paid_to_insurer numeric(14,2) CHECK (premium_paid_to_insurer IS NULL OR premium_paid_to_insurer >= 0),
  insurer_payment_mode text,
  insurer_payment_ref text,
  -- ownership
  owner_employee_code text,
  owner_employee_name text,
  posp_name          text,
  branch             text,
  -- extraction
  extraction_status  text NOT NULL DEFAULT 'not_needed' CHECK (extraction_status IN ('not_needed', 'uploaded', 'processing', 'extracted', 'review_required', 'failed', 'verified')),
  review_notes       text,
  -- lifecycle
  replaces_id        bigint REFERENCES public.ira_renewals(id),
  cancel_reason      text,
  closed_at          timestamptz,
  closed_by          uuid,
  import_batch_id    bigint REFERENCES public.ira_import_batches(id),
  raw                jsonb,
  created_by         uuid DEFAULT auth.uid(),
  created_by_employee_code text DEFAULT public.my_employee_code(),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         uuid,
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ira_renewals_policy_uq ON public.ira_renewals (insurer_key, policy_no_norm)
  WHERE policy_no_norm IS NOT NULL AND status NOT IN ('cancelled', 'replaced');
CREATE INDEX IF NOT EXISTS ira_renewals_chassis_idx ON public.ira_renewals (chassis_norm);
CREATE INDEX IF NOT EXISTS ira_renewals_reg_idx ON public.ira_renewals (reg_no_norm);
CREATE INDEX IF NOT EXISTS ira_renewals_owner_idx ON public.ira_renewals (owner_employee_code);
CREATE INDEX IF NOT EXISTS ira_renewals_issue_idx ON public.ira_renewals (issue_date);
CREATE INDEX IF NOT EXISTS ira_renewals_name_trgm ON public.ira_renewals USING gin (customer_name extensions.gin_trgm_ops);

-- ---------------------------------------------------------------------------
-- Documents (policy PDFs, payment proofs, refund proofs) — private storage bucket ira-documents
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ira_documents (
  id             bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  renewal_id     bigint REFERENCES public.ira_renewals(id),
  kind           text NOT NULL CHECK (kind IN ('policy', 'payment_proof', 'refund_proof', 'bank_details', 'other')),
  storage_path   text NOT NULL UNIQUE,
  file_name      text,
  mime_type      text,
  size_bytes     bigint,
  sha256         text,
  extraction_status text NOT NULL DEFAULT 'uploaded' CHECK (extraction_status IN ('uploaded', 'processing', 'extracted', 'review_required', 'failed', 'verified', 'not_needed')),
  extraction_provider text,
  extracted      jsonb,
  extraction_confidence jsonb,
  extraction_error text,
  extraction_attempts integer NOT NULL DEFAULT 0,
  is_active      boolean NOT NULL DEFAULT true,
  uploaded_by    uuid DEFAULT auth.uid(),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ira_documents_policy_hash_uq ON public.ira_documents (sha256) WHERE kind = 'policy' AND is_active AND sha256 IS NOT NULL;
CREATE INDEX IF NOT EXISTS ira_documents_renewal_idx ON public.ira_documents (renewal_id);

-- ---------------------------------------------------------------------------
-- Payment receipts (what the salesperson reports — evidence until accounts verify it by hand)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ira_payment_claims (
  id             bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  renewal_id     bigint NOT NULL REFERENCES public.ira_renewals(id),
  amount         numeric(14,2) NOT NULL CHECK (amount > 0),
  paid_on        date,
  paid_time      text,
  mode           text CHECK (mode IS NULL OR mode IN ('UPI', 'NEFT', 'IMPS', 'RTGS', 'CARD', 'CHEQUE', 'CASH', 'DIRECT_TO_INSURER', 'OTHER')),
  utr            text,
  utr_norm       text GENERATED ALWAYS AS (public.ira_norm(utr)) STORED,
  payer_name     text,
  payer_vpa      text,
  document_id    bigint REFERENCES public.ira_documents(id),
  source         text NOT NULL DEFAULT 'manual' CHECK (source IN ('screenshot', 'manual')),
  status         text NOT NULL DEFAULT 'reported' CHECK (status IN ('reported', 'verified', 'rejected')),
  note           text,
  verified_by    uuid,
  verified_by_employee_code text,
  verified_at    timestamptz,
  verify_note    text,              -- how it was checked: bank / insurer portal / cash book reference
  reject_reason  text,
  created_by     uuid DEFAULT auth.uid(),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ira_claims_renewal_idx ON public.ira_payment_claims (renewal_id);
CREATE INDEX IF NOT EXISTS ira_claims_utr_idx ON public.ira_payment_claims (utr_norm);
CREATE INDEX IF NOT EXISTS ira_claims_open_idx ON public.ira_payment_claims (created_at) WHERE status = 'reported';
-- A case can hold many receipts (multiple screenshots / transfers), but the same UTR only once.
-- The same UTR may appear on two different cases (one transfer paying two policies).
CREATE UNIQUE INDEX IF NOT EXISTS ira_claims_case_utr_uq ON public.ira_payment_claims (renewal_id, utr_norm)
  WHERE status <> 'rejected' AND utr_norm IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Discounts on an unpaid balance
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ira_discounts (
  id            bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  renewal_id    bigint NOT NULL REFERENCES public.ira_renewals(id),
  amount        numeric(14,2) NOT NULL CHECK (amount > 0),
  discount_type text NOT NULL CHECK (discount_type IN ('dealer_borne', 'insurer_authorised', 'write_off')),
  reason        text NOT NULL CHECK (length(btrim(reason)) > 0),
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  requested_by  uuid DEFAULT auth.uid(),
  requested_by_employee_code text DEFAULT public.my_employee_code(),
  requested_at  timestamptz NOT NULL DEFAULT now(),
  decided_by    uuid,
  decided_at    timestamptz,
  decision_note text
);
CREATE INDEX IF NOT EXISTS ira_discounts_renewal_idx ON public.ira_discounts (renewal_id);

-- ---------------------------------------------------------------------------
-- Refunds
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ira_refunds (
  id              bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  renewal_id      bigint NOT NULL REFERENCES public.ira_renewals(id),
  amount_committed numeric(14,2) NOT NULL CHECK (amount_committed > 0),
  refund_type     text NOT NULL CHECK (refund_type IN ('insurer_discount', 'excess_payment', 'other_permitted')),
  reason          text NOT NULL CHECK (length(btrim(reason)) > 0),
  status          text NOT NULL DEFAULT 'committed' CHECK (status IN ('committed', 'approved', 'rejected', 'paid', 'completed', 'cancelled')),
  approved_amount numeric(14,2) CHECK (approved_amount IS NULL OR approved_amount > 0),
  beneficiary_name text,
  account_no      text,
  ifsc            text,
  bank_name       text,
  upi_id          text,
  beneficiary_is_customer boolean,
  bank_proof_document_id bigint REFERENCES public.ira_documents(id),
  approving_manager text,
  requested_by    uuid DEFAULT auth.uid(),
  requested_by_employee_code text DEFAULT public.my_employee_code(),
  requested_at    timestamptz NOT NULL DEFAULT now(),
  decided_by      uuid,
  decided_at      timestamptz,
  decision_note   text,
  CHECK (approved_amount IS NULL OR approved_amount <= amount_committed)
);
CREATE INDEX IF NOT EXISTS ira_refunds_renewal_idx ON public.ira_refunds (renewal_id);

CREATE TABLE IF NOT EXISTS public.ira_refund_payments (
  id              bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  refund_id       bigint NOT NULL REFERENCES public.ira_refunds(id),
  amount          numeric(14,2) NOT NULL CHECK (amount > 0),
  paid_on         date NOT NULL,
  paid_from       text,              -- our bank account the refund was paid from (free text)
  utr             text,
  utr_norm        text GENERATED ALWAYS AS (public.ira_norm(utr)) STORED,
  document_id     bigint REFERENCES public.ira_documents(id),
  status          text NOT NULL DEFAULT 'recorded' CHECK (status IN ('recorded', 'verified', 'reversed')),
  processed_by    uuid DEFAULT auth.uid(),
  processed_at    timestamptz NOT NULL DEFAULT now(),
  verified_by     uuid,
  verified_at     timestamptz,
  verify_note     text,
  reverse_reason  text
);
CREATE UNIQUE INDEX IF NOT EXISTS ira_refund_pay_utr_uq ON public.ira_refund_payments (utr_norm) WHERE status <> 'reversed' AND utr_norm IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Audit log (insert-only)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ira_audit_log (
  id           bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  entity       text NOT NULL,
  entity_id    bigint,
  renewal_id   bigint,
  action       text NOT NULL,
  before       jsonb,
  after        jsonb,
  reason       text,
  actor        uuid DEFAULT auth.uid(),
  actor_employee_code text DEFAULT public.my_employee_code(),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ira_audit_renewal_idx ON public.ira_audit_log (renewal_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.ira_audit_block() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'The audit log cannot be changed'; END $$;
DROP TRIGGER IF EXISTS ira_audit_block_trg ON public.ira_audit_log;
CREATE TRIGGER ira_audit_block_trg BEFORE UPDATE OR DELETE ON public.ira_audit_log
  FOR EACH ROW EXECUTE FUNCTION public.ira_audit_block();

CREATE OR REPLACE FUNCTION public.ira_audit_trg() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_new jsonb := CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW) END;
  v_old jsonb := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) END;
  v_renewal bigint;
  v_before jsonb := NULL; v_after jsonb := NULL; k text;
BEGIN
  v_renewal := CASE TG_TABLE_NAME
    WHEN 'ira_renewals' THEN (coalesce(v_new, v_old)->>'id')::bigint
    WHEN 'ira_refund_payments' THEN (SELECT r.renewal_id FROM public.ira_refunds r WHERE r.id = (coalesce(v_new, v_old)->>'refund_id')::bigint)
    ELSE (coalesce(v_new, v_old)->>'renewal_id')::bigint END;
  IF TG_OP = 'UPDATE' THEN
    v_before := '{}'::jsonb; v_after := '{}'::jsonb;
    FOR k IN SELECT jsonb_object_keys(v_new) LOOP
      IF k NOT IN ('updated_at', 'raw', 'extracted') AND (v_new->k) IS DISTINCT FROM (v_old->k) THEN
        v_before := v_before || jsonb_build_object(k, v_old->k);
        v_after := v_after || jsonb_build_object(k, v_new->k);
      END IF;
    END LOOP;
    IF v_after = '{}'::jsonb THEN RETURN NEW; END IF;
  ELSE
    v_after := v_new - 'raw' - 'extracted'; v_before := v_old;
  END IF;
  INSERT INTO public.ira_audit_log (entity, entity_id, renewal_id, action, before, after, reason)
  VALUES (TG_TABLE_NAME, (coalesce(v_new, v_old)->>'id')::bigint, v_renewal, lower(TG_OP), v_before, v_after,
          NULLIF(current_setting('ira.reason', true), ''));
  RETURN coalesce(NEW, OLD);
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ira_renewals','ira_payment_claims','ira_discounts','ira_refunds','ira_refund_payments','ira_documents'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS ira_audit_%1$s ON public.%1$I', t);
    EXECUTE format('CREATE TRIGGER ira_audit_%1$s AFTER INSERT OR UPDATE ON public.%1$I FOR EACH ROW EXECUTE FUNCTION public.ira_audit_trg()', t);
  END LOOP;
END $$;

-- Verified financial rows are never deleted
CREATE OR REPLACE FUNCTION public.ira_no_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% rows cannot be deleted; cancel or reverse them instead', TG_TABLE_NAME; END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ira_renewals','ira_refunds','ira_refund_payments','ira_discounts','ira_payment_claims'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS ira_nodel_%1$s ON public.%1$I', t);
    EXECUTE format('CREATE TRIGGER ira_nodel_%1$s BEFORE DELETE ON public.%1$I FOR EACH ROW EXECUTE FUNCTION public.ira_no_delete()', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- Ledger view (verified money = receipts accounts marked verified)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.ira_renewal_ledger WITH (security_invoker = true) AS
WITH a AS (
  SELECT renewal_id,
    sum(amount) FILTER (WHERE coalesce(mode, '') NOT IN ('DIRECT_TO_INSURER', 'CASH')) AS bank_verified,
    sum(amount) FILTER (WHERE mode = 'DIRECT_TO_INSURER') AS direct_verified,
    sum(amount) FILTER (WHERE mode = 'CASH') AS cash_verified,
    max(verified_at) AS last_reconciled_at
  FROM public.ira_payment_claims WHERE status = 'verified' GROUP BY renewal_id
), c AS (
  SELECT renewal_id, sum(amount) AS reported, count(*) AS claims,
    count(*) FILTER (WHERE status = 'reported') AS claims_open,
    count(*) FILTER (WHERE status = 'verified') AS claims_verified
  FROM public.ira_payment_claims WHERE status <> 'rejected' GROUP BY renewal_id
), d AS (
  SELECT renewal_id,
    sum(amount) FILTER (WHERE status = 'approved') AS discount_approved,
    sum(amount) FILTER (WHERE status = 'pending') AS discount_pending
  FROM public.ira_discounts GROUP BY renewal_id
), rp AS (
  SELECT f.renewal_id,
    sum(p.amount) FILTER (WHERE p.status IN ('recorded', 'verified')) AS refund_paid,
    sum(p.amount) FILTER (WHERE p.status = 'verified') AS refund_verified
  FROM public.ira_refund_payments p JOIN public.ira_refunds f ON f.id = p.refund_id GROUP BY f.renewal_id
), rf AS (
  SELECT renewal_id,
    sum(amount_committed) FILTER (WHERE status NOT IN ('rejected', 'cancelled')) AS refund_committed,
    sum(approved_amount) FILTER (WHERE status IN ('approved', 'paid', 'completed')) AS refund_approved,
    count(*) FILTER (WHERE status = 'committed') AS refunds_pending_approval,
    min(decided_at) FILTER (WHERE status IN ('approved', 'paid')) AS refund_oldest_approval
  FROM public.ira_refunds GROUP BY renewal_id
)
SELECT r.*,
  coalesce(r.expected_collection, r.gross_premium, 0) AS expected,
  coalesce(c.reported, 0) AS reported,
  coalesce(c.claims_open, 0) AS claims_open,
  coalesce(c.claims, 0) AS claims_count,
  coalesce(c.claims_verified, 0) AS claims_verified,
  coalesce(a.bank_verified, 0) AS bank_verified,
  coalesce(a.direct_verified, 0) AS direct_verified,
  coalesce(a.cash_verified, 0) AS cash_verified,
  coalesce(a.bank_verified, 0) + coalesce(a.direct_verified, 0) + coalesce(a.cash_verified, 0) AS verified_total,
  coalesce(d.discount_approved, 0) AS discount_approved,
  coalesce(d.discount_pending, 0) AS discount_pending,
  greatest(0, coalesce(r.expected_collection, r.gross_premium, 0) - (coalesce(a.bank_verified, 0) + coalesce(a.direct_verified, 0) + coalesce(a.cash_verified, 0)) - coalesce(d.discount_approved, 0)) AS outstanding,
  greatest(0, (coalesce(a.bank_verified, 0) + coalesce(a.direct_verified, 0) + coalesce(a.cash_verified, 0)) - coalesce(r.expected_collection, r.gross_premium, 0)) AS excess,
  coalesce(rf.refund_committed, 0) AS refund_committed,
  coalesce(rf.refund_approved, 0) AS refund_approved,
  coalesce(rp.refund_paid, 0) AS refund_paid,
  coalesce(rp.refund_verified, 0) AS refund_verified,
  greatest(0, coalesce(rf.refund_approved, 0) - coalesce(rp.refund_paid, 0)) AS refund_outstanding,
  coalesce(rf.refunds_pending_approval, 0) AS refunds_pending_approval,
  rf.refund_oldest_approval,
  a.last_reconciled_at,
  CASE
    WHEN r.status IN ('cancelled', 'replaced') THEN r.status
    WHEN r.status = 'closed' THEN 'closed'
    WHEN coalesce(a.bank_verified, 0) + coalesce(a.direct_verified, 0) + coalesce(a.cash_verified, 0) = 0 AND coalesce(c.reported, 0) > 0 THEN 'reported_unverified'
    WHEN coalesce(a.bank_verified, 0) + coalesce(a.direct_verified, 0) + coalesce(a.cash_verified, 0) = 0 THEN 'payment_pending'
    WHEN greatest(0, coalesce(r.expected_collection, r.gross_premium, 0) - (coalesce(a.bank_verified, 0) + coalesce(a.direct_verified, 0) + coalesce(a.cash_verified, 0)) - coalesce(d.discount_approved, 0)) > 0 THEN 'partial'
    ELSE 'reconciled'
  END AS recon_status,
  (current_date - coalesce(r.issue_date, r.created_at::date)) AS pending_days
FROM public.ira_renewals r
LEFT JOIN a ON a.renewal_id = r.id
LEFT JOIN c ON c.renewal_id = r.id
LEFT JOIN d ON d.renewal_id = r.id
LEFT JOIN rf ON rf.renewal_id = r.id
LEFT JOIN rp ON rp.renewal_id = r.id;

-- ---------------------------------------------------------------------------
-- RLS: read-only to clients; all writes via RPC
-- ---------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ira_settings','ira_import_batches','ira_renewals','ira_documents','ira_payment_claims',
    'ira_discounts','ira_refunds','ira_refund_payments','ira_audit_log'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated', t);
  END LOOP;
END $$;

DROP POLICY IF EXISTS ira_settings_read ON public.ira_settings;
CREATE POLICY ira_settings_read ON public.ira_settings FOR SELECT TO authenticated USING (public.has_module_view('insurance_renewal_accounts') OR public.ira_is_staff());
DROP POLICY IF EXISTS ira_batches_read ON public.ira_import_batches;
CREATE POLICY ira_batches_read ON public.ira_import_batches FOR SELECT TO authenticated USING (public.ira_is_staff() OR created_by = auth.uid());
DROP POLICY IF EXISTS ira_renewals_read ON public.ira_renewals;
CREATE POLICY ira_renewals_read ON public.ira_renewals FOR SELECT TO authenticated USING (public.ira_can_see(owner_employee_code, created_by, branch));

DROP POLICY IF EXISTS ira_documents_read ON public.ira_documents;
CREATE POLICY ira_documents_read ON public.ira_documents FOR SELECT TO authenticated USING (
  uploaded_by = auth.uid() OR (renewal_id IS NULL AND public.ira_is_staff())
  OR EXISTS (SELECT 1 FROM public.ira_renewals r WHERE r.id = renewal_id AND public.ira_can_see(r.owner_employee_code, r.created_by, r.branch)));
DROP POLICY IF EXISTS ira_claims_read ON public.ira_payment_claims;
CREATE POLICY ira_claims_read ON public.ira_payment_claims FOR SELECT TO authenticated USING (
  EXISTS (SELECT 1 FROM public.ira_renewals r WHERE r.id = renewal_id AND public.ira_can_see(r.owner_employee_code, r.created_by, r.branch)));
DROP POLICY IF EXISTS ira_discounts_read ON public.ira_discounts;
CREATE POLICY ira_discounts_read ON public.ira_discounts FOR SELECT TO authenticated USING (
  EXISTS (SELECT 1 FROM public.ira_renewals r WHERE r.id = renewal_id AND public.ira_can_see(r.owner_employee_code, r.created_by, r.branch)));
DROP POLICY IF EXISTS ira_refunds_read ON public.ira_refunds;
CREATE POLICY ira_refunds_read ON public.ira_refunds FOR SELECT TO authenticated USING (
  EXISTS (SELECT 1 FROM public.ira_renewals r WHERE r.id = renewal_id AND public.ira_can_see(r.owner_employee_code, r.created_by, r.branch)));
DROP POLICY IF EXISTS ira_refund_pay_read ON public.ira_refund_payments;
CREATE POLICY ira_refund_pay_read ON public.ira_refund_payments FOR SELECT TO authenticated USING (
  EXISTS (SELECT 1 FROM public.ira_refunds f JOIN public.ira_renewals r ON r.id = f.renewal_id
          WHERE f.id = refund_id AND public.ira_can_see(r.owner_employee_code, r.created_by, r.branch)));
DROP POLICY IF EXISTS ira_audit_read ON public.ira_audit_log;
CREATE POLICY ira_audit_read ON public.ira_audit_log FOR SELECT TO authenticated USING (
  (renewal_id IS NULL AND public.ira_is_staff())
  OR EXISTS (SELECT 1 FROM public.ira_renewals r WHERE r.id = renewal_id AND public.ira_can_see(r.owner_employee_code, r.created_by, r.branch)));

REVOKE ALL ON public.ira_renewal_ledger FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ira_renewal_ledger TO authenticated;
REVOKE ALL ON SEQUENCE public.ira_renewal_no_seq FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Storage: private bucket, files under <auth.uid()>/...
-- ---------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit)
VALUES ('ira-documents', 'ira-documents', false, 20971520)
ON CONFLICT (id) DO UPDATE SET public = false;

DROP POLICY IF EXISTS ira_docs_insert ON storage.objects;
CREATE POLICY ira_docs_insert ON storage.objects FOR INSERT TO authenticated WITH CHECK (
  bucket_id = 'ira-documents' AND (storage.foldername(name))[1] = auth.uid()::text
  AND (public.has_module_view('insurance_renewal_accounts') OR public.ira_is_staff()));
DROP POLICY IF EXISTS ira_docs_select ON storage.objects;
CREATE POLICY ira_docs_select ON storage.objects FOR SELECT TO authenticated USING (
  bucket_id = 'ira-documents' AND (
    (storage.foldername(name))[1] = auth.uid()::text
    OR EXISTS (SELECT 1 FROM public.ira_documents d WHERE d.storage_path = name AND d.renewal_id IS NULL AND public.ira_is_staff())
    OR EXISTS (SELECT 1 FROM public.ira_documents d JOIN public.ira_renewals r ON r.id = d.renewal_id
               WHERE d.storage_path = name AND public.ira_can_see(r.owner_employee_code, r.created_by, r.branch))));

-- ---------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ira_set_reason(p text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('ira.reason', coalesce(p, ''), true);
$$;

CREATE OR REPLACE FUNCTION public.ira_num(p jsonb, k text) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p ? k AND nullif(btrim(p->>k), '') IS NOT NULL
    THEN nullif(regexp_replace(p->>k, '[^0-9.\-]', '', 'g'), '')::numeric ELSE NULL END;
$$;
CREATE OR REPLACE FUNCTION public.ira_txt(p jsonb, k text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT nullif(btrim(p->>k), '');
$$;
CREATE OR REPLACE FUNCTION public.ira_date(p jsonb, k text) RETURNS date LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE v text := nullif(btrim(p->>k), '');
BEGIN
  -- Explicit formats only (never rely on the server DateStyle): ISO, DD-Mon-YY(YY), DD/MM/YYYY (also - or .)
  IF v IS NULL THEN RETURN NULL; END IF;
  BEGIN
    IF v ~ '^\d{4}-\d{2}-\d{2}' THEN RETURN to_date(left(v, 10), 'YYYY-MM-DD'); END IF;
    IF v ~ '^\d{1,2}[-/ ][A-Za-z]{3}[-/ ]\d{4}$' THEN RETURN to_date(regexp_replace(v, '[/ ]', '-', 'g'), 'DD-Mon-YYYY'); END IF;
    IF v ~ '^\d{1,2}[-/ ][A-Za-z]{3}[-/ ]\d{2}$' THEN RETURN to_date(regexp_replace(v, '[/ ]', '-', 'g'), 'DD-Mon-YY'); END IF;
    IF v ~ '^\d{1,2}[-/.]\d{1,2}[-/.]\d{4}$' THEN RETURN to_date(regexp_replace(v, '[-.]', '/', 'g'), 'DD/MM/YYYY'); END IF;
  EXCEPTION WHEN others THEN RETURN NULL;
  END;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.ira_employee_name(p_code text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT employee_name FROM public.employee_master WHERE employee_code = p_code LIMIT 1;
$$;
CREATE OR REPLACE FUNCTION public.ira_employee_branch(p_code text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT location FROM public.employee_master WHERE employee_code = p_code LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.ira_assert(p_ok boolean, p_msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF NOT coalesce(p_ok, false) THEN RAISE EXCEPTION '%', p_msg USING ERRCODE = '42501'; END IF; END $$;

-- Lock a case and check the caller may act on it (branch scope)
CREATE OR REPLACE FUNCTION public.ira_lock_case(p_id bigint) RETURNS public.ira_renewals
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.ira_renewals;
BEGIN
  SELECT * INTO r FROM public.ira_renewals WHERE id = p_id FOR UPDATE;
  PERFORM public.ira_assert(FOUND AND public.ira_can_see(r.owner_employee_code, r.created_by, r.branch), 'Case not found');
  RETURN r;
END $$;

-- Find an existing live renewal for the same policy
CREATE OR REPLACE FUNCTION public.ira_find_policy(p_insurer text, p_policy text) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT id FROM public.ira_renewals
  WHERE insurer_key = public.ira_norm(p_insurer) AND policy_no_norm = public.ira_norm(p_policy)
    AND status NOT IN ('cancelled', 'replaced') LIMIT 1;
$$;

-- ---------------------------------------------------------------------------
-- RPC: attach a document (dedupe policy files by SHA-256)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ira_attach_document(p_kind text, p_storage_path text, p_file_name text, p_mime text,
  p_size bigint, p_sha256 text, p_renewal_id bigint DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id bigint; v_dup record;
BEGIN
  PERFORM public.ira_assert(public.ira_can_enter(), 'Not allowed to upload in Insurance Renewal Accounts');
  PERFORM public.ira_assert(split_part(p_storage_path, '/', 1) = auth.uid()::text, 'Invalid storage path');
  IF p_kind = 'policy' AND p_sha256 IS NOT NULL THEN
    SELECT d.id, d.renewal_id, r.renewal_no INTO v_dup FROM public.ira_documents d LEFT JOIN public.ira_renewals r ON r.id = d.renewal_id
    WHERE d.kind = 'policy' AND d.is_active AND d.sha256 = p_sha256 LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object('duplicate', true, 'document_id', v_dup.id, 'renewal_id', v_dup.renewal_id, 'renewal_no', v_dup.renewal_no);
    END IF;
  END IF;
  IF p_renewal_id IS NOT NULL THEN
    PERFORM public.ira_assert(EXISTS (SELECT 1 FROM public.ira_renewals r WHERE r.id = p_renewal_id
      AND public.ira_can_see(r.owner_employee_code, r.created_by, r.branch)), 'Case not found');
  END IF;
  INSERT INTO public.ira_documents (renewal_id, kind, storage_path, file_name, mime_type, size_bytes, sha256,
    extraction_status)
  VALUES (p_renewal_id, p_kind, p_storage_path, p_file_name, p_mime, p_size, p_sha256,
    CASE WHEN p_kind IN ('policy', 'payment_proof') THEN 'uploaded' ELSE 'not_needed' END)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('duplicate', false, 'document_id', v_id);
END $$;

-- Before upload: is this exact policy file already in the system? (no write)
CREATE OR REPLACE FUNCTION public.ira_check_policy_hash(p_sha256 text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v record;
BEGIN
  PERFORM public.ira_assert(public.ira_can_enter(), 'Not allowed');
  SELECT d.id, d.renewal_id, r.renewal_no INTO v FROM public.ira_documents d LEFT JOIN public.ira_renewals r ON r.id = d.renewal_id
  WHERE d.kind = 'policy' AND d.is_active AND d.sha256 = p_sha256 LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('duplicate', false); END IF;
  RETURN jsonb_build_object('duplicate', true, 'document_id', v.id, 'renewal_id', v.renewal_id, 'renewal_no', v.renewal_no);
END $$;

-- ---------------------------------------------------------------------------
-- RPC: create / submit a renewal (single entry). Returns existing case on duplicates.
-- p: policy + customer + vehicle + premium fields, owner_employee_code (managers only),
--    policy_document_id, claims: [{amount, paid_on, mode, utr, payer_name, payer_vpa, document_id, source}],
--    refund: {amount, refund_type, reason, approving_manager, beneficiary...}
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ira_submit_renewal(p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_existing bigint; v_id bigint; v_owner text; v_claim jsonb; v_ref jsonb; v_doc bigint; v_no text;
  v_same_chassis jsonb;
BEGIN
  PERFORM public.ira_assert(public.ira_can_enter(), 'Not allowed to create insurance renewal entries');
  PERFORM public.ira_assert(public.ira_txt(p, 'insurer_name') IS NOT NULL AND public.ira_txt(p, 'policy_no') IS NOT NULL,
    'Insurance company and policy number are required');
  PERFORM public.ira_assert(coalesce(public.ira_num(p, 'gross_premium'), 0) > 0, 'Gross premium is required');
  v_existing := public.ira_find_policy(public.ira_txt(p, 'insurer_name'), public.ira_txt(p, 'policy_no'));
  IF v_existing IS NOT NULL THEN
    SELECT renewal_no INTO v_no FROM public.ira_renewals WHERE id = v_existing;
    RETURN jsonb_build_object('duplicate', true, 'renewal_id', v_existing, 'renewal_no', v_no);
  END IF;

  v_owner := coalesce(CASE WHEN public.ira_is_insurance_manager() THEN public.ira_txt(p, 'owner_employee_code') END, public.my_employee_code());

  SELECT jsonb_agg(jsonb_build_object('renewal_no', renewal_no, 'policy_no', policy_no, 'start_date', start_date, 'expiry_date', expiry_date))
  INTO v_same_chassis FROM public.ira_renewals
  WHERE chassis_norm = public.ira_norm(public.ira_txt(p, 'chassis_no')) AND status NOT IN ('cancelled', 'replaced')
    AND coalesce(expiry_date, 'infinity') >= coalesce(public.ira_date(p, 'start_date'), current_date);

  PERFORM public.ira_set_reason('Created from New Insurance Entry');
  INSERT INTO public.ira_renewals (source, status, insurer_name, policy_no, previous_policy_no, policy_type, cover_type, proposal_type,
    issue_date, start_date, expiry_date, customer_name, mobile, email, address, reg_no, chassis_no, engine_no, make, model, variant,
    fuel_type, mfg_year, idv, od_premium, tp_premium, pa_premium, addon_premium, ncb_percent, ncb_amount, other_discount,
    od_discount_percent, net_premium, cgst, sgst, igst, total_gst, gross_premium, expected_collection, premium_paid_to_insurer,
    insurer_payment_mode, insurer_payment_ref, owner_employee_code, owner_employee_name, branch, extraction_status, review_notes, raw)
  VALUES (coalesce(public.ira_txt(p, 'source'), 'upload'), 'submitted', public.ira_txt(p, 'insurer_name'), public.ira_txt(p, 'policy_no'),
    public.ira_txt(p, 'previous_policy_no'), public.ira_txt(p, 'policy_type'), public.ira_txt(p, 'cover_type'), public.ira_txt(p, 'proposal_type'),
    public.ira_date(p, 'issue_date'), public.ira_date(p, 'start_date'), public.ira_date(p, 'expiry_date'),
    public.ira_txt(p, 'customer_name'), public.ira_txt(p, 'mobile'), public.ira_txt(p, 'email'), public.ira_txt(p, 'address'),
    upper(public.ira_txt(p, 'reg_no')), upper(public.ira_txt(p, 'chassis_no')), upper(public.ira_txt(p, 'engine_no')),
    public.ira_txt(p, 'make'), public.ira_txt(p, 'model'), public.ira_txt(p, 'variant'), public.ira_txt(p, 'fuel_type'),
    public.ira_num(p, 'mfg_year')::integer, public.ira_num(p, 'idv'), public.ira_num(p, 'od_premium'), public.ira_num(p, 'tp_premium'),
    public.ira_num(p, 'pa_premium'), public.ira_num(p, 'addon_premium'), public.ira_num(p, 'ncb_percent'), public.ira_num(p, 'ncb_amount'),
    public.ira_num(p, 'other_discount'), public.ira_num(p, 'od_discount_percent'), public.ira_num(p, 'net_premium'),
    public.ira_num(p, 'cgst'), public.ira_num(p, 'sgst'), public.ira_num(p, 'igst'), public.ira_num(p, 'total_gst'),
    public.ira_num(p, 'gross_premium'),
    CASE WHEN public.ira_is_insurance_manager() OR public.ira_is_accounts_manager()
         THEN coalesce(public.ira_num(p, 'expected_collection'), public.ira_num(p, 'gross_premium')) ELSE public.ira_num(p, 'gross_premium') END,
    public.ira_num(p, 'premium_paid_to_insurer'), public.ira_txt(p, 'insurer_payment_mode'), public.ira_txt(p, 'insurer_payment_ref'),
    v_owner, public.ira_employee_name(v_owner), coalesce(public.ira_employee_branch(v_owner), public.ira_my_branch()),
    coalesce(public.ira_txt(p, 'extraction_status'), 'not_needed'), public.ira_txt(p, 'review_notes'), p->'raw')
  RETURNING id, renewal_no INTO v_id, v_no;

  v_doc := public.ira_num(p, 'policy_document_id')::bigint;
  IF v_doc IS NOT NULL THEN
    UPDATE public.ira_documents SET renewal_id = v_id, updated_at = now()
    WHERE id = v_doc AND renewal_id IS NULL AND (uploaded_by = auth.uid() OR public.ira_is_staff());
  END IF;

  PERFORM public.ira_assert(NOT EXISTS (
      SELECT public.ira_norm(e->>'utr') FROM jsonb_array_elements(coalesce(p->'claims', '[]'::jsonb)) e
      WHERE public.ira_norm(e->>'utr') IS NOT NULL AND coalesce(public.ira_num(e, 'amount'), 0) > 0
      GROUP BY 1 HAVING count(*) > 1),
    'The same UTR / reference is entered on two payment receipts; remove the duplicate');
  FOR v_claim IN SELECT * FROM jsonb_array_elements(coalesce(p->'claims', '[]'::jsonb)) LOOP
    IF coalesce(public.ira_num(v_claim, 'amount'), 0) > 0 THEN
      INSERT INTO public.ira_payment_claims (renewal_id, amount, paid_on, paid_time, mode, utr, payer_name, payer_vpa, document_id, source, note)
      VALUES (v_id, public.ira_num(v_claim, 'amount'), public.ira_date(v_claim, 'paid_on'), public.ira_txt(v_claim, 'paid_time'),
        public.ira_txt(v_claim, 'mode'), public.ira_txt(v_claim, 'utr'), public.ira_txt(v_claim, 'payer_name'), public.ira_txt(v_claim, 'payer_vpa'),
        public.ira_num(v_claim, 'document_id')::bigint,
        coalesce(public.ira_txt(v_claim, 'source'), 'manual'), public.ira_txt(v_claim, 'note'));
      IF public.ira_num(v_claim, 'document_id') IS NOT NULL THEN
        UPDATE public.ira_documents SET renewal_id = v_id, updated_at = now()
        WHERE id = public.ira_num(v_claim, 'document_id')::bigint AND renewal_id IS NULL AND (uploaded_by = auth.uid() OR public.ira_is_staff());
      END IF;
    END IF;
  END LOOP;

  v_ref := p->'refund';
  IF v_ref IS NOT NULL AND coalesce(public.ira_num(v_ref, 'amount'), 0) > 0 THEN
    PERFORM public.ira_request_refund(v_id, v_ref);
  END IF;

  RETURN jsonb_build_object('duplicate', false, 'renewal_id', v_id, 'renewal_no', v_no, 'same_chassis_policies', coalesce(v_same_chassis, '[]'::jsonb));
END $$;

-- ---------------------------------------------------------------------------
-- RPC: bulk import from dealer-portal "Policy Summary Report" (rows already mapped by the client)
-- p_rows: [{row_no, insurer_name, policy_no, ..., posp_name}]; p_posp_map: {"RAUNAK JAIN": "EMP CODE", ...}
-- p_commit=false → preview only (no writes). Duplicates are skipped, never imported twice.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ira_import_policy_report(p_file_name text, p_sha256 text, p_rows jsonb, p_posp_map jsonb, p_commit boolean, p_keep_same_chassis boolean DEFAULT true)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_row jsonb; v_out jsonb := '[]'::jsonb; v_seen text[] := '{}'; v_key text; v_existing bigint; v_existing_no text;
  v_status text; v_note text; v_new int := 0; v_skip int := 0; v_look int := 0; v_bad int := 0; v_batch bigint;
  v_owner text; v_id bigint; v_gross numeric := 0; v_new_amt numeric := 0; v_chassis_count int; v_cust_found boolean;
BEGIN
  PERFORM public.ira_assert(public.ira_can_enter(), 'Not allowed to import renewals');
  PERFORM public.ira_assert(jsonb_typeof(p_rows) = 'array' AND jsonb_array_length(p_rows) <= 5000, 'Up to 5000 rows per file');
  IF p_commit THEN
    INSERT INTO public.ira_import_batches (kind, file_name, file_sha256) VALUES ('policy_report', p_file_name, p_sha256) RETURNING id INTO v_batch;
    PERFORM public.ira_set_reason('Bulk import ' || coalesce(p_file_name, ''));
  END IF;

  FOR v_row IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
    v_gross := v_gross + coalesce(public.ira_num(v_row, 'gross_premium'), 0);
    v_key := coalesce(public.ira_norm(public.ira_txt(v_row, 'insurer_name')), '') || '|' || coalesce(public.ira_norm(public.ira_txt(v_row, 'policy_no')), '');
    v_note := NULL; v_existing_no := NULL; v_id := NULL;
    IF public.ira_txt(v_row, 'policy_no') IS NULL OR public.ira_txt(v_row, 'insurer_name') IS NULL
       OR public.ira_date(v_row, 'start_date') IS NULL OR public.ira_num(v_row, 'gross_premium') IS NULL THEN
      v_status := 'invalid'; v_note := 'Missing policy no., insurer, start date or premium'; v_bad := v_bad + 1;
    ELSIF v_key = ANY (v_seen) THEN
      v_status := 'duplicate_in_file'; v_note := 'Same policy appears earlier in this file'; v_skip := v_skip + 1;
    ELSE
      v_seen := v_seen || v_key;
      v_existing := public.ira_find_policy(public.ira_txt(v_row, 'insurer_name'), public.ira_txt(v_row, 'policy_no'));
      IF v_existing IS NOT NULL THEN
        SELECT renewal_no INTO v_existing_no FROM public.ira_renewals WHERE id = v_existing;
        v_status := 'skipped'; v_note := 'Already in CRM as ' || v_existing_no; v_skip := v_skip + 1;
      ELSE
        SELECT count(*) INTO v_chassis_count FROM jsonb_array_elements(p_rows) x
          WHERE public.ira_norm(x->>'chassis_no') = public.ira_norm(v_row->>'chassis_no');
        v_chassis_count := v_chassis_count + (SELECT count(*) FROM public.ira_renewals r
          WHERE r.chassis_norm = public.ira_norm(v_row->>'chassis_no') AND r.status NOT IN ('cancelled', 'replaced')
            AND coalesce(r.expiry_date, 'infinity') >= coalesce(public.ira_date(v_row, 'start_date'), current_date))::int;
        v_cust_found := EXISTS (SELECT 1 FROM public.ira_renewals r WHERE r.chassis_norm = public.ira_norm(v_row->>'chassis_no'))
          OR EXISTS (SELECT 1 FROM public.vehicles vv WHERE public.ira_norm(vv.vin) = public.ira_norm(v_row->>'chassis_no'));
        IF v_chassis_count > 1 THEN
          v_status := 'needs_look'; v_note := 'Same chassis has another active policy'; v_look := v_look + 1;
        ELSE
          v_status := 'new'; v_note := CASE WHEN v_cust_found THEN 'Existing customer/vehicle found by chassis' ELSE 'New customer' END;
          v_new := v_new + 1;
        END IF;
        IF p_commit AND (v_status = 'new' OR (v_status = 'needs_look' AND p_keep_same_chassis)) THEN
          v_owner := CASE WHEN public.ira_is_insurance_manager() OR public.ira_is_accounts()
                          THEN coalesce(nullif(p_posp_map->>upper(btrim(coalesce(v_row->>'posp_name', ''))), ''), public.my_employee_code())
                          ELSE public.my_employee_code() END;
          INSERT INTO public.ira_renewals (source, status, insurer_name, policy_no, policy_type, cover_type, proposal_type, issue_date,
            start_date, expiry_date, customer_name, mobile, address, reg_no, chassis_no, engine_no, make, model, variant, fuel_type,
            mfg_year, idv, od_premium, tp_premium, pa_premium, addon_premium, ncb_percent, od_discount_percent, net_premium, total_gst,
            gross_premium, expected_collection, premium_paid_to_insurer, insurer_payment_mode, insurer_payment_ref,
            owner_employee_code, owner_employee_name, posp_name, branch, import_batch_id, extraction_status, raw)
          VALUES ('policy_report', 'submitted', public.ira_txt(v_row, 'insurer_name'), public.ira_txt(v_row, 'policy_no'),
            public.ira_txt(v_row, 'policy_type'), public.ira_txt(v_row, 'cover_type'), public.ira_txt(v_row, 'proposal_type'),
            public.ira_date(v_row, 'issue_date'), public.ira_date(v_row, 'start_date'), public.ira_date(v_row, 'expiry_date'),
            public.ira_txt(v_row, 'customer_name'), public.ira_txt(v_row, 'mobile'), public.ira_txt(v_row, 'address'),
            upper(public.ira_txt(v_row, 'reg_no')), upper(public.ira_txt(v_row, 'chassis_no')), upper(public.ira_txt(v_row, 'engine_no')),
            public.ira_txt(v_row, 'make'), public.ira_txt(v_row, 'model'), public.ira_txt(v_row, 'variant'), public.ira_txt(v_row, 'fuel_type'),
            public.ira_num(v_row, 'mfg_year')::integer, public.ira_num(v_row, 'idv'), public.ira_num(v_row, 'od_premium'),
            public.ira_num(v_row, 'tp_premium'), public.ira_num(v_row, 'pa_premium'), public.ira_num(v_row, 'addon_premium'),
            public.ira_num(v_row, 'ncb_percent'), public.ira_num(v_row, 'od_discount_percent'), public.ira_num(v_row, 'net_premium'),
            public.ira_num(v_row, 'total_gst'), public.ira_num(v_row, 'gross_premium'), public.ira_num(v_row, 'gross_premium'),
            CASE WHEN upper(coalesce(v_row->>'payment_generated', 'YES')) = 'YES' THEN public.ira_num(v_row, 'gross_premium') END,
            public.ira_txt(v_row, 'insurer_payment_mode'), public.ira_txt(v_row, 'insurer_payment_ref'),
            v_owner, public.ira_employee_name(v_owner), public.ira_txt(v_row, 'posp_name'), coalesce(public.ira_employee_branch(v_owner), public.ira_my_branch()),
            v_batch, 'not_needed', v_row)
          RETURNING id, renewal_no INTO v_id, v_existing_no;
          v_new_amt := v_new_amt + coalesce(public.ira_num(v_row, 'gross_premium'), 0);
        ELSIF v_status = 'new' THEN
          v_new_amt := v_new_amt + coalesce(public.ira_num(v_row, 'gross_premium'), 0);
        END IF;
      END IF;
    END IF;
    v_out := v_out || jsonb_build_object('row_no', v_row->'row_no', 'status', v_status, 'note', v_note,
      'renewal_id', v_id, 'renewal_no', v_existing_no);
  END LOOP;

  IF p_commit THEN
    UPDATE public.ira_import_batches SET counts = jsonb_build_object('rows', jsonb_array_length(p_rows), 'new', v_new, 'skipped', v_skip,
      'needs_look', v_look, 'invalid', v_bad) WHERE id = v_batch;
  END IF;
  RETURN jsonb_build_object('rows', jsonb_array_length(p_rows), 'new', v_new, 'skipped', v_skip, 'needs_look', v_look,
    'invalid', v_bad, 'gross_total', v_gross, 'new_total', v_new_amt, 'batch_id', v_batch, 'results', v_out);
END $$;

-- ---------------------------------------------------------------------------
-- RPC: update renewal fields (salesperson: own unverified case; managers/accounts: any visible)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ira_update_renewal(p_id bigint, p jsonb, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.ira_renewals; v_has_verified boolean; k text;
  allowed text[] := ARRAY['insurer_name','policy_no','previous_policy_no','policy_type','cover_type','proposal_type','issue_date','start_date',
    'expiry_date','customer_name','mobile','email','address','reg_no','chassis_no','engine_no','make','model','variant','fuel_type','mfg_year',
    'idv','od_premium','tp_premium','pa_premium','addon_premium','ncb_percent','ncb_amount','other_discount','od_discount_percent','net_premium',
    'cgst','sgst','igst','total_gst','gross_premium','expected_collection','premium_paid_to_insurer','insurer_payment_mode','insurer_payment_ref',
    'extraction_status','review_notes'];
BEGIN
  SELECT * INTO r FROM public.ira_renewals WHERE id = p_id FOR UPDATE;
  PERFORM public.ira_assert(FOUND AND public.ira_can_see(r.owner_employee_code, r.created_by, r.branch), 'Case not found');
  PERFORM public.ira_assert(r.status NOT IN ('closed', 'cancelled', 'replaced'), 'This case is closed');
  v_has_verified := EXISTS (SELECT 1 FROM public.ira_payment_claims WHERE renewal_id = p_id AND status = 'verified');
  PERFORM public.ira_assert(public.ira_is_staff() OR (public.ira_can_enter() AND NOT v_has_verified),
    'Payment is already verified on this case; ask accounts to change it');
  FOR k IN SELECT jsonb_object_keys(p) LOOP
    PERFORM public.ira_assert(k = ANY (allowed), 'Field cannot be edited: ' || k);
  END LOOP;
  PERFORM public.ira_assert(NOT (p ? 'expected_collection') OR public.ira_is_insurance_manager() OR public.ira_is_accounts_manager(),
    'Only a manager can change the amount to collect; use a discount instead');
  PERFORM public.ira_assert(NOT (p ? 'gross_premium') OR public.ira_is_staff()
    OR NOT EXISTS (SELECT 1 FROM public.ira_payment_claims WHERE renewal_id = p_id AND status <> 'rejected'),
    'Premium cannot be changed after a payment is reported; ask accounts');
  PERFORM public.ira_set_reason(p_reason);
  UPDATE public.ira_renewals SET
    insurer_name = CASE WHEN p ? 'insurer_name' THEN public.ira_txt(p, 'insurer_name') ELSE insurer_name END,
    policy_no = CASE WHEN p ? 'policy_no' THEN public.ira_txt(p, 'policy_no') ELSE policy_no END,
    previous_policy_no = CASE WHEN p ? 'previous_policy_no' THEN public.ira_txt(p, 'previous_policy_no') ELSE previous_policy_no END,
    policy_type = CASE WHEN p ? 'policy_type' THEN public.ira_txt(p, 'policy_type') ELSE policy_type END,
    cover_type = CASE WHEN p ? 'cover_type' THEN public.ira_txt(p, 'cover_type') ELSE cover_type END,
    proposal_type = CASE WHEN p ? 'proposal_type' THEN public.ira_txt(p, 'proposal_type') ELSE proposal_type END,
    issue_date = CASE WHEN p ? 'issue_date' THEN public.ira_date(p, 'issue_date') ELSE issue_date END,
    start_date = CASE WHEN p ? 'start_date' THEN public.ira_date(p, 'start_date') ELSE start_date END,
    expiry_date = CASE WHEN p ? 'expiry_date' THEN public.ira_date(p, 'expiry_date') ELSE expiry_date END,
    customer_name = CASE WHEN p ? 'customer_name' THEN public.ira_txt(p, 'customer_name') ELSE customer_name END,
    mobile = CASE WHEN p ? 'mobile' THEN public.ira_txt(p, 'mobile') ELSE mobile END,
    email = CASE WHEN p ? 'email' THEN public.ira_txt(p, 'email') ELSE email END,
    address = CASE WHEN p ? 'address' THEN public.ira_txt(p, 'address') ELSE address END,
    reg_no = CASE WHEN p ? 'reg_no' THEN upper(public.ira_txt(p, 'reg_no')) ELSE reg_no END,
    chassis_no = CASE WHEN p ? 'chassis_no' THEN upper(public.ira_txt(p, 'chassis_no')) ELSE chassis_no END,
    engine_no = CASE WHEN p ? 'engine_no' THEN upper(public.ira_txt(p, 'engine_no')) ELSE engine_no END,
    make = CASE WHEN p ? 'make' THEN public.ira_txt(p, 'make') ELSE make END,
    model = CASE WHEN p ? 'model' THEN public.ira_txt(p, 'model') ELSE model END,
    variant = CASE WHEN p ? 'variant' THEN public.ira_txt(p, 'variant') ELSE variant END,
    fuel_type = CASE WHEN p ? 'fuel_type' THEN public.ira_txt(p, 'fuel_type') ELSE fuel_type END,
    mfg_year = CASE WHEN p ? 'mfg_year' THEN public.ira_num(p, 'mfg_year')::integer ELSE mfg_year END,
    idv = CASE WHEN p ? 'idv' THEN public.ira_num(p, 'idv') ELSE idv END,
    od_premium = CASE WHEN p ? 'od_premium' THEN public.ira_num(p, 'od_premium') ELSE od_premium END,
    tp_premium = CASE WHEN p ? 'tp_premium' THEN public.ira_num(p, 'tp_premium') ELSE tp_premium END,
    pa_premium = CASE WHEN p ? 'pa_premium' THEN public.ira_num(p, 'pa_premium') ELSE pa_premium END,
    addon_premium = CASE WHEN p ? 'addon_premium' THEN public.ira_num(p, 'addon_premium') ELSE addon_premium END,
    ncb_percent = CASE WHEN p ? 'ncb_percent' THEN public.ira_num(p, 'ncb_percent') ELSE ncb_percent END,
    ncb_amount = CASE WHEN p ? 'ncb_amount' THEN public.ira_num(p, 'ncb_amount') ELSE ncb_amount END,
    other_discount = CASE WHEN p ? 'other_discount' THEN public.ira_num(p, 'other_discount') ELSE other_discount END,
    od_discount_percent = CASE WHEN p ? 'od_discount_percent' THEN public.ira_num(p, 'od_discount_percent') ELSE od_discount_percent END,
    net_premium = CASE WHEN p ? 'net_premium' THEN public.ira_num(p, 'net_premium') ELSE net_premium END,
    cgst = CASE WHEN p ? 'cgst' THEN public.ira_num(p, 'cgst') ELSE cgst END,
    sgst = CASE WHEN p ? 'sgst' THEN public.ira_num(p, 'sgst') ELSE sgst END,
    igst = CASE WHEN p ? 'igst' THEN public.ira_num(p, 'igst') ELSE igst END,
    total_gst = CASE WHEN p ? 'total_gst' THEN public.ira_num(p, 'total_gst') ELSE total_gst END,
    gross_premium = CASE WHEN p ? 'gross_premium' THEN public.ira_num(p, 'gross_premium') ELSE gross_premium END,
    expected_collection = CASE WHEN p ? 'expected_collection' THEN public.ira_num(p, 'expected_collection')
                               WHEN p ? 'gross_premium' AND expected_collection IS NOT DISTINCT FROM gross_premium THEN public.ira_num(p, 'gross_premium')
                               ELSE expected_collection END,
    premium_paid_to_insurer = CASE WHEN p ? 'premium_paid_to_insurer' THEN public.ira_num(p, 'premium_paid_to_insurer') ELSE premium_paid_to_insurer END,
    insurer_payment_mode = CASE WHEN p ? 'insurer_payment_mode' THEN public.ira_txt(p, 'insurer_payment_mode') ELSE insurer_payment_mode END,
    insurer_payment_ref = CASE WHEN p ? 'insurer_payment_ref' THEN public.ira_txt(p, 'insurer_payment_ref') ELSE insurer_payment_ref END,
    extraction_status = CASE WHEN p ? 'extraction_status' THEN public.ira_txt(p, 'extraction_status') ELSE extraction_status END,
    review_notes = CASE WHEN p ? 'review_notes' THEN public.ira_txt(p, 'review_notes') ELSE review_notes END,
    updated_by = auth.uid(), updated_at = now()
  WHERE id = p_id;
END $$;

-- Owner change (insurance manager), cancel (insurance manager), close (accounts manager)
CREATE OR REPLACE FUNCTION public.ira_set_owner(p_id bigint, p_employee_code text, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.ira_assert(public.ira_is_insurance_manager(), 'Only an insurance manager can change the owner');
  PERFORM public.ira_assert(length(btrim(coalesce(p_reason, ''))) > 0, 'Reason is required');
  PERFORM public.ira_assert(EXISTS (SELECT 1 FROM public.employee_master WHERE employee_code = p_employee_code), 'Unknown employee');
  PERFORM public.ira_lock_case(p_id);
  PERFORM public.ira_assert(public.ira_all_branches() OR public.ira_employee_branch(p_employee_code) = public.ira_my_branch(),
    'You can only assign a salesperson of your branch');
  PERFORM public.ira_set_reason(p_reason);
  UPDATE public.ira_renewals SET owner_employee_code = p_employee_code, owner_employee_name = public.ira_employee_name(p_employee_code),
    branch = coalesce(public.ira_employee_branch(p_employee_code), branch), updated_by = auth.uid(), updated_at = now()
  WHERE id = p_id;
END $$;

CREATE OR REPLACE FUNCTION public.ira_cancel_renewal(p_id bigint, p_reason text, p_replaced_by bigint DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.ira_assert(public.ira_is_insurance_manager(), 'Only an insurance manager can cancel a case');
  PERFORM public.ira_assert(length(btrim(coalesce(p_reason, ''))) > 0, 'Reason is required');
  PERFORM public.ira_lock_case(p_id);
  PERFORM public.ira_assert(NOT EXISTS (SELECT 1 FROM public.ira_refunds WHERE renewal_id = p_id AND status IN ('approved', 'paid')),
    'Cancel or complete the approved refunds first');
  PERFORM public.ira_assert(NOT EXISTS (SELECT 1 FROM public.ira_payment_claims WHERE renewal_id = p_id AND status = 'verified'),
    'Un-verify the verified payments first');
  PERFORM public.ira_set_reason(p_reason);
  UPDATE public.ira_renewals SET status = CASE WHEN p_replaced_by IS NULL THEN 'cancelled' ELSE 'replaced' END,
    cancel_reason = p_reason, updated_by = auth.uid(), updated_at = now()
  WHERE id = p_id AND status NOT IN ('cancelled', 'replaced');
  IF p_replaced_by IS NOT NULL THEN
    UPDATE public.ira_renewals SET replaces_id = p_id WHERE id = p_replaced_by;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.ira_close_renewal(p_id bigint, p_reopen boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE l record;
BEGIN
  PERFORM public.ira_assert(public.ira_is_accounts(), 'Only accounts can close a case');
  IF p_reopen THEN
    PERFORM public.ira_assert(public.ira_is_accounts_manager(), 'Only the accounts manager can reopen');
    PERFORM public.ira_lock_case(p_id);
    PERFORM public.ira_set_reason('Reopened');
    UPDATE public.ira_renewals SET status = 'submitted', closed_at = NULL, closed_by = NULL, updated_at = now() WHERE id = p_id AND status = 'closed';
    RETURN;
  END IF;
  PERFORM public.ira_lock_case(p_id);
  SELECT outstanding, refund_outstanding, refunds_pending_approval, discount_pending, refund_paid, refund_verified INTO l FROM public.ira_renewal_ledger WHERE id = p_id;
  PERFORM public.ira_assert(FOUND, 'Case not found');
  PERFORM public.ira_assert(l.outstanding = 0 AND l.refund_outstanding = 0 AND l.refunds_pending_approval = 0 AND l.discount_pending = 0
    AND l.refund_paid = l.refund_verified,
    'Cannot close: verified balance, refund or approval still pending');
  PERFORM public.ira_set_reason('Accounts closure');
  UPDATE public.ira_renewals SET status = 'closed', closed_at = now(), closed_by = auth.uid(), updated_at = now() WHERE id = p_id;
END $$;

-- ---------------------------------------------------------------------------
-- RPC: payment claims
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ira_add_payment_claim(p_renewal_id bigint, p jsonb)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.ira_renewals; v_id bigint;
BEGIN
  SELECT * INTO r FROM public.ira_renewals WHERE id = p_renewal_id;
  PERFORM public.ira_assert(FOUND AND public.ira_can_see(r.owner_employee_code, r.created_by, r.branch) AND public.ira_can_enter(), 'Case not found');
  PERFORM public.ira_assert(coalesce(public.ira_num(p, 'amount'), 0) > 0, 'Amount must be more than zero');
  PERFORM public.ira_assert(r.status NOT IN ('cancelled', 'replaced'), 'Case is cancelled');
  PERFORM public.ira_assert(public.ira_norm(public.ira_txt(p, 'utr')) IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.ira_payment_claims c WHERE c.renewal_id = p_renewal_id AND c.status <> 'rejected'
        AND c.utr_norm = public.ira_norm(public.ira_txt(p, 'utr'))),
    'This UTR / reference is already reported on this case');
  PERFORM public.ira_set_reason('Payment reported');
  INSERT INTO public.ira_payment_claims (renewal_id, amount, paid_on, paid_time, mode, utr, payer_name, payer_vpa, document_id, source, note)
  VALUES (p_renewal_id, public.ira_num(p, 'amount'), public.ira_date(p, 'paid_on'), public.ira_txt(p, 'paid_time'), public.ira_txt(p, 'mode'),
    public.ira_txt(p, 'utr'), public.ira_txt(p, 'payer_name'), public.ira_txt(p, 'payer_vpa'),
    public.ira_num(p, 'document_id')::bigint, coalesce(public.ira_txt(p, 'source'), 'manual'), public.ira_txt(p, 'note'))
  RETURNING id INTO v_id;
  IF public.ira_num(p, 'document_id') IS NOT NULL THEN
    UPDATE public.ira_documents SET renewal_id = p_renewal_id, updated_at = now()
    WHERE id = public.ira_num(p, 'document_id')::bigint AND renewal_id IS NULL AND (uploaded_by = auth.uid() OR public.ira_is_staff());
  END IF;
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION public.ira_update_payment_claim(p_claim_id bigint, p jsonb, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c public.ira_payment_claims; r public.ira_renewals;
BEGIN
  SELECT * INTO c FROM public.ira_payment_claims WHERE id = p_claim_id FOR UPDATE;
  SELECT * INTO r FROM public.ira_renewals WHERE id = c.renewal_id;
  PERFORM public.ira_assert(c.id IS NOT NULL AND public.ira_can_see(r.owner_employee_code, r.created_by, r.branch), 'Payment entry not found');
  PERFORM public.ira_assert(c.status = 'reported', 'Only an unverified receipt can be edited; ask the accounts manager to un-verify it first');
  PERFORM public.ira_assert(NOT (p ? 'status'), 'Use Verify / Reject / Un-verify to change the status');
  PERFORM public.ira_assert(public.ira_can_enter(), 'Not allowed');
  PERFORM public.ira_assert(NOT (p ? 'utr') OR public.ira_norm(public.ira_txt(p, 'utr')) IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.ira_payment_claims x WHERE x.renewal_id = c.renewal_id AND x.id <> c.id AND x.status <> 'rejected'
        AND x.utr_norm = public.ira_norm(public.ira_txt(p, 'utr'))),
    'This UTR / reference is already reported on this case');
  PERFORM public.ira_set_reason(p_reason);
  UPDATE public.ira_payment_claims SET
    amount = coalesce(public.ira_num(p, 'amount'), amount),
    paid_on = CASE WHEN p ? 'paid_on' THEN public.ira_date(p, 'paid_on') ELSE paid_on END,
    mode = CASE WHEN p ? 'mode' THEN public.ira_txt(p, 'mode') ELSE mode END,
    utr = CASE WHEN p ? 'utr' THEN public.ira_txt(p, 'utr') ELSE utr END,
    payer_name = CASE WHEN p ? 'payer_name' THEN public.ira_txt(p, 'payer_name') ELSE payer_name END,
    payer_vpa = CASE WHEN p ? 'payer_vpa' THEN public.ira_txt(p, 'payer_vpa') ELSE payer_vpa END,
    note = CASE WHEN p ? 'note' THEN public.ira_txt(p, 'note') ELSE note END,
    updated_at = now()
  WHERE id = p_claim_id;
END $$;

-- ---------------------------------------------------------------------------
-- RPC: manual verification of receipts (accounts). No bank statement, no matching.
-- ---------------------------------------------------------------------------
-- Verify a reported receipt: accounts checked it in the bank / insurer portal / cash book.
-- The person who entered the receipt cannot verify it (admins excepted).
CREATE OR REPLACE FUNCTION public.ira_verify_claim(p_claim_id bigint, p_note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c public.ira_payment_claims; r public.ira_renewals;
BEGIN
  PERFORM public.ira_assert(public.ira_is_accounts(), 'Only accounts can verify a payment');
  PERFORM public.ira_assert(length(btrim(coalesce(p_note, ''))) > 0, 'Say how you checked it (bank entry / insurer receipt / cash book reference)');
  SELECT * INTO c FROM public.ira_payment_claims WHERE id = p_claim_id FOR UPDATE;
  PERFORM public.ira_assert(FOUND AND c.status = 'reported', 'Receipt is not waiting for verification');
  r := public.ira_lock_case(c.renewal_id);
  PERFORM public.ira_assert(r.status NOT IN ('cancelled', 'replaced', 'closed'), 'Case not open');
  PERFORM public.ira_assert(c.created_by IS DISTINCT FROM auth.uid() OR public.is_admin(), 'Another person must verify a receipt you entered');
  PERFORM public.ira_set_reason(p_note);
  UPDATE public.ira_payment_claims SET status = 'verified', verified_by = auth.uid(), verified_by_employee_code = public.my_employee_code(),
    verified_at = now(), verify_note = p_note, reject_reason = NULL, updated_at = now()
  WHERE id = p_claim_id;
END $$;

-- Reject a reported receipt (wrong / failed / not received)
CREATE OR REPLACE FUNCTION public.ira_reject_claim(p_claim_id bigint, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c public.ira_payment_claims;
BEGIN
  PERFORM public.ira_assert(public.ira_is_accounts(), 'Only accounts can reject a payment');
  PERFORM public.ira_assert(length(btrim(coalesce(p_reason, ''))) > 0, 'Reason is required');
  SELECT * INTO c FROM public.ira_payment_claims WHERE id = p_claim_id FOR UPDATE;
  PERFORM public.ira_assert(FOUND AND c.status = 'reported', 'Only an unverified receipt can be rejected');
  PERFORM public.ira_lock_case(c.renewal_id);
  PERFORM public.ira_set_reason(p_reason);
  UPDATE public.ira_payment_claims SET status = 'rejected', reject_reason = p_reason, updated_at = now() WHERE id = p_claim_id;
END $$;

-- Un-verify (accounts manager): back to 'reported'; a closed case reopens
CREATE OR REPLACE FUNCTION public.ira_unverify_claim(p_claim_id bigint, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c public.ira_payment_claims;
BEGIN
  PERFORM public.ira_assert(public.ira_is_accounts_manager(), 'Only the accounts manager can un-verify a payment');
  PERFORM public.ira_assert(length(btrim(coalesce(p_reason, ''))) > 0, 'Reason is required');
  SELECT * INTO c FROM public.ira_payment_claims WHERE id = p_claim_id FOR UPDATE;
  PERFORM public.ira_assert(FOUND AND c.status = 'verified', 'Receipt is not verified');
  PERFORM public.ira_lock_case(c.renewal_id);
  PERFORM public.ira_set_reason(p_reason);
  UPDATE public.ira_payment_claims SET status = 'reported', verified_by = NULL, verified_by_employee_code = NULL, verified_at = NULL,
    verify_note = NULL, updated_at = now() WHERE id = p_claim_id;
  UPDATE public.ira_renewals SET status = 'submitted', closed_at = NULL, closed_by = NULL WHERE id = c.renewal_id AND status = 'closed';
END $$;

-- Direct-to-insurer or cash receipt entered by accounts from the insurer receipt / cash book: verified at once
CREATE OR REPLACE FUNCTION public.ira_record_direct_receipt(p_renewal_id bigint, p_kind text, p_amount numeric, p_reference text, p_note text)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id bigint;
BEGIN
  PERFORM public.ira_assert(public.ira_is_accounts(), 'Only accounts can record these receipts');
  PERFORM public.ira_assert(p_kind IN ('direct_insurer', 'cash'), 'Kind must be direct_insurer or cash');
  PERFORM public.ira_assert(coalesce(p_amount, 0) > 0, 'Amount must be more than zero');
  PERFORM public.ira_assert(length(btrim(coalesce(p_reference, ''))) > 0, 'Reference is required (insurer receipt / cash receipt no.)');
  PERFORM public.ira_assert((public.ira_lock_case(p_renewal_id)).status NOT IN ('cancelled', 'replaced', 'closed'), 'Case not open');
  PERFORM public.ira_assert(NOT EXISTS (SELECT 1 FROM public.ira_payment_claims c WHERE c.renewal_id = p_renewal_id AND c.status <> 'rejected'
      AND c.utr_norm = public.ira_norm(p_reference)), 'This reference is already on this case');
  PERFORM public.ira_set_reason(coalesce(p_note, 'Direct receipt recorded by accounts'));
  INSERT INTO public.ira_payment_claims (renewal_id, amount, paid_on, mode, utr, source, status, note,
    verified_by, verified_by_employee_code, verified_at, verify_note)
  VALUES (p_renewal_id, p_amount, current_date, CASE WHEN p_kind = 'cash' THEN 'CASH' ELSE 'DIRECT_TO_INSURER' END, p_reference, 'manual', 'verified', p_note,
    auth.uid(), public.my_employee_code(), now(), coalesce(p_note, 'Entered by accounts from ' || CASE WHEN p_kind = 'cash' THEN 'cash book' ELSE 'insurer receipt' END))
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- ---------------------------------------------------------------------------
-- Discounts on balance
-- ---------------------------------------------------------------------------
-- Auto-approve: while the case's total discount (approved + this one) is within ira_settings.discount_auto_approve_pct %
-- of the premium it is approved at once (decided_by NULL, note names the rule). Above that a manager decides.
CREATE OR REPLACE FUNCTION public.ira_request_discount(p_renewal_id bigint, p_amount numeric, p_type text, p_reason text)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE l record; v_id bigint; v_pct numeric; v_limit numeric;
BEGIN
  PERFORM public.ira_assert(public.ira_can_enter(), 'Not allowed to request a discount');
  PERFORM public.ira_assert(p_type IN ('dealer_borne', 'insurer_authorised', 'write_off'), 'Choose a discount type');
  PERFORM public.ira_assert(length(btrim(coalesce(p_reason, ''))) > 0, 'Reason is required');
  -- lock the case first so two requests at the same time cannot both fit under the auto-approve limit
  PERFORM public.ira_lock_case(p_renewal_id);
  SELECT * INTO l FROM public.ira_renewal_ledger WHERE id = p_renewal_id;
  PERFORM public.ira_assert(FOUND AND public.ira_can_see(l.owner_employee_code, l.created_by, l.branch), 'Case not found');
  PERFORM public.ira_assert(l.status NOT IN ('cancelled', 'replaced', 'closed'), 'Case not open');
  PERFORM public.ira_assert(l.verified_total > 0 OR l.reported > 0, 'A discount on balance needs a reported or verified payment');
  PERFORM public.ira_assert(coalesce(p_amount, 0) > 0 AND p_amount <= l.outstanding - l.discount_pending,
    format('Discount must be between 0 and the balance %s', l.outstanding - l.discount_pending));
  PERFORM public.ira_set_reason(p_reason);
  INSERT INTO public.ira_discounts (renewal_id, amount, discount_type, reason) VALUES (p_renewal_id, p_amount, p_type, p_reason) RETURNING id INTO v_id;

  SELECT coalesce(discount_auto_approve_pct, 0) INTO v_pct FROM public.ira_settings WHERE id = 1;
  v_limit := round(coalesce(l.expected, 0) * coalesce(v_pct, 0) / 100, 2);
  IF v_limit > 0 AND l.discount_approved + p_amount <= v_limit THEN
    PERFORM public.ira_set_reason(format('Auto-approved: total discount within %s%% of premium', v_pct));
    UPDATE public.ira_discounts SET status = 'approved', decided_by = NULL, decided_at = now(),
      decision_note = format('Auto-approved: total discount %s within %s%% of premium (%s)', l.discount_approved + p_amount, v_pct, v_limit)
    WHERE id = v_id;
  END IF;
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION public.ira_decide_discount(p_id bigint, p_approve boolean, p_note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d public.ira_discounts; l record;
BEGIN
  PERFORM public.ira_assert(public.ira_is_insurance_manager() OR public.ira_is_accounts_manager(), 'Only a manager can approve a discount');
  SELECT * INTO d FROM public.ira_discounts WHERE id = p_id FOR UPDATE;
  PERFORM public.ira_assert(FOUND AND d.status = 'pending', 'Discount is not pending');
  PERFORM public.ira_lock_case(d.renewal_id);
  PERFORM public.ira_assert(d.requested_by IS DISTINCT FROM auth.uid() OR public.is_admin(), 'Another manager must approve a discount you requested');
  IF p_approve THEN
    SELECT * INTO l FROM public.ira_renewal_ledger WHERE id = d.renewal_id;
    PERFORM public.ira_assert(l.verified_total > 0, 'Verify the customer payment before approving a discount on the balance');
    PERFORM public.ira_assert(d.amount <= l.outstanding, 'Discount is more than the current balance');
  END IF;
  PERFORM public.ira_set_reason(p_note);
  UPDATE public.ira_discounts SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END, decided_by = auth.uid(), decided_at = now(),
    decision_note = p_note WHERE id = p_id;
END $$;

CREATE OR REPLACE FUNCTION public.ira_cancel_discount(p_id bigint, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.ira_assert(public.ira_is_staff() OR EXISTS (SELECT 1 FROM public.ira_discounts WHERE id = p_id AND status = 'pending' AND requested_by = auth.uid()), 'Not allowed');
  PERFORM public.ira_lock_case((SELECT renewal_id FROM public.ira_discounts WHERE id = p_id));
  PERFORM public.ira_set_reason(p_reason);
  UPDATE public.ira_discounts SET status = 'cancelled', decided_by = auth.uid(), decided_at = now(), decision_note = p_reason
  WHERE id = p_id AND status IN ('pending', 'approved')
    AND (status = 'pending' OR public.ira_is_accounts_manager() OR public.ira_is_insurance_manager());
END $$;

-- ---------------------------------------------------------------------------
-- Refunds
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ira_request_refund(p_renewal_id bigint, p jsonb)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r public.ira_renewals; v_id bigint; v_acc text;
BEGIN
  SELECT * INTO r FROM public.ira_renewals WHERE id = p_renewal_id;
  PERFORM public.ira_assert(FOUND AND public.ira_can_see(r.owner_employee_code, r.created_by, r.branch) AND public.ira_can_enter(), 'Case not found');
  PERFORM public.ira_assert(r.status NOT IN ('cancelled', 'replaced'), 'Case is cancelled');
  PERFORM public.ira_assert(coalesce(public.ira_num(p, 'amount'), 0) > 0, 'Refund amount must be more than zero');
  PERFORM public.ira_assert(public.ira_txt(p, 'refund_type') IN ('insurer_discount', 'excess_payment', 'other_permitted'),
    'Choose a permitted refund type');
  PERFORM public.ira_assert(public.ira_txt(p, 'reason') IS NOT NULL, 'Reason is required');
  v_acc := regexp_replace(coalesce(p->>'account_no', ''), '\s', '', 'g');
  IF v_acc <> '' THEN
    PERFORM public.ira_assert(v_acc ~ '^[0-9]{6,20}$', 'Account number must be 6–20 digits');
    PERFORM public.ira_assert(upper(coalesce(p->>'ifsc', '')) ~ '^[A-Z]{4}0[A-Z0-9]{6}$', 'IFSC looks wrong (e.g. HDFC0001204)');
  END IF;
  PERFORM public.ira_set_reason('Refund requested');
  INSERT INTO public.ira_refunds (renewal_id, amount_committed, refund_type, reason, beneficiary_name, account_no, ifsc, bank_name, upi_id,
    beneficiary_is_customer, bank_proof_document_id, approving_manager)
  VALUES (p_renewal_id, public.ira_num(p, 'amount'), public.ira_txt(p, 'refund_type'), public.ira_txt(p, 'reason'),
    public.ira_txt(p, 'beneficiary_name'), nullif(v_acc, ''), upper(public.ira_txt(p, 'ifsc')), public.ira_txt(p, 'bank_name'),
    public.ira_txt(p, 'upi_id'), (p->>'beneficiary_is_customer')::boolean, public.ira_num(p, 'bank_proof_document_id')::bigint,
    public.ira_txt(p, 'approving_manager'))
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION public.ira_update_refund_bank(p_refund_id bigint, p jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE f public.ira_refunds; r public.ira_renewals; v_acc text;
BEGIN
  SELECT * INTO f FROM public.ira_refunds WHERE id = p_refund_id FOR UPDATE;
  SELECT * INTO r FROM public.ira_renewals WHERE id = f.renewal_id;
  PERFORM public.ira_assert(f.id IS NOT NULL AND public.ira_can_see(r.owner_employee_code, r.created_by, r.branch) AND public.ira_can_enter(), 'Refund not found');
  PERFORM public.ira_assert(f.status = 'committed' OR (f.status = 'approved' AND public.ira_is_insurance_manager()),
    'Bank details are locked after approval; ask the insurance manager');
  v_acc := regexp_replace(coalesce(p->>'account_no', ''), '\s', '', 'g');
  IF v_acc <> '' THEN
    PERFORM public.ira_assert(v_acc ~ '^[0-9]{6,20}$', 'Account number must be 6–20 digits');
    PERFORM public.ira_assert(upper(coalesce(p->>'ifsc', '')) ~ '^[A-Z]{4}0[A-Z0-9]{6}$', 'IFSC looks wrong');
  END IF;
  PERFORM public.ira_set_reason('Refund bank details updated');
  UPDATE public.ira_refunds SET beneficiary_name = public.ira_txt(p, 'beneficiary_name'), account_no = nullif(v_acc, ''),
    ifsc = upper(public.ira_txt(p, 'ifsc')), bank_name = public.ira_txt(p, 'bank_name'), upi_id = public.ira_txt(p, 'upi_id'),
    beneficiary_is_customer = (p->>'beneficiary_is_customer')::boolean,
    bank_proof_document_id = coalesce(public.ira_num(p, 'bank_proof_document_id')::bigint, bank_proof_document_id)
  WHERE id = p_refund_id;
END $$;

CREATE OR REPLACE FUNCTION public.ira_decide_refund(p_refund_id bigint, p_approve boolean, p_amount numeric, p_note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE f public.ira_refunds;
BEGIN
  PERFORM public.ira_assert(public.ira_is_insurance_manager(), 'Only the insurance manager can approve refunds');
  SELECT * INTO f FROM public.ira_refunds WHERE id = p_refund_id FOR UPDATE;
  PERFORM public.ira_assert(FOUND AND f.status = 'committed', 'Refund is not waiting for approval');
  PERFORM public.ira_lock_case(f.renewal_id);
  PERFORM public.ira_assert(f.requested_by IS DISTINCT FROM auth.uid() OR public.is_admin(), 'Another manager must approve a refund you requested');
  IF p_approve THEN
    PERFORM public.ira_assert(coalesce(p_amount, f.amount_committed) > 0 AND coalesce(p_amount, f.amount_committed) <= f.amount_committed,
      'Approved amount must be between 0 and the committed amount');
  END IF;
  PERFORM public.ira_set_reason(p_note);
  UPDATE public.ira_refunds SET status = CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END,
    approved_amount = CASE WHEN p_approve THEN coalesce(p_amount, f.amount_committed) END,
    decided_by = auth.uid(), decided_at = now(), decision_note = p_note WHERE id = p_refund_id;
END $$;

CREATE OR REPLACE FUNCTION public.ira_cancel_refund(p_refund_id bigint, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE f public.ira_refunds;
BEGIN
  SELECT * INTO f FROM public.ira_refunds WHERE id = p_refund_id FOR UPDATE;
  PERFORM public.ira_assert(FOUND, 'Refund not found');
  PERFORM public.ira_lock_case(f.renewal_id);
  PERFORM public.ira_assert((f.status = 'committed' AND (f.requested_by = auth.uid() OR public.ira_is_staff()))
    OR (f.status = 'approved' AND public.ira_is_insurance_manager()), 'Cannot cancel this refund');
  PERFORM public.ira_assert(NOT EXISTS (SELECT 1 FROM public.ira_refund_payments WHERE refund_id = p_refund_id AND status <> 'reversed'),
    'Refund has payments; reverse them first');
  PERFORM public.ira_set_reason(p_reason);
  UPDATE public.ira_refunds SET status = 'cancelled', decision_note = p_reason, decided_by = auth.uid(), decided_at = now() WHERE id = p_refund_id;
END $$;

-- Eligibility: customer payment verified (and for excess refunds, the excess is verified)
CREATE OR REPLACE FUNCTION public.ira_record_refund_payment(p_refund_id bigint, p jsonb)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE f public.ira_refunds; l record; v_paid numeric; v_amt numeric; v_id bigint;
BEGIN
  PERFORM public.ira_assert(public.ira_is_accounts(), 'Only accounts can record refund payments');
  SELECT * INTO f FROM public.ira_refunds WHERE id = p_refund_id FOR UPDATE;
  PERFORM public.ira_assert(FOUND AND f.status IN ('approved', 'paid'), 'Refund is not approved');
  PERFORM public.ira_assert(f.account_no IS NOT NULL OR f.upi_id IS NOT NULL, 'Customer bank details are missing');
  PERFORM public.ira_lock_case(f.renewal_id);
  SELECT * INTO l FROM public.ira_renewal_ledger WHERE id = f.renewal_id;
  PERFORM public.ira_assert(l.verified_total > 0, 'Customer payment is not verified yet');
  v_amt := public.ira_num(p, 'amount');
  -- Cumulative caps across all refunds of the case
  PERFORM public.ira_assert(coalesce(v_amt, 0) + coalesce((SELECT sum(x.amount) FROM public.ira_refund_payments x JOIN public.ira_refunds y ON y.id = x.refund_id
      WHERE y.renewal_id = f.renewal_id AND x.status <> 'reversed'), 0) <= l.verified_total,
    'Total refunds would be more than the verified payment');
  IF f.refund_type = 'excess_payment' THEN
    PERFORM public.ira_assert(coalesce(v_amt, 0) + coalesce((SELECT sum(x.amount) FROM public.ira_refund_payments x JOIN public.ira_refunds y ON y.id = x.refund_id
        WHERE y.renewal_id = f.renewal_id AND y.refund_type = 'excess_payment' AND x.status <> 'reversed'), 0) <= l.excess,
      format('Verified excess is only %s (including refunds already paid)', l.excess));
  END IF;
  SELECT coalesce(sum(amount), 0) INTO v_paid FROM public.ira_refund_payments WHERE refund_id = p_refund_id AND status <> 'reversed';
  PERFORM public.ira_assert(coalesce(v_amt, 0) > 0 AND v_paid + v_amt <= f.approved_amount,
    format('Refund payment would exceed the approved amount (already paid %s of %s)', v_paid, f.approved_amount));
  PERFORM public.ira_set_reason('Refund payment recorded');
  PERFORM public.ira_assert(public.ira_txt(p, 'utr') IS NOT NULL, 'UTR / reference of the refund transfer is required');
  INSERT INTO public.ira_refund_payments (refund_id, amount, paid_on, paid_from, utr, document_id)
  VALUES (p_refund_id, v_amt, coalesce(public.ira_date(p, 'paid_on'), current_date), public.ira_txt(p, 'paid_from'),
    public.ira_txt(p, 'utr'), public.ira_num(p, 'document_id')::bigint)
  RETURNING id INTO v_id;
  UPDATE public.ira_refunds SET status = 'paid' WHERE id = p_refund_id AND status = 'approved';
  RETURN v_id;
END $$;

-- A second accounts person checks the refund debit in our bank and marks it verified
CREATE OR REPLACE FUNCTION public.ira_verify_refund_payment(p_payment_id bigint, p_note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE pmt public.ira_refund_payments; f public.ira_refunds; v_paid numeric;
BEGIN
  PERFORM public.ira_assert(public.ira_is_accounts(), 'Only accounts');
  PERFORM public.ira_assert(length(btrim(coalesce(p_note, ''))) > 0, 'Say how you checked the bank debit');
  SELECT * INTO pmt FROM public.ira_refund_payments WHERE id = p_payment_id FOR UPDATE;
  PERFORM public.ira_assert(FOUND AND pmt.status = 'recorded', 'Refund payment is not waiting for verification');
  PERFORM public.ira_assert(pmt.processed_by IS DISTINCT FROM auth.uid(), 'Another person must verify the refund you processed');
  PERFORM public.ira_lock_case((SELECT renewal_id FROM public.ira_refunds WHERE id = pmt.refund_id));
  PERFORM public.ira_set_reason('Refund payment verified: ' || p_note);
  UPDATE public.ira_refund_payments SET status = 'verified', verified_by = auth.uid(), verified_at = now(), verify_note = p_note WHERE id = p_payment_id;
  SELECT * INTO f FROM public.ira_refunds WHERE id = pmt.refund_id FOR UPDATE;
  SELECT coalesce(sum(amount), 0) INTO v_paid FROM public.ira_refund_payments WHERE refund_id = f.id AND status = 'verified';
  IF v_paid >= f.approved_amount THEN UPDATE public.ira_refunds SET status = 'completed' WHERE id = f.id; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.ira_reverse_refund_payment(p_payment_id bigint, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE pmt public.ira_refund_payments;
BEGIN
  PERFORM public.ira_assert(public.ira_is_accounts_manager(), 'Only the accounts manager can reverse a refund payment');
  SELECT * INTO pmt FROM public.ira_refund_payments WHERE id = p_payment_id FOR UPDATE;
  PERFORM public.ira_assert(FOUND AND pmt.status <> 'reversed', 'Already reversed');
  PERFORM public.ira_lock_case((SELECT renewal_id FROM public.ira_refunds WHERE id = pmt.refund_id));
  PERFORM public.ira_set_reason(p_reason);
  UPDATE public.ira_refund_payments SET status = 'reversed', reverse_reason = p_reason WHERE id = p_payment_id;
  UPDATE public.ira_refunds f SET status = CASE WHEN EXISTS (SELECT 1 FROM public.ira_refund_payments x WHERE x.refund_id = f.id AND x.status <> 'reversed') THEN 'paid' ELSE 'approved' END
  WHERE f.id = pmt.refund_id;
END $$;

CREATE OR REPLACE FUNCTION public.ira_update_settings(p jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM public.ira_assert(public.is_admin(), 'Only admins can change settings');
  UPDATE public.ira_settings SET
    discount_auto_approve_pct = coalesce((p->>'discount_auto_approve_pct')::numeric, discount_auto_approve_pct),
    updated_at = now(), updated_by = auth.uid()
  WHERE id = 1;
END $$;

-- Extraction result writer (edge function; service role only)
CREATE OR REPLACE FUNCTION public.ira_save_extraction(p_document_id bigint, p_status text, p_provider text, p_extracted jsonb, p_confidence jsonb, p_error text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.ira_documents SET extraction_status = p_status, extraction_provider = p_provider, extracted = p_extracted,
    extraction_confidence = p_confidence, extraction_error = p_error, extraction_attempts = extraction_attempts + 1, updated_at = now()
  WHERE id = p_document_id;
  UPDATE public.ira_renewals SET extraction_status = CASE WHEN p_status IN ('extracted', 'review_required', 'failed') THEN p_status ELSE extraction_status END
  WHERE id = (SELECT renewal_id FROM public.ira_documents WHERE id = p_document_id) AND extraction_status IN ('uploaded', 'processing');
END $$;
REVOKE ALL ON FUNCTION public.ira_save_extraction(bigint, text, text, jsonb, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ira_save_extraction(bigint, text, text, jsonb, jsonb, text) TO service_role;

-- Function grants: client-callable RPCs and RLS helpers only; internals stay private
DO $$
DECLARE f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'ira\_%' AND p.proname <> 'ira_save_extraction' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.sig);
    IF f.proname NOT IN ('ira_audit_trg', 'ira_audit_block', 'ira_no_delete', 'ira_set_reason',
                         'ira_find_policy', 'ira_employee_name', 'ira_employee_branch', 'ira_lock_case') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f.sig);
    END IF;
  END LOOP;
END $$;

COMMIT;
