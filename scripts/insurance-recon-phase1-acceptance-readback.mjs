#!/usr/bin/env node
/** Production acceptance read-back (DB + app-parity loaders). */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, existsSync, writeFileSync } from 'fs'
import { resolve } from 'path'

const SINCE = '2026-03-01T00:00:00+05:30'
const OUT = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_PHASE1_ACCEPTANCE_READBACK.json',
)

function loadEnvLocal() {
  const p = resolve(process.cwd(), '.env.local')
  if (!existsSync(p)) return
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

loadEnvLocal()
const sb = createClient(process.env.VITE_SUPABASE_URL, process.env.VITE_SUPABASE_SERVICE_KEY)

const { data: settings } = await sb.from('insurance_recon_settings').select('*')
const { data: status } = await sb
  .from('insurance_recon_claim_status')
  .select('*')
  .gte('last_event_at', SINCE)

let material = 0
let tdsDiff = 0
const exceptions = {}
for (const r of status ?? []) {
  exceptions[r.action_code] = (exceptions[r.action_code] ?? 0) + 1
  const dm = Math.abs(Number(r.suggested_main ?? 0) - Number(r.effective_main ?? 0))
  const dg = Math.abs(Number(r.suggested_gst ?? 0) - Number(r.effective_gst ?? 0))
  const dt = Math.abs(Number(r.suggested_tds ?? 0) - Number(r.effective_tds ?? 0))
  if (dm > 0.02 || dg > 0.02) material += 1
  if (dt > 0.02) tdsDiff += 1
}

const { count: nullKey } = await sb
  .from('insurance_recon_events')
  .select('id', { count: 'exact', head: true })
  .gte('ingested_at', SINCE)
  .is('match_key', null)

const { data: postDeploy } = await sb
  .from('insurance_recon_events')
  .select('id, source_event_id, match_key, ingested_at, insurer')
  .gte('ingested_at', '2026-12-05T02:00:00+05:30')
  .order('ingested_at', { ascending: false })
  .limit(30)

const GOLDEN = [
  'ICICI Lombard|MOT18182634',
  'Tata AIG|TP20038298',
  'Tata AIG|3001672209',
  'SBI General|MVO4114047',
]
const golden = {}
for (const k of GOLDEN) {
  golden[k] = (status ?? []).find((r) => r.match_key === k) ?? null
}

const { data: sbiEvents } = await sb
  .from('insurance_recon_events')
  .select('id, source_event_id, net_inr, gst_inr, tds_inr, utr, payment_component, ingested_at, effective_status')
  .eq('match_key', 'SBI General|MVO4114047')
  .order('id')

// Simulate mailbox audit RPC + chunk (Bad Request regression)
const { data: audit, error: auditErr } = await sb.rpc('list_bodyshop_insurance_recon_audit', {
  p_since: SINCE,
  p_insurer: null,
  p_action_code: null,
})
const auditLen = Array.isArray(audit) ? audit.length : JSON.parse(audit ?? '[]').length ?? 0

const matchKeys = [...new Set((status ?? []).map((r) => r.match_key))]
let chunkErrors = 0
for (let i = 0; i < Math.min(matchKeys.length, 240); i += 120) {
  const chunk = matchKeys.slice(i, i + 120)
  const { error } = await sb.from('insurance_recon_events').select('match_key').in('match_key', chunk)
  if (error) chunkErrors += 1
}

const report = {
  generated_at: new Date().toISOString(),
  settings,
  queue_keys: status?.length ?? 0,
  material_main_gst_gap: material,
  material_tds_gap: tdsDiff,
  exception_action_counts: exceptions,
  null_match_key_events: nullKey ?? 0,
  golden,
  sbi_mvo4114047_events: sbiEvents,
  post_activation_ingests_sample: postDeploy,
  mailbox_audit_rpc_ok: !auditErr,
  mailbox_audit_row_count: auditErr ? auditErr.message : auditLen,
  postgrest_chunk_errors_in_sample: chunkErrors,
}

writeFileSync(OUT, JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 2))