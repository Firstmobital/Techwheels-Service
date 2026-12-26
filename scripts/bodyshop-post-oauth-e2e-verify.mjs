#!/usr/bin/env node
/**
 * Run after Dot Gmail OAuth reconnect — Payment Advisory E2E production verification.
 * Usage: node scripts/bodyshop-post-oauth-e2e-verify.mjs
 */
import { readFileSync, writeFileSync } from 'fs'
import { resolve } from 'path'
import { spawnSync } from 'child_process'

const DAYS = Number(process.env.ADVICE_WINDOW_DAYS || 15)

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
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD }, maxBuffer: 80 * 1024 * 1024 },
  )
  if (res.status) throw new Error(res.stderr || res.stdout)
  const raw = String(res.stdout ?? '').trim()
  return raw ? JSON.parse(raw) : null
}

loadEnv()

const report = psqlJson(`
WITH bounds AS (
  SELECT (timezone('Asia/Kolkata', now())::date - ${DAYS})::date AS d15
),
health AS (SELECT get_insurance_recon_ingest_health() AS hj),
oauth AS (
  SELECT (hj->>'mcp_oauth_session_state') AS session_state,
         (hj->>'last_api_ingest_at')::timestamptz AS last_ingest,
         (hj->>'events_last_24h')::int AS events_24h,
         (hj->>'ingest_execution_state') AS ingest_state
  FROM health
),
ingest_gap AS (
  SELECT count(*) AS advice_in_db_15d,
         min(coalesce(e.source_email_received_at, e.email_date_ist::timestamptz)) AS earliest_recv,
         max(coalesce(e.source_email_received_at, e.email_date_ist::timestamptz)) AS latest_recv
  FROM insurance_recon_events e, bounds b
  WHERE e.event_type = 'payment_advisory' AND e.effective_status = 'active'
    AND public.insurance_recon_event_is_operational(e.source_event_id)
    AND (coalesce(e.source_email_received_at, e.email_date_ist::timestamptz) AT TIME ZONE 'Asia/Kolkata')::date >= b.d15
),
recent_ingest AS (
  SELECT count(*) AS events_since_oauth_check
  FROM insurance_recon_events e
  WHERE e.ingested_at > now() - interval '2 hours'
    AND public.insurance_recon_event_is_operational(e.source_event_id)
),
ar_scopes AS (
  SELECT json_build_object(
    'sum_settlement_outstanding_all_invoiced', (
      SELECT round(coalesce(sum(s.outstanding_amount),0),2)
      FROM bodyshop_settlements s
      JOIN bodyshop_repair_cards c ON c.id = s.repair_card_id
      WHERE lower(coalesce(c.overall_status,'')) NOT IN ('cancelled')
        AND lower(coalesce(c.customer_type,'')) NOT IN ('cash','foc')
        AND coalesce(s.invoice_amount,0) > 0
    ),
    'sum_insurance_due_plus_customer_plus_unallocated_style', (
      SELECT round(coalesce(sum(s.insurance_due_amount),0) + coalesce(sum(s.customer_remaining_amount),0)
        + coalesce(sum(CASE WHEN coalesce(s.do_amount,0)<=0.01 AND coalesce(s.do_status,'') <> 'received'
          THEN s.invoice_amount ELSE 0 END), 0), 2)
      FROM bodyshop_settlements s
      JOIN bodyshop_repair_cards c ON c.id = s.repair_card_id
      WHERE lower(coalesce(c.overall_status,'')) NOT IN ('cancelled')
        AND lower(coalesce(c.customer_type,'')) NOT IN ('cash','foc')
        AND coalesce(s.invoice_amount,0) > 0
    ),
    'note', 'Recovery Preview uses unique invoice AR (settlement-primary + period/filters) in bodyshopRecoveryPreviewAr.ts — not identical to raw sum(outstanding_amount).'
  ) AS j
),
drain AS (
  SELECT insurance_recon_drain_deferred_card_sync(6, 90000) AS j
),
auto_batch AS (
  SELECT insurance_recon_auto_apply_post_missing_batch(8, NULL) AS j
)
SELECT json_build_object(
  'verified_at', now(),
  'revision', public.insurance_recon_auto_apply_revision(),
  'oauth', (SELECT row_to_json(oauth) FROM oauth),
  'ingest_15d', (SELECT row_to_json(ingest_gap) FROM ingest_gap),
  'recent_ingest_2h', (SELECT row_to_json(recent_ingest) FROM recent_ingest),
  'ar_scopes', (SELECT j FROM ar_scopes),
  'drain_cron_sample', (SELECT j FROM drain),
  'post_missing_sample', (SELECT j FROM auto_batch)
)::json
`)

const outPath = resolve(
  process.cwd(),
  `docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-POST-OAUTH-E2E-VERIFY_${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })}.json`,
)
writeFileSync(outPath, JSON.stringify(report, null, 2))
console.log(JSON.stringify({ outPath, oauth: report.oauth, ar_scopes: report.ar_scopes }, null, 2))
const okOAuth = ['refresh_current', 'newly_authorized_unverified'].includes(report.oauth?.session_state)
if (!okOAuth) {
  console.error(
    `\nBLOCKED: OAuth session ${report.oauth?.session_state} — reconnect Dot MCP or wait for refresh, then re-run.`,
  )
  process.exit(2)
}
if (Number(report.recent_ingest_2h?.events_since_oauth_check ?? 0) === 0) {
  console.error('\nWAITING: OAuth OK but no ingest in last 2h — trigger Dot Gmail ingest, then re-run.')
}