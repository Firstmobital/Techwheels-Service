#!/usr/bin/env node
/**
 * Read-only production analysis for Internal Phase 1 (no DB writes).
 * Output: docs/.../BODYSHOP-INS-RECON-001_PHASE1_PROD_SHADOW_ANALYSIS.json
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, existsSync, writeFileSync } from 'fs'
import { resolve } from 'path'

const SINCE = '2026-03-01T00:00:00+05:30'
const OUT = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_PHASE1_PROD_SHADOW_ANALYSIS.json',
)

const GOLDEN_KEYS = [
  'ICICI Lombard|MOT18182634',
  'Tata AIG|TP20038298',
  'Tata AIG|3001672209',
  'SBI General|MVO4114047',
  'SBI General Insurance|MVO4114047',
]

function loadEnvLocal() {
  const p = resolve(process.cwd(), '.env.local')
  if (!existsSync(p)) return
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

function normInsurerKey(insurer) {
  return String(insurer ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
}

function claimFromKey(k) {
  const i = k.indexOf('|')
  return i > 0 ? k.slice(i + 1) : k
}

function delta(a, b) {
  return Math.abs(Number(a ?? 0) - Number(b ?? 0))
}

loadEnvLocal()
const url = process.env.VITE_SUPABASE_URL
const key = process.env.VITE_SUPABASE_SERVICE_KEY
if (!url || !key) {
  console.error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_SERVICE_KEY')
  process.exit(1)
}

const sb = createClient(url, key)

const report = {
  generated_at: new Date().toISOString(),
  since: SINCE,
  sections: {},
}

const { data: statusRows, error: stErr } = await sb
  .from('insurance_recon_claim_status')
  .select(
    'match_key, action_code, exception_codes, repair_card_id, suggested_main, suggested_gst, effective_main, effective_gst, integrity_flags',
  )
  .gte('last_event_at', SINCE)
if (stErr) throw stErr

const keys = [...new Set((statusRows ?? []).map((r) => r.match_key).filter(Boolean))]

let matcherDiffs = 0
let matcherDiffMain = 0
let matcherDiffGst = 0
const byInsurerImpact = new Map()

for (const r of statusRows ?? []) {
  const dMain = delta(r.suggested_main, r.effective_main)
  const dGst = delta(r.suggested_gst, r.effective_gst)
  if (dMain > 0.02 || dGst > 0.02) {
    matcherDiffs += 1
    matcherDiffMain += dMain
    matcherDiffGst += dGst
    const ins = String(r.match_key).split('|')[0] ?? 'unknown'
    const cur = byInsurerImpact.get(ins) ?? { keys: 0, d_main: 0, d_gst: 0 }
    cur.keys += 1
    cur.d_main += dMain
    cur.d_gst += dGst
    byInsurerImpact.set(ins, cur)
  }
}

report.sections.suggested_vs_effective_on_claim_status = {
  queue_keys: keys.length,
  material_diff_keys: matcherDiffs,
  total_main_delta_inr: Math.round(matcherDiffMain * 100) / 100,
  total_gst_delta_inr: Math.round(matcherDiffGst * 100) / 100,
  note: 'Production today: suggested_* often sums raw net_inr; effective_* uses component rules. DBL-0128 refresh aligns suggested with effective while matcher_version stays v2.',
  by_insurer: Object.fromEntries(
    [...byInsurerImpact.entries()].sort((a, b) => b[1].d_main - a[1].d_main),
  ),
}

const noCard = (statusRows ?? []).filter(
  (r) => r.action_code === 'NO_CARD' || (r.exception_codes ?? []).includes('NO_CARD'),
)
report.sections.no_card = {
  count: noCard.length,
  with_claim_norm: noCard.filter((r) => claimFromKey(r.match_key).length > 0).length,
  with_repair_card_null: noCard.filter((r) => r.repair_card_id == null).length,
}

const { count: nullKeyCount } = await sb
  .from('insurance_recon_events')
  .select('id', { count: 'exact', head: true })
  .gte('ingested_at', SINCE)
  .is('match_key', null)
report.sections.null_match_key_events = { count: nullKeyCount ?? 0 }

const { data: nullKeySample } = await sb
  .from('insurance_recon_events')
  .select('id, insurer, claim_raw, claim_norm, event_type, excluded_from_post, source_event_id')
  .gte('ingested_at', SINCE)
  .is('match_key', null)
  .limit(200)
const nullReasons = { missing_insurer: 0, missing_claim: 0, claim_norm_failed: 0, other: 0 }
for (const e of nullKeySample ?? []) {
  if (!e.insurer) nullReasons.missing_insurer += 1
  else if (!e.claim_raw && !e.claim_norm) nullReasons.missing_claim += 1
  else if (!e.claim_norm) nullReasons.claim_norm_failed += 1
  else nullReasons.other += 1
}
report.sections.null_match_key_sample_reasons = nullReasons

const { data: gstShape } = await sb
  .from('insurance_recon_events')
  .select('id, match_key, net_inr, gst_inr, payment_component, excluded_from_post')
  .gte('ingested_at', SINCE)
  .eq('event_type', 'payment_advisory')
  .eq('excluded_from_post', false)
  .not('gst_inr', 'is', null)
  .limit(5000)

let gstStrict = 0
let gstStrictUnclassified = 0
for (const e of gstShape ?? []) {
  const net = Number(e.net_inr ?? 0)
  const gst = Number(e.gst_inr ?? 0)
  if (gst > 0.01 && Math.abs(net - gst) <= 0.02 && net > 0.01) {
    gstStrict += 1
    if (e.payment_component !== 'GST_ONLY') gstStrictUnclassified += 1
  }
}
report.sections.gst_strict_shape = {
  approx_strict_rows_in_sample: gstStrict,
  payment_component_not_gst_only: gstStrictUnclassified,
}

const aliasGroups = new Map()
for (const r of statusRows ?? []) {
  const claim = claimFromKey(r.match_key)
  const gk = `${normInsurerKey(r.match_key.split('|')[0])}|${claim}`
  const arr = aliasGroups.get(gk) ?? []
  arr.push(r.match_key)
  aliasGroups.set(gk, arr)
}
const aliasSplits = [...aliasGroups.entries()].filter(([, ks]) => new Set(ks).size > 1)
report.sections.insurer_alias_split_keys = {
  groups: aliasSplits.length,
  examples: aliasSplits.slice(0, 25).map(([gk, ks]) => ({ group: gk, match_keys: [...new Set(ks)] })),
}

report.sections.golden_cases = {}
for (const match_key of GOLDEN_KEYS) {
  const st = (statusRows ?? []).find((r) => r.match_key === match_key)
  const { data: cmp } = await sb.rpc('compare_insurance_recon_matcher_v2_v3', { p_match_key: match_key })
  const { data: evs } = await sb
    .from('insurance_recon_events')
    .select('id, insurer, utr, net_inr, gst_inr, payment_component')
    .eq('match_key', match_key)
    .order('id')
  report.sections.golden_cases[match_key] = {
    status: st ?? null,
    compare: cmp ?? null,
    event_ids: (evs ?? []).map((e) => e.id),
    events: evs ?? [],
  }
}

const { data: sbi75 } = await sb.from('insurance_recon_events').select('*').eq('id', 75).maybeSingle()
const { data: sbi2806 } = await sb.from('insurance_recon_events').select('*').eq('id', 2806).maybeSingle()
report.sections.sbi_regression_events_75_2806 = { event_75: sbi75, event_2806: sbi2806 }

writeFileSync(OUT, JSON.stringify(report, null, 2))
console.log('Wrote', OUT)
console.log(JSON.stringify(report.sections.suggested_vs_effective_on_claim_status, null, 2))