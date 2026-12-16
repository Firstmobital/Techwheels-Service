#!/usr/bin/env node
/**
 * Merge chunked Supabase SQL export parts into warranty-hindi-dashboard-supabase-bundle.json
 *
 * Place chunk files as:
 *   docs/.../warranty-hindi-supabase-chunks/<table>_<offset>.json
 * Each file: JSON array of { branch, portal, source_row_data }
 *
 * Or pass --merge-dir
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CHUNK_DIR = path.join(
  ROOT,
  'docs/Implementation_plans/webversion/categories/warranty/evidence/warranty-hindi-supabase-chunks',
)
const OUT = path.join(
  ROOT,
  'docs/Implementation_plans/webversion/categories/warranty/evidence/warranty-hindi-dashboard-supabase-bundle.json',
)

const TABLES = [
  'warranty_wc_data',
  'warranty_fsb_data',
  'warranty_updation_claim_data',
  'warranty_goodwill_data',
  'warranty_amc_data',
  'warranty_pdi_claim_data',
  'warranty_part_wc_data',
]

function main() {
  const dir = process.argv[2] || CHUNK_DIR
  if (!fs.existsSync(dir)) {
    console.error('Missing chunk dir:', dir)
    process.exit(1)
  }
  const bundle = []
  for (const tableName of TABLES) {
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.startsWith(tableName + '_') && f.endsWith('.json'))
      .sort((a, b) => {
        const oa = parseInt(a.split('_').pop(), 10)
        const ob = parseInt(b.split('_').pop(), 10)
        return oa - ob
      })
    const rows = []
    for (const f of files) {
      const part = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))
      if (Array.isArray(part)) rows.push(...part)
    }
    if (rows.length) bundle.push({ tableName, rows })
    console.log(tableName, rows.length)
  }
  fs.writeFileSync(OUT, JSON.stringify(bundle))
  console.log('Wrote', OUT, 'tables', bundle.length, 'total rows', bundle.reduce((a, b) => a + b.rows.length, 0))
}

main()