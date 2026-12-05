#!/usr/bin/env node
/**
 * Apply DBL-0151, enable P5/P7, rematch NO_CARD, refresh all, GST audit, P8 cleanup.
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { resolve } from 'path'
import { spawnSync } from 'child_process'

const SINCE = '2026-03-01T00:00:00+05:30'
const OUT = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_SYSTEM_FINALIZATION.json',
)
const MIG = 'supabase/migrations/20261206060000_insurance_recon_p5_p7_gst_matcher_DBL_0151.sql'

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
  const token = process.env.SUPABASE_MANAGEMENT_TOKEN || process.env.SUPABASE_ACCESS_TOKEN
  if (token) {
    spawnSync('node', ['scripts/apply-sql-files.mjs', MIG], {
      cwd: resolve('.'),
      encoding: 'utf8',
      env: { ...process.env, SUPABASE_MANAGEMENT_TOKEN: token },
    })
    spawnSync('node', ['scripts/insurance-recon-record-migration-ledger.mjs', '20261206060000'], {
      cwd: resolve('.'),
      encoding: 'utf8',
    })
  }

  const sb = createClient(process.env.VITE_SUPABASE_URL, process.env.VITE_SUPABASE_SERVICE_KEY)
  const before = await sb.rpc('insurance_recon_dbwide_financial_aggregate', { p_since: SINCE })

  const { data: p5p7 } = await sb.rpc('insurance_recon_activate_p5_p7_production')
  const { data: stale } = await sb.rpc('insurance_recon_p8_resolve_stale_exceptions', { p_limit: 5000 })

  let rematched = 0
  let noCardBefore = 0
  const { count: nc0 } = await sb
    .from('insurance_recon_claim_status')
    .select('id', { count: 'exact', head: true })
    .gte('last_event_at', SINCE)
    .eq('action_code', 'NO_CARD')
  noCardBefore = nc0 ?? 0

  let from = 0
  for (;;) {
    const { data: batch } = await sb
      .from('insurance_recon_claim_status')
      .select('match_key')
      .gte('last_event_at', SINCE)
      .order('match_key')
      .range(from, from + 39)
    if (!batch?.length) break
    for (const { match_key } of batch) {
      await sb.rpc('refresh_insurance_recon_match', { p_match_key: match_key })
      rematched++
    }
    from += 40
    if (batch.length < 40) break
  }

  await sb.rpc('insurance_recon_p8_resolve_stale_exceptions', { p_limit: 5000 })

  const after = await sb.rpc('insurance_recon_dbwide_financial_aggregate', { p_since: SINCE })
  const { count: nc1 } = await sb
    .from('insurance_recon_claim_status')
    .select('id', { count: 'exact', head: true })
    .gte('last_event_at', SINCE)
    .eq('action_code', 'NO_CARD')
  const { count: gstRisk } = await sb
    .from('insurance_recon_claim_status')
    .select('id', { count: 'exact', head: true })
    .gte('last_event_at', SINCE)
    .filter('integrity_flags->>gst_double_count_risk', 'eq', 'true')
  const { count: tranche } = await sb
    .from('insurance_recon_claim_status')
    .select('id', { count: 'exact', head: true })
    .gte('last_event_at', SINCE)
    .filter('integrity_flags->>p2_tranche_split', 'eq', 'true')
  const { count: managed } = await sb
    .from('insurance_recon_managed_exceptions')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'open')

  const report = {
    at: new Date().toISOString(),
    p5_p7: p5p7,
    stale_gst_exceptions_resolved: stale,
    keys_refreshed: rematched,
    no_card_before: noCardBefore,
    no_card_after: nc1,
    aggregate_before: before.data,
    aggregate_after: after.data,
    gst_double_count_risk_rows: gstRisk,
    p2_tranche_split_rows: tranche,
    managed_exceptions_open: managed,
  }
  writeFileSync(OUT, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})