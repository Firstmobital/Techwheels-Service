#!/usr/bin/env node
/**
 * Historical repair batch planner (read-only production) — does not execute refresh.
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { resolve } from 'path'

const OUT = resolve(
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
  const sb = createClient(process.env.VITE_SUPABASE_URL, process.env.VITE_SUPABASE_SERVICE_KEY)
  const pilot = [
    'Bajaj General|OC271401187000002269',
    'ICICI Lombard|MOT18182634',
    'Tata AIG|TP20038298',
    'Tata AIG|3001672209',
    'SBI General|MVO4114047',
  ]
  const { data: rows } = await sb
    .from('insurance_recon_claim_status')
    .select('match_key, integrity_flags, effective_main, effective_gst')
    .or('integrity_flags->>gst_double_count_risk.eq.true')
    .limit(2000)
  const plan = {
    at: new Date().toISOString(),
    authorized: false,
    gates_required: ['phase2_p2_classification_active', 'phase2_p6_recalc_queue_active'],
    pilot_keys: pilot,
    candidate_keys_gst_risk: (rows ?? []).map((r) => r.match_key),
    batch_size: 50,
    procedure: [
      'snapshot claim_status for batch',
      'optional shadow classify (S2) — no persist until S2b',
      'enable gates only after S3 GO',
      'refresh_insurance_recon_match per key',
      'compare before/after',
      'rollback via gate off + P1 refresh from snapshot',
    ],
    confirmed_impact_quantification: 'pending — not yet run',
  }
  writeFileSync(OUT, JSON.stringify(plan, null, 2))
  console.log(JSON.stringify({ out: OUT, pilot: pilot.length, gst_risk_candidates: plan.candidate_keys_gst_risk.length }, null, 2))
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})