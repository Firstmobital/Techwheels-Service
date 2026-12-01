import XLSX from 'xlsx'
import { randomUUID } from 'crypto'
import fs from 'fs/promises'
import path from 'path'
import { fileURLToPath } from 'url'
import { spawnSync } from 'child_process'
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

async function runPsqlSqlFile(sql) {
  const env = { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD }
  const tmp = path.join('/tmp', `oem-complaint-seed-${Date.now()}.sql`)
  await fs.writeFile(tmp, sql, 'utf8')
  const args = [
    '-h', process.env.SUPABASE_DB_HOST,
    '-p', process.env.SUPABASE_DB_PORT || '5432',
    '-U', process.env.SUPABASE_DB_USER || 'postgres',
    '-d', process.env.SUPABASE_DB_NAME || 'postgres',
    '-v', 'ON_ERROR_STOP=1',
    '-f', tmp,
  ]
  const result = spawnSync('psql', args, { env, encoding: 'utf8' })
  await fs.unlink(tmp).catch(() => undefined)
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || `psql exited ${result.status}`)
  }
  return result.stdout
}

async function main() {
  await loadEnvFile()

  if (!process.env.SUPABASE_DB_HOST || !process.env.SUPABASE_DB_PASSWORD) {
    throw new Error('Missing SUPABASE_DB_HOST / SUPABASE_DB_PASSWORD in .env.local')
  }

  const filePath = process.argv[2] || '/Users/vkbin/Downloads/Complaint sheet.xlsx'
  const wb = XLSX.readFile(filePath)
  const sheet = wb.SheetNames[0]
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheet], { defval: '' })
  const headers = Object.keys(rows[0] ?? {})
  const mapped = mapTataOemComplaintHeaders(headers)
  if ('errors' in mapped) throw new Error(JSON.stringify(mapped.errors))

  const built = buildTataOemComplaintRows(rows, {
    fileName: filePath.split('/').pop() ?? 'complaints.xlsx',
    mapping: mapped.mapping,
  })

  const session = randomUUID()
  const fileName = filePath.split('/').pop() ?? 'complaints.xlsx'
  const chunkSize = 100

  for (let i = 0; i < built.rows.length; i += chunkSize) {
    const chunk = built.rows.slice(i, i + chunkSize)
    const payload = JSON.stringify(chunk).replace(/'/g, "''")
    const sql = `SELECT public.apply_tata_oem_complaint_import(
      '${session}'::uuid,
      '${fileName.replace(/'/g, "''")}',
      '${sheet.replace(/'/g, "''")}',
      'seed@techwheels.local',
      '${payload}'::jsonb,
      'seed-script',
      ${i === 0 ? built.skippedBlankRows : 0}
    );\n`
    const out = await runPsqlSqlFile(sql)
    console.log(`Rows ${i + 1}-${Math.min(i + chunk.length, built.rows.length)}:`, out.trim())
  }

  console.log(await runPsqlSqlFile('SELECT count(*)::int AS total FROM public.tata_oem_complaint_history;\n'))
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})