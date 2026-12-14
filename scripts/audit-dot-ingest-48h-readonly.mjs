#!/usr/bin/env node
/** Read-only 48h (+5h nested) Dot ingest, recon, auto-apply, ledger vs dashboard KPI. */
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
    ['-h', process.env.SUPABASE_DB_HOST, '-U', process.env.SUPABASE_DB_USER, '-d', process.env.SUPABASE_DB_NAME, '-t', '-A', '-c', sql],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD } },
  )
  if (res.status !== 0) throw new Error(res.stderr || res.stdout)
  const jsonLine = [...String(res.stdout ?? '').trim().split('\n').filter(Boolean)].reverse().find((l) => l.startsWith('{'))
  return jsonLine ? JSON.parse(jsonLine) : null
}

loadEnv()

const sql = `
SELECT set_config('statement_timeout', '900000', false);

WITH bounds AS (
  SELECT
    now() AS ts_now,
    (now() AT TIME ZONE 'Asia/Kolkata') AS ist_now,
    (now() - interval '48 hours') AS ts_48h,
    (now() - interval '24 hours') AS ts_24h,
    (now() - interval '5 hours') AS ts_5h,
    ((now() AT TIME ZONE 'Asia/Kolkata') - interval '48 hours')::timestamp AT TIME ZONE 'Asia/Kolkata' AS from_48h,
    ((now() AT TIME ZONE 'Asia/Kolkata') - interval '24 hours')::timestamp AT TIME ZONE 'Asia/Kolkata' AS from_24h,
    ((now() AT TIME ZONE 'Asia/Kolkata') - interval '5 hours')::timestamp AT TIME ZONE 'Asia/Kolkata' AS from_5h
),
ingest AS (
  SELECT e.*, e.ingested_at AS ts
  FROM insurance_recon_events e, bounds b
  WHERE e.effective_status = 'active'
    AND e.ingested_at >= b.from_48h
    AND public.insurance_recon_event_is_operational(e.source_event_id)
),
ingest_5 AS (SELECT * FROM ingest, bounds b WHERE ts >= b.from_5h),
ingest_24 AS (SELECT * FROM ingest, bounds b WHERE ts >= b.from_24h),
keys_48 AS (
  SELECT DISTINCT nullif(btrim(match_key), '') AS match_key
  FROM ingest WHERE nullif(btrim(match_key), '') IS NOT NULL
),
cards_48 AS (
  SELECT DISTINCT cs.repair_card_id, cs.match_key
  FROM ingest i
  JOIN insurance_recon_claim_status cs ON cs.match_key = i.match_key
  WHERE cs.repair_card_id IS NOT NULL
),
auto_apply AS (
  SELECT a.* FROM bodyshop_auto_apply_event a, bounds b WHERE a.applied_at >= b.from_48h
),
ledger_new AS (
  SELECT l.*, l.created_at AS ts
  FROM bodyshop_settlement_lines l, bounds b
  WHERE l.party = 'insurance' AND l.line_type = 'do_component' AND NOT l.is_reversed
    AND l.created_at >= b.from_48h
),
settlement_do_touch AS (
  SELECT s.repair_card_id, s.updated_at
  FROM bodyshop_settlements s, bounds b
  WHERE s.updated_at >= b.from_48h
    AND s.updated_by = 'insurance-recon-auto@system'
    AND coalesce(s.do_amount, 0) > 0
),
dashboard_kpi AS (
  SELECT
    count(*) FILTER (WHERE apply_category = 'do')::int AS total_do_cards,
    count(*) FILTER (WHERE apply_category = 'advice')::int AS total_advice_cards,
    count(*) FILTER (WHERE apply_category = 'invoice')::int AS total_invoice_cards
  FROM bodyshop_auto_apply_event
),
dashboard_kpi_delta_48h AS (
  SELECT
    count(DISTINCT a.repair_card_id) FILTER (WHERE a.apply_category = 'do')::int AS do_first_log_applied_in_48h,
    count(DISTINCT a.repair_card_id) FILTER (WHERE a.apply_category = 'advice')::int AS advice_log_touch_in_48h
  FROM bodyshop_auto_apply_event a, bounds b
  WHERE a.applied_at >= b.from_48h
),
new_kpi_cards AS (
  SELECT a.repair_card_id, a.apply_category, a.amount_inr, a.applied_at, a.detail, a.source_system,
    EXISTS (SELECT 1 FROM cards_48 c WHERE c.repair_card_id = a.repair_card_id) AS ingest_card_in_48h
  FROM bodyshop_auto_apply_event a, bounds b
  WHERE a.applied_at >= b.from_48h
  ORDER BY a.applied_at
),
claim_status_buckets AS (
  SELECT
    count(*) FILTER (WHERE cs.action_code = 'NO_CARD')::int AS nocard_total,
    count(*) FILTER (WHERE cs.action_code = 'POST_MISSING' AND cs.repair_card_id IS NOT NULL
      AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key))::int AS post_missing_eligible,
    count(*) FILTER (WHERE cs.action_code = 'POST_MISSING')::int AS post_missing_all,
    count(*) FILTER (WHERE 'DUPLICATE_FINANCIAL_EVIDENCE' = ANY (coalesce(cs.exception_codes, '{}')))::int AS duplicate_financial,
    count(*) FILTER (WHERE cs.match_confidence < 80 AND cs.repair_card_id IS NOT NULL)::int AS low_confidence_card
  FROM insurance_recon_claim_status cs
),
keys_touched_48 AS (
  SELECT cs.match_key, cs.repair_card_id, cs.action_code, cs.match_confidence, cs.exception_codes,
    public.sum_insurance_recon_effective_component(cs.match_key, 'MAIN') AS eff_main,
    public._insurance_recon_effective_mail_do(cs.match_key) AS mail_do
  FROM insurance_recon_claim_status cs
  WHERE cs.match_key IN (SELECT match_key FROM keys_48)
),
eligible_unapplied AS (
  SELECT k.*,
    (SELECT coalesce(sum(l.amount),0) FROM bodyshop_settlement_lines l
      WHERE l.repair_card_id = k.repair_card_id AND l.party='insurance' AND l.component='MAIN'
        AND NOT l.is_reversed AND l.line_type='do_component') AS ledger_main
  FROM keys_touched_48 k
  WHERE coalesce(k.eff_main,0) > 0.01
    AND (k.repair_card_id IS NULL OR (
      coalesce((SELECT coalesce(sum(l.amount),0) FROM bodyshop_settlement_lines l
        WHERE l.repair_card_id = k.repair_card_id AND l.party='insurance' AND l.component='MAIN'
          AND NOT l.is_reversed AND l.line_type='do_component'),0) < k.eff_main - 0.02
    ))
),
deferred_q AS (
  SELECT
    count(*) FILTER (WHERE completed_at IS NULL)::int AS pending,
    count(*) FILTER (WHERE completed_at >= (SELECT from_48h FROM bounds))::int AS completed_in_48h,
    count(*) FILTER (WHERE completed_at IS NULL AND attempt_count > 0)::int AS pending_with_attempts
  FROM insurance_recon_deferred_card_sync_queue
),
slice AS (
  SELECT v.label, v.ts_from
  FROM bounds b
  CROSS JOIN LATERAL (VALUES
    ('5h'::text, b.from_5h),
    ('24h', b.from_24h),
    ('48h', b.from_48h)
  ) v(label, ts_from)
)
SELECT jsonb_build_object(
  'audited_at_ist', (SELECT ist_now FROM bounds),
  'ingest_48h', jsonb_build_object(
    'operational_events', (SELECT count(*) FROM ingest),
    'distinct_emails', (SELECT count(DISTINCT source_event_id) FROM ingest),
    'distinct_match_keys', (SELECT count(*) FROM keys_48),
    'distinct_cards', (SELECT count(DISTINCT repair_card_id) FROM cards_48),
    'null_match_key_events', (SELECT count(*) FROM ingest WHERE nullif(btrim(match_key),'') IS NULL)
  ),
  'ingest_5h', jsonb_build_object(
    'operational_events', (SELECT count(*) FROM ingest_5),
    'distinct_emails', (SELECT count(DISTINCT source_event_id) FROM ingest_5)
  ),
  'ingest_24h', jsonb_build_object(
    'operational_events', (SELECT count(*) FROM ingest_24),
    'distinct_emails', (SELECT count(DISTINCT source_event_id) FROM ingest_24)
  ),
  'dashboard_cumulative_kpi', (SELECT to_jsonb(d) FROM dashboard_kpi d),
  'auto_apply_activity_48h', jsonb_build_object(
    'do_log_rows_touched', (SELECT count(*) FROM auto_apply WHERE apply_category='do'),
    'advice_log_rows_touched', (SELECT count(*) FROM auto_apply WHERE apply_category='advice'),
    'do_inr_sum', (SELECT coalesce(sum(amount_inr),0) FROM auto_apply WHERE apply_category='do'),
    'advice_inr_sum', (SELECT coalesce(sum(amount_inr),0) FROM auto_apply WHERE apply_category='advice'),
    'unique_cards_do', (SELECT count(DISTINCT repair_card_id) FROM auto_apply WHERE apply_category='do'),
    'unique_cards_advice', (SELECT count(DISTINCT repair_card_id) FROM auto_apply WHERE apply_category='advice'),
    'ingest_linked_do', (SELECT count(DISTINCT a.repair_card_id) FROM auto_apply a
      WHERE a.apply_category='do' AND EXISTS (SELECT 1 FROM cards_48 c WHERE c.repair_card_id=a.repair_card_id)),
    'ingest_linked_advice', (SELECT count(DISTINCT a.repair_card_id) FROM auto_apply a
      WHERE a.apply_category='advice' AND EXISTS (SELECT 1 FROM cards_48 c WHERE c.repair_card_id=a.repair_card_id)),
    'backlog_advice_not_ingest_48h', (SELECT count(DISTINCT a.repair_card_id) FROM auto_apply a
      WHERE a.apply_category='advice' AND NOT EXISTS (SELECT 1 FROM cards_48 c WHERE c.repair_card_id=a.repair_card_id))
  ),
  'ledger_financial_48h', jsonb_build_object(
    'insurance_lines', (SELECT count(*) FROM ledger_new),
    'main_inr', (SELECT coalesce(sum(amount),0) FROM ledger_new WHERE component='MAIN'),
    'all_components_inr', (SELECT coalesce(sum(amount),0) FROM ledger_new),
    'unique_cards', (SELECT count(DISTINCT repair_card_id) FROM ledger_new)
  ),
  'settlement_do_capture_48h', jsonb_build_object(
    'cards', (SELECT count(DISTINCT repair_card_id) FROM settlement_do_touch),
    'note', 'bodyshop_settlements.updated_by insurance-recon-auto@system — financial DO field update, independent of auto_apply DO log (first-only)'
  ),
  'deferred_sync_queue', (SELECT to_jsonb(d) FROM deferred_q d),
  'claim_status_fleet', (SELECT to_jsonb(c) FROM claim_status_buckets c),
  'eligible_unapplied_keys_in_48h_ingest', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'match_key', match_key, 'repair_card_id', repair_card_id, 'action_code', action_code,
      'eff_main', eff_main, 'ledger_main', ledger_main, 'mail_do', mail_do,
      'confidence', match_confidence, 'exceptions', exception_codes
    ) ORDER BY match_key), '[]'::jsonb)
    FROM eligible_unapplied
  ),
  'auto_apply_events_48h', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'repair_card_id', repair_card_id, 'category', apply_category, 'amount_inr', amount_inr,
      'applied_at', applied_at, 'detail', detail, 'ingest_card_in_48h', ingest_card_in_48h
    ) ORDER BY applied_at), '[]'::jsonb)
    FROM new_kpi_cards
  ),
  'time_slices', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'label', s.label,
      'ingest_events', (SELECT count(*) FROM ingest i WHERE i.ts >= s.ts_from),
      'auto_do_cards', (SELECT count(DISTINCT repair_card_id) FROM bodyshop_auto_apply_event a WHERE a.apply_category='do' AND a.applied_at >= s.ts_from),
      'auto_advice_cards', (SELECT count(DISTINCT repair_card_id) FROM bodyshop_auto_apply_event a WHERE a.apply_category='advice' AND a.applied_at >= s.ts_from),
      'ledger_main_inr', (SELECT coalesce(sum(l.amount),0) FROM bodyshop_settlement_lines l
        WHERE l.party='insurance' AND l.component='MAIN' AND NOT l.is_reversed AND l.line_type='do_component'
          AND l.created_at >= s.ts_from)
    ) ORDER BY CASE s.label WHEN '5h' THEN 1 WHEN '24h' THEN 2 ELSE 3 END), '[]'::jsonb)
    FROM slice s
  ),
  'dashboard_note', 'Cumulative KPI counts all cards with auto_apply row (invoice-period filtered in UI). applied_at in window includes advice UPSERT realigns; DO log is insert-first-only via log_bodyshop_auto_apply_success.'
);
`

const report = psqlJson(sql)
const outPath = resolve(
  process.cwd(),
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-DOT-INGEST-48H-AUDIT_2026-12-14.json',
)
mkdirSync(resolve(outPath, '..'), { recursive: true })
writeFileSync(outPath, JSON.stringify({ output_path: outPath, ...report }, null, 2))
console.log(JSON.stringify(report, null, 2))