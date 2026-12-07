-- DBL-0171 practical verification (production read-mostly; section 8 uses ROLLBACK).

-- 1) Migration / RPC presence
SELECT EXISTS (
  SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261207270000'
) AS schema_migration_20261207270000;

SELECT EXISTS (
  SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'bodyshop_insurance_recon_schedule_card_recon'
) AS schedule_rpc_exists;

-- 2) Prior backfill 294 "flagged" (DBL-0169) vs current sync-flag drivers (matcher + card keys; no N× RPC)
WITH scope AS (
  SELECT DISTINCT cs.repair_card_id AS id
  FROM public.insurance_recon_claim_status cs
  INNER JOIN public.bodyshop_repair_cards c ON c.id = cs.repair_card_id
  WHERE cs.repair_card_id IS NOT NULL
    AND coalesce(c.overall_status, 'active') <> 'cancelled'
    AND lower(btrim(coalesce(c.customer_type, ''))) NOT IN ('cash', 'foc')
),
keys AS (
  SELECT s.id AS repair_card_id,
         count(DISTINCT cs.match_key)::int AS match_key_count,
         max(cs.match_confidence)::smallint AS max_confidence,
         bool_or('DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(cs.exception_codes, '{}'::text[]))) AS dup_fin,
         bool_or('DO_AMOUNT_MISMATCH' = ANY (coalesce(cs.exception_codes, '{}'::text[]))
                 OR cs.action_code = 'DO_AMOUNT_MISMATCH') AS do_mismatch_ex
  FROM scope s
  LEFT JOIN public.insurance_recon_claim_status cs ON cs.repair_card_id = s.id
  GROUP BY s.id
),
enriched AS (
  SELECT k.*,
         public._insurance_recon_internal_do_amount(k.repair_card_id) AS internal_do,
         (SELECT t.target_do
            FROM public.insurance_recon_claim_status cs
            CROSS JOIN LATERAL public.bodyshop_recon_target_do_inr(cs.match_key) t
           WHERE cs.repair_card_id = k.repair_card_id
           ORDER BY cs.updated_at DESC
           LIMIT 1) AS target_do
  FROM keys k
)
SELECT
  (SELECT count(*) FROM scope) AS cards_scanned,
  count(*) FILTER (WHERE match_key_count > 1 OR dup_fin) AS would_flag_multi_or_dup,
  count(*) FILTER (WHERE match_key_count > 1) AS multi_match_key_cards,
  count(*) FILTER (WHERE dup_fin) AS duplicate_financial_cards,
  count(*) FILTER (
    WHERE match_key_count = 1 AND max_confidence >= 90 AND NOT dup_fin
      AND coalesce(internal_do, 0) > 0 AND target_do IS NOT NULL
      AND abs(coalesce(internal_do, 0) - target_do) > 0.5
  ) AS would_flag_do_amount_mismatch,
  count(*) FILTER (WHERE match_key_count = 1 AND max_confidence < 90) AS skipped_low_confidence,
  294::int AS dbl_0169_live_backfill_flagged_reference
FROM enriched;

-- 3) Flag ownership on settlements (294-era DO mismatch cards typically lack insurance_recon_auto stamp until re-flagged)
SELECT
  count(*) FILTER (WHERE s.needs_accounts_review) AS needs_review_total,
  count(*) FILTER (WHERE s.needs_accounts_review AND s.accounts_review_flagged_by = 'insurance_recon_auto') AS recon_owned_review,
  count(*) FILTER (WHERE s.needs_accounts_review AND coalesce(s.accounts_review_flagged_by, '') <> 'insurance_recon_auto') AS non_recon_review,
  count(*) FILTER (WHERE s.needs_accounts_review AND s.accounts_review_flagged_by IS NULL) AS review_flagged_by_null
FROM public.bodyshop_settlements s
JOIN public.bodyshop_repair_cards c ON c.id = s.repair_card_id
WHERE coalesce(c.overall_status, 'active') <> 'cancelled'
  AND lower(btrim(coalesce(c.customer_type, ''))) NOT IN ('cash', 'foc');

-- 4) Matcher exceptions for DO mismatch population (informational)
SELECT cs.action_code, count(*)::int AS cards
FROM public.insurance_recon_claim_status cs
JOIN public.bodyshop_repair_cards c ON c.id = cs.repair_card_id
WHERE coalesce(c.overall_status, 'active') <> 'cancelled'
  AND lower(btrim(coalesce(c.customer_type, ''))) NOT IN ('cash', 'foc')
  AND (
    'DO_AMOUNT_MISMATCH' = ANY (coalesce(cs.exception_codes, '{}'::text[]))
    OR cs.action_code = 'DO_AMOUNT_MISMATCH'
  )
GROUP BY 1
ORDER BY 2 DESC;

-- 5) Phase B auto lines + deliberate manual reversals preserved
SELECT
  count(*) FILTER (WHERE NOT l.is_reversed)::int AS active_auto_lines,
  count(*) FILTER (WHERE l.is_reversed)::int AS reversed_auto_lines,
  count(DISTINCT l.repair_card_id) FILTER (WHERE NOT l.is_reversed) AS cards_with_active_auto,
  coalesce(sum(l.amount) FILTER (WHERE NOT l.is_reversed AND l.component = 'MAIN'), 0) AS active_auto_main_inr
FROM public.bodyshop_settlement_lines l
WHERE l.import_row_token LIKE 'ins-recon-auto:%'
  AND l.line_type <> 'reversal';

-- 6) Trigger coverage (0171)
SELECT t.tgname, c.relname
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
WHERE NOT t.tgisinternal
  AND t.tgname IN (
    'trg_insurance_recon_refresh_settlement_invoice',
    'trg_insurance_recon_refresh_lines',
    'trg_insurance_recon_refresh_do',
    'trg_sync_bodyshop_insurance_recon_on_claim_link',
    'trg_reconcile_bodyshop_invoice_on_repair_card_jc'
  )
ORDER BY 2, 1;

-- 7) Claim import → card claim update path (recent applied rows should have repair_card_id)
SELECT result_status, count(*)::int AS n, max(processed_at) AS last_at
FROM public.bodyshop_claim_intimation_import_rows
WHERE import_status = 'processed'
GROUP BY 1
ORDER BY n DESC
LIMIT 8;

-- 8) Repeat-run idempotency probe (ROLLBACK — no durable financial change)
BEGIN;
WITH probe AS (
  SELECT cs.repair_card_id AS id
  FROM public.insurance_recon_claim_status cs
  JOIN public.bodyshop_repair_cards c ON c.id = cs.repair_card_id
  WHERE cs.match_confidence >= 90
    AND coalesce(c.overall_status, 'active') <> 'cancelled'
    AND lower(btrim(coalesce(c.customer_type, ''))) NOT IN ('cash', 'foc')
  ORDER BY cs.updated_at DESC
  LIMIT 1
),
b AS (
  SELECT count(*)::int AS n FROM public.bodyshop_settlement_lines
  WHERE import_row_token LIKE 'ins-recon-auto:%' AND NOT is_reversed
)
SELECT
  (SELECT n FROM b) AS auto_lines_before,
  public.sync_bodyshop_insurance_recon_for_card((SELECT id FROM probe), true, true) AS dry_run_1,
  public.sync_bodyshop_insurance_recon_for_card((SELECT id FROM probe), true, true) AS dry_run_2,
  (SELECT count(*)::int FROM public.bodyshop_settlement_lines
    WHERE import_row_token LIKE 'ins-recon-auto:%' AND NOT is_reversed) AS auto_lines_after_unchanged;
ROLLBACK;

-- 9) Advisory lock + depth guards in sync (static)
SELECT
  pg_get_functiondef(p.oid) LIKE '%pg_advisory_xact_lock(883421%' AS sync_has_card_lock,
  pg_get_functiondef(p.oid) LIKE '%insurance_recon_sync_depth%' AS sync_has_depth_guard
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname = 'sync_bodyshop_insurance_recon_for_card';