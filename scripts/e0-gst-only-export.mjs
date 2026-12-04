#!/usr/bin/env node
/** E0 read-only: export GST-only candidate rows to CSV (production SELECT). */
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
    const key = trimmed.slice(0, idx).trim()
    let value = trimmed.slice(idx + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    out[key] = value
  }
  return out
}

async function loadEnv() {
  const merged = { ...process.env }
  for (const rel of ['.env.local', '.env']) {
    try {
      const text = await fs.readFile(path.join(repoRoot, rel), 'utf8')
      Object.assign(merged, parseDotenv(text))
    } catch {
      /* ignore */
    }
  }
  return merged
}

function csvEscape(v) {
  const s = v == null ? '' : String(v)
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`
  return s
}

async function runQuery(env, projectRef, token, sql) {
  const res = await fetch(`https://api.supabase.com/v1/projects/${projectRef}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: sql }),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(text)
  return JSON.parse(text)
}

async function writeCsv(outPath, rows) {
  const cols = Object.keys(rows[0])
  const lines = [cols.join(',')]
  for (const row of rows) {
    lines.push(cols.map((c) => csvEscape(row[c])).join(','))
  }
  await fs.writeFile(outPath, lines.join('\n') + '\n', 'utf8')
  console.log(`Wrote ${rows.length} rows to ${outPath}`)
}

const broadSql = await fs.readFile(
  path.join(repoRoot, 'supabase/sql_checks/e0/20261204182100_e0_gst_only_export.sql'),
  'utf8',
)
const strictSql = await fs.readFile(
  path.join(repoRoot, 'supabase/sql_checks/e0/20261204182110_e0_gst_only_strict_export.sql'),
  'utf8',
)

const env = await loadEnv()
const projectRef = (env.SUPABASE_PROJECT_REF || 'jmdndcphkmaljhwgzqxq').replace(/.*\/project\//, '')
const token = env.SUPABASE_MANAGEMENT_TOKEN
if (!token) {
  console.error('Missing SUPABASE_MANAGEMENT_TOKEN')
  process.exit(1)
}

const outDir = path.join(
  repoRoot,
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence',
)

const broadRows = await runQuery(env, projectRef, token, broadSql)
const strictRows = await runQuery(env, projectRef, token, strictSql)
if (
  !Array.isArray(broadRows) ||
  broadRows.length === 0 ||
  !Array.isArray(strictRows) ||
  strictRows.length === 0
) {
  console.error('No rows from export')
  process.exit(1)
}

await writeCsv(
  path.join(outDir, 'BODYSHOP-INS-RECON-001_E0_GST_ONLY_CANDIDATES_broad_prod.csv'),
  broadRows,
)
await writeCsv(
  path.join(outDir, 'BODYSHOP-INS-RECON-001_E0_GST_ONLY_CANDIDATES_strict_prod.csv'),
  strictRows,
)
// Back-compat alias: broad = full heuristic population with bucket column
await writeCsv(
  path.join(outDir, 'BODYSHOP-INS-RECON-001_E0_GST_ONLY_CANDIDATES_prod.csv'),
  broadRows,
)