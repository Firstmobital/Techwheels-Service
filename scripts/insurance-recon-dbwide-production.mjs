#!/usr/bin/env node
/**
 * Database-wide Phase 2 activation + historical repair (approved).
 *
 *   node scripts/insurance-recon-dbwide-production.mjs deploy
 *   node scripts/insurance-recon-dbwide-production.mjs activate-and-repair
 *   node scripts/insurance-recon-dbwide-production.mjs validate
 *   node scripts/insurance-recon-dbwide-production.mjs rollback
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, writeFileSync, existsSync, appendFileSync } from 'fs'
import { resolve } from 'path'
import { spawnSync } from 'child_process'
import { p2MainGstTds, close } from './insurance-recon-p2-sim-lib.mjs'

const SINCE = '2026-03-01T00:00:00+05:30'
const OUT = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_DBWIDE_PRODUCTION_RESULTS.json',
)
const SNAPSHOT = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_DBWIDE_PRE_SNAPSHOT.ndjson',
)
const MIG = 'supabase/migrations/20261206050000_insurance_recon_dbwide_phase2_DBL_0149.sql'

function loadEnvLocal() {
  const p = resolve(process.cwd(), '.env.local')
  if (!existsSync(p)) return
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

async function sb() {
  loadEnvLocal()
  return createClient(process.env.VITE_SUPABASE_URL, process.env.VITE_SUPABASE_SERVICE_KEY)
}

async function aggregate(client) {
  const { data, error } = await client.rpc('insurance_recon_dbwide_financial_aggregate', { p_since: SINCE })
  if (error) throw error
  return data
}

async function deploy() {
  loadEnvLocal()
  const token = process.env.SUPABASE_MANAGEMENT_TOKEN || process.env.SUPABASE_ACCESS_TOKEN
  if (!token) throw new Error('SUPABASE_MANAGEMENT_TOKEN required')
  const apply = spawnSync('node', ['scripts/apply-sql-files.mjs', MIG], {
    cwd: resolve('.'),
    encoding: 'utf8',
    env: { ...process.env, SUPABASE_MANAGEMENT_TOKEN: token },
  })
  spawnSync('node', ['scripts/insurance-recon-record-migration-ledger.mjs', '20261206050000'], {
    cwd: resolve('.'),
    encoding: 'utf8',
  })
  console.log(JSON.stringify({ apply_status: apply.status }))
  if (apply.status !== 0) process.exit(1)
}

async function snapshotAll(client) {
  writeFileSync(SNAPSHOT, '')
  let from = 0
  const page = 500
  for (;;) {
    const { data, error } = await client
      .from('insurance_recon_claim_status')
      .select(
        'match_key, effective_main, effective_gst, effective_tds, effective_liability_inr, action_code, exception_codes, integrity_flags',
      )
      .gte('last_event_at', SINCE)
      .order('match_key')
      .range(from, from + page - 1)
    if (error) throw error
    if (!data?.length) break
    for (const row of data) appendFileSync(SNAPSHOT, `${JSON.stringify(row)}\n`)
    from += page
    if (data.length < page) break
  }
}

async function activateAndRepair() {
  const client = await sb()
  const runId = `dbwide-2026-12-05`
  const before = await aggregate(client)
  await snapshotAll(client)

  const { data: act, error: e1 } = await client.rpc('insurance_recon_activate_phase2_production', {
    p_run_id: runId,
  })
  if (e1) throw e1

  let classified = 0
  for (let i = 0; i < 20; i++) {
    const { data: b, error } = await client.rpc('insurance_recon_p2_shadow_classify_batch', { p_limit: 5000 })
    if (error) throw error
    const n = Number(b?.classified ?? 0)
    classified += n
    if (n < 1) break
  }

  let refreshed = 0
  let from = 0
  const page = 40
  for (;;) {
    const { data: batch, error: lb } = await client
      .from('insurance_recon_claim_status')
      .select('match_key')
      .gte('last_event_at', SINCE)
      .order('match_key')
      .range(from, from + page - 1)
    if (lb) throw lb
    if (!batch?.length) break
    for (const { match_key } of batch) {
      const { error: rf } = await client.rpc('refresh_insurance_recon_match', { p_match_key: match_key })
      if (rf) throw rf
      refreshed++
    }
    from += page
    if (batch.length < page) break
  }

  const { data: drained } = await client.rpc('insurance_recon_drain_recalc_queue', { p_limit: 500 })

  const after = await aggregate(client)
  const report = {
    at: new Date().toISOString(),
    run_id: runId,
    before,
    after,
    financial_change_inr: {
      effective_main: Number(after?.sum_effective_main_inr ?? 0) - Number(before?.sum_effective_main_inr ?? 0),
      effective_gst: Number(after?.sum_effective_gst_inr ?? 0) - Number(before?.sum_effective_gst_inr ?? 0),
      effective_tds: Number(after?.sum_effective_tds_inr ?? 0) - Number(before?.sum_effective_tds_inr ?? 0),
    },
    keys_refreshed: refreshed,
    classifications_persisted: classified,
    recalc_drained: drained,
    pre_snapshot: SNAPSHOT,
    activate: act,
  }
  writeFileSync(OUT, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
}

async function validate() {
  const client = await sb()
  const { data: dedupSetting } = await client
    .from('insurance_recon_settings')
    .select('value')
    .eq('key', 'financial_duplicate_dedup')
    .maybeSingle()
  const dedupOn = ['true', '1', 'yes', 'on'].includes(String(dedupSetting?.value ?? '').toLowerCase())

  let mismatches = 0
  let sampled = 0
  let p2Stamped = 0
  const { data: keys } = await client
    .from('insurance_recon_claim_status')
    .select('match_key, effective_main, effective_gst, effective_tds, integrity_flags')
    .gte('last_event_at', SINCE)
    .limit(80)

  for (const row of keys ?? []) {
    sampled++
    if (row.integrity_flags?.p2_classification_revision) p2Stamped++
    const { data: bundle } = await client.rpc('insurance_recon_pilot_effective_bundle', {
      p_match_key: row.match_key,
    })
    const { data: events } = await client
      .from('insurance_recon_events')
      .select(
        'id, event_type, payment_component, net_inr, net_advised_inr, gst_inr, tds_inr, utr, payment_date, excluded_from_post, effective_status, source_event_id, gmail_references, payment_notes, payload',
      )
      .eq('match_key', row.match_key)
    const sim = p2MainGstTds(events ?? [], dedupOn)
    const ok =
      close(bundle?.main_inr, sim.main) &&
      close(bundle?.gst_inr, sim.gst) &&
      close(bundle?.tds_inr, sim.tds) &&
      close(row.effective_main, bundle?.main_inr) &&
      close(row.effective_gst, bundle?.gst_inr) &&
      close(row.effective_tds, bundle?.tds_inr)
    if (!ok) mismatches++
  }

  const { data: exceptions } = await client
    .from('insurance_recon_claim_status')
    .select('action_code', { count: 'exact', head: true })
    .gte('last_event_at', SINCE)
    .neq('action_code', 'OK')

  const managed = await client
    .from('insurance_recon_managed_exceptions')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'open')

  const result = {
    at: new Date().toISOString(),
    sample_validated: sampled,
    sql_sim_claim_mismatches: mismatches,
    p2_stamped_in_sample: p2Stamped,
    pass: mismatches === 0 && p2Stamped >= sampled * 0.9,
    non_ok_action_rows: exceptions?.count ?? null,
    managed_exceptions_open: managed.count ?? 0,
  }
  writeFileSync(
    resolve(
      'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_DBWIDE_VALIDATION.json',
    ),
    JSON.stringify(result, null, 2),
  )
  console.log(JSON.stringify(result))
  if (!result.pass) process.exit(1)
}

async function rollback() {
  const client = await sb()
  const runId = 'dbwide-2026-12-05'
  await client.rpc('insurance_recon_rollback_phase2_production', { p_run_id: runId })
  const { data: refreshed } = await client.rpc('refresh_insurance_recon_match_all', { p_since: SINCE })
  console.log(JSON.stringify({ rolled_back: true, keys_refreshed_p1: refreshed }))
}

const cmd = process.argv[2] || 'validate'
const map = { deploy, 'activate-and-repair': activateAndRepair, validate, rollback }
if (!map[cmd]) {
  console.error('Usage: deploy | activate-and-repair | validate | rollback')
  process.exit(2)
}
map[cmd]().catch((e) => {
  console.error(e)
  process.exit(1)
})