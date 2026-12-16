#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function loadEnv() {
  for (const line of fs.readFileSync(path.join(ROOT, '.env.local'), 'utf8').split('\n')) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const i = t.indexOf('=')
    if (i < 0) continue
    let v = t.slice(i + 1).trim()
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
    process.env[t.slice(0, i)] = v
  }
}

function psqlJson(sql) {
  const res = spawnSync(
    'psql',
    ['-h', process.env.SUPABASE_DB_HOST, '-U', process.env.SUPABASE_DB_USER, '-d', 'postgres', '-t', '-A', '-c', sql],
    { env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD }, encoding: 'utf8', maxBuffer: 80 * 1024 * 1024 },
  )
  if (res.status !== 0) throw new Error(res.stderr || res.stdout)
  return JSON.parse(res.stdout.trim() || '[]')
}

loadEnv()
const rows = psqlJson(
  `SELECT json_agg(json_build_object('source_row_data', source_row_data))::text FROM warranty_part_con_data`,
)
const wrapped = rows[0].json_agg.map((r) => ({ source_row_data: r.source_row_data }))

const { buildPartConByCategory } = await import('../src/lib/warranty/partConDashboard.ts')
const cats = ['Warranty', 'Updation', 'Goodwill', 'AMC']
const pc = buildPartConByCategory(wrapped, cats, new Set())
console.log('Dashboard aggregate from production DB:')
for (const c of cats) {
  console.log(`  ${c}: ${pc[c].partConJcs} JCs, ₹${pc[c].partConValue}`)
}