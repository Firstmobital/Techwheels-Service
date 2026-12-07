-- Read-only checks for 20261207120000_bodyshop_do_capture_auto_received_DBL_0158.sql

-- Expect: true (auto-received rule present)
SELECT pg_get_functiondef(p.oid) LIKE '%v_do_amt IS NOT NULL AND v_do_amt >= 0%'
   AND pg_get_functiondef(p.oid) LIKE '%v_do_st := ''received''%'
  AS auto_received_rule_should_be_true
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname = 'upsert_bodyshop_settlement_header';

-- Informational: rows that would still violate amount>=0 => received after backfill (expect 0)
SELECT count(*) AS mismatched_settlement_headers
FROM public.bodyshop_settlements s
WHERE s.do_amount IS NOT NULL
  AND s.do_amount >= 0
  AND lower(btrim(COALESCE(s.do_status, ''))) IS DISTINCT FROM 'received';

SELECT count(*) AS mismatched_repair_cards
FROM public.bodyshop_repair_cards c
WHERE c.do_amount IS NOT NULL
  AND c.do_amount >= 0
  AND lower(btrim(COALESCE(c.do_status, ''))) IS DISTINCT FROM 'received';

-- Expect: true (parts auto-billed rule present)
SELECT pg_get_functiondef(p.oid) LIKE '%v_parts_st := ''billed''%'
  AS auto_billed_rule_should_be_true
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname = 'upsert_bodyshop_settlement_header';

SELECT count(*) AS mismatched_parts_entry_status
FROM public.bodyshop_repair_cards c
WHERE lower(btrim(COALESCE(c.parts_entry_status, ''))) IS DISTINCT FROM 'billed'
  AND (
    (c.billed_amount IS NOT NULL AND c.billed_amount >= 0)
    OR EXISTS (
      SELECT 1 FROM public.bodyshop_settlements s
       WHERE s.repair_card_id = c.id
         AND s.invoice_amount IS NOT NULL
         AND s.invoice_amount >= 0
    )
  );