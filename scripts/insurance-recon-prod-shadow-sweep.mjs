#!/usr/bin/env node
/**
 * Production matcher v2 vs v3 shadow sweep (read-only RPC).
 * Output: docs/.../BODYSHOP-INS-RECON-001_MATCHER_V2_V3_SHADOW_PRODUCTION.json
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, existsSync, writeFileSync } from 'fs'
import { resolve } from 'path'

const SINCE = '2026-03-01T00:00:00+05:30'
const OUT = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_MATCHER_V2_V3_SHADOW_PRODUCTION.json',
)

function loadEnvLocal() {
  const p = resolve(process.cwd(), '.env.local')
  if (!existsSync(p)) return
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

function insurerFromKey(matchKey) {
  const i = String(matchKey).indexOf('|')
  return i > 0 ? matchKey.slice(0, i) : matchKey
}

function num(v) {
  if (v == null || Number.isNaN(Number(v))) return 0
  return Number(v)
}

function delta(a, b) {
  return Math.abs(num(a) - num(b))
}

loadEnvLocal()
const url = process.env.VITE_SUPABASE_URL
const key = process.env.VITE_SUPABASE_SERVICE_KEY
if (!url || !key) {
  console.error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_SERVICE_KEY')
  process.exit(1)
}

const sb = createClient(url, key)
const { data: settings } = await sb.from('insurance_recon_settings').select('key,value').eq('key', 'matcher_version').maybeSingle()

const { data: rows, error: rowsErr } = await sb
  .from('insurance_recon_claim_status')
  .select('match_key, action_code')
  .gte('last_event_at', SINCE)
if (rowsErr) throw rowsErr

const keys = [...new Set((rows ?? []).map((r) => r.match_key).filter(Boolean))]
const perClaim = []
const byInsurer = new Map()

for (const match_key of keys) {
  const { data, error } = await sb.rpc('compare_insurance_recon_matcher_v2_v3', { p_match_key: match_key })
  if (error) {
    perClaim.push({ match_key, error: error.message })
    continue
  }
  const v2 = data?.matcher_v2 ?? {}
  const v3 = data?.matcher_v3_shadow ?? {}
  const dMain = delta(v2.suggested_main, v3.effective_main)
  const dGst = delta(v2.suggested_gst, v3.effective_gst)
  const dTds = delta(v2.suggested_tds, v3.effective_tds)
  const dLiab = delta(null, v3.effective_liability)
  const hasDiff = dMain > 0.02 || dGst > 0.02 || dTds > 0.02
  const entry = {
    match_key,
    d_main: Math.round(dMain * 100) / 100,
    d_gst: Math.round(dGst * 100) / 100,
    d_tds: Math.round(dTds * 100) / 100,
    v2_main: v2.suggested_main,
    v2_gst: v2.suggested_gst,
    v3_main: v3.effective_main,
    v3_gst: v3.effective_gst,
    v3_liability: v3.effective_liability,
    has_material_diff: hasDiff,
  }
  perClaim.push(entry)
  const ins = insurerFromKey(match_key)
  const agg = byInsurer.get(ins) ?? {
    insurer: ins,
    claims: 0,
    claims_with_diff: 0,
    sum_d_main: 0,
    sum_d_gst: 0,
    sum_d_tds: 0,
  }
  agg.claims += 1
  if (hasDiff) agg.claims_with_diff += 1
  agg.sum_d_main += dMain
  agg.sum_d_gst += dGst
  agg.sum_d_tds += dTds
  byInsurer.set(ins, agg)
}

const focus = ['ICICI Lombard|MOT18182634', 'SBI General|MVO4114047', 'SBI General Insurance|MVO4114047']
const focusRows = perClaim.filter((r) => focus.includes(r.match_key))

const report = {
  generated_at: new Date().toISOString(),
  queue_since: SINCE,
  matcher_version_live: settings?.value ?? null,
  matcher_v3_active: false,
  claims_in_queue: keys.length,
  claims_with_material_diff: perClaim.filter((r) => r.has_material_diff).length,
  insurer_rollup: [...byInsurer.values()]
    .map((a) => ({
      ...a,
      sum_d_main: Math.round(a.sum_d_main * 100) / 100,
      sum_d_gst: Math.round(a.sum_d_gst * 100) / 100,
      sum_d_tds: Math.round(a.sum_d_tds * 100) / 100,
    }))
    .sort((a, b) => b.claims_with_diff - a.claims_with_diff),
  focus_claims: focusRows,
  top_main_diffs: perClaim
    .filter((r) => r.has_material_diff && !r.error)
    .sort((a, b) => b.d_main - a.d_main)
    .slice(0, 25),
}

writeFileSync(OUT, JSON.stringify(report, null, 2))
console.log(JSON.stringify({ out: OUT, claims: report.claims_in_queue, diffs: report.claims_with_material_diff }, null, 2))