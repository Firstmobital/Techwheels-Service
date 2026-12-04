#!/usr/bin/env node
import fs from 'fs/promises'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')

function parseDotenv(content) {
  const out = {}
  for (const line of String(content ?? '').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const idx = trimmed.indexOf('=')
    if (idx <= 0) continue
    out[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '')
  }
  return out
}

async function loadEnv() {
  const merged = { ...process.env }
  for (const rel of ['.env.local', '.env']) {
    try {
      Object.assign(merged, parseDotenv(await fs.readFile(path.join(repoRoot, rel), 'utf8')))
    } catch {
      /* ignore */
    }
  }
  return merged
}

const sql = `SELECT id, source_event_id, event_type, net_inr, gst_inr, tds_inr, gross_inr, do_amount_inr,
 utr, evidence_type, excluded_from_post, exception_category, exception_detail,
 email_subject, gmail_references, payload
FROM public.insurance_recon_events WHERE id IN (644, 636, 765, 705, 483, 511) ORDER BY id`

const env = await loadEnv()
const projectRef = (env.SUPABASE_PROJECT_REF || 'jmdndcphkmaljhwgzqxq').replace(/.*\/project\//, '')
const token = env.SUPABASE_MANAGEMENT_TOKEN
const res = await fetch(`https://api.supabase.com/v1/projects/${projectRef}/database/query`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ query: sql }),
})
const rows = JSON.parse(await res.text())
const outPath = path.join(
  repoRoot,
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_E0_PAYLOAD_DEEP_DIVE_events.json',
)
await fs.writeFile(outPath, JSON.stringify(rows, null, 2), 'utf8')
console.log('Wrote', outPath, rows.length, 'events')