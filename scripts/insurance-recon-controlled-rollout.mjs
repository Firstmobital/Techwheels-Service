#!/usr/bin/env node
/**
 * Controlled rollout helper (default: --dry-run).
 * Phases: rekey batch, enable flags, refresh batch.
 *
 * Examples:
 *   node scripts/insurance-recon-controlled-rollout.mjs plan-rekey
 *   node scripts/insurance-recon-controlled-rollout.mjs refresh-pilot --apply
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, existsSync, writeFileSync } from 'fs'
import { resolve } from 'path'

const SINCE = '2026-03-01T00:00:00+05:30'
const SHADOW_PATH = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_PHASE2_P1_SHADOW.json',
)
function pilotKeysFromShadow() {
  const golden = [
    'ICICI Lombard|MOT18182634',
    'Tata AIG|TP20038298',
    'Tata AIG|3001672209',
    'SBI General|MVO4114047',
  ]
  if (!existsSync(SHADOW_PATH)) return golden
  const shadow = JSON.parse(readFileSync(SHADOW_PATH, 'utf8'))
  const dup = [...new Set((shadow.utr_duplicate_groups ?? []).map((g) => g.match_key))]
  return [...new Set([...golden, ...dup])]
}
const PILOT_KEYS = pilotKeysFromShadow()

function loadEnvLocal() {
  const p = resolve(process.cwd(), '.env.local')
  if (!existsSync(p)) return
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

function claimFromKey(k) {
  const i = k.indexOf('|')
  return i > 0 ? k.slice(i + 1) : k
}

const mode = process.argv[2] ?? 'plan-rekey'
const apply = process.argv.includes('--apply')

loadEnvLocal()
const sb = createClient(process.env.VITE_SUPABASE_URL, process.env.VITE_SUPABASE_SERVICE_KEY)

if (mode === 'plan-rekey') {
  const { data: rows } = await sb.from('insurance_recon_claim_status').select('match_key').gte('last_event_at', SINCE)
  const byClaim = new Map()
  for (const r of rows ?? []) {
    const c = claimFromKey(r.match_key)
    const arr = byClaim.get(c) ?? []
    arr.push(r.match_key)
    byClaim.set(c, arr)
  }
  const batches = []
  for (const [claim, keys] of byClaim) {
    const uniq = [...new Set(keys)]
    if (uniq.length < 2) continue
    const canonical = uniq.find((k) => k.startsWith('SBI General|')) ?? uniq[0]
    for (const oldKey of uniq) {
      if (oldKey === canonical) continue
      batches.push({ claim_norm: claim, old_key: oldKey, canonical_key: canonical, sql: `-- verify same claim\nUPDATE insurance_recon_events SET match_key = '${canonical}' WHERE match_key = '${oldKey}';` })
    }
  }
  const out = resolve('docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_REKEY_BATCH_PLAN.json')
  writeFileSync(out, JSON.stringify({ generated_at: new Date().toISOString(), batches, dry_run: !apply }, null, 2))
  console.log('Rekey batches', batches.length, '->', out)
  process.exit(0)
}

if (mode === 'refresh-pilot') {
  const started = Date.now()
  const results = []
  for (const match_key of PILOT_KEYS) {
    if (apply) {
      const { error } = await sb.rpc('refresh_insurance_recon_match', { p_match_key: match_key })
      results.push({ match_key, ok: !error, error: error?.message })
    } else {
      const { data } = await sb.from('insurance_recon_claim_status').select('*').eq('match_key', match_key).maybeSingle()
      results.push({ match_key, dry_run: true, before: data })
    }
  }
  console.log(JSON.stringify({ duration_ms: Date.now() - started, apply, results }, null, 2))
  process.exit(0)
}

console.error('Unknown mode', mode)
process.exit(1)