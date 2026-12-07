#!/usr/bin/env node
/**
 * DBL-0171: capture before/after evidence + apply migration via Management API.
 */
import fs from 'fs/promises'
import path from 'path'
import { fileURLToPath } from 'url'
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')

function parseDotenv(content) {
  const out = {}
  for (const line of String(content ?? '').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const idx = trimmed.indexOf('=')
    if (idx <= 0) continue
    const key = trimmed.slice(0, idx).trim()
    let value = trimmed.slice(idx + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    out[key] = value
  }
  return out
}

async function loadEnv() {
  const merged = { ...process.env }
  for (const rel of ['.env.local', '.env']) {
    try {
      const text = await fs.readFile(path.join(repoRoot, rel), 'utf8')
      Object.assign(merged, parseDotenv(text))
    } catch {
      /* ignore */
    }
  }
  return merged
}

async function runSql(projectRef, token, sql, label) {
  const res = await fetch(`https://api.supabase.com/v1/projects/${projectRef}/database/query`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query: sql }),
  })
  const text = await res.text()
  let data
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = { raw: text }
  }
  if (!res.ok) {
    throw new Error(`${label} failed (${res.status}): ${JSON.stringify(data)}`)
  }
  return data
}

async function readSql(rel) {
  return fs.readFile(path.join(repoRoot, rel), 'utf8')
}

async function main() {
  const env = await loadEnv()
  const projectRef = env.SUPABASE_PROJECT_REF || 'jmdndcphkmaljhwgzqxq'
  const token = env.SUPABASE_MANAGEMENT_TOKEN || env.SUPABASE_ACCESS_TOKEN
  if (!token) throw new Error('SUPABASE_MANAGEMENT_TOKEN required')

  const evidencePath =
    'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP_INS_RECON_TRIGGER_LIFECYCLE_DBL_0171.json'

  const before = await runSql(
    projectRef,
    token,
    `WITH stale_p8 AS (
       SELECT count(*)::integer AS n
       FROM public.insurance_recon_managed_exceptions me
       JOIN public.insurance_recon_claim_status cs ON cs.match_key = me.match_key
       WHERE me.status = 'open'
         AND cs.action_code = 'OK'
         AND coalesce(cardinality(cs.exception_codes), 0) = 0
     )
     SELECT (SELECT n FROM stale_p8) AS stale_managed_exceptions_vs_ok_matcher, now() AS captured_at;`,
    'before evidence',
  )

  const migration = await readSql(
    'supabase/migrations/20261207270000_bodyshop_insurance_recon_trigger_lifecycle_DBL_0171.sql',
  )
  await runSql(projectRef, token, migration, 'DBL-0171 migration')

  for (const ver of ['20261207250000', '20261207260000', '20261207270000']) {
    await runSql(
      projectRef,
      token,
      `INSERT INTO supabase_migrations.schema_migrations (version)
       VALUES ('${ver}')
       ON CONFLICT DO NOTHING;`,
      `schema_migrations ${ver}`,
    )
  }

  const checks = await runSql(
    projectRef,
    token,
    await readSql('supabase/sql_checks/20261207270000_bodyshop_insurance_recon_trigger_lifecycle_checks.sql'),
    'structural checks',
  )

  const scheduleSql = `
    WITH cards AS (
      SELECT DISTINCT s.repair_card_id
      FROM public.bodyshop_settlements s
      JOIN public.insurance_recon_claim_status cs ON cs.repair_card_id = s.repair_card_id
      WHERE s.needs_accounts_review = true
        AND coalesce(s.accounts_review_flagged_by, '') = 'insurance_recon_auto'
        AND cs.action_code = 'OK'
        AND coalesce(cardinality(cs.exception_codes), 0) = 0
      LIMIT 25
    )
    SELECT repair_card_id,
           public.bodyshop_insurance_recon_schedule_card_recon(repair_card_id, NULL, true) AS result
    FROM cards;
  `
  let scheduled = null
  try {
    scheduled = await runSql(projectRef, token, scheduleSql, 'schedule sample clears')
  } catch (e) {
    scheduled = { error: String(e.message) }
  }

  const p8Hygiene = await runSql(
    projectRef,
    token,
    `UPDATE public.insurance_recon_managed_exceptions me
       SET status = 'resolved', resolved_at = now(), updated_at = now()
      FROM public.insurance_recon_claim_status cs
     WHERE me.match_key = cs.match_key
       AND me.status = 'open'
       AND cs.action_code = 'OK'
       AND coalesce(cardinality(cs.exception_codes), 0) = 0
       AND NOT (me.exception_code = ANY (coalesce(cs.exception_codes, '{}'::text[])));`,
    'P8 stale hygiene',
  )

  const after = await runSql(
    projectRef,
    token,
    await readSql('supabase/sql_checks/20261207270100_bodyshop_insurance_recon_lifecycle_e2e_evidence.sql'),
    'after evidence',
  )

  const payload = {
    dbl: 'DBL-0171',
    deployed_at: new Date().toISOString(),
    before,
    after,
    checks,
    schedule_sample: scheduled,
    p8_hygiene: p8Hygiene,
  }

  await fs.mkdir(path.dirname(path.join(repoRoot, evidencePath)), { recursive: true })
  await fs.writeFile(path.join(repoRoot, evidencePath), `${JSON.stringify(payload, null, 2)}\n`)
  console.log(`Wrote ${evidencePath}`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})