#!/usr/bin/env node
/**
 * Production verification snapshot for BODYSHOP-INS-RECON automation (DBL-0177).
 * Requires SUPABASE_DB_URL or .env.local management credentials (same as apply-sql-files).
 */
import fs from 'fs/promises'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')

const QUERIES = {
  action_linked_validated: `
    WITH linked AS (
      SELECT cs.*
      FROM public.insurance_recon_claim_status cs
      WHERE cs.repair_card_id IS NOT NULL
        AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
    )
    SELECT action_code, count(*)::int AS n
    FROM linked GROUP BY 1 ORDER BY n DESC`,
  no_card: `SELECT count(*)::int AS n FROM public.insurance_recon_claim_status WHERE action_code = 'NO_CARD'`,
  ref_missing: `
    SELECT count(*)::int AS n FROM public.insurance_recon_claim_status
    WHERE action_code = 'REF_MISSING' OR 'REF_MISSING' = ANY (coalesce(exception_codes, '{}'::text[]))`,
  multi_match_cards: `
    SELECT count(*)::int AS n FROM (
      SELECT repair_card_id FROM public.insurance_recon_claim_status
      WHERE repair_card_id IS NOT NULL
      GROUP BY repair_card_id HAVING count(DISTINCT match_key) > 1
    ) s`,
  icici_gst_mismatch: `
    SELECT count(*)::int AS n
    FROM public.insurance_recon_claim_status cs
    INNER JOIN public.bodyshop_repair_cards c ON c.id = cs.repair_card_id
    WHERE public.normalize_insurer_for_recon(
      (SELECT e.insurer FROM public.insurance_recon_events e WHERE e.match_key = cs.match_key LIMIT 1)
    ) = 'ICICI Lombard'
      AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
      AND cs.repair_card_id IS NOT NULL
      AND abs(
        coalesce(public.bodyshop_recon_scoped_advice_target(cs.match_key, 'GST'), 0)
        - public._bodyshop_insurance_recon_posted_component(cs.repair_card_id, 'GST')
      ) > 0.01`,
  managed_open: `
    SELECT exception_code, count(*)::int AS n
    FROM public.insurance_recon_managed_exceptions
    WHERE resolved_at IS NULL
    GROUP BY 1 ORDER BY n DESC LIMIT 15`,
}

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
        const k = t.slice(0, i).trim()
        let v = t.slice(i + 1).trim()
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
          v = v.slice(1, -1)
        }
        merged[k] ??= v
      }
    } catch {
      /* ignore */
    }
  }
  return merged
}

async function runQuery(poolerUrl, sql) {
  const { default: pg } = await import('pg')
  const client = new pg.Client({ connectionString: poolerUrl, ssl: { rejectUnauthorized: false } })
  await client.connect()
  try {
    const res = await client.query(sql)
    return res.rows
  } finally {
    await client.end()
  }
}

async function main() {
  const env = await loadEnv()
  const dbUrl = env.SUPABASE_DB_URL || env.DATABASE_URL
  if (!dbUrl) {
    console.error('Missing SUPABASE_DB_URL or DATABASE_URL')
    process.exit(1)
  }

  const snapshot = { at: new Date().toISOString(), metrics: {} }
  for (const [key, sql] of Object.entries(QUERIES)) {
    snapshot.metrics[key] = await runQuery(dbUrl, sql)
  }
  console.log(JSON.stringify(snapshot, null, 2))
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})