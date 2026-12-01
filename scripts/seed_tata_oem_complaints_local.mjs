import { createClient } from '@supabase/supabase-js'
import XLSX from 'xlsx'
import { randomUUID } from 'crypto'
import fs from 'fs/promises'
import path from 'path'
import { fileURLToPath } from 'url'
import {
  mapTataOemComplaintHeaders,
  buildTataOemComplaintRows,
} from '../src/lib/tataOemComplaintColumnMapper.ts'

async function loadEnvFile() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  for (const name of ['.env.local', '.env']) {
    try {
      const text = await fs.readFile(path.join(root, name), 'utf8')
      for (const line of text.split('\n')) {
        const t = line.trim()
        if (!t || t.startsWith('#')) continue
        const i = t.indexOf('=')
        if (i <= 0) continue
        const k = t.slice(0, i).trim()
        let v = t.slice(i + 1).trim()
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
          v = v.slice(1, -1)
        }
        if (!process.env[k]) process.env[k] = v
      }
    } catch {
      /* ignore */
    }
  }
}

async function main() {
  await loadEnvFile()
  const url = process.env.SUPABASE_URL
    || process.env.VITE_SUPABASE_URL
    || 'http://127.0.0.1:54321'
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_SERVICE_KEY
  if (!key) {
    throw new Error('Set SUPABASE_SERVICE_ROLE_KEY')
  }

  const filePath = process.argv[2] || '/Users/vkbin/Downloads/Complaint sheet.xlsx'
  const sb = createClient(url, key)
  const wb = XLSX.readFile(filePath)
  const sheet = wb.SheetNames[0]
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheet], { defval: '' })
  const headers = Object.keys(rows[0] ?? {})
  const mapped = mapTataOemComplaintHeaders(headers)
  if ('errors' in mapped) {
    throw new Error(JSON.stringify(mapped.errors))
  }
  const built = buildTataOemComplaintRows(rows, {
    fileName: filePath.split('/').pop() ?? 'complaints.xlsx',
    mapping: mapped.mapping,
  })

  const session = randomUUID()
  const { data, error } = await sb.rpc('apply_tata_oem_complaint_import', {
    p_upload_session_id: session,
    p_file_name: filePath.split('/').pop() ?? 'complaints.xlsx',
    p_sheet_name: sheet,
    p_uploaded_by_email: process.env.SEED_EMAIL || 'seed@techwheels.local',
    p_rows: built.rows,
    p_file_hash: 'seed-script',
    p_skipped_blank_rows: built.skippedBlankRows,
  })

  if (error) {
    console.error('Import RPC failed:', error.message)
    process.exit(1)
  }

  console.log('Import result:', data)

  const { count, error: countErr } = await sb
    .from('tata_oem_complaint_history')
    .select('id', { count: 'exact', head: true })
  if (countErr) console.warn('Count error:', countErr.message)
  else console.log('tata_oem_complaint_history rows:', count)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})