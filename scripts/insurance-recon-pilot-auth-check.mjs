#!/usr/bin/env node
/** Production authorization smoke (read-only / dry_run). */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, existsSync } from 'fs'
import { resolve } from 'path'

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
  const sb = createClient(process.env.VITE_SUPABASE_URL, process.env.VITE_SUPABASE_SERVICE_KEY)
  const { data: gates } = await sb.from('insurance_recon_settings').select('key, value').like('key', 'phase2_p%')
  const dry = await sb.rpc('submit_insurance_recon_evidence_revision', {
    p_body: {
      prior_event_id: 1,
      idempotency_key: `auth-smoke-${Date.now()}`,
      dry_run: true,
      payload_after: {},
    },
  })
  const repairDry = await sb.rpc('insurance_recon_historical_repair_plan_batch', {
    p_batch_key: `auth-smoke-${Date.now()}`,
    p_match_keys: ['ICICI Lombard|MOT18182634'],
    p_dry_run: true,
  })
  console.log(
    JSON.stringify({
      p7_gate: gates?.find((g) => g.key === 'phase2_p7_accounts_gate_active')?.value,
      evidence_revision_dry_run: dry.error ? dry.error.message : dry.data?.status ?? dry.data,
      repair_dry_run: repairDry.error ? repairDry.error.message : 'ok',
      global_p2_financial: gates?.find((g) => g.key === 'phase2_p2_classification_active')?.value,
      pilot_active: gates?.find((g) => g.key === 'phase2_pilot_active')?.value,
    }),
  )
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})