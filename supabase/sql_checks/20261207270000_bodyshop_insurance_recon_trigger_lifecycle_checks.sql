-- DBL-0171 structural checks: reconciliation trigger lifecycle

SELECT EXISTS (
  SELECT 1 FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'bodyshop_settlements'
    AND column_name = 'accounts_review_flagged_by'
) AS accounts_review_flagged_by_column;

SELECT EXISTS (
  SELECT 1 FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'bodyshop_insurance_recon_schedule_card_recon'
) AS schedule_rpc_exists;

SELECT EXISTS (
  SELECT 1 FROM pg_trigger t
  JOIN pg_class c ON c.oid = t.tgrelid
  WHERE c.relname = 'bodyshop_settlements'
    AND t.tgname = 'trg_insurance_recon_refresh_settlement_invoice'
) AS settlement_invoice_trigger_exists;

SELECT EXISTS (
  SELECT 1 FROM pg_trigger t
  JOIN pg_class c ON c.oid = t.tgrelid
  WHERE c.relname = 'bodyshop_repair_cards'
    AND t.tgname = 'trg_sync_bodyshop_insurance_recon_on_claim_link'
) AS card_identity_recon_trigger_exists;

-- P8 auto-resolve stale (matcher OK but managed open) — informational count only
SELECT count(*)::integer AS stale_p8_open_vs_matcher_ok
FROM public.insurance_recon_managed_exceptions me
JOIN public.insurance_recon_claim_status cs ON cs.match_key = me.match_key
WHERE me.status = 'open'
  AND cs.action_code = 'OK'
  AND coalesce(cardinality(cs.exception_codes), 0) = 0
  AND me.exception_code <> 'GST_DOUBLE_COUNT_RISK';