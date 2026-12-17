/**
 * PART CON acceptance: reconcile Tata xlsx with partConDashboard + Hindi engine.
 * Run: npx tsx scripts/warranty-part-con-acceptance.harness.ts
 * Optional: PART_CON_XLSX=/path/to/file.xlsx
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import XLSX from 'xlsx'
import { buildPartConByCategory, filterPartConRowsForPeriod } from '../src/lib/warranty/partConDashboard.ts'
import { buildDashboardModel } from './warranty-hindi-dashboard-engine.mjs'

const MANAGEMENT_CATS = [
  'Warranty',
  'Updation',
  'Goodwill',
  'AMC',
  'FSB',
  'PDI',
  'Loaner',
  'Campaign',
  'Other',
] as const

function pickPartConFile(): string {
  if (process.env.PART_CON_XLSX && fs.existsSync(process.env.PART_CON_XLSX)) {
    return process.env.PART_CON_XLSX
  }
  const downloads = path.join(os.homedir(), 'Downloads')
  const files = fs.readdirSync(downloads).filter((f) => f.toUpperCase().includes('PART CON') && /\.xlsx?$/i.test(f))
  if (!files.length) throw new Error('No PART CON xlsx in Downloads; set PART_CON_XLSX')
  files.sort()
  return path.join(downloads, files[files.length - 1]!)
}

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg)
}

function main() {
  const xlsxPath = pickPartConFile()
  const wb = XLSX.readFile(xlsxPath)
  const sheet = wb.SheetNames[0]!
  const partConRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[sheet]!, { defval: '' })

  assert(partConRows.length > 0, 'empty sheet')
  assert('Order Number' in (partConRows[0] ?? {}), 'missing Order Number column')
  assert('Billing Type' in (partConRows[0] ?? {}), 'missing Billing Type')

  const wrapped = partConRows.map((r) => ({ source_row_data: r }))
  const pc = buildPartConByCategory(wrapped, MANAGEMENT_CATS, new Set())

  const hindi = buildDashboardModel({ partConRows, claims: [], cancelledJcs: [] })
  const hindiMap = new Map(
    (hindi.categorySummary ?? []).map((r: { category: string; partConJcs: number; partConValue: number }) => [
      r.category,
      r,
    ]),
  )

  let mismatches = 0
  for (const cat of MANAGEMENT_CATS) {
    const a = pc[cat]
    const h = hindiMap.get(cat)
    const hj = h?.partConJcs ?? 0
    const hv = h?.partConValue ?? 0
    if (a.partConJcs !== hj || a.partConValue !== hv) {
      mismatches += 1
      console.warn(`Category mismatch ${cat}: app jcs=${a.partConJcs} ₹=${a.partConValue} hindi jcs=${hj} ₹=${hv}`)
    }
  }
  assert(mismatches === 0, `${mismatches} category mismatches vs Hindi engine`)

  const unmappedBilling = new Map<string, number>()
  for (const r of partConRows) {
    const billing = String(r['Billing Type'] ?? '').trim()
    const mapped = [
      'Warranty',
      'Updation',
      'Goodwill',
      'TMPCAMC',
      'AMC',
      'EXTDWAR',
      'Part Warranty',
    ].includes(billing)
    if (!mapped && billing) unmappedBilling.set(billing, (unmappedBilling.get(billing) ?? 0) + 1)
  }
  const appTotal = MANAGEMENT_CATS.reduce((s, c) => s + pc[c].partConValue, 0)

  const periodFiltered = filterPartConRowsForPeriod(wrapped, '2026-06-01', '2026-12-31', new Set())
  assert(periodFiltered.length > 0, 'period filter should match Tata Date column')
  console.log('PART CON file:', path.basename(xlsxPath))
  console.log('Rows:', partConRows.length, '| rolled-up ₹ (mapped billing types only):', appTotal)
  if (unmappedBilling.size > 0) {
    console.log(
      'Excluded billing types (same as Hindi — not warranty management categories):',
      [...unmappedBilling.entries()].map(([k, n]) => `${k}×${n}`).join(', '),
    )
  }
  console.log('Period filter (no JC link, row dates only):', periodFiltered.length, 'rows kept')
  console.log(
    'By category:',
    MANAGEMENT_CATS.filter((c) => pc[c].partConValue > 0)
      .map((c) => `${c}: ${pc[c].partConJcs} JCs, ₹${pc[c].partConValue}`)
      .join(' | '),
  )
  console.log('PART CON acceptance harness: OK')
}

main()