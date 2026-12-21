-- DBL-0247 — ACCOUNTS-005 BUSY ledger upload reconciliation + governed pending export eligibility.
-- Rollback: supabase/sql_checks/rollback/accounts_busy_payment_ledger_workflow_rollback_DBL_0247.sql

BEGIN;

ALTER TABLE public.accounts_busy_payment_voucher_state
  DROP CONSTRAINT IF EXISTS accounts_busy_payment_voucher_state_import_confirmation_kind_check;

ALTER TABLE public.accounts_busy_payment_voucher_state
  ADD CONSTRAINT accounts_busy_payment_voucher_state_import_confirmation_kind_check
  CHECK (import_confirmation_kind IS NULL OR import_confirmation_kind IN ('batch', 'historical', 'admin_correction', 'ledger'));

CREATE TABLE public.accounts_busy_payment_ledger_imports (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_by uuid NOT NULL,
  created_by_name text,
  payment_mode text NOT NULL CHECK (payment_mode IN ('cash', 'upi', 'card')),
  file_name text,
  file_sha256 text NOT NULL,
  ledger_account_label text,
  ledger_row_count integer NOT NULL DEFAULT 0 CHECK (ledger_row_count >= 0),
  preview_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  applied_at timestamptz,
  applied_by uuid,
  apply_summary jsonb
);

CREATE UNIQUE INDEX accounts_busy_payment_ledger_imports_sha_applied
  ON public.accounts_busy_payment_ledger_imports (file_sha256)
  WHERE applied_at IS NOT NULL;

CREATE INDEX idx_abp_ledger_imports_created ON public.accounts_busy_payment_ledger_imports (created_at DESC);

ALTER TABLE public.accounts_busy_payment_ledger_imports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.accounts_busy_payment_ledger_imports FROM PUBLIC, anon;
CREATE POLICY abp_ledger_imports_select ON public.accounts_busy_payment_ledger_imports
  FOR SELECT TO authenticated USING ((SELECT public.accounts_can_access()));

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_tw_line_index(
  p_mode text,
  p_branch text DEFAULT NULL
) RETURNS TABLE (
  source_module text,
  source_line_id bigint,
  voucher_no text,
  voucher_key text,
  amount numeric,
  export_date date,
  reconciliation_status text,
  imported boolean,
  first_exported_at timestamptz,
  needs_busy_correction boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
  SELECT
    'mechanical'::text,
    l.id,
    l.voucher_no,
    upper(btrim(l.voucher_no)),
    round(l.amount::numeric, 2),
    public.accounts_busy_payment_mech_line_export_date(l.reception_entry_id, l.payment_received_date, i.invoice_date),
    COALESCE(s.reconciliation_status, 'unreviewed'),
    public.accounts_busy_payment_is_imported(COALESCE(s.reconciliation_status, 'unreviewed'), s.import_confirmed_at),
    s.first_exported_at,
    COALESCE(s.needs_busy_correction, false)
  FROM public.accounts_mechanical_payment_lines l
  JOIN public.service_reception_entries e ON e.id = l.reception_entry_id
  LEFT JOIN public.accounts_mechanical_invoices i ON i.reception_entry_id = l.reception_entry_id
  LEFT JOIN public.accounts_busy_payment_voucher_state s ON s.source_module = 'mechanical' AND s.source_line_id = l.id
  WHERE l.voided_at IS NULL
    AND l.voucher_no IS NOT NULL AND btrim(l.voucher_no) <> ''
    AND lower(l.payment_mode) = lower(p_mode)
    AND (p_branch IS NULL OR btrim(p_branch) = '' OR e.branch = p_branch)
  UNION ALL
  SELECT
    'bodyshop'::text,
    l.id,
    l.voucher_no,
    upper(btrim(l.voucher_no)),
    round(l.amount::numeric, 2),
    l.txn_date::date,
    COALESCE(s.reconciliation_status, 'unreviewed'),
    public.accounts_busy_payment_is_imported(COALESCE(s.reconciliation_status, 'unreviewed'), s.import_confirmed_at),
    s.first_exported_at,
    COALESCE(s.needs_busy_correction, false)
  FROM public.bodyshop_settlement_lines l
  JOIN public.bodyshop_repair_cards c ON c.id = l.repair_card_id
  LEFT JOIN public.accounts_busy_payment_voucher_state s ON s.source_module = 'bodyshop' AND s.source_line_id = l.id
  WHERE NOT l.is_reversed
    AND lower(l.party) = 'customer' AND lower(l.line_type) = 'receipt' AND upper(l.component) = 'CUSTOMER'
    AND l.voucher_no IS NOT NULL AND btrim(l.voucher_no) <> ''
    AND lower(l.payment_mode) = lower(p_mode)
    AND (p_branch IS NULL OR btrim(p_branch) = '' OR c.branch = p_branch);
$$;

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_pending_export_eligible(
  p_mode text,
  p_from date,
  p_to date,
  p_branch text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
DECLARE v_mode text := lower(trim(p_mode));
BEGIN
  PERFORM public.accounts_busy_payment_require_view();
  IF v_mode NOT IN ('cash', 'upi', 'card') THEN
    RAISE EXCEPTION 'invalid payment mode' USING ERRCODE = '22023';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to THEN
    RAISE EXCEPTION 'invalid period' USING ERRCODE = '22023';
  END IF;

  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object('source_module', t.source_module, 'source_line_id', t.source_line_id)
                     ORDER BY t.export_date, t.voucher_no)
      FROM public.accounts_busy_payment_tw_line_index(v_mode, p_branch) t
     WHERE t.export_date IS NOT NULL
       AND t.export_date >= public.accounts_busy_payment_cutoff()
       AND t.export_date >= p_from AND t.export_date <= p_to
       AND NOT t.imported
       AND NOT t.needs_busy_correction
       AND t.reconciliation_status IN ('unreviewed', 'verified_missing')
       AND NOT (t.reconciliation_status = 'unreviewed' AND t.first_exported_at IS NOT NULL)
  ), '[]'::jsonb);
END;
$$;

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_ledger_import_preview(
  p_mode text,
  p_file_sha256 text,
  p_file_name text DEFAULT NULL,
  p_ledger_account_label text DEFAULT NULL,
  p_rows jsonb DEFAULT '[]'::jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
DECLARE
  v_mode text := lower(trim(p_mode));
  v_name text;
  v_import_id bigint;
  v_prev bigint;
  v_item jsonb;
  v_voucher text;
  v_vkey text;
  v_amt numeric;
  v_ldate date;
  v_tw record;
  v_exact jsonb := '[]'::jsonb;
  v_mismatch jsonb := '[]'::jsonb;
  v_unmatched jsonb := '[]'::jsonb;
  v_skipped jsonb := '[]'::jsonb;
  v_seen jsonb := '{}'::jsonb;
  v_exact_cnt integer := 0;
  v_exact_amt numeric := 0;
  v_m_cnt integer := 0;
  v_u_cnt integer := 0;
  v_s_cnt integer := 0;
  v_reason text;
BEGIN
  PERFORM public.accounts_busy_payment_require_modify();
  IF v_mode NOT IN ('cash', 'upi', 'card') THEN
    RAISE EXCEPTION 'invalid payment mode' USING ERRCODE = '22023';
  END IF;
  IF btrim(COALESCE(p_file_sha256, '')) = '' THEN
    RAISE EXCEPTION 'file_sha256 required' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) = 0 THEN
    RAISE EXCEPTION 'ledger must contain at least one payment row' USING ERRCODE = '22023';
  END IF;

  SELECT id INTO v_prev FROM public.accounts_busy_payment_ledger_imports
   WHERE file_sha256 = p_file_sha256 AND applied_at IS NOT NULL;
  IF FOUND THEN
    RAISE EXCEPTION 'this ledger file was already applied (import #%)', v_prev USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(NULLIF(btrim(u.full_name), ''), NULLIF(btrim(u.email), ''), 'User')
    INTO v_name FROM public.users u WHERE u.id = auth.uid() LIMIT 1;
  v_name := COALESCE(v_name, 'User');

  INSERT INTO public.accounts_busy_payment_ledger_imports (
    created_by, created_by_name, payment_mode, file_name, file_sha256,
    ledger_account_label, ledger_row_count, preview_summary
  ) VALUES (
    auth.uid(), v_name, v_mode, NULLIF(btrim(p_file_name), ''), p_file_sha256,
    NULLIF(btrim(p_ledger_account_label), ''), jsonb_array_length(p_rows), '{}'::jsonb
  ) RETURNING id INTO v_import_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_rows) LOOP
    v_voucher := btrim(v_item ->> 'voucher_no');
    v_vkey := upper(v_voucher);
    v_amt := round(COALESCE((v_item ->> 'amount')::numeric, 0), 2);
    v_ldate := (v_item ->> 'ledger_date')::date;

    IF v_vkey = '' OR v_amt <= 0 OR v_ldate IS NULL THEN
      CONTINUE;
    END IF;

    IF v_seen ? v_vkey THEN
      v_s_cnt := v_s_cnt + 1;
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object(
        'voucher_no', v_voucher, 'reason', 'duplicate_in_file'
      ));
      CONTINUE;
    END IF;
    v_seen := v_seen || jsonb_build_object(v_vkey, true);

    SELECT * INTO v_tw
      FROM public.accounts_busy_payment_tw_line_index(v_mode, NULL) t
     WHERE t.voucher_key = v_vkey
     ORDER BY CASE WHEN round(t.amount, 2) = v_amt AND t.export_date = v_ldate THEN 0
                   WHEN round(t.amount, 2) = v_amt THEN 1 ELSE 2 END,
              t.source_module, t.source_line_id
     LIMIT 1;

    IF NOT FOUND THEN
      v_u_cnt := v_u_cnt + 1;
      v_unmatched := v_unmatched || jsonb_build_array(jsonb_build_object(
        'voucher_no', v_voucher, 'ledger_date', v_ldate, 'amount', v_amt
      ));
      CONTINUE;
    END IF;

    IF v_tw.imported THEN
      v_s_cnt := v_s_cnt + 1;
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object(
        'voucher_no', v_voucher,
        'source_module', v_tw.source_module,
        'source_line_id', v_tw.source_line_id,
        'reason', 'already_confirmed_imported'
      ));
      CONTINUE;
    END IF;

    IF round(v_tw.amount, 2) = v_amt AND v_tw.export_date = v_ldate THEN
      v_exact_cnt := v_exact_cnt + 1;
      v_exact_amt := v_exact_amt + v_amt;
      v_exact := v_exact || jsonb_build_array(jsonb_build_object(
        'source_module', v_tw.source_module,
        'source_line_id', v_tw.source_line_id,
        'voucher_no', v_voucher,
        'amount', v_amt,
        'export_date', v_tw.export_date
      ));
    ELSE
      v_reason := CASE
        WHEN round(v_tw.amount, 2) <> v_amt AND v_tw.export_date <> v_ldate THEN 'amount_and_date_mismatch'
        WHEN round(v_tw.amount, 2) <> v_amt THEN 'amount_mismatch'
        ELSE 'date_mismatch'
      END;
      v_m_cnt := v_m_cnt + 1;
      v_mismatch := v_mismatch || jsonb_build_array(jsonb_build_object(
        'voucher_no', v_voucher,
        'ledger_date', v_ldate,
        'ledger_amount', v_amt,
        'source_module', v_tw.source_module,
        'source_line_id', v_tw.source_line_id,
        'tw_amount', v_tw.amount,
        'tw_export_date', v_tw.export_date,
        'reason', v_reason
      ));
    END IF;
  END LOOP;

  UPDATE public.accounts_busy_payment_ledger_imports
     SET preview_summary = jsonb_build_object(
       'exact_matches', v_exact,
       'mismatches', v_mismatch,
       'unmatched_ledger', v_unmatched,
       'skipped', v_skipped,
       'exact_count', v_exact_cnt,
       'exact_amount', round(v_exact_amt, 2),
       'mismatch_count', v_m_cnt,
       'unmatched_count', v_u_cnt,
       'skipped_count', v_s_cnt
     )
   WHERE id = v_import_id;

  PERFORM public.accounts_audit('busy_payment_ledger_import', v_import_id::text, NULL, 'preview',
    NULL, jsonb_build_object('mode', v_mode, 'exact_count', v_exact_cnt, 'file_sha256', p_file_sha256));

  RETURN jsonb_build_object(
    'import_id', v_import_id,
    'payment_mode', v_mode,
    'file_sha256', p_file_sha256,
    'exact_count', v_exact_cnt,
    'exact_amount', round(v_exact_amt, 2),
    'mismatch_count', v_m_cnt,
    'unmatched_count', v_u_cnt,
    'skipped_count', v_s_cnt,
    'exact_matches', v_exact,
    'mismatches', v_mismatch,
    'unmatched_ledger', v_unmatched,
    'skipped', v_skipped
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_ledger_import_apply(
  p_import_id bigint,
  p_confirm_phrase text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
DECLARE
  v_imp public.accounts_busy_payment_ledger_imports%ROWTYPE;
  v_exact jsonb;
  v_item jsonb;
  v_cnt integer := 0;
  v_applied integer := 0;
  v_name text;
  v_mod text;
  v_lid bigint;
  v_was_imported boolean;
BEGIN
  PERFORM public.accounts_busy_payment_require_modify();
  SELECT * INTO v_imp FROM public.accounts_busy_payment_ledger_imports WHERE id = p_import_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ledger import not found' USING ERRCODE = '22023';
  END IF;
  IF v_imp.applied_at IS NOT NULL THEN
    RAISE EXCEPTION 'ledger import already applied' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.accounts_busy_payment_ledger_imports o
     WHERE o.file_sha256 = v_imp.file_sha256 AND o.applied_at IS NOT NULL AND o.id <> p_import_id
  ) THEN
    RAISE EXCEPTION 'duplicate ledger file hash already applied' USING ERRCODE = '22023';
  END IF;

  v_exact := COALESCE(v_imp.preview_summary -> 'exact_matches', '[]'::jsonb);
  v_cnt := jsonb_array_length(v_exact);
  IF v_cnt = 0 THEN
    RAISE EXCEPTION 'no exact matches to apply' USING ERRCODE = '22023';
  END IF;
  IF v_cnt >= 50 AND upper(btrim(COALESCE(p_confirm_phrase, ''))) <> 'CONFIRM LEDGER' THEN
    RAISE EXCEPTION 'bulk ledger reconcile of % vouchers requires phrase CONFIRM LEDGER', v_cnt USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(NULLIF(btrim(u.full_name), ''), NULLIF(btrim(u.email), ''), 'User')
    INTO v_name FROM public.users u WHERE u.id = auth.uid() LIMIT 1;

  FOR v_item IN SELECT * FROM jsonb_array_elements(v_exact) LOOP
    v_mod := v_item ->> 'source_module';
    v_lid := (v_item ->> 'source_line_id')::bigint;
    SELECT public.accounts_busy_payment_is_imported(
             COALESCE(s.reconciliation_status, 'unreviewed'), s.import_confirmed_at)
      INTO v_was_imported
      FROM public.accounts_busy_payment_voucher_state s
     WHERE s.source_module = v_mod AND s.source_line_id = v_lid;
    IF COALESCE(v_was_imported, false) THEN
      CONTINUE;
    END IF;
    INSERT INTO public.accounts_busy_payment_voucher_state AS s (
      source_module, source_line_id, voucher_no, reconciliation_status, updated_at
    ) VALUES (
      v_mod, v_lid, v_item ->> 'voucher_no', 'verified_imported', now()
    )
    ON CONFLICT (source_module, source_line_id) DO UPDATE
       SET reconciliation_status = 'verified_imported',
           voucher_no = EXCLUDED.voucher_no,
           updated_at = now();
    UPDATE public.accounts_busy_payment_voucher_state
       SET import_confirmed_at = clock_timestamp(),
           import_confirmed_by = auth.uid(),
           import_confirmation_kind = CASE
             WHEN import_confirmation_kind = 'historical' THEN import_confirmation_kind
             ELSE 'ledger'
           END
     WHERE source_module = v_mod AND source_line_id = v_lid;
    v_applied := v_applied + 1;
  END LOOP;

  IF v_applied = 0 THEN
    RAISE EXCEPTION 'no vouchers were updated (all exact matches were already confirmed)' USING ERRCODE = '22023';
  END IF;

  UPDATE public.accounts_busy_payment_ledger_imports
     SET applied_at = clock_timestamp(),
         applied_by = auth.uid(),
         apply_summary = jsonb_build_object('applied_count', v_applied, 'actor_name', v_name)
   WHERE id = p_import_id;

  PERFORM public.accounts_audit('busy_payment_ledger_import', p_import_id::text, NULL, 'apply',
    NULL, jsonb_build_object('applied_count', v_applied, 'preview_exact', v_cnt));

  RETURN jsonb_build_object('applied_count', v_applied, 'import_id', p_import_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.accounts_busy_payment_list_ledger_imports(p_limit integer DEFAULT 50)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' SET row_security TO 'off' AS $$
BEGIN
  PERFORM public.accounts_busy_payment_require_view();
  RETURN COALESCE((
    SELECT jsonb_agg(to_jsonb(t) ORDER BY t.created_at DESC)
      FROM (
        SELECT id, created_at, created_by_name, payment_mode, file_name, file_sha256,
               ledger_account_label, ledger_row_count, applied_at,
               preview_summary -> 'exact_count' AS exact_count,
               preview_summary -> 'mismatch_count' AS mismatch_count,
               apply_summary -> 'applied_count' AS applied_count
          FROM public.accounts_busy_payment_ledger_imports
         ORDER BY created_at DESC
         LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200)
      ) t
  ), '[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.accounts_busy_payment_tw_line_index(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.accounts_busy_payment_pending_export_eligible(text, date, date, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.accounts_busy_payment_ledger_import_preview(text, text, text, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.accounts_busy_payment_ledger_import_apply(bigint, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.accounts_busy_payment_list_ledger_imports(integer) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.accounts_busy_payment_tw_line_index(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.accounts_busy_payment_pending_export_eligible(text, date, date, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.accounts_busy_payment_ledger_import_preview(text, text, text, text, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.accounts_busy_payment_ledger_import_apply(bigint, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.accounts_busy_payment_list_ledger_imports(integer) TO authenticated;

COMMIT;