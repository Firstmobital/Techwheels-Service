#!/usr/bin/env node
/**
 * Payment advisory e2e recon (15d by email received date).
 * Snapshots before/after sync; optional live reprocess with --apply.
 */
import { readFileSync, writeFileSync } from 'fs'
import { resolve } from 'path'
import { spawnSync } from 'child_process'

const DAYS = Number(process.env.ADVICE_WINDOW_DAYS || 15)
const APPLY = process.argv.includes('--apply')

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
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD }, maxBuffer: 200 * 1024 * 1024 },
  )
  if (res.status) throw new Error(res.stderr || res.stdout)
  const raw = String(res.stdout ?? '').trim()
  return raw ? JSON.parse(raw) : null
}

loadEnv()

const windowSql = `
WITH window_start AS (
  SELECT (timezone('Asia/Kolkata', now())::date - ${DAYS})::date AS d
),
advice_events AS (
  SELECT e.id, e.match_key, e.source_event_id, e.net_inr, e.gst_inr, e.tds_inr,
         coalesce(e.source_email_received_at, e.email_date_ist::timestamptz) AS received_at,
         e.ingested_at, e.excluded_from_post, e.payment_component, e.claim_raw
  FROM insurance_recon_events e, window_start w
  WHERE e.event_type = 'payment_advisory'
    AND e.effective_status = 'active'
    AND public.insurance_recon_event_is_operational(e.source_event_id)
    AND (coalesce(e.source_email_received_at, e.email_date_ist::timestamptz) AT TIME ZONE 'Asia/Kolkata')::date >= w.d
),
by_key AS (
  SELECT DISTINCT btrim(match_key) AS match_key FROM advice_events
),
cards AS (
  SELECT DISTINCT ON (bk.match_key)
    bk.match_key,
    cs.repair_card_id,
    cs.action_code
  FROM by_key bk
  LEFT JOIN insurance_recon_claim_status cs ON cs.match_key = bk.match_key
  ORDER BY bk.match_key, cs.repair_card_id NULLS LAST
),
ledger AS (
  SELECT
    c.match_key,
    c.repair_card_id,
    c.action_code,
    coalesce(public.bodyshop_recon_scoped_advice_target(c.match_key, 'MAIN'), 0) AS tgt_main,
    coalesce(public.bodyshop_recon_scoped_advice_target(c.match_key, 'GST'), 0) AS tgt_gst,
    coalesce(public.bodyshop_recon_scoped_advice_target(c.match_key, 'TDS'), 0) AS tgt_tds,
    coalesce(public._bodyshop_insurance_recon_posted_component(c.repair_card_id, 'MAIN'), 0) AS posted_main,
    coalesce(public._bodyshop_insurance_recon_posted_component(c.repair_card_id, 'GST'), 0) AS posted_gst,
    coalesce(public._bodyshop_insurance_recon_posted_component(c.repair_card_id, 'TDS'), 0) AS posted_tds
  FROM cards c
  WHERE c.repair_card_id IS NOT NULL
    AND c.action_code IS DISTINCT FROM 'NO_CARD'
    AND public.bodyshop_recon_has_validated_payment_advice(c.match_key)
)
SELECT coalesce(json_build_object(
  'generated_at', now(),
  'window_days', ${DAYS},
  'revision', public.insurance_recon_auto_apply_revision(),
  'ingest_health', (SELECT public.get_insurance_recon_ingest_health()),
  'advice_event_count', (SELECT count(*) FROM advice_events),
  'distinct_match_keys', (SELECT count(*) FROM by_key),
  'matched_card_keys', (SELECT count(*) FROM cards WHERE repair_card_id IS NOT NULL AND action_code IS DISTINCT FROM 'NO_CARD'),
  'no_card_keys', (SELECT count(*) FROM cards WHERE action_code = 'NO_CARD' OR repair_card_id IS NULL),
  'ledger_rollup', (SELECT json_build_object(
    'cards', count(*),
    'underposted_main_inr', round(sum(greatest(0, tgt_main - posted_main))::numeric, 2),
    'overposted_main_inr', round(sum(greatest(0, posted_main - tgt_main))::numeric, 2),
    'underposted_gst_inr', round(sum(greatest(0, tgt_gst - posted_gst))::numeric, 2),
    'underposted_tds_inr', round(sum(greatest(0, tgt_tds - posted_tds))::numeric, 2),
    'aligned_cards', sum(CASE WHEN abs(tgt_main-posted_main)<=0.01 AND abs(tgt_gst-posted_gst)<=0.01 AND abs(tgt_tds-posted_tds)<=0.01 THEN 1 ELSE 0 END)
  ) FROM ledger),
  'dry_sync_reasons', (
    SELECT coalesce(json_object_agg(reason, cnt), '{}'::json)
    FROM (
      SELECT coalesce(sync_bodyshop_insurance_recon_for_card(l.repair_card_id, true, false)->>'reason', sync_bodyshop_insurance_recon_for_card(l.repair_card_id, true, false)->>'outcome') AS reason,
             count(*) AS cnt
      FROM ledger l
      GROUP BY 1
    ) r
  ),
  'underposted_cards', (
    SELECT coalesce(json_agg(row_to_json(u) ORDER BY u.gap_main DESC), '[]'::json)
    FROM (
      SELECT repair_card_id, match_key,
             round(greatest(0, tgt_main-posted_main),2) AS gap_main,
             round(greatest(0, tgt_gst-posted_gst),2) AS gap_gst,
             round(greatest(0, tgt_tds-posted_tds),2) AS gap_tds
      FROM ledger
      WHERE greatest(0, tgt_main-posted_main) > 0.01
         OR greatest(0, tgt_gst-posted_gst) > 0.01
         OR greatest(0, tgt_tds-posted_tds) > 0.01
      LIMIT 80
    ) u
  )
), '{}'::json)::json
`

console.error(APPLY ? 'Snapshot BEFORE + applying live sync…' : 'Snapshot BEFORE (dry)…')
const before = psqlJson(windowSql)

let applyResult = null
if (APPLY) {
  const cardIds = psqlJson(`
    WITH window_start AS (
      SELECT (timezone('Asia/Kolkata', now())::date - ${DAYS})::date AS d
    ),
    keys AS (
      SELECT DISTINCT btrim(e.match_key) AS mk
      FROM insurance_recon_events e, window_start w
      WHERE e.event_type = 'payment_advisory'
        AND e.effective_status = 'active'
        AND public.insurance_recon_event_is_operational(e.source_event_id)
        AND (coalesce(e.source_email_received_at, e.email_date_ist::timestamptz) AT TIME ZONE 'Asia/Kolkata')::date >= w.d
    )
    SELECT coalesce(json_agg(cs.repair_card_id ORDER BY cs.repair_card_id), '[]'::json)
    FROM keys k
    JOIN insurance_recon_claim_status cs ON cs.match_key = k.mk
    WHERE cs.repair_card_id IS NOT NULL
      AND cs.action_code IS DISTINCT FROM 'NO_CARD'
      AND public.bodyshop_recon_has_validated_payment_advice(k.mk)
  `)
  const outcomes = { refreshed: 0, synced: 0, aligned: 0, flagged: 0, details: [] }
  for (const mk of [...new Set(
    psqlJson(`
      WITH window_start AS (SELECT (timezone('Asia/Kolkata', now())::date - ${DAYS})::date AS d)
      SELECT coalesce(json_agg(DISTINCT btrim(e.match_key)), '[]'::json)
      FROM insurance_recon_events e, window_start w
      WHERE e.event_type = 'payment_advisory' AND e.effective_status = 'active'
        AND public.insurance_recon_event_is_operational(e.source_event_id)
        AND (coalesce(e.source_email_received_at, e.email_date_ist::timestamptz) AT TIME ZONE 'Asia/Kolkata')::date >= w.d
    `) || [],
  )]) {
    psqlJson(`SELECT public.refresh_insurance_recon_match('${String(mk).replace(/'/g, "''")}')`)
    outcomes.refreshed++
  }
  for (const rid of cardIds || []) {
    const r = psqlJson(`SELECT public.sync_bodyshop_insurance_recon_for_card(${rid}, false, false)`)
    const o = r?.outcome || 'unknown'
    if (o === 'flagged') outcomes.flagged++
    else if (o === 'processed' || o === 'eligible') outcomes.synced++
    if (r?.ledger_aligned) outcomes.aligned++
    outcomes.details.push({ repair_card_id: rid, sync: r })
  }
  const batch = psqlJson(`SELECT public.insurance_recon_auto_apply_post_missing_batch(50, NULL)`)
  const gapApply = psqlJson(
    `SELECT public.sync_bodyshop_insurance_recon_validated_gap_apply(p_dry_run := false, p_only_with_gaps := true)`,
  )
  applyResult = { per_card: outcomes, post_missing_batch: batch, validated_gap_apply: gapApply }
  console.error('Snapshot AFTER…')
}

const after = APPLY ? psqlJson(windowSql) : null

const out = {
  phase: APPLY ? 'before_after' : 'before',
  before,
  after,
  apply: applyResult,
}

const outPath = resolve(
  process.cwd(),
  `docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-PAYMENT-ADVISORY-E2E_${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })}.json`,
)
writeFileSync(outPath, JSON.stringify(out, null, 2))
console.log(JSON.stringify({ outPath, summary: before }, null, 2))