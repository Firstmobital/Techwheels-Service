#!/usr/bin/env node
/** Ingest Dot-authorized payloads via dot-gateway (evidence only). */
import { readFileSync, existsSync, writeFileSync } from 'fs'
import { resolve } from 'path'

const PAYLOADS = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_BAJAJ_OC2269_DOT_PAYLOADS.json',
)
const OUT = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_DOT_AUTHORIZED_INGEST_RUN.json',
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
  const baseUrl = (process.env.VITE_SUPABASE_URL || '').replace(/\/$/, '')
  const raw = JSON.parse(readFileSync(PAYLOADS, 'utf8'))
  const payloads = raw.payloads ?? []
  const clientId = process.env.DOT_OAUTH_CLIENT_ID
  const clientSecret = process.env.DOT_OAUTH_CLIENT_SECRET
  const report = { at: new Date().toISOString(), payloads: payloads.length, results: [] }
  if (!clientId || !clientSecret) {
    report.blocked = 'DOT_OAUTH credentials missing — use bajaj-oc2269-production-ingest.mjs execute-via-gateway locally'
    writeFileSync(OUT, JSON.stringify(report, null, 2))
    console.log(JSON.stringify(report))
    return
  }
  const tokenRes = await fetch(`${baseUrl}/functions/v1/insurance-recon-dot-oauth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', apikey: process.env.VITE_SUPABASE_ANON_KEY || '' },
    body: `grant_type=client_credentials&client_id=${encodeURIComponent(clientId)}&client_secret=${encodeURIComponent(clientSecret)}`,
  })
  const tokenJson = await tokenRes.json()
  if (!tokenJson.access_token) throw new Error(`OAuth failed: ${JSON.stringify(tokenJson).slice(0, 300)}`)
  for (const payload of payloads) {
    const res = await fetch(`${baseUrl}/functions/v1/insurance-recon-dot-gateway?route=event`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenJson.access_token}`,
        'Content-Type': 'application/json',
        apikey: process.env.VITE_SUPABASE_ANON_KEY || '',
      },
      body: JSON.stringify(payload),
    })
    report.results.push({
      source_event_id: payload.source_event_id,
      http: res.status,
      body: (await res.text()).slice(0, 1500),
    })
  }
  writeFileSync(OUT, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})