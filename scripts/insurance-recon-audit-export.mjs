#!/usr/bin/env node
/**
 * Export insurance recon audit JSON for Accounts (prod via Management API).
 * Usage: node scripts/insurance-recon-audit-export.mjs [since-iso] [out.csv]
 */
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

function escapeCsv(v) {
  const s = v == null ? '' : String(v)
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`
  return s
}

async function main() {
  const env = await loadEnv()
  const token = env.SUPABASE_MANAGEMENT_TOKEN
  const ref = (env.SUPABASE_PROJECT_REF || 'jmdndcphkmaljhwgzqxq').replace(/.*\/project\//, '')
  if (!token) throw new Error('Missing SUPABASE_MANAGEMENT_TOKEN')

  const since = process.argv[2] ?? '2025-11-01T00:00:00+05:30'
  const outPath = process.argv[3] ?? path.join(repoRoot, 'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_audit_export_prod.csv')

  // Management API runs as postgres; use table read (RPC requires insurance_recon_can_view JWT session).
  const sql = `SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.last_event_at DESC NULLS LAST), '[]'::jsonb) AS j
    FROM (
      SELECT cs.match_key, cs.action_code, cs.repair_card_id, cs.match_confidence,
             cs.suggested_main, cs.suggested_gst, cs.suggested_tds, cs.suggested_reference, cs.last_event_at
      FROM public.insurance_recon_claim_status cs
      WHERE (cs.last_event_at IS NULL OR cs.last_event_at >= '${since}'::timestamptz)
        AND NOT (
          COALESCE(cs.suggested_reference, '') ILIKE 'EDGE-SMOKE%'
          OR COALESCE(cs.suggested_reference, '') = 'TESTUTR'
        )
        AND EXISTS (
          SELECT 1 FROM public.insurance_recon_events e
          WHERE e.match_key = cs.match_key
            AND e.source_event_id NOT ILIKE 'w1-smoke%'
            AND e.source_event_id NOT ILIKE 'w2-edge-smoke%'
            AND e.source_event_id NOT ILIKE 'mcp-smoke%'
            AND e.source_event_id NOT ILIKE '%-smoke-%'
            AND COALESCE(e.utr, '') NOT ILIKE 'EDGE-SMOKE%'
            AND COALESCE(e.utr, '') <> 'TESTUTR'
        )
      LIMIT 2000
    ) t;`
  const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: sql }),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(text)
  const payload = JSON.parse(text)
  const raw = payload?.[0]?.j ?? '[]'
  const rows = typeof raw === 'string' ? JSON.parse(raw) : Array.isArray(raw) ? raw : []

  const header = [
    'match_key',
    'action_code',
    'repair_card_id',
    'match_confidence',
    'suggested_main',
    'suggested_gst',
    'suggested_tds',
    'suggested_reference',
    'last_event_at',
  ]
  const lines = [header.join(',')]
  for (const r of rows) {
    lines.push(
      header.map((h) => escapeCsv(r[h])).join(','),
    )
  }
  await fs.mkdir(path.dirname(outPath), { recursive: true })
  await fs.writeFile(outPath, lines.join('\n') + '\n', 'utf8')
  console.log(`Wrote ${rows.length} rows to ${outPath}`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})