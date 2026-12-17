#!/usr/bin/env node
/** Compare production DB PART CON aggregates to local xlsx acceptance harness. */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function loadEnvLocal() {
  const envPath = path.join(ROOT, '.env.local')
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const i = t.indexOf('=')
    if (i < 0) continue
    const k = t.slice(0, i)
    let v = t.slice(i + 1).trim()
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
    if (!process.env[k]) process.env[k] = v
  }
}

function psql(sql) {
  const res = spawnSync(
    'psql',
    ['-h', process.env.SUPABASE_DB_HOST, '-p', process.env.SUPABASE_DB_PORT || '5432', '-U', process.env.SUPABASE_DB_USER, '-d', process.env.SUPABASE_DB_NAME || 'postgres', '-t', '-A', '-c', sql],
    { env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD }, encoding: 'utf8' },
  )
  if (res.status !== 0) throw new Error(res.stderr || res.stdout)
  return res.stdout.trim()
}

loadEnvLocal()
const count = psql('SELECT COUNT(*) FROM warranty_part_con_data')
console.log('DB rows:', count)

spawnSync('npm', ['run', 'test:warranty-part-con-acceptance'], { cwd: ROOT, stdio: 'inherit', shell: true })

const billingSql = `
SELECT source_row_data->>'billing_type' AS b,
  ROUND(SUM(
    COALESCE(NULLIF(regexp_replace(source_row_data->>'value', '[^0-9.-]', '', 'g'), '')::numeric, 0)
    + COALESCE(NULLIF(regexp_replace(source_row_data->>'tax_amount_after_discount', '[^0-9.-]', '', 'g'), '')::numeric, 0)
  ))::bigint AS amt
FROM warranty_part_con_data
WHERE source_row_data->>'billing_type' IN ('Warranty','Updation','Goodwill','TMPCAMC','AMC','EXTDWAR','Part Warranty')
GROUP BY 1 ORDER BY 1;
`
console.log('Production billing rollup:\n' + psql(billingSql))