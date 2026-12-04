#!/usr/bin/env node
/**
 * E0 read-only: diff production GST-only export vs Dot self-audit CSV.
 * Dot file not in repo — pass path as argv[2] or DOT_AUDIT_CSV env.
 *
 * Expected Dot columns (flexible headers): event_id | id | source_event_id | claim | claim_norm |
 * utr | gmail | message_id
 */
import fs from 'fs/promises'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')

function parseCsv(text) {
  const rows = []
  let i = 0
  const len = text.length
  const readField = () => {
    if (text[i] === '"') {
      i++
      let s = ''
      while (i < len) {
        if (text[i] === '"') {
          if (text[i + 1] === '"') {
            s += '"'
            i += 2
            continue
          }
          i++
          break
        }
        s += text[i++]
      }
      if (text[i] === ',') i++
      return s
    }
    const start = i
    while (i < len && text[i] !== '\n' && text[i] !== '\r' && text[i] !== ',') i++
    const s = text.slice(start, i)
    if (text[i] === ',') i++
    return s
  }
  const headers = []
  while (i < len && text[i] !== '\n' && text[i] !== '\r') headers.push(readField())
  if (text[i] === '\r') i++
  if (text[i] === '\n') i++
  while (i < len) {
    if (text[i] === '\n' || text[i] === '\r') {
      i++
      continue
    }
    const row = {}
    for (const h of headers) row[h] = readField()
    if (Object.values(row).some((v) => v !== '')) rows.push(row)
    while (text[i] === '\r') i++
    if (text[i] === '\n') i++
  }
  return { headers, rows }
}

function normHeader(h) {
  return String(h)
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
}

function pick(row, keys) {
  const map = {}
  for (const [k, v] of Object.entries(row)) map[normHeader(k)] = v
  for (const k of keys) {
    const v = map[k]
    if (v != null && String(v).trim() !== '') return String(v).trim()
  }
  return ''
}

function keysForDbRow(row) {
  const ids = new Set()
  if (row.event_id) ids.add(`event:${row.event_id}`)
  if (row.source_event_id) ids.add(`src:${row.source_event_id}`)
  const claim = row.claim_norm || row.claim_raw
  if (claim && row.utr) ids.add(`utr:${claim}|${row.utr}`)
  if (row.gmail_references) {
    const m = String(row.gmail_references).match(/#all\/([a-f0-9]+)/i)
    if (m) ids.add(`gmail:${m[1].toLowerCase()}`)
  }
  return ids
}

function keysForDotRow(row) {
  const ids = new Set()
  const eid = pick(row, ['event_id', 'id', 'db_event_id'])
  const src = pick(row, ['source_event_id', 'source_id'])
  const claim = pick(row, ['claim_norm', 'claim', 'claim_no', 'claim_number'])
  const utr = pick(row, ['utr', 'utr_no'])
  const gmail = pick(row, ['gmail', 'gmail_id', 'message_id', 'gmail_references'])
  if (eid) ids.add(`event:${eid}`)
  if (src) ids.add(`src:${src}`)
  if (claim && utr) ids.add(`utr:${claim}|${utr}`)
  const m = gmail.match(/#all\/([a-f0-9]+)/i) || gmail.match(/^([a-f0-9]{12,})$/i)
  if (m) ids.add(`gmail:${m[1].toLowerCase()}`)
  return ids
}

const dotPath =
  process.argv[2] ||
  process.env.DOT_AUDIT_CSV ||
  path.join(repoRoot, 'docs/Implementation_plans/webversion/categories/bodyshop/evidence/DOT_GST_ONLY_AUDIT_121.csv')

const dbPath =
  process.argv[3] ||
  path.join(
    repoRoot,
    'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_E0_GST_ONLY_CANDIDATES_strict_prod.csv',
  )

let dotText
try {
  dotText = await fs.readFile(dotPath, 'utf8')
} catch {
  console.error(`Dot audit CSV not found: ${dotPath}`)
  console.error('Place Dot export at that path or: node scripts/e0-dot-audit-diff.mjs <dot.csv> [db_strict.csv]')
  process.exit(2)
}

const dbText = await fs.readFile(dbPath, 'utf8')
const dot = parseCsv(dotText)
const db = parseCsv(dbText)

const dbIndex = new Map()
for (const row of db.rows) {
  for (const k of keysForDbRow(row)) {
    if (!dbIndex.has(k)) dbIndex.set(k, [])
    dbIndex.get(k).push(row)
  }
}

const matchedDb = new Set()
const matchedDot = new Set()
const overlaps = []

for (let di = 0; di < dot.rows.length; di++) {
  const drow = dot.rows[di]
  const dkeys = keysForDotRow(drow)
  let hit = null
  for (const k of dkeys) {
    const candidates = dbIndex.get(k)
    if (candidates?.length) {
      hit = candidates[0]
      break
    }
  }
  if (hit) {
    matchedDot.add(di)
    matchedDb.add(hit.event_id || hit.source_event_id)
    overlaps.push({ dot_index: di, db_event_id: hit.event_id, claim: hit.claim_norm, utr: hit.utr })
  }
}

const dbOnly = db.rows.filter((r) => !matchedDb.has(r.event_id) && !matchedDb.has(r.source_event_id))
const dotOnly = dot.rows.filter((_, i) => !matchedDot.has(i))

const outDir = path.dirname(dbPath)
const report = {
  generated_at: new Date().toISOString(),
  dot_file: dotPath,
  db_file: dbPath,
  dot_rows: dot.rows.length,
  db_rows: db.rows.length,
  overlap_count: overlaps.length,
  db_only_count: dbOnly.length,
  dot_only_count: dotOnly.length,
  note: 'Scan timestamps and heuristic buckets (strict 129 vs broad 137 vs Dot filter) explain many deltas.',
  db_only_event_ids: dbOnly.map((r) => r.event_id).sort((a, b) => Number(a) - Number(b)),
  dot_only_sample: dotOnly.slice(0, 20),
}

const outJson = path.join(outDir, 'BODYSHOP-INS-RECON-001_E0_DOT_DB_DIFF.json')
await fs.writeFile(outJson, JSON.stringify(report, null, 2) + '\n', 'utf8')
console.log(JSON.stringify(report, null, 2))
console.log(`Wrote ${outJson}`)