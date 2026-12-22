-- DBL-0250: Pending BUSY reconciliation export — allow repeat download until ledger reconcile.
-- Rollback: supabase/sql_checks/rollback/accounts_busy_payment_pending_redownload_rollback_DBL_0250.sql

-- One batch per idempotency key org-wide (any authorized exporter re-downloads same batch).
DROP INDEX IF EXISTS public.accounts_busy_payment_export_batches_idem;
CREATE UNIQUE INDEX accounts_busy_payment_export_batches_idem
  ON public.accounts_busy_payment_export_batches (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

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
  ), '[]'::jsonb);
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
  v_idem text;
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

  v_idem := NULLIF(btrim(p_idempotency_key), '');
  IF v_idem IS NOT NULL THEN
    SELECT id INTO v_existing FROM public.accounts_busy_payment_export_batches
     WHERE idempotency_key = v_idem
     ORDER BY id ASC
     LIMIT 1;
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
      p_period_from, p_period_to, NULLIF(btrim(p_branch), ''), p_export_scope, 0, 0, v_idem
    ) RETURNING id INTO v_batch_id;
  EXCEPTION WHEN unique_violation THEN
    IF v_idem IS NOT NULL THEN
      SELECT id INTO v_existing FROM public.accounts_busy_payment_export_batches
       WHERE idempotency_key = v_idem
       ORDER BY id ASC
       LIMIT 1;
      IF FOUND THEN
        RETURN public.accounts_busy_payment_get_batch(v_existing);
      END IF;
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