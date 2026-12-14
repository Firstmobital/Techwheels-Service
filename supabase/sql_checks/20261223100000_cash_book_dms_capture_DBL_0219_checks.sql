-- DBL-0219 Cash Book DMS capture — read-only post-apply checks.
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.
-- Expected: every row ok = true.

SELECT check_name, ok FROM (
  SELECT 'receipt_source column + check' AS check_name,
         EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'cash_book_branches' AND column_name = 'receipt_source')
         AND EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'cash_book_branches_receipt_source_check') AS ok
  UNION ALL
  SELECT 'existing branches keep accounts unless switched',
         NOT EXISTS (SELECT 1 FROM public.cash_book_branches WHERE branch = 'Sitapura' AND receipt_source <> 'accounts')
  UNION ALL
  SELECT 'captures table with RLS',
         (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.cash_book_dms_captures'::regclass)
  UNION ALL
  SELECT 'captures: one live per branch + invoice',
         EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'cash_book_dms_captures_live_uniq')
  UNION ALL
  SELECT 'captures guard trigger',
         EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_cash_book_dms_captures_guard' AND NOT tgisinternal)
  UNION ALL
  SELECT 'authenticated can only SELECT captures',
         has_table_privilege('authenticated', 'public.cash_book_dms_captures', 'SELECT')
         AND NOT has_table_privilege('authenticated', 'public.cash_book_dms_captures', 'INSERT')
         AND NOT has_table_privilege('authenticated', 'public.cash_book_dms_captures', 'UPDATE')
         AND NOT has_table_privilege('authenticated', 'public.cash_book_dms_captures', 'DELETE')
  UNION ALL
  SELECT 'anon has no access to captures', NOT has_table_privilege('anon', 'public.cash_book_dms_captures', 'SELECT')
  UNION ALL
  SELECT 'entries accept cash_book_dms_captures source',
         pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'cash_book_entries_source_table_check')) LIKE '%cash_book_dms_captures%'
  UNION ALL
  SELECT 'public RPCs are SECURITY DEFINER and granted to authenticated only',
         bool_and(p.prosecdef AND has_function_privilege('authenticated', p.oid, 'EXECUTE') AND NOT has_function_privilege('anon', p.oid, 'EXECUTE'))
    FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.proname IN ('cash_book_dms_invoices', 'cash_book_dms_capture', 'cash_book_dms_void_capture', 'cash_book_set_receipt_source')
  UNION ALL
  SELECT 'internal functions not callable by authenticated',
         bool_and(NOT has_function_privilege('authenticated', p.oid, 'EXECUTE'))
    FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('cash_book_dms_rows', 'cash_book_sync_dms_capture')
  UNION ALL
  SELECT 'sync_source has receipt_source gate',
         pg_get_functiondef('public.cash_book_sync_source(text,bigint)'::regprocedure) LIKE '%receipt_source <> ''accounts''%'
  UNION ALL
  SELECT 'context returns receipt_source',
         pg_get_functiondef('public.cash_book_context()'::regprocedure) LIKE '%''receipt_source'', b.receipt_source%'
  UNION ALL
  SELECT 'no capture without its live cash entry (cash > 0)',
         NOT EXISTS (SELECT 1 FROM public.cash_book_dms_captures c
                      WHERE c.status = 'captured' AND c.cash_amount > 0
                        AND NOT EXISTS (SELECT 1 FROM public.cash_book_entries e
                                         WHERE e.source_table = 'cash_book_dms_captures' AND e.source_id = c.id
                                           AND e.status = 'posted' AND e.reverses_entry_id IS NULL))
  UNION ALL
  SELECT 'no live cash entry for a voided capture',
         NOT EXISTS (SELECT 1 FROM public.cash_book_dms_captures c
                       JOIN public.cash_book_entries e ON e.source_table = 'cash_book_dms_captures' AND e.source_id = c.id
                      WHERE c.status = 'voided' AND e.status = 'posted' AND e.reverses_entry_id IS NULL)
) x;
