#!/usr/bin/env node
/**
 * Production PART CON import — mirrors ImportPage warranty path (normalize, hash, upsert).
 * Maps rows from Tata Division/dealer code → branch + portal (no duplicate full-file uploads).
 *
 * Usage (requires .env.local SUPABASE_DB_*):
 *   node scripts/import-warranty-part-con-production.mjs
 *   PART_CON_XLSX=/path/to/file.xlsx node scripts/import-warranty-part-con-production.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import XLSX from 'xlsx'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')

const DEALER_CODE_RULES = [
  { key: '3000840', location: 'Sitapura', portal: 'PV' },
  { key: '500A840', location: 'Sitapura', portal: 'EV' },
  { key: '3001440', location: 'Ajmer Road', portal: 'PV' },
]

function loadEnvLocal() {
  const envPath = path.join(ROOT, '.env.local')
  if (!fs.existsSync(envPath)) throw new Error('Missing .env.local')
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const i = t.indexOf('=')
    if (i < 0) continue
    const k = t.slice(0, i)
    let v = t.slice(i + 1).trim()
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1)
    }
    if (!process.env[k]) process.env[k] = v
  }
}

function pickXlsx() {
  if (process.env.PART_CON_XLSX && fs.existsSync(process.env.PART_CON_XLSX)) {
    return process.env.PART_CON_XLSX
  }
  const downloads = path.join(os.homedir(), 'Downloads')
  const files = fs.readdirSync(downloads).filter((f) => f.toUpperCase().includes('PART CON') && /\.xlsx?$/i.test(f))
  if (!files.length) throw new Error('No PART CON xlsx found')
  files.sort()
  return path.join(downloads, files[files.length - 1])
}

function resolveFromDivision(divisionRaw) {
  const d = String(divisionRaw ?? '').toUpperCase()
  for (const rule of DEALER_CODE_RULES) {
    if (d.includes(rule.key)) return rule
  }
  return null
}

function toWarrantyColumnKey(input) {
  return input
    .replace(/^[\uFEFF\s]+/, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

function normalizeWarrantyRow(row) {
  const normalized = {}
  const usedKeys = new Map()
  for (const [rawKey, rawValue] of Object.entries(row)) {
    const baseKey = toWarrantyColumnKey(rawKey) || 'column'
    const currentCount = usedKeys.get(baseKey) ?? 0
    const key = currentCount === 0 ? baseKey : `${baseKey}_${currentCount + 1}`
    usedKeys.set(baseKey, currentCount + 1)
    normalized[key] = rawValue == null ? '' : String(rawValue).trim()
  }
  return normalized
}

function hashWarrantyRow(payload) {
  const DATE_FIELDS = new Set(['posting_date_yyyy_mm_dd', 'invc_date_yyyy_mm_dd'])
  const canonical = Object.entries(payload)
    .filter(([k]) => !DATE_FIELDS.has(k))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('|')
  let hash = 2166136261
  for (let i = 0; i < canonical.length; i++) {
    hash ^= canonical.charCodeAt(i)
    hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24)
  }
  return (hash >>> 0).toString(16)
}

function sqlEscapeJson(obj) {
  return JSON.stringify(obj).replace(/'/g, "''")
}

function runPsql(sql) {
  const host = process.env.SUPABASE_DB_HOST
  const port = process.env.SUPABASE_DB_PORT || '5432'
  const db = process.env.SUPABASE_DB_NAME || 'postgres'
  const user = process.env.SUPABASE_DB_USER
  const password = process.env.SUPABASE_DB_PASSWORD
  if (!host || !user || !password) throw new Error('SUPABASE_DB_* not set in .env.local')

  const res = spawnSync(
    'psql',
    ['-h', host, '-p', port, '-U', user, '-d', db, '-v', 'ON_ERROR_STOP=1', '-q', '-t', '-A', '-c', sql],
    { env: { ...process.env, PGPASSWORD: password }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  )
  if (res.status !== 0) {
    throw new Error(res.stderr || res.stdout || `psql exit ${res.status}`)
  }
  return res.stdout.trim()
}

const BATCH = 200

function main() {
  loadEnvLocal()
  const xlsxPath = pickXlsx()
  const sourceFileName = path.basename(xlsxPath)
  const wb = XLSX.readFile(xlsxPath)
  const sheet = wb.SheetNames[0]
  const rawRows = XLSX.utils.sheet_to_json(wb.Sheets[sheet], { defval: '' })

  const buckets = new Map()
  let skippedNoMap = 0
  for (let i = 0; i < rawRows.length; i++) {
    const raw = rawRows[i]
    const map = resolveFromDivision(raw.Division)
    if (!map) {
      skippedNoMap += 1
      continue
    }
    const key = `${map.location}|${map.portal}`
    if (!buckets.has(key)) buckets.set(key, [])
    const sourceRowData = normalizeWarrantyRow(raw)
    buckets.get(key).push({
      branch: map.location,
      location: map.location,
      portal: map.portal,
      source_row_number: i + 2,
      source_file_name: sourceFileName,
      source_row_hash: hashWarrantyRow(sourceRowData),
      source_row_data: sourceRowData,
    })
  }

  if (skippedNoMap > 0) console.warn('Skipped rows (no dealer match):', skippedNoMap)

  let totalUpserted = 0
  for (const [bucketKey, rows] of buckets) {
    console.log(`Importing ${rows.length} rows → ${bucketKey}`)
    for (let i = 0; i < rows.length; i += BATCH) {
      const chunk = rows.slice(i, i + BATCH)
      const values = chunk
        .map((r) => {
          const j = sqlEscapeJson(r.source_row_data)
          const fn = sqlEscapeJson(r.source_file_name).replace(/^'|'$/g, '')
          return `('${r.branch}','${r.location}','${r.portal}','${r.source_row_hash}',${r.source_row_number},'${fn}','${j}'::jsonb)`
        })
        .join(',\n')
      const sql = `
INSERT INTO public.warranty_part_con_data
  (branch, location, portal, source_row_hash, source_row_number, source_file_name, source_row_data)
VALUES
${values}
ON CONFLICT (branch, portal, source_row_hash) DO UPDATE SET
  source_row_data = EXCLUDED.source_row_data,
  source_file_name = EXCLUDED.source_file_name,
  source_row_number = EXCLUDED.source_row_number,
  updated_at = now();
`
      runPsql(sql)
      totalUpserted += chunk.length
      if ((i + BATCH) % 2000 === 0 || i + BATCH >= rows.length) {
        process.stdout.write(`  … ${Math.min(i + BATCH, rows.length)} / ${rows.length}\n`)
      }
    }
  }

  const now = new Date().toISOString()
  runPsql(`
INSERT INTO public.import_metadata (table_name, last_updated_at)
VALUES ('warranty_part_con_data', '${now}')
ON CONFLICT (table_name) DO UPDATE SET last_updated_at = EXCLUDED.last_updated_at;
`)

  const count = runPsql('SELECT COUNT(*)::text FROM public.warranty_part_con_data;')
  console.log('Upsert batches processed:', totalUpserted)
  console.log('Production row count warranty_part_con_data:', count)
  console.log('Buckets:', [...buckets.keys()].join(', '))
}

main()