#!/usr/bin/env node
/** Record Dot revalidation gaps as evidence_revisions backlog (no ingest). */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { resolve } from 'path'

const SYNC = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_DOT_REVALIDATION_SYNC.json',
)
const PAYLOADS = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_BAJAJ_OC2269_DOT_PAYLOADS.json',
)
const OUT = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_DOT_BACKLOG_INTEGRATION.json',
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
  const sb = createClient(process.env.VITE_SUPABASE_URL, process.env.VITE_SUPABASE_SERVICE_KEY)
  const sync = existsSync(SYNC) ? JSON.parse(readFileSync(SYNC, 'utf8')) : { missing_source_event_ids: [] }
  const raw = existsSync(PAYLOADS) ? JSON.parse(readFileSync(PAYLOADS, 'utf8')) : {}
  const payloads = raw.payloads ?? []

  const report = { at: new Date().toISOString(), recorded: [], skipped: [] }

  for (const sid of sync.missing_source_event_ids ?? []) {
    const payload = payloads.find((p) => p.source_event_id === sid)
    const idem = `dot-backlog:${sid}`
    const { data: existing } = await sb
      .from('insurance_recon_evidence_revisions')
      .select('id, status')
      .eq('idempotency_key', idem)
      .maybeSingle()
    if (existing) {
      report.skipped.push({ sid, reason: 'exists', id: existing.id })
      continue
    }
    const { data: prior } = await sb
      .from('insurance_recon_events')
      .select('id')
      .eq('match_key', payload?.match_key ?? '')
      .eq('event_type', 'payment_advisory')
      .limit(1)
      .maybeSingle()
    if (!prior?.id) {
      report.recorded.push({
        sid,
        backlog_kind: 'missing_authorized_ingest',
        match_key: payload?.match_key,
        note: 'No prior event — Dot ingest pending',
      })
      continue
    }
    const { data: ins, error } = await sb
      .from('insurance_recon_evidence_revisions')
      .insert({
        prior_event_id: prior.id,
        revision_kind: 'source_correction',
        reason: `Dot revalidation missing ingest: ${sid}`,
        evidence_ref: sid,
        payload_before: {},
        payload_after: payload ?? { source_event_id: sid },
        idempotency_key: idem,
        status: 'pending',
      })
      .select('id')
      .maybeSingle()
    if (error) report.skipped.push({ sid, error: error.message })
    else report.recorded.push({ sid, revision_id: ins?.id })
  }

  writeFileSync(OUT, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})