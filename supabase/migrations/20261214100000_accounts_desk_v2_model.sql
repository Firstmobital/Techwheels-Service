-- Accounts desk v2 — Phase 2a: data model for the new process
--
-- Mark Done (SA) → Capture payment (Accounts) → Settled / Round-off / No charge,
-- or Credit request → Manager approval → Gatepass (one active per JC) → Credit ageing.
--
-- Reuses existing objects instead of duplicating them:
--   * accounts_mechanical_payment_lines is extended (it IS the payment-lines table; Cash book,
--     BUSY vouchers and the customer portal depend on it). Spec name → column here:
--       mode → payment_mode (text + CHECK, not a Postgres enum: existing functions call
--       lower()/btrim() on it, which an enum would break), reference_no → reference,
--       captured_at → posted_at.
--   * accounts_mechanical_invoices keeps amount_received as a trigger-maintained column
--     (Cash book, the customer portal, BUSY and the old page read it). It is now the sum of
--     non-voided, non-round-off lines; round-off is kept in the new round_off_amount column.
--   * Customer identity: there is no customer master, so accounts_customers is keyed by the
--     owner's normalised 10-digit phone (cash_book_normalize_mobile()).
--   * Permission keys go into the existing modules / user_module_permissions system.
--   * Rejected credit requests notify the SA through Task management (staff_tasks).
--
-- Never deletes data. Old keep_on_credit* columns, sre.gate_pass_* and the
-- post_feedback_bot_data gatepass payload are kept and still written.
-- Backfills: payment-line modes (original kept in legacy_mode), keep-on-credit rows →
-- accounts_credit_requests, issued gatepasses → accounts_gatepasses (is_legacy).

-- ── 1. Enums ────────────────────────────────────────────────────────────────
CREATE TYPE public.accounts_no_charge_reason AS ENUM ('free_service', 'warranty', 'goodwill', 'internal');
CREATE TYPE public.accounts_credit_reason AS ENUM ('corporate_billing_cycle', 'customer_pays_later', 'insurance_claim', 'other');
CREATE TYPE public.accounts_credit_status AS ENUM ('requested', 'approved', 'rejected', 'closed', 'revoked');
CREATE TYPE public.accounts_customer_type AS ENUM ('individual', 'corporate', 'insurance');
CREATE TYPE public.accounts_gatepass_reason AS ENUM ('settled', 'round_off', 'no_charge', 'on_credit');
CREATE TYPE public.accounts_desk_status AS ENUM (
  'awaiting_payment', 'part_paid', 'settled', 'settled_round_off',
  'no_charge', 'credit_requested', 'on_credit', 'credit_rejected'
);

-- ── 2. Settings (single row) ────────────────────────────────────────────────
CREATE TABLE public.accounts_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  round_off_pct numeric(5,2) NOT NULL DEFAULT 2.00 CHECK (round_off_pct >= 0 AND round_off_pct <= 100),
  round_off_cap numeric(12,2) NOT NULL DEFAULT 500.00 CHECK (round_off_cap >= 0),
  followup_every_days integer NOT NULL DEFAULT 3 CHECK (followup_every_days > 0),
  escalate_after_days integer NOT NULL DEFAULT 30 CHECK (escalate_after_days > 0),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.accounts_settings (id) VALUES (true);

-- ── 3. Insert-only audit log ────────────────────────────────────────────────
CREATE TABLE public.accounts_audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entity text NOT NULL,
  entity_id text,
  reception_entry_id bigint,
  action text NOT NULL,
  old_value jsonb,
  new_value jsonb,
  actor uuid,
  actor_name text,
  at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX idx_accounts_audit_reception ON public.accounts_audit_log (reception_entry_id, at DESC);
CREATE INDEX idx_accounts_audit_at ON public.accounts_audit_log (at DESC);
CREATE INDEX idx_accounts_audit_entity ON public.accounts_audit_log (entity, entity_id);

CREATE OR REPLACE FUNCTION public.accounts_audit_log_block_change()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'accounts_audit_log is insert-only' USING ERRCODE = '42501';
END;
$$;
CREATE TRIGGER trg_accounts_audit_log_no_update BEFORE UPDATE OR DELETE ON public.accounts_audit_log
  FOR EACH ROW EXECUTE FUNCTION public.accounts_audit_log_block_change();
CREATE TRIGGER trg_accounts_audit_log_no_truncate BEFORE TRUNCATE ON public.accounts_audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION public.accounts_audit_log_block_change();

-- Actor uuid + display name for audit/denormalised columns.
CREATE OR REPLACE FUNCTION public.accounts_audit(
  p_entity text,
  p_entity_id text,
  p_reception_entry_id bigint,
  p_action text,
  p_old jsonb,
  p_new jsonb
) RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
  INSERT INTO public.accounts_audit_log (entity, entity_id, reception_entry_id, action, old_value, new_value, actor, actor_name)
  VALUES (p_entity, p_entity_id, p_reception_entry_id, p_action, p_old, p_new, auth.uid(),
          CASE WHEN auth.uid() IS NULL THEN 'system' ELSE public.accounts_mechanical_actor_label() END);
$$;

-- ── 4. Payment lines: modes, void, captured_by, reference rule ─────────────
ALTER TABLE public.accounts_mechanical_payment_lines
  ADD COLUMN captured_by uuid,
  ADD COLUMN voided_at timestamptz,
  ADD COLUMN voided_by uuid,
  ADD COLUMN voided_by_name text,
  ADD COLUMN void_reason text,
  ADD COLUMN override_reason text,
  ADD COLUMN legacy_mode text;

COMMENT ON COLUMN public.accounts_mechanical_payment_lines.legacy_mode IS
  'Original payment_mode before the accounts desk v2 backfill (bank → neft, other → legacy, DISCOUNT reference → round_off).';

UPDATE public.accounts_mechanical_payment_lines l
   SET captured_by = u.id
  FROM public.users u
 WHERE l.captured_by IS NULL
   AND NULLIF(btrim(l.posted_by), '') IS NOT NULL
   AND lower(u.email) = lower(btrim(l.posted_by));

ALTER TABLE public.accounts_mechanical_payment_lines DROP CONSTRAINT accounts_mechanical_payment_lines_mode_check;

-- Audit the conversions first (old → new), then convert.
INSERT INTO public.accounts_audit_log (entity, entity_id, reception_entry_id, action, old_value, new_value, actor, actor_name)
SELECT 'payment_line', l.id::text, l.reception_entry_id, 'backfill_mode',
       jsonb_build_object('payment_mode', l.payment_mode, 'reference', l.reference),
       jsonb_build_object('payment_mode',
         CASE WHEN lower(btrim(COALESCE(l.reference, ''))) = 'discount' THEN 'round_off'
              WHEN l.payment_mode = 'bank' THEN 'neft'
              ELSE 'legacy' END),
       NULL, 'migration'
  FROM public.accounts_mechanical_payment_lines l
 WHERE lower(btrim(COALESCE(l.reference, ''))) = 'discount'
    OR l.payment_mode IN ('bank', 'other');

UPDATE public.accounts_mechanical_payment_lines l
   SET legacy_mode = l.payment_mode,
       payment_mode = CASE WHEN lower(btrim(COALESCE(l.reference, ''))) = 'discount' THEN 'round_off'
                           WHEN l.payment_mode = 'bank' THEN 'neft'
                           ELSE 'legacy' END
 WHERE lower(btrim(COALESCE(l.reference, ''))) = 'discount'
    OR l.payment_mode IN ('bank', 'other');

ALTER TABLE public.accounts_mechanical_payment_lines
  ADD CONSTRAINT accounts_mechanical_payment_lines_mode_check
    CHECK (payment_mode IN ('cash', 'upi', 'card', 'neft', 'cheque', 'round_off', 'legacy')),
  ADD CONSTRAINT accounts_mechanical_payment_lines_void_check
    CHECK ((voided_at IS NULL AND voided_by IS NULL AND void_reason IS NULL)
        OR (voided_at IS NOT NULL AND NULLIF(btrim(void_reason), '') IS NOT NULL)),
  -- New lines only: 21 existing UPI / bank lines have no reference (listed in the clean-up report).
  ADD CONSTRAINT accounts_mechanical_payment_lines_reference_check
    CHECK (payment_mode NOT IN ('upi', 'card', 'neft', 'cheque') OR NULLIF(btrim(reference), '') IS NOT NULL) NOT VALID;

CREATE INDEX idx_accounts_mech_pay_live ON public.accounts_mechanical_payment_lines (reception_entry_id)
  WHERE voided_at IS NULL;

-- Lines are immutable: the only change allowed is voiding (once) or filling an empty voucher_no.
-- Direct deletes are refused; cascades from a deleted job card still work.
CREATE OR REPLACE FUNCTION public.accounts_mechanical_payment_lines_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() = 1 THEN
      RAISE EXCEPTION 'payment lines cannot be deleted; void the line instead' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'payment line % is voided and cannot change', OLD.id USING ERRCODE = '42501';
  END IF;

  IF NEW.reception_entry_id IS DISTINCT FROM OLD.reception_entry_id
     OR NEW.mechanical_invoice_id IS DISTINCT FROM OLD.mechanical_invoice_id
     OR NEW.amount IS DISTINCT FROM OLD.amount
     OR NEW.payment_mode IS DISTINCT FROM OLD.payment_mode
     OR NEW.reference IS DISTINCT FROM OLD.reference
     OR NEW.payment_received_date IS DISTINCT FROM OLD.payment_received_date
     OR NEW.posted_at IS DISTINCT FROM OLD.posted_at
     OR NEW.posted_by IS DISTINCT FROM OLD.posted_by
     OR NEW.captured_by IS DISTINCT FROM OLD.captured_by
     OR NEW.legacy_mode IS DISTINCT FROM OLD.legacy_mode
     OR NEW.override_reason IS DISTINCT FROM OLD.override_reason THEN
    RAISE EXCEPTION 'payment lines cannot be edited; void the line and capture it again' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_accounts_mechanical_payment_lines_guard
  BEFORE UPDATE OR DELETE ON public.accounts_mechanical_payment_lines
  FOR EACH ROW EXECUTE FUNCTION public.accounts_mechanical_payment_lines_guard();

-- ── 5. Invoice row: no charge, round-off total, cached desk status ─────────
ALTER TABLE public.accounts_mechanical_invoices
  ADD COLUMN no_charge_reason public.accounts_no_charge_reason,
  ADD COLUMN no_charge_by uuid,
  ADD COLUMN no_charge_by_name text,
  ADD COLUMN no_charge_at timestamptz,
  ADD COLUMN round_off_amount numeric(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN desk_status public.accounts_desk_status NOT NULL DEFAULT 'awaiting_payment',
  ADD COLUMN desk_status_at timestamptz;

COMMENT ON COLUMN public.accounts_mechanical_invoices.amount_received IS
  'Sum of non-voided, non-round-off payment lines (trigger-maintained by accounts_mechanical_recalc).';
COMMENT ON COLUMN public.accounts_mechanical_invoices.desk_status IS
  'Cache of accounts_row_status() for filtering and counts. Source of truth is the function.';

CREATE INDEX idx_accounts_mech_inv_desk_status ON public.accounts_mechanical_invoices (desk_status);

-- A no-charge reason only means something while billed = 0.
CREATE OR REPLACE FUNCTION public.accounts_mechanical_invoices_before_update()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.no_charge_reason IS NOT NULL
     AND NEW.billed_amount IS DISTINCT FROM OLD.billed_amount
     AND COALESCE(NEW.billed_amount, -1) <> 0 THEN
    NEW.no_charge_reason := NULL;
    NEW.no_charge_by := NULL;
    NEW.no_charge_by_name := NULL;
    NEW.no_charge_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_accounts_mechanical_invoices_before_update
  BEFORE UPDATE ON public.accounts_mechanical_invoices
  FOR EACH ROW EXECUTE FUNCTION public.accounts_mechanical_invoices_before_update();

-- ── 6. Customers and credit limits ──────────────────────────────────────────
CREATE TABLE public.accounts_customers (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  phone text NOT NULL UNIQUE CHECK (phone ~ '^[0-9]{10}$'),
  display_name text,
  customer_type public.accounts_customer_type NOT NULL DEFAULT 'individual',
  gstin text CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[A-Z0-9]{13}$'),
  busy_party_code text,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
COMMENT ON TABLE public.accounts_customers IS
  'Customers for credit limits, keyed by the owner''s normalised 10-digit phone (service_reception_entries.owner_phone). Type defaults to individual; a senior manager sets corporate / insurance.';

INSERT INTO public.accounts_customers (phone, display_name)
SELECT DISTINCT ON (p.phone) p.phone, p.owner_name
  FROM (
    SELECT public.cash_book_normalize_mobile(e.owner_phone) AS phone, NULLIF(btrim(e.owner_name), '') AS owner_name, e.created_at
      FROM public.accounts_mechanical_invoices inv
      JOIN public.service_reception_entries e ON e.id = inv.reception_entry_id
  ) p
 WHERE p.phone IS NOT NULL
 ORDER BY p.phone, p.created_at DESC;

CREATE TABLE public.accounts_credit_limits (
  customer_type public.accounts_customer_type PRIMARY KEY,
  limit_amount numeric(12,2) CHECK (limit_amount IS NULL OR limit_amount >= 0),
  max_days integer CHECK (max_days IS NULL OR max_days > 0),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON COLUMN public.accounts_credit_limits.limit_amount IS 'NULL = every credit request for this customer type needs a senior manager.';
INSERT INTO public.accounts_credit_limits (customer_type, limit_amount, max_days) VALUES
  ('corporate', 200000.00, 30),
  ('individual', NULL, NULL),
  ('insurance', NULL, NULL);

-- ── 7. Credit requests and follow-ups ───────────────────────────────────────
CREATE TABLE public.accounts_credit_requests (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  reception_entry_id bigint NOT NULL REFERENCES public.service_reception_entries(id) ON DELETE CASCADE,
  mechanical_invoice_id bigint REFERENCES public.accounts_mechanical_invoices(id) ON DELETE SET NULL,
  customer_id bigint REFERENCES public.accounts_customers(id),
  customer_type public.accounts_customer_type NOT NULL DEFAULT 'individual',
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  reason_code public.accounts_credit_reason NOT NULL,
  note text NOT NULL CHECK (length(btrim(note)) > 0),
  expected_date date NOT NULL,
  status public.accounts_credit_status NOT NULL DEFAULT 'requested',
  needs_senior boolean NOT NULL DEFAULT false,
  limit_check jsonb,
  requested_by uuid,
  requested_by_name text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid,
  decided_by_name text,
  decided_at timestamptz,
  decision_note text,
  closed_at timestamptz,
  closed_reason text,
  revoked_by uuid,
  revoked_by_name text,
  revoked_at timestamptz,
  revoke_reason text,
  is_legacy boolean NOT NULL DEFAULT false,
  CONSTRAINT accounts_credit_requests_reject_note CHECK (status <> 'rejected' OR NULLIF(btrim(decision_note), '') IS NOT NULL),
  CONSTRAINT accounts_credit_requests_decided CHECK (status = 'requested' OR decided_at IS NOT NULL OR is_legacy)
);
COMMENT ON COLUMN public.accounts_credit_requests.limit_check IS
  'Snapshot at request time: limit, max_days, already on credit, after this request, and why a senior manager is needed.';
CREATE UNIQUE INDEX accounts_credit_requests_one_open
  ON public.accounts_credit_requests (reception_entry_id) WHERE status IN ('requested', 'approved');
CREATE INDEX idx_accounts_credit_requests_status ON public.accounts_credit_requests (status, requested_at DESC);
CREATE INDEX idx_accounts_credit_requests_customer ON public.accounts_credit_requests (customer_id) WHERE status IN ('requested', 'approved');
CREATE INDEX idx_accounts_credit_requests_reception ON public.accounts_credit_requests (reception_entry_id, requested_at DESC);

CREATE TABLE public.accounts_credit_followups (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  credit_request_id bigint NOT NULL REFERENCES public.accounts_credit_requests(id) ON DELETE CASCADE,
  note text NOT NULL CHECK (length(btrim(note)) > 0),
  next_followup_date date,
  created_by uuid,
  created_by_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_accounts_credit_followups_request ON public.accounts_credit_followups (credit_request_id, created_at DESC);

-- ── 8. Gatepasses and prints ────────────────────────────────────────────────
-- No gatepass table existed (sre.gate_pass_* + a post_feedback_bot_data payload). One ACTIVE
-- gatepass per job card: unique on reception_entry_id among non-cancelled rows, so a manager can
-- cancel a wrong gatepass and issue it again. Legacy rows keep their old (non-unique) numbers.
CREATE TABLE public.accounts_gatepasses (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  gp_number text NOT NULL,
  reception_entry_id bigint NOT NULL REFERENCES public.service_reception_entries(id) ON DELETE CASCADE,
  issued_reason public.accounts_gatepass_reason,
  billed_amount numeric(12,2),
  received_amount numeric(12,2),
  round_off_amount numeric(12,2),
  credit_request_id bigint REFERENCES public.accounts_credit_requests(id),
  issued_by uuid,
  issued_by_name text NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  cancelled_by uuid,
  cancelled_by_name text,
  cancelled_at timestamptz,
  cancel_reason text,
  is_legacy boolean NOT NULL DEFAULT false,
  CONSTRAINT accounts_gatepasses_reason_required CHECK (is_legacy OR issued_reason IS NOT NULL),
  CONSTRAINT accounts_gatepasses_cancel CHECK ((cancelled_at IS NULL) = (cancel_reason IS NULL))
);
CREATE UNIQUE INDEX accounts_gatepasses_one_active ON public.accounts_gatepasses (reception_entry_id) WHERE cancelled_at IS NULL;
CREATE UNIQUE INDEX accounts_gatepasses_number_uid ON public.accounts_gatepasses (gp_number) WHERE NOT is_legacy;
CREATE INDEX idx_accounts_gatepasses_issued_at ON public.accounts_gatepasses (issued_at DESC);

CREATE TABLE public.accounts_gatepass_prints (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  gatepass_id bigint NOT NULL REFERENCES public.accounts_gatepasses(id) ON DELETE CASCADE,
  copy_no integer NOT NULL CHECK (copy_no > 0),
  printed_by uuid,
  printed_by_name text NOT NULL,
  printed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (gatepass_id, copy_no)
);

-- Number series per financial year (Apr–Mar, Asia/Kolkata): GP-2627-004812
CREATE TABLE public.accounts_gatepass_counters (
  fy text PRIMARY KEY CHECK (fy ~ '^[0-9]{4}$'),
  last_no integer NOT NULL DEFAULT 0
);

CREATE OR REPLACE FUNCTION public.accounts_fy_code(p_at timestamptz)
RETURNS text
LANGUAGE sql
STABLE
AS $$
  SELECT lpad((y % 100)::text, 2, '0') || lpad(((y + 1) % 100)::text, 2, '0')
    FROM (
      SELECT CASE WHEN extract(month FROM (p_at AT TIME ZONE 'Asia/Kolkata')) >= 4
                  THEN extract(year FROM (p_at AT TIME ZONE 'Asia/Kolkata'))::int
                  ELSE extract(year FROM (p_at AT TIME ZONE 'Asia/Kolkata'))::int - 1 END AS y
    ) s;
$$;

-- ── 9. Permission keys (existing modules system) ────────────────────────────
-- Move the id sequence past existing rows if it lags (never backwards).
SELECT setval(pg_get_serial_sequence('public.modules', 'id'),
              GREATEST((SELECT COALESCE(max(id), 1) FROM public.modules),
                       (SELECT last_value FROM public.modules_id_seq)));
INSERT INTO public.modules (name, label, description, route, sort_order, is_active)
VALUES
  ('accounts_credit_approve', 'Accounts Credit Approve', 'Approve or reject credit requests within the customer credit limit; cancel gatepasses.', NULL, 31, true),
  ('accounts_credit_senior', 'Accounts Credit Senior', 'Approve credit requests over the customer limit, beyond max days, or with no limit set; edit credit limits and customer types.', NULL, 31, true),
  ('accounts_override', 'Accounts Override', 'Capture more than the billed amount (with a reason).', NULL, 31, true)
ON CONFLICT (name) DO NOTHING;

-- accounts_credit_approve for current Keep-on-Credit holders and active GMs.
INSERT INTO public.user_module_permissions (user_id, module_id, can_view, can_modify)
SELECT DISTINCT u.id, m.id, true, true
  FROM public.users u
  JOIN public.modules m ON m.name = 'accounts_credit_approve'
 WHERE COALESCE(u.is_active, true)
   AND (
     EXISTS (SELECT 1 FROM public.user_module_permissions p
               JOIN public.modules km ON km.id = p.module_id AND km.name = 'accounts_keep_on_credit'
              WHERE p.user_id = u.id AND (COALESCE(p.can_view, false) OR COALESCE(p.can_modify, false)))
     OR EXISTS (SELECT 1 FROM public.user_employee_links uel
                  JOIN public.employee_master em ON em.employee_code = uel.employee_code
                 WHERE uel.user_id = u.id AND uel.is_active = true AND COALESCE(em.is_active, true)
                   AND public.employee_has_business_role(em.role, 'GM'))
   )
ON CONFLICT (user_id, module_id) DO UPDATE SET can_view = true, can_modify = true;

CREATE OR REPLACE FUNCTION public.accounts_can_modify()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT public.is_admin() OR public.has_module_modify('accounts');
$$;

-- Flag-style permission keys: granted when either box is ticked (same as accounts_keep_on_credit).
CREATE OR REPLACE FUNCTION public.accounts_has_permission(p_key text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT public.is_admin() OR public.has_module_view(p_key) OR public.has_module_modify(p_key);
$$;

-- ── 10. Status (single source of the rules) ─────────────────────────────────
-- Internal: no permission check (also used by triggers fired from SA screens).
-- gap = billed − received (received excludes voided and round-off lines)
-- round_off_limit = least(billed × round_off_pct / 100, round_off_cap)
CREATE OR REPLACE FUNCTION public.accounts_row_status_internal(p_reception_entry_id bigint)
RETURNS TABLE (
  reception_entry_id bigint,
  status public.accounts_desk_status,
  billed numeric,
  received numeric,
  round_off numeric,
  gap numeric,
  round_off_limit numeric,
  invoice_number text,
  no_charge_reason public.accounts_no_charge_reason,
  gatepass_id bigint,
  gp_number text,
  credit_request_id bigint,
  credit_status public.accounts_credit_status,
  credit_amount numeric,
  credit_expected_date date,
  credit_needs_senior boolean,
  can_capture boolean,
  can_receipt boolean,
  can_gatepass boolean,
  can_reprint boolean,
  can_request_credit boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
  WITH base AS (
    SELECT e.id AS rid, inv.billed_amount AS billed, inv.invoice_number AS inv_no, inv.no_charge_reason AS nc,
           COALESCE(lt.received, 0) AS received, COALESCE(lt.round_off, 0) AS round_off,
           s.round_off_pct, s.round_off_cap
      FROM public.service_reception_entries e
      CROSS JOIN public.accounts_settings s
      LEFT JOIN public.accounts_mechanical_invoices inv ON inv.reception_entry_id = e.id
      LEFT JOIN LATERAL (
        SELECT sum(l.amount) FILTER (WHERE l.payment_mode <> 'round_off') AS received,
               sum(l.amount) FILTER (WHERE l.payment_mode = 'round_off') AS round_off
          FROM public.accounts_mechanical_payment_lines l
         WHERE l.reception_entry_id = e.id AND l.voided_at IS NULL
      ) lt ON true
     WHERE e.id = p_reception_entry_id
  ), calc AS (
    SELECT b.*,
           b.billed - b.received AS gap,
           CASE WHEN b.billed IS NULL THEN NULL
                ELSE round(LEAST(b.billed * b.round_off_pct / 100, b.round_off_cap), 2) END AS lim,
           oc.id AS oc_id, oc.status AS oc_status, oc.amount AS oc_amount, oc.expected_date AS oc_expected, oc.needs_senior AS oc_senior,
           lr.status AS last_status,
           gp.id AS gp_id, gp.gp_number AS gp_no
      FROM base b
      LEFT JOIN LATERAL (
        SELECT r.id, r.status, r.amount, r.expected_date, r.needs_senior
          FROM public.accounts_credit_requests r
         WHERE r.reception_entry_id = b.rid AND r.status IN ('requested', 'approved')
         LIMIT 1
      ) oc ON true
      LEFT JOIN LATERAL (
        SELECT r.status
          FROM public.accounts_credit_requests r
         WHERE r.reception_entry_id = b.rid
         ORDER BY r.requested_at DESC, r.id DESC
         LIMIT 1
      ) lr ON true
      LEFT JOIN LATERAL (
        SELECT g.id, g.gp_number
          FROM public.accounts_gatepasses g
         WHERE g.reception_entry_id = b.rid AND g.cancelled_at IS NULL
         LIMIT 1
      ) gp ON true
  ), st AS (
    SELECT c.*,
           (CASE
              WHEN c.billed IS NULL THEN 'awaiting_payment'
              WHEN c.billed = 0 THEN CASE WHEN c.nc IS NOT NULL THEN 'no_charge' ELSE 'awaiting_payment' END
              WHEN c.gap <= 0 THEN 'settled'
              WHEN c.gap <= c.lim AND c.round_off >= c.gap THEN 'settled_round_off'
              WHEN c.oc_status = 'requested' THEN 'credit_requested'
              WHEN c.oc_status = 'approved' THEN 'on_credit'
              WHEN c.last_status = 'rejected' AND c.gap > c.lim THEN 'credit_rejected'
              WHEN c.received > 0 AND c.gap > c.lim THEN 'part_paid'
              ELSE 'awaiting_payment'
            END)::public.accounts_desk_status AS st
      FROM calc c
  )
  SELECT st.rid, st.st, st.billed, st.received, st.round_off, st.gap, st.lim, st.inv_no, st.nc,
         st.gp_id, st.gp_no, st.oc_id, st.oc_status, st.oc_amount, st.oc_expected, st.oc_senior,
         COALESCE(st.billed > 0 AND st.st <> 'no_charge', false),
         COALESCE(st.st IN ('settled', 'settled_round_off') AND st.received > 0, false),
         COALESCE(st.st IN ('settled', 'settled_round_off', 'no_charge', 'on_credit')
                  AND st.gp_id IS NULL
                  AND (st.billed = 0 OR NULLIF(btrim(st.inv_no), '') IS NOT NULL), false),
         st.gp_id IS NOT NULL,
         COALESCE(st.st IN ('awaiting_payment', 'part_paid', 'credit_rejected') AND st.billed > 0 AND st.gap > st.lim, false)
    FROM st;
$$;

-- Public: same columns, requires Accounts access.
CREATE FUNCTION public.accounts_row_status(p_reception_entry_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v jsonb;
BEGIN
  IF NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires accounts view' USING ERRCODE = '42501';
  END IF;
  SELECT to_jsonb(s) INTO v FROM public.accounts_row_status_internal(p_reception_entry_id) s;
  IF v IS NULL THEN
    RAISE EXCEPTION 'reception entry % not found', p_reception_entry_id USING ERRCODE = 'P0002';
  END IF;
  RETURN v;
END;
$$;

-- ── 11. Recalc: amount_received, round-off, payment_status, desk_status ─────
CREATE OR REPLACE FUNCTION public.accounts_mechanical_recalc(p_reception_entry_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_inv public.accounts_mechanical_invoices%ROWTYPE;
  v_received numeric;
  v_round numeric;
  v_status text;
  r record;
BEGIN
  SELECT * INTO v_inv
    FROM public.accounts_mechanical_invoices
   WHERE reception_entry_id = p_reception_entry_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT COALESCE(sum(l.amount) FILTER (WHERE l.payment_mode <> 'round_off'), 0),
         COALESCE(sum(l.amount) FILTER (WHERE l.payment_mode = 'round_off'), 0)
    INTO v_received, v_round
    FROM public.accounts_mechanical_payment_lines l
   WHERE l.reception_entry_id = p_reception_entry_id
     AND l.voided_at IS NULL;

  -- Legacy payment_status keeps its meaning (round-off counts as settled).
  IF v_inv.billed_amount IS NULL THEN
    v_status := 'pending';
  ELSIF v_inv.billed_amount = 0 THEN
    v_status := 'received';
  ELSIF v_received + v_round <= 0 THEN
    v_status := 'pending';
  ELSIF v_received + v_round < v_inv.billed_amount THEN
    v_status := 'partial';
  ELSE
    v_status := 'received';
  END IF;

  SELECT * INTO r FROM public.accounts_row_status_internal(p_reception_entry_id);

  -- Paid in full → close the open credit request.
  IF r.status IN ('settled', 'settled_round_off') AND r.credit_request_id IS NOT NULL THEN
    UPDATE public.accounts_credit_requests
       SET status = 'closed',
           closed_at = clock_timestamp(),
           closed_reason = CASE WHEN r.credit_status = 'approved' THEN 'collected in full' ELSE 'paid in full before a decision' END
     WHERE id = r.credit_request_id
       AND status IN ('requested', 'approved');
    IF FOUND THEN
      PERFORM public.accounts_audit('credit_request', r.credit_request_id::text, p_reception_entry_id, 'auto_close',
        jsonb_build_object('status', r.credit_status),
        jsonb_build_object('status', 'closed', 'desk_status', r.status));
    END IF;
  END IF;

  UPDATE public.accounts_mechanical_invoices
     SET amount_received = CASE WHEN v_received = 0 THEN NULL ELSE round(v_received, 2) END,
         round_off_amount = round(v_round, 2),
         payment_status = v_status,
         desk_status = r.status,
         desk_status_at = CASE WHEN desk_status IS DISTINCT FROM r.status THEN clock_timestamp() ELSE desk_status_at END,
         updated_at = now()
   WHERE id = v_inv.id
     AND (amount_received IS DISTINCT FROM CASE WHEN v_received = 0 THEN NULL ELSE round(v_received, 2) END
          OR round_off_amount IS DISTINCT FROM round(v_round, 2)
          OR payment_status IS DISTINCT FROM v_status
          OR desk_status IS DISTINCT FROM r.status);
END;
$$;

-- ── 12. Backfills that need the tables above ────────────────────────────────
-- Customer of a job card (by owner phone); creates the customer row on first use.
CREATE OR REPLACE FUNCTION public.accounts_customer_for_entry(p_reception_entry_id bigint)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_phone text;
  v_name text;
  v_id bigint;
BEGIN
  SELECT public.cash_book_normalize_mobile(e.owner_phone), NULLIF(btrim(e.owner_name), '')
    INTO v_phone, v_name
    FROM public.service_reception_entries e
   WHERE e.id = p_reception_entry_id;
  IF v_phone IS NULL THEN
    RETURN NULL;
  END IF;
  INSERT INTO public.accounts_customers (phone, display_name)
  VALUES (v_phone, v_name)
  ON CONFLICT (phone) DO NOTHING;
  SELECT id INTO v_id FROM public.accounts_customers WHERE phone = v_phone;
  RETURN v_id;
END;
$$;

-- Keep-on-credit → credit requests (legacy rows; old columns kept).
WITH src AS (
  SELECT inv.*, e.owner_phone,
         COALESCE((SELECT sum(l.amount) FROM public.accounts_mechanical_payment_lines l
                    WHERE l.reception_entry_id = inv.reception_entry_id AND l.voided_at IS NULL
                      AND l.payment_mode <> 'round_off'), 0) AS received_now,
         COALESCE((SELECT sum(l.amount) FROM public.accounts_mechanical_payment_lines l
                    WHERE l.reception_entry_id = inv.reception_entry_id AND l.voided_at IS NULL
                      AND l.payment_mode = 'round_off'), 0) AS round_off_now
    FROM public.accounts_mechanical_invoices inv
    JOIN public.service_reception_entries e ON e.id = inv.reception_entry_id
   WHERE inv.keep_on_credit OR inv.keep_on_credit_approved_at IS NOT NULL
), people AS (
  SELECT s.*,
         c.id AS customer_id, COALESCE(c.customer_type, 'individual') AS customer_type,
         (SELECT u.id FROM public.users u
           WHERE lower(u.email) = lower(btrim(s.keep_on_credit_approved_by))
              OR (lower(btrim(u.full_name)) = lower(btrim(s.keep_on_credit_approved_by))
                  AND (SELECT count(*) FROM public.users u2 WHERE lower(btrim(u2.full_name)) = lower(btrim(s.keep_on_credit_approved_by))) = 1)
           LIMIT 1) AS approver_id,
         (SELECT u.id FROM public.users u
           WHERE lower(u.email) = lower(btrim(s.keep_on_credit_revoked_by))
              OR (lower(btrim(u.full_name)) = lower(btrim(s.keep_on_credit_revoked_by))
                  AND (SELECT count(*) FROM public.users u2 WHERE lower(btrim(u2.full_name)) = lower(btrim(s.keep_on_credit_revoked_by))) = 1)
           LIMIT 1) AS revoker_id
    FROM src s
    LEFT JOIN public.accounts_customers c ON c.phone = public.cash_book_normalize_mobile(s.owner_phone)
), ins AS (
  INSERT INTO public.accounts_credit_requests (
    reception_entry_id, mechanical_invoice_id, customer_id, customer_type, amount, reason_code, note,
    expected_date, status, needs_senior, limit_check,
    requested_by, requested_by_name, requested_at,
    decided_by, decided_by_name, decided_at, decision_note,
    closed_at, closed_reason,
    revoked_by, revoked_by_name, revoked_at, revoke_reason, is_legacy
  )
  SELECT p.reception_entry_id, p.id, p.customer_id, p.customer_type,
         CASE WHEN COALESCE(p.billed_amount, 0) - p.received_now > 0 THEN round(p.billed_amount - p.received_now, 2)
              ELSE GREATEST(COALESCE(p.billed_amount, 0), 0.01) END,
         'other',
         COALESCE(NULLIF(btrim(p.keep_on_credit_reason), ''), 'Kept on credit (migrated from Keep on Credit)'),
         ((COALESCE(p.keep_on_credit_approved_at, p.updated_at) AT TIME ZONE 'Asia/Kolkata')::date + 30),
         (CASE
            WHEN NOT p.keep_on_credit THEN 'revoked'
            WHEN COALESCE(p.billed_amount, 0) - p.received_now - p.round_off_now <= 0 THEN 'closed'
            ELSE 'approved'
          END)::public.accounts_credit_status,
         false,
         jsonb_build_object('migrated', true, 'source', 'accounts_mechanical_invoices.keep_on_credit'),
         p.approver_id, COALESCE(NULLIF(btrim(p.keep_on_credit_approved_by), ''), 'unknown'), COALESCE(p.keep_on_credit_approved_at, p.updated_at),
         p.approver_id, NULLIF(btrim(p.keep_on_credit_approved_by), ''), COALESCE(p.keep_on_credit_approved_at, p.updated_at),
         'Migrated from Keep on Credit (requester and approver are the same person in the old data).',
         CASE WHEN p.keep_on_credit AND COALESCE(p.billed_amount, 0) - p.received_now - p.round_off_now <= 0 THEN now() END,
         CASE WHEN p.keep_on_credit AND COALESCE(p.billed_amount, 0) - p.received_now - p.round_off_now <= 0 THEN 'already paid at migration' END,
         CASE WHEN NOT p.keep_on_credit THEN p.revoker_id END,
         CASE WHEN NOT p.keep_on_credit THEN COALESCE(NULLIF(btrim(p.keep_on_credit_revoked_by), ''), 'unknown') END,
         CASE WHEN NOT p.keep_on_credit THEN COALESCE(p.keep_on_credit_revoked_at, p.updated_at) END,
         CASE WHEN NOT p.keep_on_credit THEN 'Revoked in Keep on Credit (migrated)' END,
         true
    FROM people p
  RETURNING id, reception_entry_id, status, amount
)
INSERT INTO public.accounts_audit_log (entity, entity_id, reception_entry_id, action, old_value, new_value, actor, actor_name)
SELECT 'credit_request', ins.id::text, ins.reception_entry_id, 'backfill_keep_on_credit', NULL,
       jsonb_build_object('status', ins.status, 'amount', ins.amount), NULL, 'migration'
  FROM ins;

-- Issued gatepasses → accounts_gatepasses (legacy numbers, not unique).
WITH ins AS (
  INSERT INTO public.accounts_gatepasses (gp_number, reception_entry_id, issued_reason, billed_amount, issued_by_name, issued_at, is_legacy)
  SELECT COALESCE(NULLIF(btrim(e.gate_pass_number), ''), 'GP-LEGACY-' || e.id),
         e.id,
         NULL,
         inv.billed_amount,
         'legacy (issued before accounts desk v2)',
         COALESCE(e.updated_at, now()),  -- issue time was not stored; last change of the job card
         true
    FROM public.service_reception_entries e
    LEFT JOIN public.accounts_mechanical_invoices inv ON inv.reception_entry_id = e.id
   WHERE COALESCE(e.gate_pass_issued, false)
  RETURNING id, reception_entry_id, gp_number
)
INSERT INTO public.accounts_audit_log (entity, entity_id, reception_entry_id, action, old_value, new_value, actor, actor_name)
SELECT 'gatepass', ins.id::text, ins.reception_entry_id, 'backfill_gatepass', NULL,
       jsonb_build_object('gp_number', ins.gp_number, 'is_legacy', true), NULL, 'migration'
  FROM ins;

-- ── 13. Triggers that keep the invoice row in step ──────────────────────────
CREATE OR REPLACE FUNCTION public.accounts_trg_recalc_from_line()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  PERFORM public.accounts_mechanical_recalc(CASE WHEN TG_OP = 'DELETE' THEN OLD.reception_entry_id ELSE NEW.reception_entry_id END);
  RETURN NULL;
END;
$$;
CREATE TRIGGER trg_accounts_recalc_from_line
  AFTER INSERT OR DELETE OR UPDATE OF voided_at ON public.accounts_mechanical_payment_lines
  FOR EACH ROW EXECUTE FUNCTION public.accounts_trg_recalc_from_line();

CREATE OR REPLACE FUNCTION public.accounts_trg_recalc_from_invoice()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  PERFORM public.accounts_mechanical_recalc(NEW.reception_entry_id);
  RETURN NULL;
END;
$$;
CREATE TRIGGER trg_accounts_recalc_from_invoice
  AFTER INSERT OR UPDATE OF billed_amount, no_charge_reason ON public.accounts_mechanical_invoices
  FOR EACH ROW EXECUTE FUNCTION public.accounts_trg_recalc_from_invoice();

CREATE OR REPLACE FUNCTION public.accounts_trg_recalc_from_credit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  PERFORM public.accounts_mechanical_recalc(NEW.reception_entry_id);
  RETURN NULL;
END;
$$;
CREATE TRIGGER trg_accounts_recalc_from_credit
  AFTER INSERT OR UPDATE OF status ON public.accounts_credit_requests
  FOR EACH ROW EXECUTE FUNCTION public.accounts_trg_recalc_from_credit();

-- Round-off % / cap changes re-evaluate every cached status.
CREATE OR REPLACE FUNCTION public.accounts_trg_settings_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  r record;
BEGIN
  IF NEW.round_off_pct IS DISTINCT FROM OLD.round_off_pct OR NEW.round_off_cap IS DISTINCT FROM OLD.round_off_cap THEN
    FOR r IN SELECT reception_entry_id FROM public.accounts_mechanical_invoices LOOP
      PERFORM public.accounts_mechanical_recalc(r.reception_entry_id);
    END LOOP;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER trg_accounts_settings_changed
  AFTER UPDATE ON public.accounts_settings
  FOR EACH ROW EXECUTE FUNCTION public.accounts_trg_settings_changed();

-- ── 14. Cash book: a voided cash line is reversed like a deleted one ────────
CREATE OR REPLACE FUNCTION public.cash_book_trg_mechanical_line()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM public.cash_book_sync_source('accounts_mechanical_payment_lines', OLD.id);
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE'
     AND NEW.amount IS NOT DISTINCT FROM OLD.amount
     AND NEW.payment_mode IS NOT DISTINCT FROM OLD.payment_mode
     AND NEW.payment_received_date IS NOT DISTINCT FROM OLD.payment_received_date
     AND NEW.voucher_no IS NOT DISTINCT FROM OLD.voucher_no
     AND NEW.voided_at IS NOT DISTINCT FROM OLD.voided_at THEN
    RETURN NEW;
  END IF;
  PERFORM public.cash_book_sync_source('accounts_mechanical_payment_lines', NEW.id);
  RETURN NEW;
END;
$$;

-- Production definition of cash_book_sync_source with one change: a voided mechanical
-- line is not postable (so its live entry is reversed, reason "receipt voided in Accounts").
CREATE OR REPLACE FUNCTION public.cash_book_sync_source(p_table text, p_id bigint)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET row_security TO 'off'
AS $function$
DECLARE
  d_found      boolean := false;
  d_branch     text;
  d_date       date;
  d_amount     numeric(14,2);
  d_voucher    text;
  d_party      text;
  d_reg        text;
  d_jc         text;
  d_invoice    text;
  d_reference  text;
  d_narration  text;
  d_actor      text;
  v_rev_date   date;
  v_mode       text;
  v_loc        text;
  v_voided     boolean := false;
  b            public.cash_book_branches%ROWTYPE;
  live         public.cash_book_entries%ROWTYPE;
  r            record;
BEGIN
  IF p_table = 'accounts_mechanical_payment_lines' THEN
    SELECT l.amount, l.payment_mode, l.payment_received_date, l.voucher_no, l.reference, l.posted_by, l.voided_at,
           NULLIF(btrim(inv.jc_number), '') AS inv_jc, NULLIF(btrim(inv.invoice_number), '') AS inv_no,
           e.owner_name, e.reg_number, e.branch, e.location, e.jc_number AS sre_jc
      INTO r
      FROM public.accounts_mechanical_payment_lines l
      JOIN public.accounts_mechanical_invoices inv ON inv.id = l.mechanical_invoice_id
      JOIN public.service_reception_entries e ON e.id = l.reception_entry_id
     WHERE l.id = p_id;
    IF FOUND THEN
      v_mode := lower(btrim(COALESCE(r.payment_mode, '')));
      v_loc := COALESCE(NULLIF(btrim(r.branch), ''), r.location);
      v_voided := r.voided_at IS NOT NULL;
      IF v_mode = 'cash' AND NOT v_voided THEN
        d_found := true;
        d_date := r.payment_received_date;
        d_amount := r.amount;
        d_voucher := r.voucher_no;
        d_party := NULLIF(btrim(r.owner_name), '');
        d_reg := public.cash_book_normalize_reg(r.reg_number);
        d_jc := COALESCE(r.inv_jc, NULLIF(btrim(r.sre_jc), ''));
        d_invoice := r.inv_no;
        d_reference := NULLIF(btrim(r.reference), '');
        d_actor := r.posted_by;
        d_narration := 'Mechanical invoice ' || COALESCE(d_invoice, '—') || ' · ' || COALESCE(d_jc, '—');
      END IF;
    END IF;

  ELSIF p_table = 'bodyshop_settlement_lines' THEN
    SELECT l.amount, l.payment_mode, l.txn_date, l.voucher_no, l.reference, l.actor_email,
           l.line_type, l.party, l.is_reversed,
           (SELECT min(x.txn_date) FROM public.bodyshop_settlement_lines x WHERE x.reverses_line_id = l.id) AS reversal_date,
           rc.job_card_no, rc.customer_name, rc.reg_number, rc.branch,
           NULLIF(btrim(s.invoice_number), '') AS inv_no
      INTO r
      FROM public.bodyshop_settlement_lines l
      JOIN public.bodyshop_repair_cards rc ON rc.id = l.repair_card_id
      LEFT JOIN public.bodyshop_settlements s ON s.id = l.settlement_id
     WHERE l.id = p_id;
    IF FOUND THEN
      v_mode := lower(btrim(COALESCE(r.payment_mode, '')));
      v_loc := r.branch;
      v_rev_date := r.reversal_date;
      IF r.line_type = 'receipt' AND r.party = 'customer' AND v_mode = 'cash'
         AND NOT r.is_reversed AND r.reversal_date IS NULL THEN
        d_found := true;
        d_date := r.txn_date;
        d_amount := r.amount;
        d_voucher := r.voucher_no;
        d_party := NULLIF(btrim(r.customer_name), '');
        d_reg := public.cash_book_normalize_reg(r.reg_number);
        d_jc := NULLIF(btrim(r.job_card_no), '');
        d_invoice := r.inv_no;
        d_reference := NULLIF(btrim(r.reference), '');
        d_actor := r.actor_email;
        d_narration := 'Bodyshop invoice ' || COALESCE(d_invoice, '—') || ' · ' || COALESCE(d_jc, '—');
      END IF;
    END IF;
  ELSE
    RAISE EXCEPTION 'unsupported cash book source %', p_table USING ERRCODE = '22023';
  END IF;

  IF d_found THEN
    d_branch := public.cash_book_branch_for(v_loc);
    IF d_branch IS NULL THEN
      d_found := false;
    ELSE
      SELECT * INTO b FROM public.cash_book_branches WHERE branch = d_branch;
      IF d_date IS NULL OR d_date < b.auto_post_from THEN
        d_found := false;
      END IF;
    END IF;
  END IF;

  IF d_reg IS NOT NULL AND d_reg !~ '^[A-Z0-9]{6,12}$' THEN
    d_reg := NULL;
  END IF;

  SELECT * INTO live
    FROM public.cash_book_entries
   WHERE source_table = p_table AND source_id = p_id
     AND status = 'posted' AND reverses_entry_id IS NULL
   FOR UPDATE;

  IF NOT d_found AND live.id IS NULL THEN
    RETURN 'noop';
  END IF;

  IF NOT d_found THEN
    PERFORM public.cash_book_make_reversal(
      live.id,
      COALESCE(v_rev_date, public.cash_book_today()),
      CASE WHEN v_rev_date IS NOT NULL THEN 'reversed in Accounts'
           WHEN v_voided THEN 'receipt voided in Accounts'
           WHEN v_mode IS NULL THEN 'receipt deleted in Accounts'
           ELSE 'receipt changed in Accounts' END,
      'system'
    );
    RETURN 'reversed';
  END IF;

  IF live.id IS NOT NULL THEN
    IF live.cash_in = d_amount AND live.entry_date = d_date AND live.branch = d_branch THEN
      IF live.voucher_no IS NULL AND d_voucher IS NOT NULL THEN
        PERFORM public.cash_book_internal_fill_voucher(live.id, d_voucher);
        RETURN 'voucher_filled';
      END IF;
      RETURN 'noop';
    END IF;
    PERFORM public.cash_book_make_reversal(live.id, public.cash_book_today(), 'receipt edited in Accounts', 'system');
  END IF;

  INSERT INTO public.cash_book_entries (
    branch, entry_date, voucher_type, voucher_no, entry_kind, account_name, party_name,
    vehicle_reg_no, vehicle_in_master, source_table, source_id, jc_number, invoice_number,
    cash_in, cash_out, narration, reference, created_by, created_by_uid
  ) VALUES (
    d_branch, d_date, 'RCPT', d_voucher, 'auto', COALESCE(d_party, 'Customer'), d_party,
    d_reg, (d_reg IS NOT NULL AND EXISTS (SELECT 1 FROM public.vehicles v WHERE v.reg_number = d_reg)),
    p_table, p_id, d_jc, d_invoice,
    d_amount, 0, d_narration, d_reference, COALESCE(NULLIF(btrim(d_actor), ''), 'system'), auth.uid()
  );

  RETURN CASE WHEN live.id IS NULL THEN 'posted' ELSE 'reposted' END;
END;
$function$;

-- ── 15. Readers of payment lines: ignore voided lines ───────────────────────
-- public.customer_get_mechanical_case(text,text): voided lines excluded (round-off lines hidden from customers; balance counts round-off as settled)
CREATE OR REPLACE FUNCTION public.customer_get_mechanical_case(p_session_token text, p_reg_number text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
 SET row_security TO 'off'
AS $function$
DECLARE
  v_sess record;
  v_reg text;
  v_regs text[];
  v_entry public.service_reception_entries%ROWTYPE;
  v_inv public.accounts_mechanical_invoices%ROWTYPE;
  v_has_inv boolean := false;
  v_gate jsonb;
  v_has_gate boolean := false;
  v_floor jsonb := 'null'::jsonb;
  v_payments jsonb := '[]'::jsonb;
BEGIN
  SELECT * INTO v_sess FROM public.customer_require_session(p_session_token);
  v_regs := public.customer_my_reg_keys(v_sess.phone);

  IF p_reg_number IS NOT NULL AND btrim(p_reg_number) <> '' THEN
    v_reg := public.customer_assert_reg(p_session_token, p_reg_number);
  END IF;

  SELECT s.*
  INTO v_entry
  FROM public.service_reception_entries s
  WHERE public.customer_norm_reg(s.reg_number) = ANY (v_regs)
    AND (v_reg IS NULL OR public.customer_norm_reg(s.reg_number) = v_reg)
  ORDER BY (s.invoice_done_at IS NULL) DESC, s.created_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF NOT public.is_floor_incharge_service_type(v_entry.service_type) THEN
    RETURN NULL;
  END IF;

  SELECT jsonb_build_object(
    'technician_name', ta.technician_name,
    'technician_code', ta.technician_code,
    'bay_no', ta.bay_no,
    'work_status', ta.work_status,
    'assigned_at', ta.assigned_at,
    'out_ts', ta.out_ts
  )
  INTO v_floor
  FROM public.technician_assignments ta
  WHERE NULLIF(btrim(v_entry.jc_number), '') IS NOT NULL
    AND upper(btrim(ta.job_card_number)) = upper(btrim(v_entry.jc_number))
  ORDER BY ta.id DESC
  LIMIT 1;

  SELECT * INTO v_inv
  FROM public.accounts_mechanical_invoices inv
  WHERE inv.reception_entry_id = v_entry.id;

  v_has_inv := FOUND;

  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', p.id,
        'amount', p.amount,
        'payment_mode', p.payment_mode,
        'reference', p.reference,
        'payment_received_date', p.payment_received_date,
        'posted_at', p.posted_at
      )
      ORDER BY p.posted_at DESC NULLS LAST, p.id DESC
    ),
    '[]'::jsonb
  )
  INTO v_payments
  FROM public.accounts_mechanical_payment_lines p
  WHERE p.reception_entry_id = v_entry.id
    AND p.voided_at IS NULL
    AND p.payment_mode <> 'round_off';

  v_gate := public.customer_get_gate_pass(p_session_token, v_entry.reg_number);
  v_has_gate := v_gate IS NOT NULL
    AND nullif(btrim(coalesce(v_gate->>'gate_pass_no', '')), '') IS NOT NULL;

  RETURN jsonb_build_object(
    'reception_entry_id', v_entry.id,
    'reg_number', v_entry.reg_number,
    'model', v_entry.model,
    'service_type', v_entry.service_type,
    'jc_number', v_entry.jc_number,
    'km_reading', v_entry.km_reading,
    'sa_name', v_entry.sa_name,
    'sa_display_name', v_entry.sa_display_name,
    'branch', v_entry.branch,
    'created_at', v_entry.created_at,
    'invoice_done_at', v_entry.invoice_done_at,
    'expected_invoice_amount', v_entry.expected_invoice_amount,
    'estimate_storage_path', v_entry.estimate_storage_path,
    'estimate_drive_url', v_entry.estimate_drive_url,
    'invoice_storage_path', v_entry.invoice_storage_path,
    'invoice_drive_url', v_entry.invoice_drive_url,
    'gate_pass_issued', coalesce(v_entry.gate_pass_issued, false) OR v_has_gate,
    'gate_pass_number', coalesce(v_entry.gate_pass_number, v_gate->>'gate_pass_no'),
    'floor', coalesce(v_floor, 'null'::jsonb),
    'invoice', CASE
      WHEN v_has_inv THEN jsonb_build_object(
        'invoice_number', v_inv.invoice_number,
        'invoice_date', v_inv.invoice_date,
        'billed_amount', v_inv.billed_amount,
        'amount_received', coalesce(v_inv.amount_received, 0),
        'remaining_amount', public.accounts_mechanical_remaining_amount(v_inv.billed_amount, coalesce(v_inv.amount_received, 0) + coalesce(v_inv.round_off_amount, 0)),
        'payment_status', v_inv.payment_status
      )
      ELSE NULL
    END,
    'payments', coalesce(v_payments, '[]'::jsonb)
  );
END;
$function$;

-- public.customer_get_settlement(text,text): voided lines excluded (round-off lines hidden from customers; balance counts round-off as settled)
CREATE OR REPLACE FUNCTION public.customer_get_settlement(p_session_token text, p_reg_number text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
 SET row_security TO 'off'
AS $function$
declare
  v_sess record;
  v_reg text;
  v_regs text[];
  v_text text;
  v_payload jsonb;
  v_row jsonb;
begin
  select * into v_sess from public.customer_require_session(p_session_token);
  v_regs := public.customer_my_reg_keys(v_sess.phone);
  if p_reg_number is not null and btrim(p_reg_number) <> '' then
    v_reg := public.customer_assert_reg(p_session_token, p_reg_number);
  end if;

  select jsonb_build_object(
    'source', 'bodyshop_settlements',
    'is_bodyshop', true,
    'is_insurance_claim',
      coalesce(s.do_amount, 0) > 0
      or nullif(btrim(coalesce(b.insurance_company, '')), '') is not null
      or nullif(btrim(coalesce(b.claim_intimation_no, '')), '') is not null,
    'repair_card_id', b.id,
    'reception_entry_id', b.reception_entry_id,
    'reg_number', b.reg_number,
    'jc_number', coalesce(s.job_card_no, b.job_card_no),
    'owner_name', b.customer_name,
    'branch', b.branch,
    'service_type', 'Accidental / Bodyshop Repair',
    'insurance_company', nullif(btrim(coalesce(b.insurance_company, s.invoice_account, '')), ''),
    'insurance_policy_no', b.insurance_policy_no,
    'claim_intimation_no', b.claim_intimation_no,
    'invoice_no', s.invoice_number,
    'invoice_date', s.invoice_date,
    'total_billed', coalesce(s.invoice_amount, 0),
    'billed_amount', coalesce(s.invoice_amount, 0),
    'do_amount', coalesce(s.do_amount, 0),
    'do_remaining', coalesce(s.insurance_due_amount, 0),
    'customer_diff_amount', coalesce(s.customer_diff_amount, 0),
    'customer_posted_amount', coalesce(s.customer_posted_amount, 0),
    'customer_remaining_amount', coalesce(s.customer_remaining_amount, 0),
    'customer_settlement_kind', s.customer_settlement_kind,
    'outstanding_amount', coalesce(s.outstanding_amount, 0),
    'amount_received', coalesce(s.customer_posted_amount, 0),
    'remaining_amount', coalesce(s.customer_remaining_amount, 0),
    'remaining_due', coalesce(s.customer_remaining_amount, 0),
    'status', coalesce(s.derived_payment_status, s.customer_payment_status, 'pending'),
    'do_payment_status', s.do_payment_status,
    'customer_payment_status', s.customer_payment_status,
    'updated_at', coalesce(s.updated_at, s.created_at),
    'payments', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', l.id,
          'amount', l.amount,
          'payment_mode', coalesce(nullif(btrim(l.payment_mode), ''), 'Accounts Cleared'),
          'reference', l.reference,
          'posted_at', coalesce(l.created_at, l.txn_date::timestamptz),
          'payment_received_date', to_char(l.txn_date, 'DD Mon YYYY'),
          'voucher_no', l.voucher_no
        )
        order by l.txn_date desc nulls last, l.id desc
      )
      from public.bodyshop_settlement_lines l
      where l.repair_card_id = b.id
        and l.party = 'customer'
        and coalesce(l.is_reversed, false) = false
        and l.line_type = 'receipt'
    ), '[]'::jsonb)
  )
  into v_row
  from public.bodyshop_settlements s
  join public.bodyshop_repair_cards b on b.id = s.repair_card_id
  where public.customer_norm_reg(b.reg_number) = any(v_regs)
    and (v_reg is null or public.customer_norm_reg(b.reg_number) = v_reg)
    and (
      s.invoice_amount is not null
      or nullif(btrim(coalesce(s.invoice_number, '')), '') is not null
    )
  order by coalesce(s.updated_at, s.created_at) desc nulls last
  limit 1;

  if v_row is not null then
    return v_row;
  end if;

  select b.feedback_text
  into v_text
  from public.post_feedback_bot_data b
  where b.mode = 'customer_payment_payload'
    and (
      public.customer_last10_digits(b.mobile_number) = v_sess.phone
      or public.customer_norm_reg(b.vehicle_registration_number) = any(v_regs)
    )
    and (v_reg is null or public.customer_norm_reg(b.vehicle_registration_number) = v_reg)
  order by b.created_at desc
  limit 1;

  if v_text is not null then
    begin
      v_payload := v_text::jsonb;
    exception when others then
      v_payload := null;
    end;
    if v_payload is not null
      and coalesce((v_payload->>'total_billed')::numeric, (v_payload->>'billed_amount')::numeric, 0) > 0
    then
      return v_payload || jsonb_build_object('source', 'customer_payment_payload');
    end if;
  end if;

  if to_regclass('public.accounts_mechanical_invoices') is not null then
    execute
      $q$
      select jsonb_build_object(
        'source', 'accounts_mechanical_invoices',
        'is_bodyshop', false,
        'reception_entry_id', s.id,
        'reg_number', s.reg_number,
        'jc_number', coalesce(inv.jc_number, s.jc_number),
        'owner_name', s.owner_name,
        'branch', s.branch,
        'service_type', s.service_type,
        'invoice_no', inv.invoice_number,
        'invoice_date', inv.invoice_date,
        'total_billed', inv.billed_amount,
        'billed_amount', inv.billed_amount,
        'amount_received', coalesce(inv.amount_received, 0),
        'remaining_amount', public.accounts_mechanical_remaining_amount(inv.billed_amount, coalesce(inv.amount_received, 0) + coalesce(inv.round_off_amount, 0)),
        'remaining_due', public.accounts_mechanical_remaining_amount(inv.billed_amount, coalesce(inv.amount_received, 0) + coalesce(inv.round_off_amount, 0)),
        'status', inv.payment_status,
        'keep_on_credit', coalesce(inv.keep_on_credit, false),
        'keep_on_credit_reason', inv.keep_on_credit_reason,
        'invoice_drive_url', s.invoice_drive_url,
        'invoice_storage_path', s.invoice_storage_path,
        'updated_at', coalesce(inv.updated_at, inv.captured_at, s.created_at),
        'payments', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', p.id, 'amount', p.amount, 'payment_mode', p.payment_mode,
            'reference', p.reference, 'remark', p.remark, 'posted_at', p.posted_at,
            'payment_received_date', p.payment_received_date, 'voucher_no', p.voucher_no
          ) order by p.posted_at desc)
          from public.accounts_mechanical_payment_lines p
          where p.reception_entry_id = s.id
            and p.voided_at is null
            and p.payment_mode <> 'round_off'
        ), '[]'::jsonb)
      )
      from public.accounts_mechanical_invoices inv
      join public.service_reception_entries s on s.id = inv.reception_entry_id
      where public.customer_norm_reg(s.reg_number) = any($1)
        and ($2::text is null or public.customer_norm_reg(s.reg_number) = $2)
        and inv.billed_amount is not null
      order by coalesce(inv.updated_at, inv.captured_at, s.created_at) desc nulls last
      limit 1
      $q$
    into v_row
    using v_regs, v_reg;
    if v_row is not null then
      return v_row;
    end if;
  end if;

  select jsonb_build_object(
    'source', 'reception_expected',
    'reception_entry_id', s.id,
    'reg_number', s.reg_number,
    'jc_number', s.jc_number,
    'owner_name', s.owner_name,
    'branch', s.branch,
    'service_type', s.service_type,
    'total_billed', s.expected_invoice_amount,
    'billed_amount', s.expected_invoice_amount,
    'amount_received', 0,
    'remaining_amount', s.expected_invoice_amount,
    'remaining_due', s.expected_invoice_amount,
    'status', case when s.invoice_done_at is null then 'pending' else 'invoiced' end,
    'invoice_drive_url', s.invoice_drive_url,
    'invoice_storage_path', s.invoice_storage_path,
    'payments', '[]'::jsonb,
    'updated_at', coalesce(s.invoice_done_at, s.created_at)
  )
  into v_row
  from public.service_reception_entries s
  where public.customer_norm_reg(s.reg_number) = any(v_regs)
    and (v_reg is null or public.customer_norm_reg(s.reg_number) = v_reg)
    and s.expected_invoice_amount is not null
    and s.expected_invoice_amount > 0
  order by (s.invoice_done_at is null) desc, s.created_at desc
  limit 1;

  return v_row;
end;
$function$;

-- public.list_accounts_mechanical_payments(bigint): voided lines excluded
CREATE OR REPLACE FUNCTION public.list_accounts_mechanical_payments(p_reception_entry_id bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
 SET row_security TO 'off'
AS $function$
DECLARE
  v_rows jsonb;
BEGIN
  IF NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires accounts view'
      USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(
    jsonb_agg(to_jsonb(l) ORDER BY l.posted_at ASC, l.id ASC),
    '[]'::jsonb
  )
    INTO v_rows
    FROM public.accounts_mechanical_payment_lines l
   WHERE l.reception_entry_id = p_reception_entry_id
     AND l.voided_at IS NULL;

  RETURN v_rows;
END;
$function$;

-- public.cash_book_backfill_auto_receipts(text,date,boolean): voided lines excluded
CREATE OR REPLACE FUNCTION public.cash_book_backfill_auto_receipts(p_branch text, p_from date DEFAULT NULL::date, p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET row_security TO 'off'
AS $function$
DECLARE
  b public.cash_book_branches%ROWTYPE;
  v_from date;
  v_result jsonb;
  c record;
  v_action text;
  v_counts jsonb := '{}'::jsonb;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'permission denied: cash book backfill requires admin' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO b FROM public.cash_book_branches WHERE branch = p_branch;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cash book branch % not found', p_branch USING ERRCODE = 'P0002';
  END IF;
  v_from := COALESCE(p_from, b.auto_post_from);
  IF v_from < b.auto_post_from THEN
    RAISE EXCEPTION 'start date % is before the cut-over % (earlier months come from the Tally import)', v_from, b.auto_post_from
      USING ERRCODE = '23514';
  END IF;

  CREATE TEMP TABLE IF NOT EXISTS _cb_backfill (src text, id bigint, amount numeric, posted boolean) ON COMMIT DROP;
  TRUNCATE _cb_backfill;

  INSERT INTO _cb_backfill
  SELECT 'accounts_mechanical_payment_lines', l.id, l.amount,
         EXISTS (SELECT 1 FROM public.cash_book_entries x
                  WHERE x.source_table = 'accounts_mechanical_payment_lines' AND x.source_id = l.id
                    AND x.status = 'posted' AND x.reverses_entry_id IS NULL)
    FROM public.accounts_mechanical_payment_lines l
    JOIN public.service_reception_entries e ON e.id = l.reception_entry_id
   WHERE l.payment_mode = 'cash'
     AND l.voided_at IS NULL
     AND l.payment_received_date >= v_from
     AND public.cash_book_branch_for(COALESCE(NULLIF(btrim(e.branch), ''), e.location)) = p_branch;

  INSERT INTO _cb_backfill
  SELECT 'bodyshop_settlement_lines', l.id, l.amount,
         EXISTS (SELECT 1 FROM public.cash_book_entries x
                  WHERE x.source_table = 'bodyshop_settlement_lines' AND x.source_id = l.id
                    AND x.status = 'posted' AND x.reverses_entry_id IS NULL)
    FROM public.bodyshop_settlement_lines l
    JOIN public.bodyshop_repair_cards rc ON rc.id = l.repair_card_id
   WHERE l.line_type = 'receipt' AND l.party = 'customer' AND l.payment_mode = 'cash'
     AND NOT l.is_reversed
     AND NOT EXISTS (SELECT 1 FROM public.bodyshop_settlement_lines x WHERE x.reverses_line_id = l.id)
     AND l.txn_date >= v_from
     AND public.cash_book_branch_for(rc.branch) = p_branch;

  SELECT jsonb_build_object(
    'branch', p_branch,
    'from', v_from,
    'dry_run', p_dry_run,
    'mechanical_count', count(*) FILTER (WHERE src = 'accounts_mechanical_payment_lines'),
    'mechanical_amount', COALESCE(sum(amount) FILTER (WHERE src = 'accounts_mechanical_payment_lines'), 0),
    'bodyshop_count', count(*) FILTER (WHERE src = 'bodyshop_settlement_lines'),
    'bodyshop_amount', COALESCE(sum(amount) FILTER (WHERE src = 'bodyshop_settlement_lines'), 0),
    'total_count', count(*),
    'total_amount', COALESCE(sum(amount), 0),
    'already_posted_count', count(*) FILTER (WHERE posted),
    'to_post_count', count(*) FILTER (WHERE NOT posted),
    'to_post_amount', COALESCE(sum(amount) FILTER (WHERE NOT posted), 0)
  ) INTO v_result
  FROM _cb_backfill;

  IF p_dry_run THEN
    RETURN v_result;
  END IF;

  FOR c IN SELECT src, id FROM _cb_backfill ORDER BY src, id LOOP
    v_action := public.cash_book_sync_source(c.src, c.id);
    v_counts := jsonb_set(v_counts, ARRAY[v_action], to_jsonb(COALESCE((v_counts ->> v_action)::int, 0) + 1));
  END LOOP;

  v_result := v_result || jsonb_build_object('actions', v_counts,
                                             'cash_in_hand', public.cash_book_cash_in_hand(p_branch));
  PERFORM public.cash_book_audit('cash_book_backfill', p_branch, v_result);
  RETURN v_result;
END;
$function$;

-- public.service_advisor_seed_mechanical_billed_amount(bigint,numeric): voided lines excluded
CREATE OR REPLACE FUNCTION public.service_advisor_seed_mechanical_billed_amount(p_reception_entry_id bigint, p_amount numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET row_security TO 'off'
AS $function$
DECLARE
  v_entry public.service_reception_entries%ROWTYPE;
  v_existing public.accounts_mechanical_invoices%ROWTYPE;
  v_has_lines boolean := false;
  v_actor text;
  v_billed numeric;
  v_jc text;
BEGIN
  SELECT * INTO v_entry
    FROM public.service_reception_entries
   WHERE id = p_reception_entry_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  v_jc := NULLIF(btrim(v_entry.jc_number), '');
  IF v_jc IS NULL THEN
    RETURN;
  END IF;
  IF NOT public.is_floor_incharge_service_type(v_entry.service_type) THEN
    RETURN;
  END IF;

  IF p_amount IS NOT NULL AND p_amount < 0 THEN
    RAISE EXCEPTION 'expected_invoice_amount cannot be negative'
      USING ERRCODE = '23514';
  END IF;

  v_billed := CASE WHEN p_amount IS NULL THEN NULL ELSE round(p_amount, 2) END;

  SELECT * INTO v_existing
    FROM public.accounts_mechanical_invoices
   WHERE reception_entry_id = p_reception_entry_id;

  IF FOUND THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.accounts_mechanical_payment_lines l
      WHERE l.reception_entry_id = p_reception_entry_id
        AND l.voided_at IS NULL
    ) INTO v_has_lines;

    -- DBL-0082: lock only after financial activity (any payment line).
    -- invoice_number alone is Accounts capture, not a billed freeze.
    IF v_has_lines THEN
      RETURN;
    END IF;

    UPDATE public.accounts_mechanical_invoices
       SET jc_number = v_jc,
           billed_amount = v_billed,
           updated_at = now()
     WHERE reception_entry_id = p_reception_entry_id;
  ELSE
    v_actor := COALESCE(
      NULLIF(auth.jwt() ->> 'email', ''),
      NULLIF(auth.uid()::text, ''),
      'system'
    );

    INSERT INTO public.accounts_mechanical_invoices (
      reception_entry_id, jc_number, invoice_number, invoice_date, billed_amount,
      payment_status, amount_received, payment_notes, captured_by, captured_at, updated_at
    ) VALUES (
      p_reception_entry_id,
      v_jc,
      NULL,
      NULL,
      v_billed,
      'pending',
      NULL,
      NULL,
      v_actor,
      now(),
      now()
    );
  END IF;

  IF to_regprocedure('public.accounts_mechanical_recalc(bigint)') IS NOT NULL THEN
    PERFORM public.accounts_mechanical_recalc(p_reception_entry_id);
  END IF;
END;
$function$;

-- public.upsert_accounts_mechanical_invoice(bigint,text,date,numeric,text,numeric,text): voided lines excluded
CREATE OR REPLACE FUNCTION public.upsert_accounts_mechanical_invoice(p_reception_entry_id bigint, p_invoice_number text DEFAULT NULL::text, p_invoice_date date DEFAULT NULL::date, p_billed_amount numeric DEFAULT NULL::numeric, p_payment_status text DEFAULT NULL::text, p_amount_received numeric DEFAULT NULL::numeric, p_payment_notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET row_security TO 'off'
AS $function$
DECLARE
  v_entry public.service_reception_entries%ROWTYPE;
  v_actor text;
  v_existing public.accounts_mechanical_invoices%ROWTYPE;
  v_has_lines boolean := false;
  v_invoice_number text;
  v_invoice_date date;
  v_billed numeric;
  v_notes text;
BEGIN
  IF NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires accounts view'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_entry
    FROM public.service_reception_entries
   WHERE id = p_reception_entry_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'reception entry % not found', p_reception_entry_id
      USING ERRCODE = 'P0002';
  END IF;
  IF v_entry.invoice_done_at IS NULL THEN
    RAISE EXCEPTION 'case is not Mark Done on Service Advisor'
      USING ERRCODE = '23514';
  END IF;
  IF NOT public.is_floor_incharge_service_type(v_entry.service_type) THEN
    RAISE EXCEPTION 'not a mechanical Floor Incharge service type'
      USING ERRCODE = '23514';
  END IF;
  IF NULLIF(btrim(v_entry.jc_number), '') IS NULL THEN
    RAISE EXCEPTION 'jc_number is required'
      USING ERRCODE = '23514';
  END IF;
  IF p_billed_amount IS NOT NULL AND p_billed_amount < 0 THEN
    RAISE EXCEPTION 'billed_amount cannot be negative'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_existing
    FROM public.accounts_mechanical_invoices
   WHERE reception_entry_id = p_reception_entry_id;

  IF FOUND THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.accounts_mechanical_payment_lines l
      WHERE l.reception_entry_id = p_reception_entry_id
        AND l.voided_at IS NULL
    ) INTO v_has_lines;
  END IF;

  IF v_has_lines THEN
    v_invoice_number := COALESCE(
      NULLIF(btrim(v_existing.invoice_number), ''),
      NULLIF(btrim(p_invoice_number), '')
    );
    v_invoice_date := COALESCE(v_existing.invoice_date, p_invoice_date);
    v_billed := v_existing.billed_amount;
  ELSE
    v_invoice_number := NULLIF(btrim(p_invoice_number), '');
    v_invoice_date := p_invoice_date;
    v_billed := CASE WHEN p_billed_amount IS NULL THEN NULL ELSE round(p_billed_amount, 2) END;
  END IF;

  IF v_has_lines OR p_payment_notes IS NULL THEN
    v_notes := v_existing.payment_notes;
  ELSE
    v_notes := NULLIF(btrim(p_payment_notes), '');
  END IF;

  v_actor := COALESCE(
    NULLIF(auth.jwt() ->> 'email', ''),
    NULLIF(auth.uid()::text, ''),
    'system'
  );

  INSERT INTO public.accounts_mechanical_invoices (
    reception_entry_id, jc_number, invoice_number, invoice_date, billed_amount,
    payment_status, amount_received, payment_notes, captured_by, captured_at, updated_at
  ) VALUES (
    p_reception_entry_id,
    btrim(v_entry.jc_number),
    v_invoice_number,
    v_invoice_date,
    v_billed,
    'pending',
    NULL,
    v_notes,
    v_actor,
    now(),
    now()
  )
  ON CONFLICT (reception_entry_id) DO UPDATE SET
    jc_number = EXCLUDED.jc_number,
    invoice_number = EXCLUDED.invoice_number,
    invoice_date = EXCLUDED.invoice_date,
    billed_amount = EXCLUDED.billed_amount,
    payment_notes = EXCLUDED.payment_notes,
    updated_at = now();

  PERFORM public.accounts_mechanical_recalc(p_reception_entry_id);
  PERFORM public.accounts_mechanical_assign_eligible_null_vouchers(p_reception_entry_id, NULL);
  RETURN public.accounts_mechanical_case_json(p_reception_entry_id);
END;
$function$;

-- public.accounts_mechanical_assign_eligible_null_vouchers(bigint,text): voided lines excluded
CREATE OR REPLACE FUNCTION public.accounts_mechanical_assign_eligible_null_vouchers(p_reception_entry_id bigint DEFAULT NULL::bigint, p_jc_number text DEFAULT NULL::text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET row_security TO 'off'
AS $function$
DECLARE
  r record;
  v_assigned text;
  v_count integer := 0;
  v_jc text;
BEGIN
  v_jc := NULLIF(upper(btrim(COALESCE(p_jc_number, ''))), '');

  FOR r IN
    SELECT
      l.id,
      l.payment_mode,
      public.accounts_mechanical_effective_invoice_date(l.reception_entry_id) AS eff_date
      FROM public.accounts_mechanical_payment_lines l
      JOIN public.accounts_mechanical_invoices inv ON inv.id = l.mechanical_invoice_id
      JOIN public.service_reception_entries e ON e.id = l.reception_entry_id
     WHERE l.voucher_no IS NULL
       AND l.voided_at IS NULL
       AND l.payment_mode IN ('cash', 'upi', 'card')
       AND (p_reception_entry_id IS NULL OR l.reception_entry_id = p_reception_entry_id)
       AND (
         v_jc IS NULL
         OR upper(btrim(COALESCE(NULLIF(btrim(inv.jc_number), ''), e.jc_number))) = v_jc
       )
       AND public.accounts_mechanical_effective_invoice_date(l.reception_entry_id) >= DATE '2026-09-02'
     ORDER BY
       public.accounts_mechanical_effective_invoice_date(l.reception_entry_id) ASC,
       l.payment_received_date ASC,
       l.posted_at ASC,
       l.id ASC
  LOOP
    UPDATE public.accounts_mechanical_payment_lines
       SET voucher_no = public.accounts_mechanical_next_voucher_no(r.payment_mode, r.eff_date)
     WHERE id = r.id
       AND voucher_no IS NULL
    RETURNING voucher_no INTO v_assigned;

    IF v_assigned IS NOT NULL THEN
      v_count := v_count + 1;
    END IF;
  END LOOP;

  RETURN v_count;
END;
$function$;

-- ── 16. Access: read via RLS for Accounts users, writes only through RPCs ───
ALTER TABLE public.accounts_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounts_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounts_customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounts_credit_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounts_credit_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounts_credit_followups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounts_gatepasses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounts_gatepass_prints ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounts_gatepass_counters ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.accounts_settings, public.accounts_audit_log, public.accounts_customers, public.accounts_credit_limits,
  public.accounts_credit_requests, public.accounts_credit_followups, public.accounts_gatepasses,
  public.accounts_gatepass_prints, public.accounts_gatepass_counters
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE
  public.accounts_settings, public.accounts_audit_log, public.accounts_customers, public.accounts_credit_limits,
  public.accounts_credit_requests, public.accounts_credit_followups, public.accounts_gatepasses,
  public.accounts_gatepass_prints
  TO authenticated;
-- Insert-only, for everyone (the trigger also refuses UPDATE / DELETE / TRUNCATE for table owners).
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.accounts_audit_log FROM service_role;

CREATE POLICY accounts_settings_select ON public.accounts_settings FOR SELECT TO authenticated USING ((SELECT public.accounts_can_access()));
CREATE POLICY accounts_audit_log_select ON public.accounts_audit_log FOR SELECT TO authenticated USING ((SELECT public.accounts_can_access()));
CREATE POLICY accounts_customers_select ON public.accounts_customers FOR SELECT TO authenticated USING ((SELECT public.accounts_can_access()));
CREATE POLICY accounts_credit_limits_select ON public.accounts_credit_limits FOR SELECT TO authenticated USING ((SELECT public.accounts_can_access()));
CREATE POLICY accounts_credit_requests_select ON public.accounts_credit_requests FOR SELECT TO authenticated USING ((SELECT public.accounts_can_access()));
CREATE POLICY accounts_credit_followups_select ON public.accounts_credit_followups FOR SELECT TO authenticated USING ((SELECT public.accounts_can_access()));
CREATE POLICY accounts_gatepasses_select ON public.accounts_gatepasses FOR SELECT TO authenticated USING ((SELECT public.accounts_can_access()));
CREATE POLICY accounts_gatepass_prints_select ON public.accounts_gatepass_prints FOR SELECT TO authenticated USING ((SELECT public.accounts_can_access()));

-- Money tables: no direct writes from the app (reads unchanged).
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.accounts_mechanical_payment_lines FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.accounts_mechanical_invoices FROM anon, authenticated;

-- Internal helpers: not callable from the app.
REVOKE EXECUTE ON FUNCTION public.accounts_audit(text, text, bigint, text, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.accounts_row_status_internal(bigint) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.accounts_mechanical_recalc(bigint) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.accounts_customer_for_entry(bigint) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.accounts_trg_recalc_from_line() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.accounts_trg_recalc_from_invoice() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.accounts_trg_recalc_from_credit() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.accounts_trg_settings_changed() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.accounts_row_status(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounts_row_status(bigint) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.accounts_can_modify() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.accounts_has_permission(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accounts_can_modify() TO authenticated;
GRANT EXECUTE ON FUNCTION public.accounts_has_permission(text) TO authenticated;

-- ── 17. Recompute every invoice row (amount_received now excludes round-off) ─
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT reception_entry_id FROM public.accounts_mechanical_invoices LOOP
    PERFORM public.accounts_mechanical_recalc(r.reception_entry_id);
  END LOOP;
END;
$$;
