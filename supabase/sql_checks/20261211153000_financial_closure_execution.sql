\set ON_ERROR_STOP on
\timing on

\echo '=== Ledger baseline (insurance do_component, active) ==='
SELECT component, round(sum(amount), 2) AS total, count(*) AS lines
FROM bodyshop_settlement_lines
WHERE party = 'insurance' AND line_type = 'do_component' AND NOT is_reversed
GROUP BY 1 ORDER BY 1;

\echo '=== Card 1592 ledger lines (auto) ==='
SELECT id, component, amount, reference, import_row_token, txn_date, is_reversed
FROM bodyshop_settlement_lines
WHERE repair_card_id = 1592 AND party = 'insurance'
ORDER BY id;

\echo '=== Royal Sundaram PT01049650 (1387) ==='
SELECT cs.match_key, cs.mail_do_inr, cs.effective_main, cs.effective_liability_inr,
  public.bodyshop_recon_scoped_advice_target(cs.match_key,'MAIN') AS tgt_main,
  public._bodyshop_insurance_recon_posted_component(1387,'MAIN') AS posted_main,
  public.insurance_recon_partial_do_bridge_excess_inr(cs.match_key) AS bridge_excess
FROM insurance_recon_claim_status cs WHERE cs.repair_card_id = 1387;

\echo '=== 92-scoped-null on linked applicable population ==='
DROP TABLE IF EXISTS tmp_closure;
CREATE TEMP TABLE tmp_closure AS
SELECT cs.repair_card_id, cs.match_key,
  public.bodyshop_recon_has_validated_payment_advice(cs.match_key) AS has_validated,
  public.bodyshop_recon_scoped_advice_target(cs.match_key,'MAIN') AS tgt_main,
  public.bodyshop_recon_scoped_advice_target(cs.match_key,'GST') AS tgt_gst,
  public.bodyshop_recon_scoped_advice_target(cs.match_key,'TDS') AS tgt_tds,
  cs.effective_main, cs.effective_gst, cs.effective_tds
FROM insurance_recon_claim_status cs
JOIN bodyshop_repair_cards c ON c.id = cs.repair_card_id
WHERE coalesce(c.overall_status,'active') <> 'cancelled'
  AND NOT public.bodyshop_recon_card_is_cash_or_foc(cs.repair_card_id);

SELECT count(*) AS linked_cards FROM tmp_closure;
SELECT count(*) AS validated_no_scoped_main
FROM tmp_closure WHERE has_validated AND coalesce(tgt_main,0) <= 0.01;

SELECT CASE
  WHEN coalesce(effective_main,0) <= 0.01 AND (coalesce(effective_gst,0)>0.01 OR coalesce(effective_tds,0)>0.01) THEN 'A_gst_tds_only'
  WHEN coalesce(effective_main,0) > 0.01 THEN 'B_main_omitted'
  ELSE 'E_other'
END AS class, count(*), round(sum(coalesce(effective_gst,0)+coalesce(effective_tds,0)+coalesce(effective_main,0)),2)
FROM tmp_closure
WHERE has_validated AND coalesce(tgt_main,0) <= 0.01
GROUP BY 1;

\echo '=== Under-applied linked cards ==='
SELECT repair_card_id, match_key,
  public.bodyshop_recon_scoped_advice_target(match_key,'MAIN') AS tgt_main,
  public._bodyshop_insurance_recon_posted_component(repair_card_id,'MAIN') AS posted_main,
  public.insurance_recon_partial_do_bridge_excess_inr(match_key) AS bridge
FROM tmp_closure t
WHERE coalesce(public.bodyshop_recon_scoped_advice_target(t.match_key,'MAIN'),0) > 0.01
  AND public._bodyshop_insurance_recon_posted_component(t.repair_card_id,'MAIN')
      < public.bodyshop_recon_scoped_advice_target(t.match_key,'MAIN') - 0.01;

\echo '=== 606 validated without repair card (count) ==='
SELECT count(*) FROM insurance_recon_claim_status cs
WHERE cs.repair_card_id IS NULL
  AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key);

\echo '=== Dry gap apply page1+2 ==='
SELECT public.sync_bodyshop_insurance_recon_validated_gap_apply(true, true, 500, false, NULL) AS p1;
SELECT public.sync_bodyshop_insurance_recon_validated_gap_apply(true, true, 500, false,
  (public.sync_bodyshop_insurance_recon_validated_gap_apply(true, true, 500, false, NULL)->>'last_repair_card_id')::int) AS p2;

\echo '=== Idempotency: dry sync x2 card 1592 ==='
SELECT public.sync_bodyshop_insurance_recon_for_card(1592, true, false) AS sync1;
SELECT public.sync_bodyshop_insurance_recon_for_card(1592, true, false) AS sync2;