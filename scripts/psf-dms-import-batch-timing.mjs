#!/usr/bin/env node
/**
 * Smoke: run_psf_revenue_dms_import_batch timing on production (idempotent upsert).
 */
import { createClient } from '@supabase/supabase-js'
import fs from 'fs/promises'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')

async function loadEnv() {
  const merged = { ...process.env }
  for (const rel of ['.env.local', '.env']) {
    try {
      const text = await fs.readFile(path.join(repoRoot, rel), 'utf8')
      for (const line of text.split('\n')) {
        const t = line.trim()
        if (!t || t.startsWith('#')) continue
        const i = t.indexOf('=')
        if (i <= 0) continue
        merged[t.slice(0, i).trim()] = t.slice(i + 1).trim().replace(/^["']|["']$/g, '')
      }
    } catch {
      /* ignore */
    }
  }
  return merged
}

const env = await loadEnv()
const url = env.VITE_SUPABASE_URL
const key = env.VITE_SUPABASE_SERVICE_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY
if (!url || !key) {
  console.error('Missing Supabase URL / service key')
  process.exit(1)
}

const supabase = createClient(url, key)

const { data: row, error: selErr } = await supabase
  .from('psf_revenue_dms')
  .select('*')
  .limit(1)
  .single()

if (selErr || !row) {
  console.error('No sample row', selErr)
  process.exit(1)
}

const payload = [{ ...row, id: undefined, created_at: undefined, updated_at: undefined }]
const t0 = performance.now()
const { data, error } = await supabase.rpc('run_psf_revenue_dms_import_batch', {
  p_rows: payload,
  p_sync_job_cards: false,
})
const ms = Math.round(performance.now() - t0)

if (error) {
  console.error('RPC failed', error.message, `${ms}ms`)
  process.exit(1)
}

console.log(JSON.stringify({ elapsed_ms: ms, result: data, rows_in_payload: 1 }, null, 2))