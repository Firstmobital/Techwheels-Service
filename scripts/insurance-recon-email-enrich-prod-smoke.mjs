#!/usr/bin/env node
/**
 * Production smoke: duplicate ingest enriches email_received metadata only.
 * Requires DOT_INGEST_SECRET in .env.local. Read-only financial assert via Management API query.
 */
import fs from 'fs'
import path from 'path'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')

function parseEnv(file) {
  const out = { ...process.env }
  for (const rel of ['.env.local', '.env']) {
    const p = path.join(ROOT, rel)
    if (!fs.existsSync(p)) continue
    for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
      const t = line.trim()
      if (!t || t.startsWith('#')) continue
      const i = t.indexOf('=')
      if (i <= 0) continue
      out[t.slice(0, i)] = t.slice(i + 1).replace(/^["']|["']$/g, '')
    }
  }
  return out
}

const env = parseEnv()
const token = env.SUPABASE_ACCESS_TOKEN || env.SUPABASE_MANAGEMENT_TOKEN
const pid = 'jmdndcphkmaljhwgzqxq'
const ingestSecret = env.DOT_INGEST_SECRET

async function dbQuery(q) {
  const res = await fetch(`https://api.supabase.com/v1/projects/${pid}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: q }),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`db ${res.status}: ${text}`)
  return JSON.parse(text)
}

async function ingest(payload) {
  const res = await fetch(
    `https://${pid}.supabase.co/functions/v1/insurance-recon-ingest?route=event`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${ingestSecret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    },
  )
  return { status: res.status, body: await res.text() }
}

const pick = await dbQuery(`
  SELECT id, source_event_id, net_inr, gst_inr, tds_inr, do_amount_inr, utr,
         source_email_received_at, email_received_precision
  FROM insurance_recon_events
  WHERE ingested_at >= timestamptz '2026-03-01+05:30'
    AND insurance_recon_event_is_operational(source_event_id)
    AND event_type = 'insurance_do'
    AND source_email_received_at IS NULL
    AND NOT excluded_from_post
  ORDER BY ingested_at DESC
  LIMIT 1;
`)

const row = pick[0]
if (!row) {
  console.log('smoke: skip — no missing-timestamp DO row found')
  process.exit(0)
}
if (!ingestSecret) {
  console.error('smoke: DOT_INGEST_SECRET missing')
  process.exit(1)
}

const gmailIso = process.env.INSURANCE_RECON_SMOKE_GMAIL_RECEIVED_AT?.trim()
if (!gmailIso) {
  console.error(
    'smoke: refused — set INSURANCE_RECON_SMOKE_GMAIL_RECEIVED_AT to a Gmail-sourced ISO timestamp (never a fabricated test time).',
  )
  process.exit(2)
}
if (process.env.ALLOW_PROD_EMAIL_ENRICH_SMOKE !== '1') {
  console.error('smoke: refused — set ALLOW_PROD_EMAIL_ENRICH_SMOKE=1 to run against production.')
  process.exit(2)
}

const finBefore = {
  net_inr: row.net_inr,
  gst_inr: row.gst_inr,
  tds_inr: row.tds_inr,
  do_amount_inr: row.do_amount_inr,
  utr: row.utr,
}

const dup = await ingest({
  source_event_id: row.source_event_id,
  event_type: 'insurance_do',
  insurer: 'ICICI Lombard',
  evidence_type: 'Delivery order',
  source_email_received_at: gmailIso,
  email_received_correction_evidence_ref:
    process.env.INSURANCE_RECON_SMOKE_EVIDENCE_REF?.trim() ||
    `gmail-smoke:${row.source_event_id}`,
})

const after = await dbQuery(`
  SELECT id, net_inr, gst_inr, tds_inr, do_amount_inr, utr,
         source_email_received_at::text, email_received_precision
  FROM insurance_recon_events WHERE id = ${row.id};
`)

const finAfter = after[0]
const finOk =
  String(finAfter.net_inr) === String(finBefore.net_inr) &&
  String(finAfter.gst_inr) === String(finBefore.gst_inr) &&
  String(finAfter.tds_inr) === String(finBefore.tds_inr) &&
  String(finAfter.do_amount_inr) === String(finBefore.do_amount_inr) &&
  String(finAfter.utr ?? '') === String(finBefore.utr ?? '')

const enriched =
  finAfter.email_received_precision === 'instant' &&
  finAfter.source_email_received_at != null

console.log(
  JSON.stringify(
    {
      event_id: row.id,
      source_event_id: row.source_event_id,
      ingest_http: dup.status,
      ingest_body: dup.body.slice(0, 400),
      financial_unchanged: finOk,
      source_email_received_at: finAfter.source_email_received_at,
      precision: finAfter.email_received_precision,
    },
    null,
    2,
  ),
)

if (!finOk || !enriched) process.exit(1)
console.log('insurance-recon-email-enrich-prod-smoke: ok')