#!/usr/bin/env node
/**
 * Build single-file Tata Warranty Claim Dashboard (Hindi/Hinglish).
 *
 * Usage:
 *   node scripts/build-tata-warranty-claim-dashboard-hindi.mjs
 *   WCD_DOWNLOADS=/path/to/files node scripts/build-tata-warranty-claim-dashboard-hindi.mjs
 *
 * Optional: place supabase export JSON at
 *   docs/.../warranty-hindi-dashboard-supabase-bundle.json
 * (array of { tableName, rows: [{ branch, portal, source_row_data }] })
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import XLSX from 'xlsx'
import {
  buildDashboardModel,
  readUtf16Buffer,
  parseDmsUtf16Tsv,
} from './warranty-hindi-dashboard-engine.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const OUT_HTML = path.join(
  ROOT,
  'docs/Implementation_plans/webversion/categories/warranty/evidence/Tata-Warranty-Claim-Dashboard-Hindi.html',
)
const OUT_DATA = path.join(
  ROOT,
  'docs/Implementation_plans/webversion/categories/warranty/evidence/Tata-Warranty-Claim-Dashboard-Hindi.data.json',
)
const MAX_INLINE_BYTES = 8 * 1024 * 1024
const CANCELLED_JSON = path.join(
  ROOT,
  'docs/Implementation_plans/webversion/categories/warranty/evidence/warranty-hindi-dashboard-cancelled-jcs.json',
)
const SUPABASE_BUNDLE = path.join(
  ROOT,
  'docs/Implementation_plans/webversion/categories/warranty/evidence/warranty-hindi-dashboard-supabase-bundle.json',
)
const UI_SHELL = path.join(__dirname, 'warranty-hindi-dashboard-ui.html')

const DOWNLOADS = process.env.WCD_DOWNLOADS || path.join(process.env.HOME || '', 'Downloads')

function readIfExists(p) {
  try {
    return fs.readFileSync(p)
  } catch {
    return null
  }
}

function loadXlsxRows(p) {
  const wb = XLSX.readFile(p)
  const name = wb.SheetNames[0]
  return XLSX.utils.sheet_to_json(wb.Sheets[name], { defval: '' })
}

function loadUtf16Dms(p) {
  const buf = readIfExists(p)
  if (!buf) return []
  return parseDmsUtf16Tsv(readUtf16Buffer(buf)).rows
}

function pickLatest(globPrefix) {
  const files = fs.readdirSync(DOWNLOADS).filter((f) => f.includes(globPrefix))
  if (!files.length) return null
  files.sort()
  return path.join(DOWNLOADS, files[files.length - 1])
}

function main() {
  const sourcesMeta = {}
  const dmsRows = []

  const fsbDms = path.join(DOWNLOADS, 'output - 2026-12-12T113419.691.csv')
  if (fs.existsSync(fsbDms)) {
    dmsRows.push(...loadUtf16Dms(fsbDms))
    sourcesMeta.fsbDms = path.basename(fsbDms)
  }

  const gstPv = path.join(DOWNLOADS, 'Claim-Settlement-Report PV.xls')
  const gstEv = path.join(DOWNLOADS, 'Claim-Settlement-Report EV.xls')
  const settlementRows = []
  if (fs.existsSync(gstPv)) {
    settlementRows.push(...loadXlsxRows(gstPv))
    sourcesMeta.gstPv = path.basename(gstPv)
  }
  if (fs.existsSync(gstEv)) {
    settlementRows.push(...loadXlsxRows(gstEv))
    sourcesMeta.gstEv = path.basename(gstEv)
  }

  const fsbSettle = path.join(DOWNLOADS, 'FSB-Settlement-Report (1).xls')
  const fsbSettlementRows = fs.existsSync(fsbSettle) ? loadXlsxRows(fsbSettle) : []
  if (fsbSettlementRows.length) sourcesMeta.fsbSettlement = path.basename(fsbSettle)

  const partCon = pickLatest('PART CON')
  const partConRows = partCon ? loadXlsxRows(partCon) : []
  if (partCon) sourcesMeta.partCon = path.basename(partCon)

  const revenuePath = path.join(DOWNLOADS, 'JC Revenue Report for PSF.csv')
  let revenueRows = []
  if (fs.existsSync(revenuePath)) {
    const text = fs.readFileSync(revenuePath, 'utf8').replace(/^\uFEFF/, '')
    const lines = text.split(/\r?\n/).filter(Boolean)
    const headers = lines[0].split(',')
    revenueRows = lines.slice(1).map((line) => {
      const cols = line.split(',')
      const o = {}
      headers.forEach((h, i) => {
        o[h.trim()] = cols[i] ?? ''
      })
      return o
    })
    sourcesMeta.revenue = path.basename(revenuePath)
  }

  let cancelledJcs = []
  if (fs.existsSync(CANCELLED_JSON)) {
    cancelledJcs = JSON.parse(fs.readFileSync(CANCELLED_JSON, 'utf8'))
  }
  if (process.env.CANCELLED_JCS_SQL_OUTPUT) {
    cancelledJcs = JSON.parse(process.env.CANCELLED_JCS_SQL_OUTPUT)
  }

  let supabaseBundles = []
  if (fs.existsSync(SUPABASE_BUNDLE)) {
    supabaseBundles = JSON.parse(fs.readFileSync(SUPABASE_BUNDLE, 'utf8'))
    sourcesMeta.supabaseBundle = path.basename(SUPABASE_BUNDLE)
  }

  const model = buildDashboardModel({
    cancelledJcs,
    dmsRows,
    settlementRows,
    fsbSettlementRows,
    partConRows,
    revenueRows,
    supabaseBundles,
    sourcesMeta,
  })

  const engineSrc = fs.readFileSync(path.join(__dirname, 'warranty-hindi-dashboard-engine.mjs'), 'utf8')
  const browserEngine = engineSrc
    .replace(/^export const /gm, 'const ')
    .replace(/^export function /gm, 'function ')
    .replace(/^export \{[\s\S]*?\}\s*;?\s*$/m, '')

  let ui = fs.readFileSync(UI_SHELL, 'utf8')
  const dataJson = JSON.stringify(model)
  ui = ui.replace('/*__INLINE_ENGINE__*/', browserEngine)
  let dataBoot
  if (Buffer.byteLength(dataJson, 'utf8') > MAX_INLINE_BYTES) {
    fs.writeFileSync(OUT_DATA, dataJson, 'utf8')
    dataBoot = `window.__WCD_DATA_URL__ = ${JSON.stringify(path.basename(OUT_DATA))}; window.__WCD_INITIAL__ = null;`
    console.log('Wrote external data', OUT_DATA, (Buffer.byteLength(dataJson, 'utf8') / 1024 / 1024).toFixed(1), 'MB')
  } else {
    dataBoot = `window.__WCD_INITIAL__ = ${dataJson};`
  }
  ui = ui.replace('/*__EMBEDDED_DATA__*/', dataBoot)

  fs.mkdirSync(path.dirname(OUT_HTML), { recursive: true })
  fs.writeFileSync(OUT_HTML, ui, 'utf8')
  console.log('Wrote', OUT_HTML)
  console.log('Claims:', model.claimCount, 'Unique JCs:', model.uniqueJcCount, 'Cancelled JCs excluded:', model.cancelledJcCount)
  console.log('Sources:', sourcesMeta)
  console.log('Open: npm run serve:warranty-hindi-dashboard → http://localhost:8765/Tata-Warranty-Claim-Dashboard-Hindi.html')
  console.log('Or file:// HTML + Upload tab → Pre-built .data.json')
  if (!supabaseBundles.length) {
    console.log('Note: Add Supabase bundle at', SUPABASE_BUNDLE, 'for full WC/AMC/Updation parity, or upload via dashboard UI.')
  }
}

main()