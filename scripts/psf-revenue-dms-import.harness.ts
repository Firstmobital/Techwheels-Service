/**
 * PSF Revenue DMS import reliability harness (parser + optional live RPC smoke).
 * Run: npx tsx scripts/psf-revenue-dms-import.harness.ts
 */
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import {
  buildPsfRevenueDmsInsertRow,
  mapPsfRevenueDmsHeaders,
  parsePsfRevenueDmsNumericValue,
} from '../src/lib/psfRevenueDmsColumnMapper.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg)
}

function eq(actual: number | null, expected: number | null, label: string): void {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${expected}, got ${actual}`)
  }
}

console.log('PSF Revenue DMS harness — numeric parser')
eq(parsePsfRevenueDmsNumericValue('Rs.230.00', 't'), 230, 'Rs.230.00')
eq(parsePsfRevenueDmsNumericValue('(Rs.230.00)', 't'), -230, '(Rs.230.00)')
eq(parsePsfRevenueDmsNumericValue('Rs.2,406.35', 't'), 2406.35, 'Rs.2,406.35')
eq(parsePsfRevenueDmsNumericValue('(Rs.2,406.35)', 't'), -2406.35, '(Rs.2,406.35)')
eq(parsePsfRevenueDmsNumericValue('', 't'), null, 'blank')
eq(parsePsfRevenueDmsNumericValue('Rs.0.00', 't'), 0, 'zero')
eq(parsePsfRevenueDmsNumericValue('12.5%', 't'), 12.5, 'percent')

let threw = false
try {
  parsePsfRevenueDmsNumericValue('(Rs.abc)', 't')
} catch {
  threw = true
}
assert(threw, 'malformed should throw')

const samplePath =
  '/Users/vkbin/.cursor/projects/Users-vkbin-Techwheels-Service/attachments/275f7809-885a-4902-9ac5-b2888f766c9b/output_-_2026-12-13T131617.071__1_.csv'

/** Row 38 from the Dec 13 failing file (cancelled invoice, accounting parentheses). */
const cancelledInvoiceRow: Record<string, unknown> = {
  'Invoice #': 'IFSTKQ2627002166',
  'Invoice Date': '09/12/2026',
  'Invoice Status': 'Cancelled',
  'Final Labour Invoice Amount': '(Rs.230.00)',
  'Final Spares Invoice Amount': 'Rs.100.00',
  'Final Consolidated Invoice Amount': '(Rs.130.00)',
  'Order #': 'JC-FstMbl-FQ7-2627-002161',
  'Service Tax': '(Rs.23.00)',
  'Education Cess': '(Rs.0.69)',
}

const mapping = mapPsfRevenueDmsHeaders(Object.keys(cancelledInvoiceRow))
const built = buildPsfRevenueDmsInsertRow(cancelledInvoiceRow, 'Sitapura', mapping, 38)
assert(built.errors.length === 0, `cancelled row: ${built.errors.map((e) => e.error).join('; ')}`)
assert(built.row != null, 'cancelled row should build')
eq(built.row!.final_labour_amount as number, -230, 'cancelled labour')
eq(built.row!.total_invoice_amount as number, -130, 'cancelled consolidated')
eq(built.row!.service_tax as number, -23, 'cancelled service tax')
console.log('OK: synthetic cancelled accounting row (Dec 13 failure pattern)')

if (fs.existsSync(samplePath)) {
  console.log(`Original sample present on disk: ${path.basename(samplePath)} (UTF-16; parsed in app via ImportPage)`)
} else {
  console.log('Original Dec 13 CSV not on disk in harness environment; synthetic row used.')
}

console.log('PSF Revenue DMS harness — all checks passed')