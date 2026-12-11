-- DBL-0195 closure: alias match_key pick, orphan JC claim compatibility, operational regressions
\set ON_ERROR_STOP on

SELECT (
  SELECT match_key
  FROM public.bodyshop_recon_pick_sync_claim_row_for_card(1337)
) = 'Magma General Insurance|C1274114104574' AS magma_pick_ok;

SELECT public.insurance_recon_repair_card_claim_compatible(1308, 'MTNDCR968461') AS acko_orphan_link_ok;

SELECT public.insurance_recon_repair_card_claim_compatible(1375, 'PV01364342') AS magma_typo_orphan_ok;

-- Magma 1337 ledger-aligned dry sync (richest mail for same claim reference)
SELECT (public.sync_bodyshop_insurance_recon_for_card(1337, true, false)->>'ledger_aligned')::boolean AS magma_1337_ledger_aligned;

SELECT (public.sync_bodyshop_insurance_recon_for_card(1337, true, false)->'targets'->>'main')::numeric
  BETWEEN 134677.99 AND 134678.01 AS magma_1337_main_target_ok;

-- New India 1617 validated net MAIN (DBL-0194 + 0195); no fabricated TDS
SELECT abs(
  coalesce(public.bodyshop_recon_scoped_advice_target('New India|33170131260390000111', 'MAIN'), 0) - 21328.99
) < 0.02 AS nia_1617_scoped_main_ok;

SELECT coalesce(public.bodyshop_recon_scoped_advice_target('New India|33170131260390000111', 'TDS'), 0) < 0.01 AS nia_1617_no_inferred_tds;

SELECT (public.sync_bodyshop_insurance_recon_for_card(1617, true, false)->>'ledger_aligned')::boolean AS nia_1617_ledger_aligned;

-- Same claim_norm on one card: pick must not drop max scoped MAIN/GST (0 rows => pass)
SELECT count(*) AS pick_discards_validated_component_rows
FROM (
  SELECT r.repair_card_id
  FROM (
    SELECT repair_card_id
    FROM public.insurance_recon_claim_status
    WHERE repair_card_id IS NOT NULL
    GROUP BY repair_card_id
    HAVING count(*) > 1
      AND count(DISTINCT public.normalize_insurance_claim_no(split_part(match_key, '|', 2))) = 1
  ) r
  CROSS JOIN LATERAL public.bodyshop_recon_pick_sync_claim_row_for_card(r.repair_card_id) pick
  WHERE coalesce(public.bodyshop_recon_scoped_advice_target(pick.match_key, 'MAIN'), 0)
    <> coalesce((
      SELECT max(public.bodyshop_recon_scoped_advice_target(cs.match_key, 'MAIN'))
      FROM public.insurance_recon_claim_status cs WHERE cs.repair_card_id = r.repair_card_id
    ), 0)
     OR coalesce(public.bodyshop_recon_scoped_advice_target(pick.match_key, 'GST'), 0)
    <> coalesce((
      SELECT max(public.bodyshop_recon_scoped_advice_target(cs.match_key, 'GST'))
      FROM public.insurance_recon_claim_status cs WHERE cs.repair_card_id = r.repair_card_id
    ), 0)
) sub;

-- Validated advice with null scoped MAIN is GST/TDS-only population (no forced MAIN)
SELECT (
  SELECT count(*)
  FROM public.insurance_recon_claim_status cs
  WHERE public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
    AND coalesce(public.bodyshop_recon_scoped_advice_target(cs.match_key, 'MAIN'), 0) <= 0.01
) = (
  SELECT count(*)
  FROM public.insurance_recon_claim_status cs
  WHERE public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
    AND coalesce(public.bodyshop_recon_scoped_advice_target(cs.match_key, 'MAIN'), 0) <= 0.01
    AND (
      coalesce(public.bodyshop_recon_scoped_advice_target(cs.match_key, 'GST'), 0) > 0.01
      OR coalesce(public.bodyshop_recon_scoped_advice_target(cs.match_key, 'TDS'), 0) > 0.01
    )
) AS validated_null_main_all_gst_or_tds_only;

-- Bajaj 1592 double-posting regression idempotency
SELECT (public.sync_bodyshop_insurance_recon_for_card(1592, true, false)->>'ledger_aligned')::boolean AS bajaj_1592_ledger_aligned;

SELECT (public.sync_bodyshop_insurance_recon_for_card(1592, true, false)->'gaps'->>'main')::numeric < 0.02
   AND (public.sync_bodyshop_insurance_recon_for_card(1592, true, false)->'gaps'->>'tds')::numeric < 0.02
  AS bajaj_1592_gaps_zero;