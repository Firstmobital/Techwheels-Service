#!/usr/bin/env node
/**
 * DBL-0274 — Refresh matcher + live sync for mailbox source_facts advice cohort (Dec 10+).
 */
import { spawnSync } from 'child_process'
import { existsSync, readFileSync, writeFileSync } from 'fs'
import { resolve } from 'path'

const REPORT = resolve(
  process.cwd(),
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-DBL_0274_RECOVERY_REPORT.json',
)

function loadEnv() {
  const p = resolve(process.cwd(), '.env.local')
  if (!existsSync(p)) return
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

loadEnv()

function psql(sql, { soft = false } = {}) {
  const res = spawnSync(
    'psql',
    [
      '-h',
      process.env.SUPABASE_DB_HOST,
      '-U',
      process.env.SUPABASE_DB_USER,
      '-d',
      process.env.SUPABASE_DB_NAME,
      '-t',
      '-A',
      '-c',
      sql,
    ],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD } },
  )
  if (res.status !== 0) {
    const err = new Error(res.stderr || res.stdout)
    if (soft) return { ok: false, error: String(err.message).trim() }
    throw err
  }
  return String(res.stdout ?? '').trim()
}

const keysRaw = psql(`
SELECT coalesce(jsonb_agg(k ORDER BY k), '[]'::jsonb)
FROM (
  SELECT DISTINCT e.match_key AS k
  FROM public.insurance_recon_events e
  WHERE e.effective_status = 'active'
    AND e.ingested_at >= '2026-12-10'
    AND e.match_key IS NOT NULL
    AND lower(btrim(coalesce(e.evidence_type, ''))) IN (
      'bank_payee_advice', 'bank_payment_advice', 'insurer_payment_advice', 'payment_advisory'
    )
    AND jsonb_typeof(e.payload #> '{extracted_payment,source_facts}') = 'object'
) s;
`)

const keys = JSON.parse(keysRaw || '[]')
const report = { at: new Date().toISOString(), keys: keys.length, drain_runs: 0 }

psql(`
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT DISTINCT cs.repair_card_id AS cid, cs.match_key AS mk
    FROM public.insurance_recon_events e
    JOIN public.insurance_recon_claim_status cs ON cs.match_key = e.match_key
    WHERE e.effective_status = 'active'
      AND e.ingested_at >= '2026-12-10'
      AND cs.repair_card_id IS NOT NULL
      AND public.bodyshop_recon_has_validated_payment_advice(cs.match_key)
      AND jsonb_typeof(e.payload #> '{extracted_payment,source_facts}') = 'object'
  LOOP
    PERFORM public.insurance_recon_enqueue_deferred_card_sync(r.cid, r.mk, 'dbl_0274_recovery');
  END LOOP;
END $$;
`)

report.drain_errors = []
for (let drain = 0; drain < 20; drain++) {
  const out = psql(`SELECT public.insurance_recon_drain_deferred_card_sync(25, 300000)::text;`, {
    soft: true,
  })
  report.drain_runs = (report.drain_runs ?? 0) + 1
  if (out && typeof out === 'object' && !out.ok) {
    report.drain_errors.push(out.error)
    break
  }
  const remaining = out ? Number(JSON.parse(out).remaining ?? 0) : 0
  if (remaining <= 0) break
}

report.validation = JSON.parse(
  psql(`
SELECT jsonb_build_object(
  'unvalidated_money', (SELECT count(*) FROM insurance_recon_claim_status cs
    WHERE cs.repair_card_id IS NOT NULL
      AND public.insurance_recon_match_has_mailbox_advice_money_facts(cs.match_key)
      AND NOT public.bodyshop_recon_has_validated_payment_advice(cs.match_key)),
  'deferred_pending', (SELECT count(*) FROM insurance_recon_deferred_card_sync_queue WHERE completed_at IS NULL),
  'semantics_revision', public.insurance_recon_mailbox_capture_semantics_revision()
)::text;
`) || '{}',
)

writeFileSync(REPORT, `${JSON.stringify(report, null, 2)}\n`)
console.log('DBL-0274 recovery written:', REPORT, 'keys', keys.length)