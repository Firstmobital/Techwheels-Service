/**
 * Production verification: WC import uses the same upsert path as ImportPage (authenticated).
 * Run: ACCESS_TOKEN=... npx tsx scripts/warranty-wc-prod-verify.ts [wc.csv]
 */
import fs from 'node:fs'
import * as XLSX from 'xlsx'
import { createClient } from '@supabase/supabase-js'
import {
  dedupeRowsForOnConflict,
  validateWcRowsForSlot,
  wcSourceRowHash,
} from '../src/lib/warranty/wcImport'
import { normalizeWarrantyRow } from '../src/lib/warranty/pdiImport'

const CHUNK = 500
const ON_CONFLICT = 'branch,portal,source_row_hash'
const filePath =
  process.argv[2] ??
  '/Users/vkbin/.cursor/projects/Users-vkbin-Techwheels-Service/attachments/c0bc979f-b815-4c9b-9057-cc7f184a6fb5/output__3___3_.csv'

function parseWcFile(path: string): Record<string, unknown>[] {
  const data = new Uint8Array(fs.readFileSync(path))
  const le = data.length >= 2 && data[0] === 0xff && data[1] === 0xfe
  const text = new TextDecoder(le ? 'utf-16le' : undefined).decode(data).replace(/^\uFEFF/, '')
  const wb = XLSX.read(text, { type: 'string', raw: true, dense: true, FS: text.includes('\t') ? '\t' : ',' })
  return XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]!]!, { defval: '' })
}

async function upsertBatch(
  client: ReturnType<typeof createClient>,
  rows: Record<string, unknown>[],
): Promise<void> {
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = dedupeRowsForOnConflict(rows.slice(i, i + CHUNK), ON_CONFLICT)
    const { error } = await client.from('warranty_wc_data').upsert(chunk, { onConflict: ON_CONFLICT })
    if (error) throw new Error(error.message)
  }
}

async function main() {
  const url = process.env.VITE_SUPABASE_URL
  const anon = process.env.VITE_SUPABASE_ANON_KEY
  const token = process.env.ACCESS_TOKEN
  if (!url || !anon || !token) {
    console.error('Need VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, ACCESS_TOKEN')
    process.exit(1)
  }

  const client = createClient(url, anon, {
    global: { headers: { Authorization: `Bearer ${token}` } },
  })

  const rawRows = parseWcFile(filePath)
  const slot = 'Sitapura PV' as const
  const slotCheck = validateWcRowsForSlot(rawRows, slot)
  if (!slotCheck.ok) throw new Error('Slot validation failed')

  const built = rawRows.map((raw, idx) => {
    const sourceRowData = normalizeWarrantyRow(raw)
    return {
      branch: 'Sitapura',
      location: 'Sitapura',
      portal: 'PV',
      source_row_number: idx + 2,
      source_file_name: 'output__3___3_.csv',
      source_row_hash: wcSourceRowHash(sourceRowData),
      source_row_data: sourceRowData,
    }
  })

  const siblingBefore: Record<string, number> = {}
  for (const t of ['warranty_part_wc_data', 'warranty_claim_settlement_report_data', 'warranty_fsb_data']) {
    const { count } = await client.from(t).select('*', { count: 'exact', head: true })
    siblingBefore[t] = count ?? -1
  }

  const { count: wcBefore } = await client.from('warranty_wc_data').select('*', { count: 'exact', head: true })
  const { count: fileBefore } = await client
    .from('warranty_wc_data')
    .select('*', { count: 'exact', head: true })
    .eq('source_file_name', 'output__3___3_.csv')

  await upsertBatch(client, built)
  const { count: wcMid } = await client.from('warranty_wc_data').select('*', { count: 'exact', head: true })
  const { count: fileMid } = await client
    .from('warranty_wc_data')
    .select('*', { count: 'exact', head: true })
    .eq('source_file_name', 'output__3___3_.csv')

  await upsertBatch(client, built)
  const { count: wcAfter } = await client.from('warranty_wc_data').select('*', { count: 'exact', head: true })
  const { count: fileAfter } = await client
    .from('warranty_wc_data')
    .select('*', { count: 'exact', head: true })
    .eq('source_file_name', 'output__3___3_.csv')

  const siblingAfter: Record<string, number> = {}
  for (const t of Object.keys(siblingBefore)) {
    const { count } = await client.from(t).select('*', { count: 'exact', head: true })
    siblingAfter[t] = count ?? -1
  }

  const { data: meta } = await client
    .from('import_metadata')
    .select('last_updated_at')
    .eq('table_name', 'warranty_wc_data')
    .maybeSingle()

  console.log(
    JSON.stringify(
      {
        fileRowsParsed: rawRows.length,
        duplicateHashesInFile: slotCheck.duplicateHashesInFile,
        wcTotal: { before: wcBefore, afterFirst: wcMid, afterSecond: wcAfter },
        fileRows: { before: fileBefore, afterFirst: fileMid, afterSecond: fileAfter },
        siblingTablesUnchanged: Object.fromEntries(
          Object.keys(siblingBefore).map((k) => [k, siblingBefore[k] === siblingAfter[k]]),
        ),
        importMetadata: meta?.last_updated_at ?? null,
      },
      null,
      2,
    ),
  )
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})