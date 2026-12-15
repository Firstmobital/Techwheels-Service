/**
 * WC import regression harness (duplicate rows in one upsert batch, slot validation, headers).
 * Run: npx tsx scripts/warranty-wc-import.harness.ts [path-to-wc.csv]
 */
import fs from 'node:fs'
import {
  dedupeRowsForOnConflict,
  formatWcSlotMismatchError,
  validateWcParsedHeaders,
  validateWcRowsForSlot,
  wcSourceRowHash,
} from '../src/lib/warranty/wcImport'
import { normalizeWarrantyRow } from '../src/lib/warranty/pdiImport'
import * as XLSX from 'xlsx'

function parseTataWcCsv(path: string): Record<string, unknown>[] {
  const data = new Uint8Array(fs.readFileSync(path))
  const le = data.length >= 2 && data[0] === 0xff && data[1] === 0xfe
  const text = new TextDecoder(le ? 'utf-16le' : undefined).decode(data).replace(/^\uFEFF/, '')
  const wb = XLSX.read(text, { type: 'string', raw: true, dense: true, FS: text.includes('\t') ? '\t' : ',' })
  const ws = wb.Sheets[wb.SheetNames[0]!]!
  return XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: '' })
}

const samplePath =
  process.argv[2] ??
  '/Users/vkbin/.cursor/projects/Users-vkbin-Techwheels-Service/attachments/c0bc979f-b815-4c9b-9057-cc7f184a6fb5/output__3___3_.csv'

if (!fs.existsSync(samplePath)) {
  console.error('Sample file not found:', samplePath)
  process.exit(1)
}

const rows = parseTataWcCsv(samplePath)
const headers = validateWcParsedHeaders(rows[0])
if (!headers.ok) {
  console.error('FAIL headers:', headers.message)
  process.exit(1)
}
console.log('OK headers for', rows.length, 'rows')

const slotOk = validateWcRowsForSlot(rows, 'Sitapura PV')
if (!slotOk.ok) {
  console.error('FAIL slot Sitapura PV:', formatWcSlotMismatchError('Sitapura PV', 'sample', slotOk.mismatchRows))
  process.exit(1)
}
console.log('OK slot Sitapura PV; duplicate identity rows in file:', slotOk.duplicateHashesInFile)

const wrongEv = validateWcRowsForSlot(rows, 'Sitapura EV')
if (wrongEv.ok) {
  console.error('FAIL expected Sitapura EV slot to reject PV dealer file')
  process.exit(1)
}
console.log('OK rejects Sitapura EV slot for PV file')

const built = rows.map((raw, idx) => {
  const sourceRowData = normalizeWarrantyRow(raw)
  return {
    branch: 'Sitapura',
    location: 'Sitapura',
    portal: 'PV',
    source_row_number: idx + 2,
    source_file_name: 'harness.csv',
    source_row_hash: wcSourceRowHash(sourceRowData),
    source_row_data: sourceRowData,
  }
})

const chunk = built.slice(0, 500)
const deduped = dedupeRowsForOnConflict(chunk, 'branch,portal,source_row_hash')
if (deduped.length >= chunk.length && slotOk.duplicateHashesInFile > 0) {
  console.error('FAIL dedupe should collapse duplicate hashes in chunk')
  process.exit(1)
}
console.log('OK dedupe batch', chunk.length, '→', deduped.length, 'rows')

console.log('All WC harness checks passed.')