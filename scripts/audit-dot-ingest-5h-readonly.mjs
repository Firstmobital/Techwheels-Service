#!/usr/bin/env node
/** Read-only: Dot ingestion last 5 hours (IST rolling). */
import { readFileSync, writeFileSync, mkdirSync } from 'fs'
import { resolve } from 'path'
import { spawnSync } from 'child_process'

function loadEnv() {
  for (const line of readFileSync(resolve(process.cwd(), '.env.local'), 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

function psqlJson(sql) {
  const res = spawnSync(
    'psql',
    [
      '-h',
      process.env.SUPABASE_DB_HOST,
      '-U',
      process.env.SUPABASE_DB_USER,
      '-d',
      process.env.SUPABASE_DB_NAME,
      '-t',
      '-A',
      '-c',
      sql,
    ],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD } },
  )
  if (res.status !== 0) throw new Error(res.stderr || res.stdout)
  const lines = String(res.stdout ?? '')
    .trim()
    .split('\n')
    .filter(Boolean)
  const jsonLine = [...lines].reverse().find((l) => l.startsWith('{'))
  return jsonLine ? JSON.parse(jsonLine) : null
}

loadEnv()

const sql = `
SELECT set_config('statement_timeout', '300000', false);

WITH win AS (
  SELECT
    (now() AT TIME ZONE 'Asia/Kolkata') AS ist_now,
    ((now() AT TIME ZONE 'Asia/Kolkata') - interval '5 hours') AS ist_from,
    ((now() AT TIME ZONE 'Asia/Kolkata') - interval '5 hours')::timestamp AT TIME ZONE 'Asia/Kolkata' AS ts_from
),
ev AS (
  SELECT e.*,
    e.ingested_at AT TIME ZONE 'Asia/Kolkata' AS ingested_ist,
    public.insurance_recon_event_is_operational(e.source_event_id) AS operational
  FROM insurance_recon_events e, win w
  WHERE e.ingested_at >= w.ts_from
    AND e.effective_status = 'active'
),
ev_op AS (
  SELECT * FROM ev WHERE operational
),
do_like AS (
  SELECT * FROM ev_op e
  WHERE lower(e.event_type) IN ('insurance_do', 'mailbox_evidence')
    AND (
      e.evidence_type ILIKE '%do%'
      OR e.evidence_type ILIKE '%delivery%'
      OR e.evidence_type ILIKE '%repair order%'
      OR e.evidence_type ILIKE '%liability%'
      OR e.evidence_type ILIKE '%authorization%'
      OR (e.payload->'extracted_payment'->'source_facts' ? 'liability_do_inr_as_printed')
      OR coalesce(e.do_amount_inr, 0) > 0
    )
),
adv_like AS (
  SELECT * FROM ev_op e
  WHERE lower(e.event_type) IN ('payment_advisory', 'mailbox_evidence')
    AND (
      e.evidence_type ILIKE '%payment%'
      OR e.evidence_type ILIKE '%advice%'
      OR e.evidence_type ILIKE '%settlement%'
      OR e.evidence_type ILIKE '%full_and_final%'
      OR (e.payload->'extracted_payment'->'source_facts' ? 'net_paid_inr_as_printed')
      OR (e.payload->'extracted_payment'->'source_facts' ? 'payment_amount_inr_as_printed')
      OR coalesce(e.net_inr, 0) > 0
    )
),
claim_rows AS (
  SELECT DISTINCT ON (coalesce(nullif(btrim(e.match_key), ''), 'id:' || e.id::text))
    e.id AS sample_event_id,
    e.ingested_ist,
    e.insurer,
    e.claim_norm,
    e.match_key,
    e.vehicle,
    e.event_type,
    e.evidence_type,
    e.excluded_from_post,
    cs.repair_card_id,
    cs.action_code,
    cs.exception_codes,
    cs.match_confidence,
    public.sum_insurance_recon_effective_component(e.match_key, 'MAIN') AS eff_main,
    public.sum_insurance_recon_effective_component(e.match_key, 'GST') AS eff_gst,
    public.sum_insurance_recon_effective_component(e.match_key, 'TDS') AS eff_tds,
  public.bodyshop_recon_scoped_advice_target(e.match_key, 'MAIN') AS tgt_main,
    public._insurance_recon_effective_mail_do(e.match_key) AS mail_do_inr,
    public.insurance_recon_resolve_advice_utr(e.match_key) AS resolved_utr
  FROM ev_op e
  LEFT JOIN insurance_recon_claim_status cs ON cs.match_key = e.match_key
  ORDER BY coalesce(nullif(btrim(e.match_key), ''), 'id:' || e.id::text), e.ingested_at DESC
),
claim_with_ledger AS (
  SELECT c.*,
    EXISTS (SELECT 1 FROM do_like d WHERE d.match_key IS NOT DISTINCT FROM c.match_key OR d.id = c.sample_event_id) AS has_do_signal,
    EXISTS (SELECT 1 FROM adv_like a WHERE a.match_key IS NOT DISTINCT FROM c.match_key OR a.id = c.sample_event_id) AS has_adv_signal,
    (SELECT coalesce(sum(l.amount), 0)
     FROM bodyshop_settlement_lines l
     WHERE l.repair_card_id = c.repair_card_id AND l.party = 'insurance'
       AND l.component = 'MAIN' AND NOT l.is_reversed AND l.line_type = 'do_component') AS ledger_main_posted,
    (SELECT coalesce(sum(l.amount), 0)
     FROM bodyshop_settlement_lines l
     WHERE l.repair_card_id = c.repair_card_id AND l.party = 'insurance'
       AND NOT l.is_reversed AND l.line_type = 'do_component') AS ledger_insurance_total_posted,
    (SELECT s.do_amount FROM bodyshop_settlements s WHERE s.repair_card_id = c.repair_card_id LIMIT 1) AS card_do_amount,
    (SELECT a.amount_inr FROM bodyshop_auto_apply_event a
     WHERE a.repair_card_id = c.repair_card_id AND a.apply_category = 'advice' LIMIT 1) AS auto_apply_advice_amt,
    (SELECT a.applied_at FROM bodyshop_auto_apply_event a
     WHERE a.repair_card_id = c.repair_card_id AND a.apply_category = 'advice' LIMIT 1) AS auto_apply_advice_at,
    (SELECT a.amount_inr FROM bodyshop_auto_apply_event a
     WHERE a.repair_card_id = c.repair_card_id AND a.apply_category = 'do' LIMIT 1) AS auto_apply_do_amt,
    (SELECT a.applied_at FROM bodyshop_auto_apply_event a
     WHERE a.repair_card_id = c.repair_card_id AND a.apply_category = 'do' LIMIT 1) AS auto_apply_do_at
  FROM claim_rows c
),
claim_enriched AS (
  SELECT w.*,
    CASE
      WHEN nullif(btrim(w.match_key), '') IS NULL THEN 'blocked_no_match_key'
      WHEN w.repair_card_id IS NULL THEN 'blocked_no_card'
      WHEN w.action_code = 'NO_CARD' THEN 'blocked_no_card'
      WHEN 'DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(w.exception_codes, '{}')) THEN 'blocked_duplicate_financial'
      WHEN coalesce(w.eff_main, 0) > 0.01 AND coalesce(w.ledger_main_posted, 0) >= coalesce(w.eff_main, 0) - 0.02 THEN 'already_applied_ledger_aligned'
      WHEN w.auto_apply_advice_at IS NOT NULL AND w.auto_apply_advice_at < (SELECT ts_from FROM win) THEN 'already_applied_before_window'
      WHEN w.auto_apply_advice_at IS NOT NULL AND w.auto_apply_advice_at >= (SELECT ts_from FROM win) THEN 'auto_applied_in_window'
      WHEN w.has_adv_signal AND coalesce(w.eff_main, 0) <= 0.01 THEN 'ineligible_no_validated_main'
      WHEN w.has_do_signal AND NOT w.has_adv_signal AND coalesce(w.eff_main, 0) <= 0.01 THEN 'do_only_no_advice_posting'
      WHEN NOT w.has_adv_signal AND NOT w.has_do_signal THEN 'evidence_only_not_do_or_advice'
      ELSE 'pending_or_skipped'
    END AS apply_bucket,
    CASE
      WHEN w.repair_card_id IS NOT NULL
        AND coalesce(w.eff_main, 0) > 0.01
        AND coalesce(w.ledger_main_posted, 0) < coalesce(w.eff_main, 0) - 0.02
      THEN public.sync_bodyshop_insurance_recon_for_card(w.repair_card_id, true, false)
      ELSE NULL
    END AS dry_sync
  FROM claim_with_ledger w
)
SELECT jsonb_build_object(
  'audited_at_ist', (SELECT ist_now FROM win),
  'window_from_ist', (SELECT ist_from FROM win),
  'window_hours', 5,
  'summary', jsonb_build_object(
    'total_events_ingested', (SELECT count(*) FROM ev),
    'operational_events', (SELECT count(*) FROM ev_op),
    'distinct_source_event_ids', (SELECT count(DISTINCT source_event_id) FROM ev_op),
    'distinct_gmail_operational_rows', (SELECT count(*) FROM ev_op),
    'do_signals_events', (SELECT count(*) FROM do_like),
    'advice_signals_events', (SELECT count(*) FROM adv_like),
    'distinct_match_keys', (SELECT count(DISTINCT match_key) FROM ev_op WHERE nullif(btrim(match_key), '') IS NOT NULL),
    'distinct_claim_norms', (SELECT count(DISTINCT claim_norm) FROM ev_op WHERE nullif(btrim(claim_norm), '') IS NOT NULL),
    'distinct_repair_cards', (SELECT count(DISTINCT cs.repair_card_id) FROM ev_op e JOIN insurance_recon_claim_status cs ON cs.match_key = e.match_key WHERE cs.repair_card_id IS NOT NULL),
    'auto_apply_in_window', jsonb_build_object(
      'advice_rows', (SELECT count(*) FROM bodyshop_auto_apply_event a, win w
        WHERE a.apply_category = 'advice' AND a.applied_at >= w.ts_from),
      'do_rows', (SELECT count(*) FROM bodyshop_auto_apply_event a, win w
        WHERE a.apply_category = 'do' AND a.applied_at >= w.ts_from),
      'advice_inr_sum', (SELECT coalesce(sum(amount_inr), 0) FROM bodyshop_auto_apply_event a, win w
        WHERE a.apply_category = 'advice' AND a.applied_at >= w.ts_from),
      'do_inr_sum', (SELECT coalesce(sum(amount_inr), 0) FROM bodyshop_auto_apply_event a, win w
        WHERE a.apply_category = 'do' AND a.applied_at >= w.ts_from),
      'unique_cards_advice', (SELECT count(DISTINCT repair_card_id) FROM bodyshop_auto_apply_event a, win w
        WHERE a.apply_category = 'advice' AND a.applied_at >= w.ts_from),
      'unique_cards_do', (SELECT count(DISTINCT repair_card_id) FROM bodyshop_auto_apply_event a, win w
        WHERE a.apply_category = 'do' AND a.applied_at >= w.ts_from)
    ),
    'ledger_lines_in_window', jsonb_build_object(
      'insurance_do_component_lines', (SELECT count(*) FROM bodyshop_settlement_lines l, win w
        WHERE l.party = 'insurance' AND l.line_type = 'do_component' AND NOT l.is_reversed
          AND l.created_at >= w.ts_from),
      'insurance_main_inr', (SELECT coalesce(sum(l.amount), 0) FROM bodyshop_settlement_lines l, win w
        WHERE l.party = 'insurance' AND l.component = 'MAIN' AND NOT l.is_reversed
          AND l.created_at >= w.ts_from),
      'insurance_total_inr', (SELECT coalesce(sum(l.amount), 0) FROM bodyshop_settlement_lines l, win w
        WHERE l.party = 'insurance' AND NOT l.is_reversed AND l.line_type = 'do_component'
          AND l.created_at >= w.ts_from)
    ),
    'apply_buckets', (
      SELECT coalesce(jsonb_object_agg(apply_bucket, cnt), '{}'::jsonb)
      FROM (SELECT apply_bucket, count(*)::int cnt FROM claim_enriched GROUP BY 1) s
    ),
    'eligible_not_applied_reasons', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'match_key', match_key, 'repair_card_id', repair_card_id,
        'reason', coalesce(dry_sync->>'outcome' || ':' || coalesce(dry_sync->>'reason',''), apply_bucket),
        'eff_main', eff_main, 'action_code', action_code
      ) ORDER BY match_key), '[]'::jsonb)
      FROM claim_enriched
      WHERE has_adv_signal AND coalesce(eff_main, 0) > 0.01
        AND apply_bucket NOT IN ('auto_applied_in_window', 'already_applied_ledger_aligned', 'already_applied_before_window')
    ),
    'ledger_vs_auto_apply_note', 'Auto_apply_event is first-success log per card+category; ledger_lines_in_window is actual new settlement lines created in window (includes align/rebook on prior cards).'
  ),
  'claim_table', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'ingested_ist', c.ingested_ist,
      'insurer', c.insurer,
      'claim_norm', c.claim_norm,
      'match_key', c.match_key,
      'vehicle', c.vehicle,
      'repair_card_id', c.repair_card_id,
      'do_amount_inr', coalesce(c.mail_do_inr, c.card_do_amount),
      'advisory_main_inr', coalesce(c.eff_main, c.tgt_main),
      'ledger_main_posted', c.ledger_main_posted,
      'ledger_insurance_total_posted', c.ledger_insurance_total_posted,
      'auto_apply_advice_amt', c.auto_apply_advice_amt,
      'auto_apply_advice_at', c.auto_apply_advice_at,
      'auto_apply_do_amt', c.auto_apply_do_amt,
      'auto_apply_do_at', c.auto_apply_do_at,
      'has_do_signal', c.has_do_signal,
      'has_adv_signal', c.has_adv_signal,
      'action_code', c.action_code,
      'apply_bucket', c.apply_bucket,
      'dry_sync_outcome', c.dry_sync->>'outcome',
      'dry_sync_reason', c.dry_sync->>'reason',
      'sample_event_id', c.sample_event_id,
      'evidence_type', c.evidence_type
    ) ORDER BY c.ingested_ist, c.match_key NULLS LAST), '[]'::jsonb)
    FROM claim_enriched c
  ),
  'event_table', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', e.id, 'ingested_ist', e.ingested_ist, 'insurer', e.insurer, 'claim_norm', e.claim_norm,
      'match_key', e.match_key, 'vehicle', e.vehicle, 'event_type', e.event_type, 'evidence_type', e.evidence_type
    ) ORDER BY e.ingested_ist), '[]'::jsonb)
    FROM ev_op e
  )
);
`

const report = psqlJson(sql)
const outPath = resolve(
  process.cwd(),
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-DOT-INGEST-5H-AUDIT_' +
    new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) +
    '.json',
)
mkdirSync(resolve(outPath, '..'), { recursive: true })
writeFileSync(outPath, JSON.stringify({ output_path: outPath, ...report }, null, 2))
console.log(JSON.stringify({ output_path: outPath, summary: report.summary }, null, 2))