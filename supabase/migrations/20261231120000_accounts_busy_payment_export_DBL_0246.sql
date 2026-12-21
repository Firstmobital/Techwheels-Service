-- DBL-0246 — ACCOUNTS-005 BUSY payment export tracking, batches, reconciliation.
-- Rollback: supabase/sql_checks/rollback/accounts_busy_payment_export_rollback_DBL_0246.sql

BEGIN;

-- ── Settings (workflow gates) ───────────────────────────────────────────────
ALTER TABLE public.accounts_settings
  ADD COLUMN IF NOT EXISTS busy_payment_historical_reconciliation_completed_at timestamptz,
  ADD COLUMN IF NOT EXISTS busy_payment_regular_export_enabled boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.accounts_settings.busy_payment_historical_reconciliation_completed_at IS
  'When set, historical reconciliation is marked complete (admin). Required before enabling regular pending-export workflow.';
COMMENT ON COLUMN public.accounts_settings.busy_payment_regular_export_enabled IS
  'When true (and historical complete), BUSY export uses backlog recovery. Default false until admin enables.';

-- ── Per-voucher state ───────────────────────────────────────────────────────
CREATE TABLE public.accounts_busy_payment_voucher_state (
  source_module text NOT NULL CHECK (source_module IN ('mechanical', 'bodyshop')),
  source_line_id bigint NOT NULL,
  voucher_no text NOT NULL,
  reconciliation_status text NOT NULL DEFAULT 'unreviewed'
    CHECK (reconciliation_status IN ('unreviewed', 'verified_imported', 'verified_missing')),
  import_confirmed_at timestamptz,
  import_confirmed_by uuid,
  import_confirmation_kind text CHECK (import_confirmation_kind IS NULL OR import_confirmation_kind IN ('batch', 'historical', 'admin_correction')),
  first_exported_at timestamptz,
  needs_busy_correction boolean NOT NULL DEFAULT false,
  correction_noted_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source_module, source_line_id)
);

CREATE INDEX idx_abp_voucher_state_voucher ON public.accounts_busy_payment_voucher_state (voucher_no);
CREATE INDEX idx_abp_voucher_state_recon ON public.accounts_busy_payment_voucher_state (reconciliation_status);
CREATE INDEX idx_abp_voucher_state_correction ON public.accounts_busy_payment_voucher_state (needs_busy_correction) WHERE needs_busy_correction;

-- ── Export batches ───────────────────────────────────────────────────────────
CREATE TABLE public.accounts_busy_payment_export_batches (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  batch_code text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_by uuid NOT NULL,
  created_by_name text,
  source_module text NOT NULL CHECK (source_module IN ('mechanical', 'bodyshop')),
  payment_mode text NOT NULL CHECK (payment_mode IN ('cash', 'upi', 'card')),
  period_from date NOT NULL,
  period_to date NOT NULL,
  branch_filter text,
  export_scope text NOT NULL CHECK (export_scope IN ('desk', 'regular')),
  voucher_count integer NOT NULL CHECK (voucher_count >= 0),
  total_amount numeric(14,2) NOT NULL DEFAULT 0,
  workbook_sha256 text,
  idempotency_key text,
  generation_status text NOT NULL DEFAULT 'prepared' CHECK (generation_status IN ('prepared', 'failed'))
);

CREATE UNIQUE INDEX accounts_busy_payment_export_batches_idem
  ON public.accounts_busy_payment_export_batches (created_by, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_abp_batches_created ON public.accounts_busy_payment_export_batches (created_at DESC);

CREATE TABLE public.accounts_busy_payment_export_batch_lines (
  batch_id bigint NOT NULL REFERENCES public.accounts_busy_payment_export_batches (id) ON DELETE CASCADE,
  source_module text NOT NULL CHECK (source_module IN ('mechanical', 'bodyshop')),
  source_line_id bigint NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  row_snapshot jsonb NOT NULL,
  previously_exported boolean NOT NULL DEFAULT false,
  confirmed_at timestamptz,
  confirmed_by uuid,
  PRIMARY KEY (batch_id, source_module, source_line_id)
);

CREATE INDEX idx_abp_batch_lines_source ON public.accounts_busy_payment_export_batch_lines (source_module, source_line_id);

-- ── RLS ─────────────────────────────────────────────────────────────────────
ALTER TABLE public.accounts_busy_payment_voucher_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounts_busy_payment_export_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounts_busy_payment_export_batch_lines ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.accounts_busy_payment_voucher_state FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.accounts_busy_payment_export_batches FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.accounts_busy_payment_export_batch_lines FROM PUBLIC, anon;

CREATE POLICY abp_voucher_state_select ON public.accounts_busy_payment_voucher_state
  FOR SELECT TO authenticated USING ((SELECT public.accounts_can_access()));
CREATE POLICY abp_batches_select ON public.accounts_busy_payment_export_batches
  FOR SELECT TO authenticated USING ((SELECT public.accounts_can_access()));
CREATE POLICY abp_batch_lines_select ON public.accounts_busy_payment_export_batch_lines
  FOR SELECT TO authenticated USING ((SELECT public.accounts_can_access()));

-- ── Constants / helpers ─────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.accounts_busy_payment_cutoff()
RETURNS date LANGUAGE sql IMMUTABLE AS $$ SELECT DATE '2026-09-02' $$;

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_require_view()
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT public.accounts_can_access() THEN
    RAISE EXCEPTION 'permission denied: requires accounts view' USING ERRCODE = '42501';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_require_modify()
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT public.accounts_can_modify() THEN
    RAISE EXCEPTION 'permission denied: requires accounts modify' USING ERRCODE = '42501';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_require_admin()
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'permission denied: requires administrator' USING ERRCODE = '42501';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_is_imported(
  p_reconciliation_status text, p_import_confirmed_at timestamptz
) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT p_import_confirmed_at IS NOT NULL OR p_reconciliation_status = 'verified_imported';
$$;

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_dms_invoice_date_for_jc(p_jc text)
RETURNS date
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
  WITH dates AS (
    SELECT DISTINCT d.invoice_date::date AS invoice_date
      FROM public.psf_revenue_dms d
     WHERE upper(btrim(COALESCE(d.job_card_number, ''))) = upper(btrim(COALESCE(p_jc, '')))
       AND btrim(COALESCE(p_jc, '')) <> ''
       AND d.invoice_date IS NOT NULL
       AND btrim(COALESCE(d.invoice_number, '')) <> ''
       AND COALESCE(lower(btrim(d.invoice_status)), '') NOT LIKE '%cancel%'
  )
  SELECT CASE WHEN count(*) = 1 THEN min(invoice_date) END FROM dates;
$$;

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_mech_line_export_date(
  p_reception_entry_id bigint,
  p_payment_received_date date,
  p_invoice_date date
) RETURNS date
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
  SELECT COALESCE(
    p_payment_received_date,
    p_invoice_date,
    public.accounts_busy_payment_dms_invoice_date_for_jc(
      (SELECT e.jc_number FROM public.service_reception_entries e WHERE e.id = p_reception_entry_id)
    )
  );
$$;

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_mech_export_date(
  p_payment_received_date date, p_invoice_date date
) RETURNS date
LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(p_payment_received_date, p_invoice_date);
$$;

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_workflow_status()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
DECLARE v_s public.accounts_settings%ROWTYPE;
BEGIN
  PERFORM public.accounts_busy_payment_require_view();
  SELECT * INTO v_s FROM public.accounts_settings;
  RETURN jsonb_build_object(
    'cutoff', public.accounts_busy_payment_cutoff(),
    'historical_reconciliation_completed_at', v_s.busy_payment_historical_reconciliation_completed_at,
    'regular_export_enabled', v_s.busy_payment_regular_export_enabled,
    'regular_export_allowed', v_s.busy_payment_historical_reconciliation_completed_at IS NOT NULL AND v_s.busy_payment_regular_export_enabled,
    'unreviewed_eligible_count', public.accounts_busy_payment_count_unreviewed_eligible(NULL, NULL, NULL)
  );
END;
$$;

-- Flag correction when imported voucher line is voided (mechanical).
CREATE OR REPLACE FUNCTION public.accounts_busy_payment_trg_mech_void()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NEW.voided_at IS NOT NULL AND (OLD.voided_at IS NULL) AND OLD.voucher_no IS NOT NULL THEN
    UPDATE public.accounts_busy_payment_voucher_state s
       SET needs_busy_correction = true,
           correction_noted_at = COALESCE(s.correction_noted_at, clock_timestamp()),
           updated_at = now()
     WHERE s.source_module = 'mechanical'
       AND s.source_line_id = NEW.id
       AND public.accounts_busy_payment_is_imported(s.reconciliation_status, s.import_confirmed_at);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_accounts_busy_payment_mech_void ON public.accounts_mechanical_payment_lines;
CREATE TRIGGER trg_accounts_busy_payment_mech_void
  AFTER UPDATE OF voided_at ON public.accounts_mechanical_payment_lines
  FOR EACH ROW EXECUTE FUNCTION public.accounts_busy_payment_trg_mech_void();

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_trg_bs_reversed()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NEW.is_reversed AND NOT OLD.is_reversed AND OLD.voucher_no IS NOT NULL THEN
    UPDATE public.accounts_busy_payment_voucher_state s
       SET needs_busy_correction = true,
           correction_noted_at = COALESCE(s.correction_noted_at, clock_timestamp()),
           updated_at = now()
     WHERE s.source_module = 'bodyshop'
       AND s.source_line_id = NEW.id
       AND public.accounts_busy_payment_is_imported(s.reconciliation_status, s.import_confirmed_at);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_accounts_busy_payment_bs_reversed ON public.bodyshop_settlement_lines;
CREATE TRIGGER trg_accounts_busy_payment_bs_reversed
  AFTER UPDATE OF is_reversed ON public.bodyshop_settlement_lines
  FOR EACH ROW EXECUTE FUNCTION public.accounts_busy_payment_trg_bs_reversed();

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_trg_mech_delete()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF OLD.voucher_no IS NOT NULL THEN
    UPDATE public.accounts_busy_payment_voucher_state s
       SET needs_busy_correction = true,
           correction_noted_at = COALESCE(s.correction_noted_at, clock_timestamp()),
           updated_at = now()
     WHERE s.source_module = 'mechanical'
       AND s.source_line_id = OLD.id
       AND public.accounts_busy_payment_is_imported(s.reconciliation_status, s.import_confirmed_at);
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_accounts_busy_payment_mech_delete ON public.accounts_mechanical_payment_lines;
CREATE TRIGGER trg_accounts_busy_payment_mech_delete
  AFTER DELETE ON public.accounts_mechanical_payment_lines
  FOR EACH ROW EXECUTE FUNCTION public.accounts_busy_payment_trg_mech_delete();

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_count_unreviewed_eligible(
  p_module text DEFAULT NULL,
  p_mode text DEFAULT NULL,
  p_branch text DEFAULT NULL
) RETURNS bigint
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
DECLARE v_cnt bigint := 0; v_m bigint := 0; v_b bigint := 0;
BEGIN
  IF p_module IS NULL OR p_module = 'mechanical' THEN
    SELECT count(*) INTO v_m
      FROM public.accounts_mechanical_payment_lines l
      JOIN public.service_reception_entries e ON e.id = l.reception_entry_id
      LEFT JOIN public.accounts_mechanical_invoices i ON i.reception_entry_id = l.reception_entry_id
      LEFT JOIN public.accounts_busy_payment_voucher_state s ON s.source_module = 'mechanical' AND s.source_line_id = l.id
     WHERE l.voided_at IS NULL AND l.voucher_no IS NOT NULL
       AND lower(l.payment_mode) IN ('cash', 'upi', 'card')
       AND (p_mode IS NULL OR lower(l.payment_mode) = lower(p_mode))
       AND public.accounts_busy_payment_mech_line_export_date(l.reception_entry_id, l.payment_received_date, i.invoice_date)
           >= public.accounts_busy_payment_cutoff()
       AND (p_branch IS NULL OR btrim(p_branch) = '' OR e.branch = p_branch)
       AND COALESCE(s.reconciliation_status, 'unreviewed') = 'unreviewed'
       AND NOT public.accounts_busy_payment_is_imported(COALESCE(s.reconciliation_status, 'unreviewed'), s.import_confirmed_at);
  END IF;
  IF p_module IS NULL OR p_module = 'bodyshop' THEN
    SELECT count(*) INTO v_b
      FROM public.bodyshop_settlement_lines l
      JOIN public.bodyshop_repair_cards c ON c.id = l.repair_card_id
      LEFT JOIN public.accounts_busy_payment_voucher_state s ON s.source_module = 'bodyshop' AND s.source_line_id = l.id
     WHERE NOT l.is_reversed AND l.voucher_no IS NOT NULL
       AND lower(l.party) = 'customer' AND lower(l.line_type) = 'receipt' AND upper(l.component) = 'CUSTOMER'
       AND lower(l.payment_mode) IN ('cash', 'upi', 'card')
       AND (p_mode IS NULL OR lower(l.payment_mode) = lower(p_mode))
       AND l.txn_date::date >= public.accounts_busy_payment_cutoff()
       AND (p_branch IS NULL OR btrim(p_branch) = '' OR c.branch = p_branch)
       AND COALESCE(s.reconciliation_status, 'unreviewed') = 'unreviewed'
       AND NOT public.accounts_busy_payment_is_imported(COALESCE(s.reconciliation_status, 'unreviewed'), s.import_confirmed_at);
  END IF;
  v_cnt := COALESCE(v_m, 0) + COALESCE(v_b, 0);
  RETURN v_cnt;
END;
$$;

-- ── Admin workflow RPCs ───────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.accounts_busy_payment_admin_complete_historical_reconciliation()
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
DECLARE v_s public.accounts_settings%ROWTYPE;
BEGIN
  PERFORM public.accounts_busy_payment_require_admin();
  SELECT * INTO v_s FROM public.accounts_settings FOR UPDATE;
  UPDATE public.accounts_settings
     SET busy_payment_historical_reconciliation_completed_at = COALESCE(busy_payment_historical_reconciliation_completed_at, clock_timestamp()),
         updated_at = now(), updated_by = auth.uid()
   WHERE id = true;
  PERFORM public.accounts_audit('busy_payment_workflow', 'accounts_settings', NULL, 'historical_reconciliation_complete',
    to_jsonb(v_s), (SELECT to_jsonb(s) FROM public.accounts_settings s));
  RETURN public.accounts_busy_payment_workflow_status();
END;
$$;

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_admin_set_regular_export(p_enabled boolean)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
DECLARE v_s public.accounts_settings%ROWTYPE;
BEGIN
  PERFORM public.accounts_busy_payment_require_admin();
  SELECT * INTO v_s FROM public.accounts_settings FOR UPDATE;
  IF p_enabled AND v_s.busy_payment_historical_reconciliation_completed_at IS NULL THEN
    RAISE EXCEPTION 'complete historical reconciliation before enabling regular export' USING ERRCODE = '22023';
  END IF;
  IF p_enabled AND public.accounts_busy_payment_count_unreviewed_eligible(NULL, NULL, NULL) > 0 THEN
    RAISE EXCEPTION 'cannot enable regular export: % eligible voucher(s) remain unreviewed in historical reconciliation',
      public.accounts_busy_payment_count_unreviewed_eligible(NULL, NULL, NULL) USING ERRCODE = '22023';
  END IF;
  UPDATE public.accounts_settings
     SET busy_payment_regular_export_enabled = p_enabled,
         updated_at = now(), updated_by = auth.uid()
   WHERE id = true;
  PERFORM public.accounts_audit('busy_payment_workflow', 'accounts_settings', NULL, 'regular_export_toggle',
    jsonb_build_object('enabled', v_s.busy_payment_regular_export_enabled),
    jsonb_build_object('enabled', p_enabled));
  RETURN public.accounts_busy_payment_workflow_status();
END;
$$;

-- ── Reconciliation list / apply ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.accounts_busy_payment_reconciliation_list(
  p_module text,
  p_mode text,
  p_from date DEFAULT NULL,
  p_to date DEFAULT NULL,
  p_branch text DEFAULT NULL,
  p_status text DEFAULT NULL,
  p_voucher_search text DEFAULT NULL,
  p_limit integer DEFAULT 100,
  p_offset integer DEFAULT 0
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
DECLARE
  v_rows jsonb;
  v_total bigint;
  v_mode text := lower(trim(p_mode));
BEGIN
  PERFORM public.accounts_busy_payment_require_view();
  IF p_module NOT IN ('mechanical', 'bodyshop') THEN
    RAISE EXCEPTION 'invalid module' USING ERRCODE = '22023';
  END IF;
  IF v_mode NOT IN ('cash', 'upi', 'card') THEN
    RAISE EXCEPTION 'invalid payment mode' USING ERRCODE = '22023';
  END IF;
  p_limit := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 2000);
  p_offset := GREATEST(COALESCE(p_offset, 0), 0);

  IF p_module = 'mechanical' THEN
    WITH base AS (
      SELECT
        'mechanical'::text AS source_module,
        l.id AS source_line_id,
        l.voucher_no,
        l.amount,
        l.payment_mode,
        l.reference,
        public.accounts_busy_payment_mech_line_export_date(l.reception_entry_id, l.payment_received_date, i.invoice_date) AS export_date,
        e.branch,
        e.jc_number AS job_card,
        e.reg_number,
        i.invoice_number,
        e.owner_name AS customer_name,
        COALESCE(s.reconciliation_status, 'unreviewed') AS reconciliation_status,
        COALESCE(s.needs_busy_correction, false) AS needs_busy_correction,
        public.accounts_busy_payment_is_imported(COALESCE(s.reconciliation_status, 'unreviewed'), s.import_confirmed_at) AS imported,
        (s.first_exported_at IS NOT NULL
          AND NOT public.accounts_busy_payment_is_imported(COALESCE(s.reconciliation_status, 'unreviewed'), s.import_confirmed_at)) AS exported_unconfirmed
      FROM public.accounts_mechanical_payment_lines l
      JOIN public.service_reception_entries e ON e.id = l.reception_entry_id
      LEFT JOIN public.accounts_mechanical_invoices i ON i.reception_entry_id = l.reception_entry_id
      LEFT JOIN public.accounts_busy_payment_voucher_state s
        ON s.source_module = 'mechanical' AND s.source_line_id = l.id
      WHERE l.voided_at IS NULL
        AND lower(l.payment_mode) = v_mode
        AND l.voucher_no IS NOT NULL
        AND public.accounts_busy_payment_mech_line_export_date(l.reception_entry_id, l.payment_received_date, i.invoice_date) >= public.accounts_busy_payment_cutoff()
        AND (p_from IS NULL OR public.accounts_busy_payment_mech_line_export_date(l.reception_entry_id, l.payment_received_date, i.invoice_date) >= p_from)
        AND (p_to IS NULL OR public.accounts_busy_payment_mech_line_export_date(l.reception_entry_id, l.payment_received_date, i.invoice_date) <= p_to)
        AND (p_branch IS NULL OR btrim(p_branch) = '' OR e.branch = p_branch)
        AND (p_voucher_search IS NULL OR btrim(p_voucher_search) = '' OR l.voucher_no ILIKE '%' || btrim(p_voucher_search) || '%')
        AND (p_status IS NULL OR COALESCE(s.reconciliation_status, 'unreviewed') = p_status)
    )
    SELECT
      (SELECT count(*)::bigint FROM base),
      (
        SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.export_date, t.voucher_no), '[]'::jsonb)
        FROM (
          SELECT * FROM base ORDER BY export_date, voucher_no LIMIT p_limit OFFSET p_offset
        ) t
      )
    INTO v_total, v_rows;
  ELSE
    WITH base AS (
      SELECT
        'bodyshop'::text AS source_module,
        l.id AS source_line_id,
        l.voucher_no,
        l.amount,
        l.payment_mode,
        l.reference,
        l.txn_date::date AS export_date,
        c.branch,
        c.job_card_no AS job_card,
        c.reg_number,
        c.invoice_number,
        c.customer_name,
        COALESCE(s.reconciliation_status, 'unreviewed') AS reconciliation_status,
        COALESCE(s.needs_busy_correction, false) AS needs_busy_correction,
        public.accounts_busy_payment_is_imported(COALESCE(s.reconciliation_status, 'unreviewed'), s.import_confirmed_at) AS imported,
        (s.first_exported_at IS NOT NULL
          AND NOT public.accounts_busy_payment_is_imported(COALESCE(s.reconciliation_status, 'unreviewed'), s.import_confirmed_at)) AS exported_unconfirmed
      FROM public.bodyshop_settlement_lines l
      JOIN public.bodyshop_repair_cards c ON c.id = l.repair_card_id
      LEFT JOIN public.accounts_busy_payment_voucher_state s
        ON s.source_module = 'bodyshop' AND s.source_line_id = l.id
      WHERE NOT l.is_reversed
        AND lower(l.party) = 'customer'
        AND lower(l.line_type) = 'receipt'
        AND upper(l.component) = 'CUSTOMER'
        AND lower(l.payment_mode) = v_mode
        AND l.voucher_no IS NOT NULL
        AND l.txn_date::date >= public.accounts_busy_payment_cutoff()
        AND (p_from IS NULL OR l.txn_date::date >= p_from)
        AND (p_to IS NULL OR l.txn_date::date <= p_to)
        AND (p_branch IS NULL OR btrim(p_branch) = '' OR c.branch = p_branch)
        AND (p_voucher_search IS NULL OR btrim(p_voucher_search) = '' OR l.voucher_no ILIKE '%' || btrim(p_voucher_search) || '%')
        AND (p_status IS NULL OR COALESCE(s.reconciliation_status, 'unreviewed') = p_status)
    )
    SELECT
      (SELECT count(*)::bigint FROM base),
      (
        SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.export_date, t.voucher_no), '[]'::jsonb)
        FROM (
          SELECT * FROM base ORDER BY export_date, voucher_no LIMIT p_limit OFFSET p_offset
        ) t
      )
    INTO v_total, v_rows;
  END IF;

  RETURN jsonb_build_object('total', v_total, 'rows', COALESCE(v_rows, '[]'::jsonb));
END;
$$;

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_reconciliation_apply(
  p_items jsonb,
  p_new_status text,
  p_confirm_phrase text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
DECLARE
  v_item jsonb;
  v_cnt integer := 0;
  v_amt numeric := 0;
  v_mod text;
  v_id bigint;
  v_voucher text;
  v_name text;
BEGIN
  PERFORM public.accounts_busy_payment_require_modify();
  IF p_new_status NOT IN ('verified_imported', 'verified_missing', 'unreviewed') THEN
    RAISE EXCEPTION 'invalid reconciliation status' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'p_items must be a json array' USING ERRCODE = '22023';
  END IF;
  v_cnt := jsonb_array_length(p_items);
  IF v_cnt >= 50 AND upper(btrim(COALESCE(p_confirm_phrase, ''))) <> 'CONFIRM HISTORICAL' THEN
    RAISE EXCEPTION 'bulk reconciliation of % vouchers requires phrase CONFIRM HISTORICAL', v_cnt USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(NULLIF(btrim(u.full_name), ''), NULLIF(btrim(u.email), ''), 'User')
    INTO v_name FROM public.users u WHERE u.id = auth.uid() LIMIT 1;
  v_name := COALESCE(v_name, 'User');

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_mod := lower(v_item ->> 'source_module');
    v_id := (v_item ->> 'source_line_id')::bigint;
    IF v_mod = 'mechanical' THEN
      SELECT l.voucher_no, l.amount INTO v_voucher, v_amt
        FROM public.accounts_mechanical_payment_lines l
       WHERE l.id = v_id AND l.voided_at IS NULL;
    ELSIF v_mod = 'bodyshop' THEN
      SELECT l.voucher_no, l.amount INTO v_voucher, v_amt
        FROM public.bodyshop_settlement_lines l
       WHERE l.id = v_id AND NOT l.is_reversed;
    ELSE
      RAISE EXCEPTION 'invalid source_module %', v_mod USING ERRCODE = '22023';
    END IF;
    IF v_voucher IS NULL THEN
      RAISE EXCEPTION 'line not found: % %', v_mod, v_id USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.accounts_busy_payment_voucher_state AS s (
      source_module, source_line_id, voucher_no, reconciliation_status, updated_at
    ) VALUES (v_mod, v_id, v_voucher, p_new_status, now())
    ON CONFLICT (source_module, source_line_id) DO UPDATE
       SET reconciliation_status = EXCLUDED.reconciliation_status,
           voucher_no = EXCLUDED.voucher_no,
           updated_at = now();
    IF p_new_status = 'verified_imported' THEN
      UPDATE public.accounts_busy_payment_voucher_state
         SET import_confirmed_at = COALESCE(import_confirmed_at, clock_timestamp()),
             import_confirmed_by = COALESCE(import_confirmed_by, auth.uid()),
             import_confirmation_kind = COALESCE(import_confirmation_kind, 'historical')
       WHERE source_module = v_mod AND source_line_id = v_id;
    ELSIF p_new_status IN ('verified_missing', 'unreviewed') THEN
      UPDATE public.accounts_busy_payment_voucher_state
         SET import_confirmed_at = NULL,
             import_confirmed_by = NULL,
             import_confirmation_kind = NULL
       WHERE source_module = v_mod AND source_line_id = v_id
         AND import_confirmation_kind = 'historical';
    END IF;
    v_amt := COALESCE(v_amt, 0);
  END LOOP;

  PERFORM public.accounts_audit('busy_payment_reconciliation', 'bulk', NULL, 'reconciliation_apply',
    jsonb_build_object('count', v_cnt, 'status', p_new_status),
    jsonb_build_object('actor_name', v_name));

  RETURN jsonb_build_object('updated_count', v_cnt);
END;
$$;

-- Validate one line for export membership
CREATE OR REPLACE FUNCTION public.accounts_busy_payment_validate_line(
  p_module text,
  p_line_id bigint,
  p_mode text,
  p_period_from date,
  p_period_to date,
  p_branch text,
  p_export_scope text
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
DECLARE
  v_export_date date;
  v_voucher text;
  v_amount numeric;
  v_mode text;
  v_imported boolean;
  v_prev boolean;
BEGIN
  IF p_module = 'mechanical' THEN
    SELECT l.voucher_no, l.amount, lower(l.payment_mode),
           public.accounts_busy_payment_mech_line_export_date(l.reception_entry_id, l.payment_received_date, i.invoice_date),
           public.accounts_busy_payment_is_imported(COALESCE(s.reconciliation_status, 'unreviewed'), s.import_confirmed_at)
      INTO v_voucher, v_amount, v_mode, v_export_date, v_imported
      FROM public.accounts_mechanical_payment_lines l
      JOIN public.service_reception_entries e ON e.id = l.reception_entry_id
      LEFT JOIN public.accounts_mechanical_invoices i ON i.reception_entry_id = l.reception_entry_id
      LEFT JOIN public.accounts_busy_payment_voucher_state s ON s.source_module = 'mechanical' AND s.source_line_id = l.id
     WHERE l.id = p_line_id AND l.voided_at IS NULL;
    IF v_voucher IS NULL THEN RAISE EXCEPTION 'invalid mechanical line %', p_line_id USING ERRCODE = '22023'; END IF;
    IF p_branch IS NOT NULL AND btrim(p_branch) <> '' THEN
      PERFORM 1 FROM public.service_reception_entries e
        JOIN public.accounts_mechanical_payment_lines l ON l.reception_entry_id = e.id
       WHERE l.id = p_line_id AND e.branch = p_branch;
      IF NOT FOUND THEN RAISE EXCEPTION 'branch filter excludes line' USING ERRCODE = '22023'; END IF;
    END IF;
  ELSE
    SELECT l.voucher_no, l.amount, lower(l.payment_mode), l.txn_date::date,
           public.accounts_busy_payment_is_imported(COALESCE(s.reconciliation_status, 'unreviewed'), s.import_confirmed_at)
      INTO v_voucher, v_amount, v_mode, v_export_date, v_imported
      FROM public.bodyshop_settlement_lines l
      JOIN public.bodyshop_repair_cards c ON c.id = l.repair_card_id
      LEFT JOIN public.accounts_busy_payment_voucher_state s ON s.source_module = 'bodyshop' AND s.source_line_id = l.id
     WHERE l.id = p_line_id AND NOT l.is_reversed
       AND lower(l.party) = 'customer' AND lower(l.line_type) = 'receipt' AND upper(l.component) = 'CUSTOMER';
    IF v_voucher IS NULL THEN RAISE EXCEPTION 'invalid bodyshop line %', p_line_id USING ERRCODE = '22023'; END IF;
    IF p_branch IS NOT NULL AND btrim(p_branch) <> '' THEN
      PERFORM 1 FROM public.bodyshop_repair_cards c
        JOIN public.bodyshop_settlement_lines l ON l.repair_card_id = c.id
       WHERE l.id = p_line_id AND c.branch = p_branch;
      IF NOT FOUND THEN RAISE EXCEPTION 'branch filter excludes line' USING ERRCODE = '22023'; END IF;
    END IF;
  END IF;

  IF v_mode <> lower(p_mode) THEN
    RAISE EXCEPTION 'payment mode mismatch' USING ERRCODE = '22023';
  END IF;
  IF v_imported OR COALESCE((SELECT needs_busy_correction FROM public.accounts_busy_payment_voucher_state
      WHERE source_module = p_module AND source_line_id = p_line_id), false) THEN
    RAISE EXCEPTION 'voucher not eligible for export' USING ERRCODE = '22023';
  END IF;
  IF v_export_date IS NULL OR v_export_date < public.accounts_busy_payment_cutoff() OR v_export_date > p_period_to THEN
    RAISE EXCEPTION 'export date out of range' USING ERRCODE = '22023';
  END IF;
  IF p_export_scope = 'desk' AND v_export_date < p_period_from THEN
    RAISE EXCEPTION 'desk export excludes backlog before period start' USING ERRCODE = '22023';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.accounts_busy_payment_export_batch_lines bl
    JOIN public.accounts_busy_payment_export_batches b ON b.id = bl.batch_id
   WHERE bl.source_module = p_module AND bl.source_line_id = p_line_id
     AND bl.confirmed_at IS NULL
     AND b.generation_status = 'prepared'
  ) INTO v_prev;

  RETURN jsonb_build_object('voucher_no', v_voucher, 'amount', v_amount, 'export_date', v_export_date, 'previously_exported', v_prev);
END;
$$;

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_export_create(
  p_module text,
  p_mode text,
  p_period_from date,
  p_period_to date,
  p_branch text,
  p_export_scope text,
  p_lines jsonb,
  p_idempotency_key text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
DECLARE
  v_existing bigint;
  v_batch_id bigint;
  v_code text;
  v_item jsonb;
  v_sort integer := 0;
  v_total numeric := 0;
  v_cnt integer := 0;
  v_snap jsonb;
  v_mod text;
  v_lid bigint;
  v_val jsonb;
  v_prev boolean;
  v_name text;
  v_sha text;
  v_regular boolean;
BEGIN
  PERFORM public.accounts_busy_payment_require_modify();
  IF p_module NOT IN ('mechanical', 'bodyshop') OR lower(p_mode) NOT IN ('cash', 'upi', 'card') THEN
    RAISE EXCEPTION 'invalid module or mode' USING ERRCODE = '22023';
  END IF;
  IF p_export_scope NOT IN ('desk', 'regular') THEN
    RAISE EXCEPTION 'invalid export scope' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION 'at least one export line required' USING ERRCODE = '22023';
  END IF;

  SELECT busy_payment_regular_export_enabled AND busy_payment_historical_reconciliation_completed_at IS NOT NULL
    INTO v_regular FROM public.accounts_settings;
  IF p_export_scope = 'regular' AND NOT v_regular THEN
    RAISE EXCEPTION 'regular pending-export workflow is not enabled' USING ERRCODE = '22023';
  END IF;

  IF p_idempotency_key IS NOT NULL AND btrim(p_idempotency_key) <> '' THEN
    SELECT id INTO v_existing FROM public.accounts_busy_payment_export_batches
     WHERE created_by = auth.uid() AND idempotency_key = p_idempotency_key;
    IF FOUND THEN
      RETURN public.accounts_busy_payment_get_batch(v_existing);
    END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('abp_export_' || p_module || '_' || lower(p_mode)));

  SELECT COALESCE(NULLIF(btrim(u.full_name), ''), NULLIF(btrim(u.email), ''), 'User')
    INTO v_name FROM public.users u WHERE u.id = auth.uid() LIMIT 1;
  v_name := COALESCE(v_name, 'User');

  BEGIN
    INSERT INTO public.accounts_busy_payment_export_batches (
      batch_code, created_by, created_by_name, source_module, payment_mode,
      period_from, period_to, branch_filter, export_scope, voucher_count, total_amount, idempotency_key
    ) VALUES (
      'PENDING', auth.uid(), v_name, p_module, lower(p_mode),
      p_period_from, p_period_to, NULLIF(btrim(p_branch), ''), p_export_scope, 0, 0, NULLIF(btrim(p_idempotency_key), '')
    ) RETURNING id INTO v_batch_id;
  EXCEPTION WHEN unique_violation THEN
    SELECT id INTO v_existing FROM public.accounts_busy_payment_export_batches
     WHERE created_by = auth.uid() AND idempotency_key = NULLIF(btrim(p_idempotency_key), '');
    IF FOUND THEN
      RETURN public.accounts_busy_payment_get_batch(v_existing);
    END IF;
    RAISE;
  END;

  v_code := 'BPE-' || to_char(clock_timestamp(), 'YYYYMMDD') || '-' || lpad(v_batch_id::text, 4, '0');
  UPDATE public.accounts_busy_payment_export_batches SET batch_code = v_code WHERE id = v_batch_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    v_mod := lower(v_item ->> 'source_module');
    v_lid := (v_item ->> 'source_line_id')::bigint;
    v_snap := v_item -> 'row_snapshot';
  IF v_mod IS NULL OR v_lid IS NULL OR v_snap IS NULL THEN
      RAISE EXCEPTION 'each line needs source_module, source_line_id, row_snapshot' USING ERRCODE = '22023';
    END IF;
    v_val := public.accounts_busy_payment_validate_line(
      v_mod, v_lid, lower(p_mode), p_period_from, p_period_to, p_branch, p_export_scope);
    IF btrim(COALESCE(v_snap ->> 'voucher_no', '')) <> (v_val ->> 'voucher_no') THEN
      RAISE EXCEPTION 'snapshot voucher_no mismatch for line %', v_lid USING ERRCODE = '22023';
    END IF;
    IF round(COALESCE((v_snap ->> 'Amount DR')::numeric, 0), 2)
       <> round(COALESCE((v_val ->> 'amount')::numeric, 0), 2) THEN
      RAISE EXCEPTION 'snapshot amount mismatch for line %', v_lid USING ERRCODE = '22023';
    END IF;
    v_prev := COALESCE((v_val ->> 'previously_exported')::boolean, false);
    v_total := v_total + COALESCE((v_val ->> 'amount')::numeric, 0);
    v_sort := v_sort + 1;
    INSERT INTO public.accounts_busy_payment_export_batch_lines (
      batch_id, source_module, source_line_id, sort_order, row_snapshot, previously_exported
    ) VALUES (v_batch_id, v_mod, v_lid, v_sort, v_snap, v_prev);
    INSERT INTO public.accounts_busy_payment_voucher_state AS s (source_module, source_line_id, voucher_no, first_exported_at, updated_at)
    VALUES (v_mod, v_lid, v_val ->> 'voucher_no', clock_timestamp(), now())
    ON CONFLICT (source_module, source_line_id) DO UPDATE
       SET first_exported_at = COALESCE(s.first_exported_at, EXCLUDED.first_exported_at),
           voucher_no = EXCLUDED.voucher_no,
           updated_at = now();
    v_cnt := v_cnt + 1;
  END LOOP;

  UPDATE public.accounts_busy_payment_export_batches
     SET voucher_count = v_cnt, total_amount = round(v_total, 2)
   WHERE id = v_batch_id;

  PERFORM public.accounts_audit('busy_payment_export_batch', v_batch_id::text, NULL, 'create',
    NULL, jsonb_build_object('batch_code', v_code, 'count', v_cnt, 'scope', p_export_scope));

  RETURN public.accounts_busy_payment_get_batch(v_batch_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_get_batch(p_batch_id bigint)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
DECLARE v_b jsonb; v_lines jsonb;
BEGIN
  PERFORM public.accounts_busy_payment_require_view();
  SELECT to_jsonb(b) INTO v_b FROM public.accounts_busy_payment_export_batches b WHERE b.id = p_batch_id;
  IF v_b IS NULL THEN RAISE EXCEPTION 'batch not found' USING ERRCODE = '22023'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'source_module', bl.source_module, 'source_line_id', bl.source_line_id,
    'sort_order', bl.sort_order, 'row_snapshot', bl.row_snapshot,
    'previously_exported', bl.previously_exported, 'confirmed_at', bl.confirmed_at
  ) ORDER BY bl.sort_order), '[]'::jsonb)
    INTO v_lines FROM public.accounts_busy_payment_export_batch_lines bl WHERE bl.batch_id = p_batch_id;
  RETURN jsonb_build_object('batch', v_b, 'lines', v_lines);
END;
$$;

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_list_batches(
  p_module text DEFAULT NULL,
  p_mode text DEFAULT NULL,
  p_from date DEFAULT NULL,
  p_to date DEFAULT NULL,
  p_branch text DEFAULT NULL,
  p_limit integer DEFAULT 50
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
BEGIN
  PERFORM public.accounts_busy_payment_require_view();
  p_limit := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
  RETURN COALESCE((
    SELECT jsonb_agg(to_jsonb(b) ORDER BY b.created_at DESC)
    FROM (
      SELECT * FROM public.accounts_busy_payment_export_batches b
       WHERE (p_module IS NULL OR b.source_module = p_module)
         AND (p_mode IS NULL OR b.payment_mode = lower(p_mode))
         AND (p_from IS NULL OR b.period_to >= p_from)
         AND (p_to IS NULL OR b.period_from <= p_to)
         AND (p_branch IS NULL OR btrim(p_branch) = '' OR b.branch_filter = p_branch)
       ORDER BY b.created_at DESC LIMIT p_limit
    ) b
  ), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_confirm_import(
  p_batch_id bigint,
  p_line_ids jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
DECLARE
  v_rec record;
  v_cnt integer := 0;
  v_full boolean;
BEGIN
  PERFORM public.accounts_busy_payment_require_modify();
  v_full := p_line_ids IS NULL OR jsonb_array_length(COALESCE(p_line_ids, '[]'::jsonb)) = 0;

  FOR v_rec IN
    SELECT bl.source_module, bl.source_line_id, bl.row_snapshot ->> 'voucher_no' AS voucher_no
      FROM public.accounts_busy_payment_export_batch_lines bl
     WHERE bl.batch_id = p_batch_id
       AND bl.confirmed_at IS NULL
       AND (v_full OR EXISTS (
         SELECT 1 FROM jsonb_array_elements(p_line_ids) e
         WHERE (e ->> 'source_module') = bl.source_module
           AND (e ->> 'source_line_id')::bigint = bl.source_line_id
       ))
  LOOP
    UPDATE public.accounts_busy_payment_export_batch_lines
       SET confirmed_at = COALESCE(confirmed_at, clock_timestamp()), confirmed_by = COALESCE(confirmed_by, auth.uid())
     WHERE batch_id = p_batch_id AND source_module = v_rec.source_module AND source_line_id = v_rec.source_line_id;
    INSERT INTO public.accounts_busy_payment_voucher_state AS s (
      source_module, source_line_id, voucher_no, import_confirmed_at, import_confirmed_by,
      import_confirmation_kind, reconciliation_status, updated_at
    ) VALUES (
      v_rec.source_module, v_rec.source_line_id, v_rec.voucher_no,
      clock_timestamp(), auth.uid(), 'batch', 'verified_imported', now()
    )
    ON CONFLICT (source_module, source_line_id) DO UPDATE
       SET import_confirmed_at = COALESCE(s.import_confirmed_at, EXCLUDED.import_confirmed_at),
           import_confirmed_by = COALESCE(s.import_confirmed_by, EXCLUDED.import_confirmed_by),
           import_confirmation_kind = COALESCE(s.import_confirmation_kind, EXCLUDED.import_confirmation_kind),
           reconciliation_status = 'verified_imported',
           updated_at = now();
    UPDATE public.accounts_busy_payment_export_batch_lines bl2
       SET confirmed_at = COALESCE(confirmed_at, clock_timestamp()), confirmed_by = COALESCE(confirmed_by, auth.uid())
     WHERE bl2.source_module = v_rec.source_module AND bl2.source_line_id = v_rec.source_line_id
       AND bl2.confirmed_at IS NULL;
    v_cnt := v_cnt + 1;
  END LOOP;

  PERFORM public.accounts_audit('busy_payment_export_batch', p_batch_id::text, NULL, 'confirm_import',
    NULL, jsonb_build_object('count', v_cnt, 'full', v_full));

  RETURN jsonb_build_object('confirmed_count', v_cnt);
END;
$$;

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_undo_import_confirmation(
  p_source_module text,
  p_source_line_id bigint,
  p_reason text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
DECLARE v_old jsonb;
BEGIN
  PERFORM public.accounts_busy_payment_require_admin();
  IF btrim(COALESCE(p_reason, '')) = '' THEN
    RAISE EXCEPTION 'reason is required' USING ERRCODE = '22023';
  END IF;
  SELECT to_jsonb(s) INTO v_old FROM public.accounts_busy_payment_voucher_state s
   WHERE s.source_module = p_source_module AND s.source_line_id = p_source_line_id;
  IF v_old IS NULL THEN
    RAISE EXCEPTION 'no import confirmation recorded for this voucher' USING ERRCODE = '22023';
  END IF;
  UPDATE public.accounts_busy_payment_voucher_state
     SET import_confirmed_at = NULL,
         import_confirmed_by = NULL,
         import_confirmation_kind = NULL,
         reconciliation_status = 'unreviewed',
         updated_at = now()
   WHERE source_module = p_source_module AND source_line_id = p_source_line_id;
  UPDATE public.accounts_busy_payment_export_batch_lines bl
     SET confirmed_at = NULL, confirmed_by = NULL
   WHERE bl.source_module = p_source_module AND bl.source_line_id = p_source_line_id;
  PERFORM public.accounts_audit('busy_payment_voucher', p_source_line_id::text, NULL, 'undo_import_confirmation',
    v_old, jsonb_build_object('reason', p_reason));
  RETURN jsonb_build_object(
    'ok', true,
    'voucher_no', v_old ->> 'voucher_no',
    'open_batches', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('batch_id', b.id, 'batch_code', b.batch_code, 'confirmed_at', bl.confirmed_at)
                       ORDER BY b.created_at DESC)
        FROM public.accounts_busy_payment_export_batch_lines bl
        JOIN public.accounts_busy_payment_export_batches b ON b.id = bl.batch_id
       WHERE bl.source_module = p_source_module AND bl.source_line_id = p_source_line_id
    ), '[]'::jsonb)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_reconciliation_summary(
  p_module text,
  p_mode text,
  p_from date DEFAULT NULL,
  p_to date DEFAULT NULL,
  p_branch text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
DECLARE v_mode text := lower(trim(p_mode));
BEGIN
  PERFORM public.accounts_busy_payment_require_view();
  IF p_module = 'mechanical' THEN
    RETURN (
      WITH base AS (
        SELECT COALESCE(s.reconciliation_status, 'unreviewed') AS st, l.amount
          FROM public.accounts_mechanical_payment_lines l
          JOIN public.service_reception_entries e ON e.id = l.reception_entry_id
          LEFT JOIN public.accounts_mechanical_invoices i ON i.reception_entry_id = l.reception_entry_id
          LEFT JOIN public.accounts_busy_payment_voucher_state s ON s.source_module = 'mechanical' AND s.source_line_id = l.id
         WHERE l.voided_at IS NULL AND l.voucher_no IS NOT NULL AND lower(l.payment_mode) = v_mode
           AND public.accounts_busy_payment_mech_line_export_date(l.reception_entry_id, l.payment_received_date, i.invoice_date) >= public.accounts_busy_payment_cutoff()
           AND (p_from IS NULL OR public.accounts_busy_payment_mech_line_export_date(l.reception_entry_id, l.payment_received_date, i.invoice_date) >= p_from)
           AND (p_to IS NULL OR public.accounts_busy_payment_mech_line_export_date(l.reception_entry_id, l.payment_received_date, i.invoice_date) <= p_to)
           AND (p_branch IS NULL OR btrim(p_branch) = '' OR e.branch = p_branch)
      )
      SELECT jsonb_build_object(
        'total_count', count(*),
        'total_amount', COALESCE(sum(amount), 0),
        'unreviewed_count', count(*) FILTER (WHERE st = 'unreviewed'),
        'verified_imported_count', count(*) FILTER (WHERE st = 'verified_imported'),
        'verified_missing_count', count(*) FILTER (WHERE st = 'verified_missing')
      ) FROM base
    );
  END IF;
  RETURN (
    WITH base AS (
      SELECT COALESCE(s.reconciliation_status, 'unreviewed') AS st, l.amount
        FROM public.bodyshop_settlement_lines l
        JOIN public.bodyshop_repair_cards c ON c.id = l.repair_card_id
        LEFT JOIN public.accounts_busy_payment_voucher_state s ON s.source_module = 'bodyshop' AND s.source_line_id = l.id
       WHERE NOT l.is_reversed AND l.voucher_no IS NOT NULL AND lower(l.payment_mode) = v_mode
         AND lower(l.party) = 'customer' AND lower(l.line_type) = 'receipt' AND upper(l.component) = 'CUSTOMER'
         AND l.txn_date::date >= public.accounts_busy_payment_cutoff()
         AND (p_from IS NULL OR l.txn_date::date >= p_from)
         AND (p_to IS NULL OR l.txn_date::date <= p_to)
         AND (p_branch IS NULL OR btrim(p_branch) = '' OR c.branch = p_branch)
    )
    SELECT jsonb_build_object(
      'total_count', count(*),
      'total_amount', COALESCE(sum(amount), 0),
      'unreviewed_count', count(*) FILTER (WHERE st = 'unreviewed'),
      'verified_imported_count', count(*) FILTER (WHERE st = 'verified_imported'),
      'verified_missing_count', count(*) FILTER (WHERE st = 'verified_missing')
    ) FROM base
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_voucher_flags(
  p_module text,
  p_mode text,
  p_from date,
  p_to date,
  p_branch text DEFAULT NULL,
  p_limit integer DEFAULT 5000,
  p_offset integer DEFAULT 0
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
DECLARE v_rows jsonb; v_total bigint; v_mode text := lower(trim(p_mode));
BEGIN
  PERFORM public.accounts_busy_payment_require_view();
  p_limit := LEAST(GREATEST(COALESCE(p_limit, 5000), 1), 10000);
  p_offset := GREATEST(COALESCE(p_offset, 0), 0);
  IF p_module = 'mechanical' THEN
    WITH base AS (
      SELECT
        'mechanical'::text AS source_module,
        l.id AS source_line_id,
        COALESCE(s.reconciliation_status, 'unreviewed') AS reconciliation_status,
        public.accounts_busy_payment_is_imported(COALESCE(s.reconciliation_status, 'unreviewed'), s.import_confirmed_at) AS imported,
        COALESCE(s.needs_busy_correction, false) AS needs_busy_correction,
        (s.first_exported_at IS NOT NULL
          AND NOT public.accounts_busy_payment_is_imported(COALESCE(s.reconciliation_status, 'unreviewed'), s.import_confirmed_at)) AS exported_unconfirmed
      FROM public.accounts_mechanical_payment_lines l
      JOIN public.service_reception_entries e ON e.id = l.reception_entry_id
      LEFT JOIN public.accounts_mechanical_invoices i ON i.reception_entry_id = l.reception_entry_id
      LEFT JOIN public.accounts_busy_payment_voucher_state s ON s.source_module = 'mechanical' AND s.source_line_id = l.id
     WHERE l.voided_at IS NULL AND lower(l.payment_mode) = v_mode AND l.voucher_no IS NOT NULL
       AND public.accounts_busy_payment_mech_line_export_date(l.reception_entry_id, l.payment_received_date, i.invoice_date) >= public.accounts_busy_payment_cutoff()
       AND public.accounts_busy_payment_mech_line_export_date(l.reception_entry_id, l.payment_received_date, i.invoice_date) >= p_from
       AND public.accounts_busy_payment_mech_line_export_date(l.reception_entry_id, l.payment_received_date, i.invoice_date) <= p_to
       AND (p_branch IS NULL OR btrim(p_branch) = '' OR e.branch = p_branch)
    )
    SELECT count(*), COALESCE(jsonb_agg(to_jsonb(t)), '[]'::jsonb) INTO v_total, v_rows
      FROM (SELECT * FROM base ORDER BY source_line_id LIMIT p_limit OFFSET p_offset) t;
  ELSE
    WITH base AS (
      SELECT
        'bodyshop'::text AS source_module,
        l.id AS source_line_id,
        COALESCE(s.reconciliation_status, 'unreviewed') AS reconciliation_status,
        public.accounts_busy_payment_is_imported(COALESCE(s.reconciliation_status, 'unreviewed'), s.import_confirmed_at) AS imported,
        COALESCE(s.needs_busy_correction, false) AS needs_busy_correction,
        (s.first_exported_at IS NOT NULL
          AND NOT public.accounts_busy_payment_is_imported(COALESCE(s.reconciliation_status, 'unreviewed'), s.import_confirmed_at)) AS exported_unconfirmed
      FROM public.bodyshop_settlement_lines l
      JOIN public.bodyshop_repair_cards c ON c.id = l.repair_card_id
      LEFT JOIN public.accounts_busy_payment_voucher_state s ON s.source_module = 'bodyshop' AND s.source_line_id = l.id
     WHERE NOT l.is_reversed AND lower(l.payment_mode) = v_mode AND l.voucher_no IS NOT NULL
       AND lower(l.party) = 'customer' AND lower(l.line_type) = 'receipt' AND upper(l.component) = 'CUSTOMER'
       AND l.txn_date::date >= p_from AND l.txn_date::date <= p_to
       AND (p_branch IS NULL OR btrim(p_branch) = '' OR c.branch = p_branch)
    )
    SELECT count(*), COALESCE(jsonb_agg(to_jsonb(t)), '[]'::jsonb) INTO v_total, v_rows
      FROM (SELECT * FROM base ORDER BY source_line_id LIMIT p_limit OFFSET p_offset) t;
  END IF;
  RETURN jsonb_build_object('total', v_total, 'limit', p_limit, 'offset', p_offset, 'rows', COALESCE(v_rows, '[]'::jsonb));
END;
$$;

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_dashboard(
  p_module text,
  p_branch text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
DECLARE
  v_never bigint := 0;
  v_unconf bigint := 0;
  v_imported bigint := 0;
  v_never_amt numeric := 0;
  v_unconf_amt numeric := 0;
  v_corr bigint := 0;
BEGIN
  PERFORM public.accounts_busy_payment_require_view();
  -- Simplified counts from voucher_state + lines not yet in state (eligible with voucher)
  IF p_module NOT IN ('mechanical', 'bodyshop') THEN
    RAISE EXCEPTION 'invalid module' USING ERRCODE = '22023';
  END IF;

  IF p_module = 'mechanical' THEN
    SELECT count(*), COALESCE(sum(l.amount), 0) INTO v_never, v_never_amt
      FROM public.accounts_mechanical_payment_lines l
      JOIN public.service_reception_entries e ON e.id = l.reception_entry_id
      LEFT JOIN public.accounts_busy_payment_voucher_state s ON s.source_module = 'mechanical' AND s.source_line_id = l.id
     WHERE l.voided_at IS NULL AND l.voucher_no IS NOT NULL
       AND lower(l.payment_mode) IN ('cash', 'upi', 'card')
       AND (p_branch IS NULL OR btrim(p_branch) = '' OR e.branch = p_branch)
       AND s.source_line_id IS NULL;
    SELECT count(*), COALESCE(sum(l.amount), 0) INTO v_unconf, v_unconf_amt
      FROM public.accounts_mechanical_payment_lines l
      JOIN public.service_reception_entries e ON e.id = l.reception_entry_id
      JOIN public.accounts_busy_payment_voucher_state s ON s.source_module = 'mechanical' AND s.source_line_id = l.id
     WHERE l.voided_at IS NULL
       AND NOT public.accounts_busy_payment_is_imported(s.reconciliation_status, s.import_confirmed_at)
       AND NOT s.needs_busy_correction
       AND s.first_exported_at IS NOT NULL
       AND (p_branch IS NULL OR btrim(p_branch) = '' OR e.branch = p_branch);
    SELECT count(*) INTO v_imported
      FROM public.accounts_busy_payment_voucher_state s
     WHERE s.source_module = 'mechanical'
       AND public.accounts_busy_payment_is_imported(s.reconciliation_status, s.import_confirmed_at);
    SELECT count(*) INTO v_corr FROM public.accounts_busy_payment_voucher_state s
     WHERE s.source_module = 'mechanical' AND s.needs_busy_correction;
  ELSE
    SELECT count(*), COALESCE(sum(l.amount), 0) INTO v_never, v_never_amt
      FROM public.bodyshop_settlement_lines l
      JOIN public.bodyshop_repair_cards c ON c.id = l.repair_card_id
      LEFT JOIN public.accounts_busy_payment_voucher_state s ON s.source_module = 'bodyshop' AND s.source_line_id = l.id
     WHERE NOT l.is_reversed AND l.voucher_no IS NOT NULL
       AND lower(l.party) = 'customer' AND lower(l.line_type) = 'receipt' AND upper(l.component) = 'CUSTOMER'
       AND lower(l.payment_mode) IN ('cash', 'upi', 'card')
       AND (p_branch IS NULL OR btrim(p_branch) = '' OR c.branch = p_branch)
       AND s.source_line_id IS NULL;
    SELECT count(*), COALESCE(sum(l.amount), 0) INTO v_unconf, v_unconf_amt
      FROM public.bodyshop_settlement_lines l
      JOIN public.bodyshop_repair_cards c ON c.id = l.repair_card_id
      JOIN public.accounts_busy_payment_voucher_state s ON s.source_module = 'bodyshop' AND s.source_line_id = l.id
     WHERE NOT l.is_reversed
       AND NOT public.accounts_busy_payment_is_imported(s.reconciliation_status, s.import_confirmed_at)
       AND NOT s.needs_busy_correction AND s.first_exported_at IS NOT NULL
       AND (p_branch IS NULL OR btrim(p_branch) = '' OR c.branch = p_branch);
    SELECT count(*) INTO v_imported FROM public.accounts_busy_payment_voucher_state s
     WHERE s.source_module = 'bodyshop'
       AND public.accounts_busy_payment_is_imported(s.reconciliation_status, s.import_confirmed_at);
    SELECT count(*) INTO v_corr FROM public.accounts_busy_payment_voucher_state s
     WHERE s.source_module = 'bodyshop' AND s.needs_busy_correction;
  END IF;
  RETURN jsonb_build_object(
    'never_exported_count', v_never, 'never_exported_amount', v_never_amt,
    'exported_unconfirmed_count', v_unconf, 'exported_unconfirmed_amount', v_unconf_amt,
    'imported_count', v_imported, 'correction_pending_count', v_corr
  );
END;
$$;

-- Extend accounts_my_permissions settings payload via existing RPC (no change needed — workflow RPC separate)

-- Grants
REVOKE ALL ON FUNCTION public.accounts_busy_payment_cutoff() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounts_busy_payment_require_view() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.accounts_busy_payment_require_modify() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.accounts_busy_payment_require_admin() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.accounts_busy_payment_workflow_status()',
    'public.accounts_busy_payment_reconciliation_list(text,text,date,date,text,text,text,integer,integer)',
    'public.accounts_busy_payment_reconciliation_summary(text,text,date,date,text)',
    'public.accounts_busy_payment_voucher_flags(text,text,date,date,text,integer,integer)',
    'public.accounts_busy_payment_reconciliation_apply(jsonb,text,text)',
    'public.accounts_busy_payment_export_create(text,text,date,date,text,text,jsonb,text)',
    'public.accounts_busy_payment_get_batch(bigint)',
    'public.accounts_busy_payment_list_batches(text,text,date,date,text,integer)',
    'public.accounts_busy_payment_confirm_import(bigint,jsonb)',
    'public.accounts_busy_payment_dashboard(text,text)',
    'public.accounts_busy_payment_admin_complete_historical_reconciliation()',
    'public.accounts_busy_payment_admin_set_regular_export(boolean)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'public.accounts_busy_payment_undo_import_confirmation(text,bigint,text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END $$;

COMMIT;