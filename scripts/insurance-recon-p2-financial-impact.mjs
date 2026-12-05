#!/usr/bin/env node
/**
 * Quantify historical MAIN/GST/TDS delta if P2 classification rules were active.
 * Read-only production: compares claim_status effective_* vs Node-simulated P2 sums.
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { resolve } from 'path'
import { p2MainGstTds } from './insurance-recon-p2-sim-lib.mjs'

const SINCE = '2026-03-01T00:00:00+05:30'
const OUT = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_P2_FINANCIAL_IMPACT.json',
)
const PAGE = 500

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
  const { data: dedupSetting } = await sb
    .from('insurance_recon_settings')
    .select('value')
    .eq('key', 'financial_duplicate_dedup')
    .maybeSingle()
  const dedupOn = ['true', '1', 'yes', 'on'].includes(String(dedupSetting?.value ?? '').toLowerCase())

  const report = {
    at: new Date().toISOString(),
    since: SINCE,
    financial_duplicate_dedup: dedupOn,
    keys_with_delta: 0,
    keys_sampled: 0,
    aggregate_delta_inr: { main: 0, gst: 0, tds: 0 },
    by_insurer: {},
    golden: [],
    top_deltas: [],
  }

  let from = 0
  const deltas = []
  for (;;) {
    const { data: batch, error } = await sb
      .from('insurance_recon_claim_status')
      .select('match_key, effective_main, effective_gst, effective_tds, integrity_flags, last_event_at')
      .gte('last_event_at', SINCE)
      .order('match_key')
      .range(from, from + PAGE - 1)
    if (error) throw error
    if (!batch?.length) break
    for (const row of batch) {
      report.keys_sampled++
      const { data: events } = await sb
        .from('insurance_recon_events')
        .select('id, event_type, payment_component, net_inr, net_advised_inr, gst_inr, tds_inr, utr, payment_date, excluded_from_post, effective_status, source_event_id, gmail_references, payment_notes, payload')
        .eq('match_key', row.match_key)
      const sim = p2MainGstTds(events ?? [], dedupOn)
      const dm = Number(row.effective_main ?? 0) - sim.main
      const dg = Number(row.effective_gst ?? 0) - sim.gst
      const dt = Number(row.effective_tds ?? 0) - sim.tds
      if (Math.abs(dm) > 0.03 || Math.abs(dg) > 0.03 || Math.abs(dt) > 0.03) {
        report.keys_with_delta++
        report.aggregate_delta_inr.main += dm
        report.aggregate_delta_inr.gst += dg
        report.aggregate_delta_inr.tds += dt
        const ins = row.match_key.split('|')[0] || 'unknown'
        if (!report.by_insurer[ins]) report.by_insurer[ins] = { keys: 0, delta_main: 0, delta_gst: 0 }
        report.by_insurer[ins].keys++
        report.by_insurer[ins].delta_main += dm
        report.by_insurer[ins].delta_gst += dg
        deltas.push({
          match_key: row.match_key,
          prod: { main: row.effective_main, gst: row.effective_gst, tds: row.effective_tds },
          p2_sim: sim,
          delta: { main: dm, gst: dg, tds: dt },
          gst_double_count_risk: row.integrity_flags?.gst_double_count_risk === true,
        })
      }
    }
    from += PAGE
    if (batch.length < PAGE) break
  }

  deltas.sort((a, b) => Math.abs(b.delta.gst) + Math.abs(b.delta.main) - (Math.abs(a.delta.gst) + Math.abs(a.delta.main)))
  report.top_deltas = deltas.slice(0, 40)
  for (const g of [
    'Bajaj General|OC271401187000002269',
    'ICICI Lombard|MOT18182634',
    'Tata AIG|TP20038298',
  ]) {
    report.golden.push(deltas.find((d) => d.match_key === g) ?? { match_key: g, note: 'no_delta_or_not_in_scope' })
  }

  report.interpretation =
    'Positive aggregate_delta means production effective_* exceeds P2-simulated advice (production may be overstating GST or understating MAIN split). Not booked loss until gates activated and refresh authorized.'

  writeFileSync(OUT, JSON.stringify(report, null, 2))
  console.log(
    JSON.stringify({
      keys_sampled: report.keys_sampled,
      keys_with_delta: report.keys_with_delta,
      aggregate_delta_inr: report.aggregate_delta_inr,
      out: OUT,
    }),
  )
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})