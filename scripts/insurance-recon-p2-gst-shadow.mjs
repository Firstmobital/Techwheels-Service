#!/usr/bin/env node
/** Read-only production P2 classification shadow (service role). Does not activate financial rules. */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { resolve } from 'path'

const OUT = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_P2_GST_SHADOW.json',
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
  const url = process.env.VITE_SUPABASE_URL
  const key = process.env.VITE_SUPABASE_SERVICE_KEY
  if (!url || !key) {
    console.error('Need VITE_SUPABASE_URL + VITE_SUPABASE_SERVICE_KEY')
    process.exit(2)
  }
  const sb = createClient(url, key)

  let p2OnProd = false
  try {
    const { error } = await sb.rpc('insurance_recon_p2_classify_event', { p_event_id: 1 })
    p2OnProd = !error || !String(error.message).includes('Could not find the function')
  } catch {
    p2OnProd = false
  }

  const sampleKeys = [
    'Bajaj General|OC271401187000002269',
    'ICICI Lombard|MOT18182634',
    'Tata AIG|TP20038298',
  ]

  const report = {
    at: new Date().toISOString(),
    p2_rpc_deployed_on_production: p2OnProd,
    note: 'Production shadow uses read-only event samples; batch classify RPC only when DBL-0142 applied remotely.',
    samples: [],
  }

  for (const match_key of sampleKeys) {
    const { data: events } = await sb
      .from('insurance_recon_events')
      .select('id, source_event_id, payment_component, gst_inr, net_inr, utr, excluded_from_post')
      .eq('match_key', match_key)
      .eq('event_type', 'payment_advisory')
      .eq('effective_status', 'active')
      .limit(20)
    const { data: status } = await sb
      .from('insurance_recon_claim_status')
      .select('effective_main, effective_gst, effective_tds, integrity_flags')
      .eq('match_key', match_key)
      .maybeSingle()
    report.samples.push({ match_key, event_count: events?.length ?? 0, claim_status: status, events })
  }

  const { count: gstStrict } = await sb
    .from('insurance_recon_events')
    .select('id', { count: 'exact', head: true })
    .eq('event_type', 'payment_advisory')
    .eq('effective_status', 'active')
    .gt('gst_inr', 0)

  report.production_payment_advisory_with_gst_inr = gstStrict

  writeFileSync(OUT, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})