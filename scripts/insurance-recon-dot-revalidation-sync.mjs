#!/usr/bin/env node
/**
 * Merge Dot source revalidation queue with production evidence + revision RPC state.
 * Produces actionable ingest/revision backlog (no mutations).
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { resolve } from 'path'

const QUEUE = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_DOT_436_WORK_QUEUE.json',
)
const BAJAJ_PAYLOADS = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_BAJAJ_OC2269_DOT_PAYLOADS.json',
)
const OUT = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_DOT_REVALIDATION_SYNC.json',
)

function loadEnvLocal() {
  const p = resolve(process.cwd(), '.env.local')
  if (!existsSync(p)) return
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

async function main() {
  loadEnvLocal()
  const url = process.env.VITE_SUPABASE_URL
  const key = process.env.VITE_SUPABASE_SERVICE_KEY
  if (!url || !key) {
    console.error('Need VITE_SUPABASE_URL + VITE_SUPABASE_SERVICE_KEY')
    process.exit(2)
  }
  const sb = createClient(url, key)

  const queue = existsSync(QUEUE) ? JSON.parse(readFileSync(QUEUE, 'utf8')) : { items: [] }
  const bajajRaw = existsSync(BAJAJ_PAYLOADS) ? JSON.parse(readFileSync(BAJAJ_PAYLOADS, 'utf8')) : []
  const bajajPayloads = Array.isArray(bajajRaw) ? bajajRaw : (bajajRaw.payloads ?? [])

  const report = {
    at: new Date().toISOString(),
    queue_items: queue.items?.length ?? queue.work_items?.length ?? 0,
    bajaj_oct_payloads: bajajPayloads.length,
    missing_source_event_ids: [],
    pending_revisions: [],
    matched_ingested: [],
    evidence_revision_table: false,
  }

  const { error: revErr, count: revCount } = await sb
    .from('insurance_recon_evidence_revisions')
    .select('id', { count: 'exact', head: true })
  report.evidence_revision_table = !revErr
  if (!revErr) {
    const { data: pending } = await sb
      .from('insurance_recon_evidence_revisions')
      .select('id, status, revision_kind, idempotency_key, prior_event_id, created_at')
      .eq('status', 'pending')
      .limit(100)
    report.pending_revisions = pending ?? []
  }

  const sidList = []
  for (const p of bajajPayloads) {
    const sid = p.proposed_ingest_payload?.source_event_id || p.source_event_id
    if (sid) sidList.push(sid)
  }
  for (const item of queue.items ?? queue.work_items ?? []) {
    const sid = item.source_event_id || item.proposed_ingest_payload?.source_event_id
    if (sid) sidList.push(sid)
  }

  const unique = [...new Set(sidList)]
  for (const sid of unique) {
    const { data: ev } = await sb
      .from('insurance_recon_events')
      .select('id, match_key, net_inr, gst_inr, ingested_at')
      .eq('source_event_id', sid)
      .maybeSingle()
    if (!ev) report.missing_source_event_ids.push(sid)
    else report.matched_ingested.push({ source_event_id: sid, event_id: ev.id, match_key: ev.match_key })
  }

  report.bajaj_oc2269_oct_missing = report.missing_source_event_ids.filter((s) =>
    String(s).includes('approval-1014568'),
  )

  writeFileSync(OUT, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})