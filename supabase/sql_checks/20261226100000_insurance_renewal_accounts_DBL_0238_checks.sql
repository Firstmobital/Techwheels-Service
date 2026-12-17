-- DBL-0238 paired checks (read-only): Insurance Renewal Accounts (IRA)
-- Execution: This file can be run in one go.
-- Execution option: You may also run section-by-section for investigation; expected validation is against full-run output.

-- 1. Objects exist (expect every flag true)
SELECT jsonb_build_object(
  'tables', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname IN ('ira_settings','ira_bank_accounts','ira_import_batches',
               'ira_renewals','ira_documents','ira_payment_claims','ira_bank_transactions','ira_allocations','ira_discounts','ira_refunds',
               'ira_refund_payments','ira_payer_identifiers','ira_audit_log')) = 13,
  'views', (SELECT count(*) FROM pg_views WHERE schemaname = 'public' AND viewname IN ('ira_renewal_ledger','ira_bank_txn_balances')) = 2,
  'rls_on_all', NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname LIKE 'ira\_%' AND NOT c.relrowsecurity),
  'no_client_writes', NOT EXISTS (SELECT 1 FROM information_schema.role_table_grants
             WHERE table_schema = 'public' AND table_name LIKE 'ira\_%' AND grantee IN ('anon','authenticated')
               AND privilege_type IN ('INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER')),
  'anon_no_select', NOT EXISTS (SELECT 1 FROM information_schema.role_table_grants
             WHERE table_schema = 'public' AND table_name LIKE 'ira\_%' AND grantee = 'anon'),
  'rpc_count', (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'ira\_%') >= 50,
  'save_extraction_not_client', NOT has_function_privilege('authenticated', 'public.ira_save_extraction(bigint,text,text,jsonb,jsonb,text)', 'EXECUTE'),
  'set_reason_not_client', NOT has_function_privilege('authenticated', 'public.ira_set_reason(text)', 'EXECUTE'),
  'modules', (SELECT count(*) FROM public.modules WHERE name IN ('insurance_renewal_accounts','ira_accounts','ira_accounts_manager','ira_insurance_manager')) = 4,
  'bucket_private', EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'ira-documents' AND public = false),
  'settings_row', (SELECT auto_confirm_exact_utr = false AND payment_inbox_writeback = false FROM public.ira_settings WHERE id = 1),
  'audit_block_trigger', EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'ira_audit_block_trg'),
  'txn_immutable_trigger', EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'ira_txn_immutable_trg'),
  'case_utr_unique', EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'ira_claims_case_utr_uq'),
  'alloc_claim_link', EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'ira_allocations' AND column_name = 'claim_id')
) AS checks;

-- 2. Date parser does not depend on DateStyle (expect 2026-12-01 x4, then NULL)
SELECT public.ira_date(jsonb_build_object('d', x), 'd') FROM unnest(ARRAY['2026-12-01','01-Dec-26','1-Dec-2026','01/12/2026','junk']) x;

-- 3. Ledger integrity (expect zero rows each)
SELECT 'over_allocated' AS issue, b.id FROM public.ira_bank_txn_balances b WHERE b.unallocated < 0
UNION ALL
SELECT 'refund_overpaid', f.id FROM public.ira_refunds f
  WHERE (SELECT coalesce(sum(p.amount), 0) FROM public.ira_refund_payments p WHERE p.refund_id = f.id AND p.status <> 'reversed') > coalesce(f.approved_amount, 0)
UNION ALL
SELECT 'dup_live_policy', min(id) FROM public.ira_renewals WHERE status NOT IN ('cancelled','replaced') AND policy_no_norm IS NOT NULL
  GROUP BY insurer_key, policy_no_norm HAVING count(*) > 1;

-- 4. Row counts (informational)
SELECT (SELECT count(*) FROM public.ira_renewals) AS renewals, (SELECT count(*) FROM public.ira_bank_transactions) AS bank_rows,
       (SELECT count(*) FROM public.ira_allocations WHERE status = 'active') AS active_allocations, (SELECT count(*) FROM public.ira_audit_log) AS audit_rows;
