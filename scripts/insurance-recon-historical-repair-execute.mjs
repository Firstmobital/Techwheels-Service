#!/usr/bin/env node
/**
 * Execute or dry-run batched historical refresh via insurance_recon_historical_repair_plan_batch.
 * Default: dry_run=true, reads match keys from repair plan artifact or --keys file.
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, existsSync } from 'fs'
import { resolve } from 'path'

const PLAN = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_HISTORICAL_REPAIR_PLAN.json',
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
  const dry = !process.argv.includes('--execute')
  const limit = Number(process.env.REPAIR_BATCH_LIMIT || '50')
  const url = process.env.VITE_SUPABASE_URL
  const key = process.env.VITE_SUPABASE_SERVICE_KEY
  if (!url || !key) {
    console.error('Need VITE_SUPABASE_URL + VITE_SUPABASE_SERVICE_KEY')
    process.exit(2)
  }
  if (!dry) {
    console.error('Refusing --execute without explicit REPAIR_AUTHORIZED=true env')
    if (process.env.REPAIR_AUTHORIZED !== 'true') process.exit(3)
  }
  const sb = createClient(url, key)
  let keys = []
  if (existsSync(PLAN)) {
    const plan = JSON.parse(readFileSync(PLAN, 'utf8'))
    keys = (plan.gst_double_count_risk_keys ?? plan.pilot_keys ?? []).slice(0, limit)
  }
  if (!keys.length) {
    console.error('No keys in repair plan')
    process.exit(2)
  }
  const batchKey = `repair-${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })}-${keys.length}`
  const { data, error } = await sb.rpc('insurance_recon_historical_repair_plan_batch', {
    p_batch_key: batchKey,
    p_match_keys: keys,
    p_dry_run: dry,
  })
  if (error) throw error
  console.log(JSON.stringify({ dry_run: dry, batch_key: batchKey, result: data }, null, 2))
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})