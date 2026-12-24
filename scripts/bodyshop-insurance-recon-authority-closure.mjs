#!/usr/bin/env node
/** DBL-0275 authority closure: graph supersession, refresh, sync, report (production-safe). */
import { readFileSync, writeFileSync } from 'fs'
import { resolve } from 'path'
import { spawnSync } from 'child_process'

function loadEnv() {
  for (const line of readFileSync(resolve(process.cwd(), '.env.local'), 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

function psqlRun(sql) {
  const res = spawnSync(
    'psql',
    ['-h', process.env.SUPABASE_DB_HOST, '-U', process.env.SUPABASE_DB_USER, '-d', process.env.SUPABASE_DB_NAME, '-t', '-A', '-c', sql],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD }, maxBuffer: 80 * 1024 * 1024 },
  )
  if (res.status !== 0) {
    console.error(res.stderr || res.stdout)
    process.exit(1)
  }
  return String(res.stdout ?? '').trim()
}

function psqlJson(sql) {
  const raw = psqlRun(sql)
  return raw ? JSON.parse(raw) : null
}

loadEnv()

const dryOnly = process.argv.includes('--dry-run')

const bridgeKeys = psqlJson(`
SELECT coalesce(json_agg(cs.match_key ORDER BY cs.match_key), '[]'::json)
FROM insurance_recon_claim_status cs
WHERE cs.repair_card_id IS NOT NULL
  AND insurance_recon_partial_do_bridge_excess_inr(cs.match_key) > 0.05
`)

const referenceCards = [821, 957]
const results = { at: new Date().toISOString(), dryOnly, bridge_keys: bridgeKeys, keys: [], reference: [] }

for (const key of bridgeKeys) {
  const graph = psqlJson(`SELECT insurance_recon_apply_graph_supersession('${key.replace(/'/g, "''")}')::jsonb`)
  psqlRun(`SELECT refresh_insurance_recon_match('${key.replace(/'/g, "''")}')`)
  const cardRow = psqlJson(`
    SELECT json_build_object(
      'card', cs.repair_card_id::int,
      'bridge', insurance_recon_partial_do_bridge_excess_inr(cs.match_key),
      'mail_do', public._insurance_recon_effective_mail_do(cs.match_key)
    )
    FROM insurance_recon_claim_status cs WHERE cs.match_key = '${key.replace(/'/g, "''")}'
  `)
  let sync = null
  if (cardRow?.card && !dryOnly) {
    sync = psqlJson(`SELECT to_json(sync_bodyshop_insurance_recon_for_card(${cardRow.card}, false, false))`)
  } else if (cardRow?.card) {
    sync = psqlJson(`SELECT to_json(sync_bodyshop_insurance_recon_for_card(${cardRow.card}, true, false))`)
  }
  results.keys.push({ match_key: key, graph, bridge_after: cardRow, sync })
}

for (const cardId of referenceCards) {
  results.reference.push(
    psqlJson(`
    SELECT json_build_object(
      'card', ${cardId},
      'claim_status', (SELECT row_to_json(cs) FROM insurance_recon_claim_status cs WHERE cs.repair_card_id = ${cardId} LIMIT 1),
      'settlement', (SELECT row_to_json(s) FROM bodyshop_settlements s WHERE s.repair_card_id = ${cardId}),
      'mail_do', public._insurance_recon_effective_mail_do((SELECT cs.match_key FROM insurance_recon_claim_status cs WHERE cs.repair_card_id = ${cardId} LIMIT 1)),
      'bridge', insurance_recon_partial_do_bridge_excess_inr((SELECT cs.match_key FROM insurance_recon_claim_status cs WHERE cs.repair_card_id = ${cardId} LIMIT 1))
    )
  `),
  )
}

const out = resolve(
  process.cwd(),
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-AUTHORITY-CLOSURE_2026-12-24.json',
)
writeFileSync(out, JSON.stringify(results, null, 2))
console.log('Wrote', out)