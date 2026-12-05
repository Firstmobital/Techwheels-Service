#!/usr/bin/env node
/**
 * Targeted recovery snapshot for rekey/refresh affected records (read-only export).
 * Pair with insurance-recon-recovery-verify.mjs to validate restore SQL generation.
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, existsSync, writeFileSync, mkdirSync } from 'fs'
import { resolve } from 'path'

const SINCE = '2026-03-01T00:00:00+05:30'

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

loadEnvLocal()
const url = process.env.VITE_SUPABASE_URL
const key = process.env.VITE_SUPABASE_SERVICE_KEY
if (!url || !key) process.exit(1)
const sb = createClient(url, key)

const ts = new Date().toISOString().replace(/[:.]/g, '-')
const outDir = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/recovery_snapshots',
)
mkdirSync(outDir, { recursive: true })

const { data: statusRows } = await sb
  .from('insurance_recon_claim_status')
  .select('*')
  .gte('last_event_at', SINCE)

const aliasPeers = new Map()
for (const r of statusRows ?? []) {
  const claim = claimFromKey(r.match_key)
  const ins = r.match_key.split('|')[0]
  const gk = `${claim}`
  const arr = aliasPeers.get(gk) ?? []
  arr.push({ match_key: r.match_key, insurer_prefix: ins })
  aliasPeers.set(gk, arr)
}
const rekeyCandidates = []
for (const [claim, peers] of aliasPeers) {
  const keys = [...new Set(peers.map((p) => p.match_key))]
  if (keys.length > 1) {
    rekeyCandidates.push({ claim_norm: claim, match_keys: keys })
  }
}

const affectedKeys = new Set((statusRows ?? []).map((r) => r.match_key))
for (const g of rekeyCandidates) for (const k of g.match_keys) affectedKeys.add(k)

const keysArr = [...affectedKeys]
const events = []
for (let i = 0; i < keysArr.length; i += 100) {
  const chunk = keysArr.slice(i, i + 100)
  const { data } = await sb.from('insurance_recon_events').select('*').in('match_key', chunk)
  events.push(...(data ?? []))
}

const eventIds = events.map((e) => e.id)
const corrections = []
for (let i = 0; i < eventIds.length; i += 200) {
  const chunk = eventIds.slice(i, i + 200)
  if (!chunk.length) continue
  try {
    const { data } = await sb.from('insurance_recon_corrections').select('*').in('target_event_id', chunk)
    corrections.push(...(data ?? []))
  } catch {
    /* table may be empty */
  }
}

const claimStatusSubset = (statusRows ?? []).filter((r) => affectedKeys.has(r.match_key))

const snapshot = {
  captured_at: new Date().toISOString(),
  purpose: 'recovery_for_rekey_and_refresh',
  rekey_candidate_groups: rekeyCandidates,
  claim_status_rows: claimStatusSubset.length,
  event_rows: events.length,
  correction_rows: corrections.length,
  claim_status: claimStatusSubset,
  events,
  corrections,
}

const outPath = resolve(outDir, `targeted-recovery-${ts}.json`)
writeFileSync(outPath, JSON.stringify(snapshot, null, 2))
console.log('Wrote', outPath, 'keys', claimStatusSubset.length, 'events', events.length)