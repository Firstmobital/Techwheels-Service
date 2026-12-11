-- Read-only financial application & autonomous operation audit (2026-12-11)
\set ON_ERROR_STOP on

\echo '=== AUTHORITIES: dry gap apply (read-only p_dry_run=true) ==='
SELECT public.sync_bodyshop_insurance_recon_validated_gap_apply(true, true, 500, false, NULL) AS dry_gap_page1;

\echo '=== POPULATION: applicable linked cards ==='
DROP TABLE IF EXISTS tmp_fin_app;
CREATE TEMP TABLE tmp_fin_app AS
SELECT
  cs.repair_card_id,
  cs.match_key,
  split_part(cs.match_key, '|', 1) AS insurer,
  cs.action_code,
  cs.exception_codes,
  public.bodyshop_recon_has_validated_payment_advice(cs.match_key) AS has_validated,
  public.bodyshop_recon_scoped_advice_target(cs.match_key, 'MAIN') AS tgt_main,
  public.bodyshop_recon_scoped_advice_target(cs.match_key, 'GST') AS tgt_gst,
  public.bodyshop_recon_scoped_advice_target(cs.match_key, 'TDS') AS tgt_tds,
  (public.bodyshop_recon_do_liability(cs.match_key, cs.repair_card_id)).*,
  public._bodyshop_insurance_recon_posted_component(cs.repair_card_id, 'MAIN') AS posted_main,
  public._bodyshop_insurance_recon_posted_component(cs.repair_card_id, 'GST') AS posted_gst,
  public._bodyshop_insurance_recon_posted_component(cs.repair_card_id, 'TDS') AS posted_tds,
  coalesce(s.do_amount, 0) AS card_do_amount,
  public.insurance_recon_partial_do_bridge_excess_inr(cs.match_key) AS do_bridge_excess,
  public.insurance_recon_resolve_advice_utr(cs.match_key) AS resolved_utr,
  coalesce(public.bodyshop_recon_card_is_cash_or_foc(cs.repair_card_id), false) AS cash_foc
FROM insurance_recon_claim_status cs
INNER JOIN bodyshop_repair_cards c ON c.id = cs.repair_card_id
LEFT JOIN bodyshop_settlements s ON s.repair_card_id = cs.repair_card_id
WHERE coalesce(c.overall_status, 'active') <> 'cancelled'
  AND NOT coalesce(public.bodyshop_recon_card_is_cash_or_foc(cs.repair_card_id), false);

CREATE INDEX ON tmp_fin_app (repair_card_id);

\echo '=== COMPONENT TABLE (eligible = has validated advice for component) ==='
SELECT 'MAIN' AS component,
  count(*) FILTER (WHERE tgt_main IS NOT NULL AND tgt_main > 0.01) AS eligible_claims,
  round(coalesce(sum(tgt_main) FILTER (WHERE tgt_main IS NOT NULL AND tgt_main > 0.01), 0), 2) AS expected_validated,
  round(coalesce(sum(posted_main) FILTER (WHERE tgt_main IS NOT NULL AND tgt_main > 0.01), 0), 2) AS actual_posted,
  count(*) FILTER (WHERE tgt_main > 0.01 AND posted_main < tgt_main - 0.01) AS under_applied_claims,
  round(coalesce(sum(greatest(tgt_main - posted_main, 0)) FILTER (WHERE tgt_main > 0.01), 0), 2) AS under_applied_inr,
  count(*) FILTER (WHERE tgt_main > 0.01 AND posted_main > tgt_main + 0.01) AS over_applied_claims,
  round(coalesce(sum(greatest(posted_main - tgt_main, 0)) FILTER (WHERE tgt_main > 0.01), 0), 2) AS over_applied_inr,
  count(*) FILTER (WHERE tgt_main > 0.01 AND coalesce(do_bridge_excess, 0) > 0.05) AS blocked_do_bridge
FROM tmp_fin_app
UNION ALL
SELECT 'GST',
  count(*) FILTER (WHERE tgt_gst IS NOT NULL AND tgt_gst > 0.01),
  round(coalesce(sum(tgt_gst) FILTER (WHERE tgt_gst IS NOT NULL AND tgt_gst > 0.01), 0), 2),
  round(coalesce(sum(posted_gst) FILTER (WHERE tgt_gst IS NOT NULL AND tgt_gst > 0.01), 0), 2),
  count(*) FILTER (WHERE tgt_gst > 0.01 AND posted_gst < tgt_gst - 0.01),
  round(coalesce(sum(greatest(tgt_gst - posted_gst, 0)) FILTER (WHERE tgt_gst > 0.01), 0), 2),
  count(*) FILTER (WHERE tgt_gst > 0.01 AND posted_gst > tgt_gst + 0.01),
  round(coalesce(sum(greatest(posted_gst - tgt_gst, 0)) FILTER (WHERE tgt_gst > 0.01), 0), 2),
  count(*) FILTER (WHERE tgt_gst > 0.01 AND coalesce(do_bridge_excess, 0) > 0.05)
FROM tmp_fin_app
UNION ALL
SELECT 'TDS',
  count(*) FILTER (WHERE tgt_tds IS NOT NULL AND tgt_tds > 0.01),
  round(coalesce(sum(tgt_tds) FILTER (WHERE tgt_tds IS NOT NULL AND tgt_tds > 0.01), 0), 2),
  round(coalesce(sum(posted_tds) FILTER (WHERE tgt_tds IS NOT NULL AND tgt_tds > 0.01), 0), 2),
  count(*) FILTER (WHERE tgt_tds > 0.01 AND posted_tds < tgt_tds - 0.01),
  round(coalesce(sum(greatest(tgt_tds - posted_tds, 0)) FILTER (WHERE tgt_tds > 0.01), 0), 2),
  count(*) FILTER (WHERE tgt_tds > 0.01 AND posted_tds > tgt_tds + 0.01),
  round(coalesce(sum(greatest(posted_tds - tgt_tds, 0)) FILTER (WHERE tgt_tds > 0.01), 0), 2),
  count(*) FILTER (WHERE tgt_tds > 0.01 AND coalesce(do_bridge_excess, 0) > 0.05)
FROM tmp_fin_app;

\echo '=== DO (liability) separate ==='
SELECT
  count(*) FILTER (WHERE coalesce(target_do, 0) > 0.01) AS eligible_do_claims,
  round(coalesce(sum(target_do) FILTER (WHERE coalesce(target_do, 0) > 0.01), 0), 2) AS expected_do,
  round(coalesce(sum(card_do_amount) FILTER (WHERE coalesce(target_do, 0) > 0.01), 0), 2) AS actual_card_do,
  count(*) FILTER (WHERE coalesce(target_do, 0) > 0.01 AND abs(coalesce(card_do_amount, 0) - target_do) > 0.5) AS do_mismatch_claims,
  count(*) FILTER (WHERE should_capture) AS should_capture_do
FROM tmp_fin_app;

\echo '=== Insurer-wise MAIN under-applied (top) ==='
SELECT insurer,
  count(*) FILTER (WHERE tgt_main > 0.01 AND posted_main < tgt_main - 0.01) AS under_n,
  round(coalesce(sum(greatest(tgt_main - posted_main, 0)) FILTER (WHERE tgt_main > 0.01), 0), 2) AS under_inr
FROM tmp_fin_app GROUP BY insurer HAVING count(*) FILTER (WHERE tgt_main > 0.01 AND posted_main < tgt_main - 0.01) > 0
ORDER BY under_inr DESC NULLS LAST LIMIT 15;

\echo '=== Validated advice but no scoped MAIN target (recognition gap) ==='
SELECT count(*) FROM tmp_fin_app WHERE has_validated AND (tgt_main IS NULL OR tgt_main <= 0.01);

\echo '=== 13 workbook mailbox keys ==='
SELECT w.match_key, w.repair_card_id, w.has_validated,
  w.tgt_main, w.tgt_gst, w.tgt_tds, w.posted_main, w.posted_gst, w.posted_tds,
  w.resolved_utr, w.do_bridge_excess,
  greatest(coalesce(w.tgt_main,0)-coalesce(w.posted_main,0),0) AS gap_main,
  greatest(coalesce(w.tgt_tds,0)-coalesce(w.posted_tds,0),0) AS gap_tds
FROM tmp_fin_app w
WHERE w.match_key IN (
  SELECT DISTINCT e.match_key FROM insurance_recon_events e
  WHERE e.event_type = 'mailbox_evidence' AND e.match_key IS NOT NULL
    AND (jsonb_array_length(COALESCE(e.payload->'extracted_payment'->'rows','[]'))>0
      OR jsonb_array_length(COALESCE(e.payload->'extracted_payment'->'source_report_rows','[]'))>0)
);

\echo '=== Workbook keys NOT in fin_app (no card) ==='
SELECT e.match_key, public.bodyshop_recon_has_validated_payment_advice(e.match_key) AS has_val,
  public.sum_insurance_recon_effective_component(e.match_key,'MAIN') AS eff_main
FROM (SELECT DISTINCT match_key FROM insurance_recon_events e WHERE e.event_type='mailbox_evidence'
  AND (jsonb_array_length(COALESCE(e.payload->'extracted_payment'->'rows','[]'))>0
    OR jsonb_array_length(COALESCE(e.payload->'extracted_payment'->'source_report_rows','[]'))>0)) e
WHERE NOT EXISTS (SELECT 1 FROM tmp_fin_app f WHERE f.match_key = e.match_key);

\echo '=== Posted ledger totals (insurance do_component, not reversed) ==='
SELECT component, round(sum(amount), 2) AS posted_total, count(*) AS line_count
FROM bodyshop_settlement_lines
WHERE party = 'insurance' AND line_type = 'do_component' AND is_reversed = false
GROUP BY component ORDER BY component;

\echo '=== Auto apply events since 2026-12-10 IST ==='
SELECT apply_category, count(*), round(sum(amount_inr), 2) AS sum_amt
FROM bodyshop_auto_apply_event
WHERE applied_at >= '2026-12-09 18:30:00+05:30'
GROUP BY apply_category;

\echo '=== Insurance recon auto lines since 2026-12-10 ==='
SELECT component,
  count(*) AS lines,
  round(sum(amount), 2) AS amt,
  count(*) FILTER (WHERE actor_email ILIKE '%insurance-recon-auto%') AS auto_lines
FROM bodyshop_settlement_lines
WHERE party = 'insurance' AND line_type IN ('do_component', 'reversal')
  AND created_at >= '2026-12-09 18:30:00+05:30'
GROUP BY component;

\echo '=== Events ingested since 2026-12-10 ==='
SELECT event_type, count(*) FROM insurance_recon_events
WHERE ingested_at >= '2026-12-09 18:30:00+05:30'
GROUP BY 1 ORDER BY 2 DESC;

\echo '=== New claim keys (20 delta) since 1492 baseline ==='
SELECT count(*) AS total_keys,
  count(*) FILTER (WHERE created_at IS NOT NULL) AS n
FROM insurance_recon_claim_status;

\echo '=== Dry sync sample under-gap (top 10 MAIN) ==='
SELECT repair_card_id, match_key,
  tgt_main, posted_main, round(tgt_main - posted_main, 2) AS gap,
  do_bridge_excess, action_code
FROM tmp_fin_app
WHERE tgt_main > 0.01 AND posted_main < tgt_main - 0.01
ORDER BY (tgt_main - posted_main) DESC LIMIT 10;