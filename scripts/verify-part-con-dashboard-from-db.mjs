#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PAGE = 4000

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

function psql(sql) {
  const res = spawnSync(
    'psql',
    ['-h', process.env.SUPABASE_DB_HOST, '-U', process.env.SUPABASE_DB_USER, '-d', 'postgres', '-t', '-A', '-c', sql],
    { env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD }, encoding: 'utf8', maxBuffer: 80 * 1024 * 1024 },
  )
  if (res.status !== 0) throw new Error(res.stderr || res.stdout)
  return res.stdout.trim()
}

loadEnv()
const total = Number(psql('SELECT COUNT(*) FROM warranty_part_con_data'))
const wrapped = []
for (let off = 0; off < total; off += PAGE) {
  const lines = psql(
    `SELECT source_row_data::text FROM warranty_part_con_data ORDER BY id LIMIT ${PAGE} OFFSET ${off}`,
  )
  if (!lines) continue
  for (const line of lines.split('\n')) {
    if (!line.trim()) continue
    wrapped.push({ source_row_data: JSON.parse(line) })
  }
  process.stdout.write(`Loaded ${wrapped.length} / ${total}\n`)
}

const { buildPartConByCategory } = await import('../src/lib/warranty/partConDashboard.ts')
const cats = ['Warranty', 'Updation', 'Goodwill', 'AMC']
const pc = buildPartConByCategory(wrapped, cats, new Set())
console.log('Dashboard aggregate from production DB:')
for (const c of cats) {
  console.log(`  ${c}: ${pc[c].partConJcs} JCs, ₹${pc[c].partConValue}`)
}