-- DBL-0200 — Cash Book: add a branch with its own starting voucher series, and remove a branch.
--
--   cash_book_create_branch   admin; branch + its RCPT / PYMT / CNTR series in one transaction, with the
--                             prefix, starting number and zero padding chosen by the admin.
--   cash_book_delete_branch   admin; only while the branch has no cash book entries and no Tally import.
--                             A branch with history is never deleted (the cash book is append-only):
--                             untick Active instead, which stops auto receipts and hides it from staff.
--   cash_book_context         adds entry_count per branch so the settings page knows which action applies.
--
-- Rollback: supabase/sql_checks/rollback/cash_book_branch_admin_rollback_DBL_0200.sql

BEGIN;

-- ---------------------------------------------------------------------------
-- Create branch + voucher series
-- p_series: [{"voucher_type":"RCPT","prefix":"RCPT/26-27/AJM/","next_no":1,"pad_width":0}, ...] — all three types.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cash_book_create_branch(
  p_branch text,
  p_opening_balance numeric,
  p_opening_date date,
  p_auto_post_from date,
  p_holding_limit numeric,
  p_default_bank_account text,
  p_series jsonb
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  v_branch text;
  v_key text;
  v_bank text;
  s record;
  v_types text[] := ARRAY[]::text[];
  v_prefixes text[] := ARRAY[]::text[];
  v_clash text;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'permission denied: admin only' USING ERRCODE = '42501';
  END IF;

  v_branch := regexp_replace(public.cash_book_require_text(p_branch, 'branch name'), '\s+', ' ', 'g');
  IF length(v_branch) > 60 THEN
    RAISE EXCEPTION 'branch name is too long (max 60 characters)' USING ERRCODE = '23514';
  END IF;
  v_key := public.normalize_employee_location_key(v_branch);
  IF v_key IS NULL THEN
    RAISE EXCEPTION 'invalid branch name' USING ERRCODE = '23514';
  END IF;
  SELECT b.branch INTO v_clash FROM public.cash_book_branches b
   WHERE b.branch = v_branch OR b.branch_key = v_key LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'a cash book branch % already exists', v_clash USING ERRCODE = '23505';
  END IF;

  IF p_opening_balance IS NULL OR round(p_opening_balance, 2) < 0 THEN
    RAISE EXCEPTION 'opening cash must be 0 or more' USING ERRCODE = '23514';
  END IF;
  IF p_opening_date IS NULL OR p_auto_post_from IS NULL THEN
    RAISE EXCEPTION 'opening date and start date are required' USING ERRCODE = '23514';
  END IF;
  IF p_auto_post_from < p_opening_date THEN
    RAISE EXCEPTION 'start date cannot be before the opening date' USING ERRCODE = '23514';
  END IF;
  IF p_holding_limit IS NULL OR p_holding_limit < 0 THEN
    RAISE EXCEPTION 'holding limit must be 0 or more' USING ERRCODE = '23514';
  END IF;
  v_bank := COALESCE(NULLIF(btrim(COALESCE(p_default_bank_account, '')), ''), 'STATE BANK OF INDIA-760445');

  IF p_series IS NULL OR jsonb_typeof(p_series) <> 'array' THEN
    RAISE EXCEPTION 'voucher series are required for receipts, payments and bank deposits' USING ERRCODE = '23514';
  END IF;
  FOR s IN
    SELECT upper(btrim(COALESCE(x ->> 'voucher_type', ''))) AS vtype,
           btrim(COALESCE(x ->> 'prefix', '')) AS prefix,
           x ->> 'next_no' AS next_txt,
           COALESCE(NULLIF(x ->> 'pad_width', ''), '0') AS pad_txt
      FROM jsonb_array_elements(p_series) x
  LOOP
    IF s.vtype NOT IN ('RCPT', 'PYMT', 'CNTR') THEN
      RAISE EXCEPTION 'unknown voucher type %', s.vtype USING ERRCODE = '23514';
    END IF;
    IF s.vtype = ANY (v_types) THEN
      RAISE EXCEPTION 'voucher type % is given twice', s.vtype USING ERRCODE = '23514';
    END IF;
    IF length(s.prefix) NOT BETWEEN 1 AND 40 THEN
      RAISE EXCEPTION '% prefix is required (max 40 characters)', s.vtype USING ERRCODE = '23514';
    END IF;
    IF s.prefix = ANY (v_prefixes) THEN
      RAISE EXCEPTION 'prefix % is used for two voucher types; each type needs its own prefix', s.prefix USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM public.cash_book_voucher_series vs WHERE vs.prefix = s.prefix) THEN
      RAISE EXCEPTION 'prefix % is already used by another branch', s.prefix USING ERRCODE = '23514';
    END IF;
    IF COALESCE(s.next_txt, '') !~ '^[0-9]{1,15}$' OR s.next_txt::bigint < 1 THEN
      RAISE EXCEPTION '% starting number must be a whole number of 1 or more', s.vtype USING ERRCODE = '23514';
    END IF;
    IF s.pad_txt !~ '^[0-9]$' OR s.pad_txt::integer > 8 THEN
      RAISE EXCEPTION '% zero padding must be 0–8 digits', s.vtype USING ERRCODE = '23514';
    END IF;
    v_types := v_types || s.vtype;
    v_prefixes := v_prefixes || s.prefix;
  END LOOP;
  IF NOT (v_types @> ARRAY['RCPT', 'PYMT', 'CNTR'] AND cardinality(v_types) = 3) THEN
    RAISE EXCEPTION 'voucher series are required for receipts, payments and bank deposits' USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.cash_book_branches (branch, opening_balance, opening_date, auto_post_from, holding_limit,
                                         default_bank_account, is_active)
  VALUES (v_branch, round(p_opening_balance, 2), p_opening_date, p_auto_post_from, round(p_holding_limit, 2), v_bank, true);

  INSERT INTO public.cash_book_voucher_series (branch, voucher_type, prefix, next_no, pad_width, updated_by)
  SELECT v_branch, upper(btrim(x ->> 'voucher_type')), btrim(x ->> 'prefix'), (x ->> 'next_no')::bigint,
         COALESCE(NULLIF(x ->> 'pad_width', ''), '0')::integer, public.cash_book_actor_label()
    FROM jsonb_array_elements(p_series) x;

  PERFORM public.cash_book_audit('cash_book_branch_created', v_branch,
    jsonb_build_object('opening_balance', round(p_opening_balance, 2), 'opening_date', p_opening_date,
                       'auto_post_from', p_auto_post_from, 'holding_limit', round(p_holding_limit, 2),
                       'default_bank_account', v_bank, 'voucher_series', p_series));

  RETURN (SELECT to_jsonb(b) || jsonb_build_object('voucher_series', (
            SELECT jsonb_agg(jsonb_build_object('voucher_type', vs.voucher_type, 'prefix', vs.prefix, 'next_no', vs.next_no,
                                                'pad_width', vs.pad_width,
                                                'next_voucher', public.cash_book_format_voucher(vs.prefix, vs.next_no, vs.pad_width))
                             ORDER BY vs.voucher_type)
              FROM public.cash_book_voucher_series vs WHERE vs.branch = b.branch))
            FROM public.cash_book_branches b WHERE b.branch = v_branch);
END;
$$;

-- ---------------------------------------------------------------------------
-- Delete branch (only while it has no history)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cash_book_delete_branch(p_branch text, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
DECLARE
  b public.cash_book_branches%ROWTYPE;
  v_reason text;
  v_entries bigint;
  v_batches bigint;
  v_series jsonb;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'permission denied: admin only' USING ERRCODE = '42501';
  END IF;
  v_reason := public.cash_book_require_text(p_reason, 'reason');

  -- Row lock: an auto receipt that is about to post for this branch waits for us (FK key-share lock).
  SELECT * INTO b FROM public.cash_book_branches WHERE branch = p_branch FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cash book branch % not found', p_branch USING ERRCODE = 'P0002';
  END IF;

  SELECT count(*) INTO v_entries FROM public.cash_book_entries WHERE branch = p_branch;
  SELECT count(*) INTO v_batches FROM public.cash_book_import_batches WHERE branch = p_branch;
  IF v_entries > 0 OR v_batches > 0 THEN
    RAISE EXCEPTION 'branch % has % cash book entr% and cannot be deleted; untick Active to stop using it (its history is kept)',
      p_branch, v_entries, CASE WHEN v_entries = 1 THEN 'y' ELSE 'ies' END USING ERRCODE = '23514';
  END IF;

  SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.voucher_type), '[]'::jsonb) INTO v_series
    FROM public.cash_book_voucher_series s WHERE s.branch = p_branch;

  DELETE FROM public.cash_book_voucher_series WHERE branch = p_branch;
  DELETE FROM public.cash_book_branches WHERE branch = p_branch;

  PERFORM public.cash_book_audit('cash_book_branch_deleted', p_branch,
    jsonb_build_object('reason', v_reason, 'branch', to_jsonb(b), 'voucher_series', v_series));
  RETURN jsonb_build_object('deleted', p_branch);
END;
$$;

-- ---------------------------------------------------------------------------
-- Context: + entry_count per branch (unchanged otherwise from DBL-0198d)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cash_book_context()
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'public'
SET row_security TO 'off'
AS $$
  SELECT jsonb_build_object(
    'today', public.cash_book_today(),
    'is_admin', public.is_admin(),
    'can_view', public.has_module_view('cash_book'),
    'branches', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'branch', b.branch,
               'opening_balance', b.opening_balance,
               'opening_date', b.opening_date,
               'auto_post_from', b.auto_post_from,
               'holding_limit', b.holding_limit,
               'default_bank_account', b.default_bank_account,
               'is_active', b.is_active,
               'cash_in_hand', public.cash_book_cash_in_hand(b.branch),
               'can_post', public.cash_book_can_post(b.branch),
               'entry_count', (SELECT count(*) FROM public.cash_book_entries e WHERE e.branch = b.branch)
                              + (SELECT count(*) FROM public.cash_book_import_batches ib WHERE ib.branch = b.branch),
               'voucher_series', (
                 SELECT jsonb_agg(jsonb_build_object(
                          'voucher_type', s.voucher_type, 'prefix', s.prefix, 'next_no', s.next_no,
                          'pad_width', s.pad_width,
                          'next_voucher', public.cash_book_format_voucher(s.prefix, s.next_no, s.pad_width),
                          'max_used', public.cash_book_max_used_voucher_no(s.branch, s.prefix))
                          ORDER BY s.voucher_type)
                   FROM public.cash_book_voucher_series s WHERE s.branch = b.branch)
             ) ORDER BY b.branch)
        FROM public.cash_book_branches b
       WHERE public.has_module_view('cash_book')
         AND (b.branch IN (SELECT public.cash_book_user_branches())
              OR (public.is_admin()))
    ), '[]'::jsonb),
    'heads', COALESCE((SELECT jsonb_agg(to_jsonb(h) ORDER BY h.sort_order, h.name) FROM public.cash_book_heads h
                        WHERE public.has_module_view('cash_book')), '[]'::jsonb),
    'sources', COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.sort_order, s.name) FROM public.cash_receipt_sources s
                          WHERE public.has_module_view('cash_book')), '[]'::jsonb)
  )
$$;

REVOKE ALL ON FUNCTION public.cash_book_create_branch(text, numeric, date, date, numeric, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cash_book_create_branch(text, numeric, date, date, numeric, text, jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.cash_book_delete_branch(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cash_book_delete_branch(text, text) TO authenticated;
REVOKE ALL ON FUNCTION public.cash_book_context() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cash_book_context() TO authenticated;

COMMIT;
