#!/usr/bin/env node
/** Read-only: matched cards only — mail payment advice vs MAIN/GST/TDS ledger. Batched for pooler limits. */
import { readFileSync, writeFileSync } from 'fs'
import { resolve } from 'path'
import { spawnSync } from 'child_process'

function loadEnv() {
  for (const line of readFileSync(resolve(process.cwd(), '.env.local'), 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

function psql(sql) {
  const res = spawnSync(
    'psql',
    ['-h', process.env.SUPABASE_DB_HOST, '-U', process.env.SUPABASE_DB_USER, '-d', process.env.SUPABASE_DB_NAME, '-t', '-A', '-c', sql],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD }, maxBuffer: 80 * 1024 * 1024 },
  )
  if (res.status) throw new Error(res.stderr || res.stdout)
  return String(res.stdout ?? '').trim()
}

function psqlJson(sql) {
  const raw = psql(sql)
  return raw ? JSON.parse(raw) : null
}

loadEnv()

const cohortSql = `
SELECT coalesce(json_agg(row_to_json(x)), '[]'::json)
FROM (
  SELECT c.repair_card_id, pick.match_key::text AS match_key
  FROM (
    SELECT rc.id AS repair_card_id
    FROM bodyshop_repair_cards rc
    WHERE lower(coalesce(rc.overall_status, '')) NOT IN ('cancelled')
      AND NOT public.bodyshop_recon_card_is_cash_or_foc(rc.id)
  ) c
  CROSS JOIN LATERAL public.bodyshop_recon_pick_sync_claim_row_for_card(c.repair_card_id) AS pick
  JOIN insurance_recon_claim_status cs ON cs.match_key = pick.match_key
  WHERE pick.match_key IS NOT NULL
    AND cs.action_code IS DISTINCT FROM 'NO_CARD'
    AND public.bodyshop_recon_has_validated_payment_advice(pick.match_key)
    AND public.bodyshop_recon_auto_sync_identity_eligible(
      c.repair_card_id, pick.match_key, pick.match_confidence, pick.exception_codes
    )
    AND coalesce(public.insurance_recon_distinct_financial_claim_identities_for_card(c.repair_card_id), 0) = 1
  ORDER BY c.repair_card_id
) x`

console.error('Loading cohort…')
const cohort = psqlJson(cohortSql)
console.error('Cohort size', cohort.length)

const BATCH = 25
const rows = []

for (let i = 0; i < cohort.length; i += BATCH) {
  const slice = cohort.slice(i, i + BATCH)
  const ids = slice.map((r) => r.repair_card_id).join(',')
  const batchSql = `
SELECT coalesce(json_agg(row_to_json(g)), '[]'::json)
FROM (
  SELECT
    p.repair_card_id,
    p.match_key,
    cs.action_code,
    cs.match_confidence,
    round(coalesce(public.bodyshop_recon_scoped_advice_target(p.match_key, 'MAIN'), 0), 2)::float AS tgt_main,
    round(coalesce(public.bodyshop_recon_scoped_advice_target(p.match_key, 'GST'), 0), 2)::float AS tgt_gst,
    round(coalesce(public.bodyshop_recon_scoped_advice_target(p.match_key, 'TDS'), 0), 2)::float AS tgt_tds,
  round(coalesce(li.main_p, 0), 2)::float AS posted_main,
  round(coalesce(li.gst_p, 0), 2)::float AS posted_gst,
  round(coalesce(li.tds_p, 0), 2)::float AS posted_tds,
  round(coalesce(dl.target_do, 0), 2)::float AS target_do,
  public._bodyshop_insurance_recon_mail_claim_conflicts_card(p.match_key, p.repair_card_id) AS mail_claim_conflict
  FROM (VALUES ${slice.map((r) => `(${r.repair_card_id}, '${r.match_key.replace(/'/g, "''")}')`).join(',')})
    AS p(repair_card_id, match_key)
  JOIN insurance_recon_claim_status cs ON cs.match_key = p.match_key
  LEFT JOIN LATERAL public.bodyshop_recon_do_liability(p.match_key, p.repair_card_id) dl ON true
  LEFT JOIN LATERAL (
    SELECT
      sum(CASE WHEN l.component = 'MAIN' AND NOT l.is_reversed THEN l.amount ELSE 0 END) AS main_p,
      sum(CASE WHEN l.component = 'GST' AND NOT l.is_reversed THEN l.amount ELSE 0 END) AS gst_p,
      sum(CASE WHEN l.component = 'TDS' AND NOT l.is_reversed THEN l.amount ELSE 0 END) AS tds_p
    FROM bodyshop_settlement_lines l
    WHERE l.repair_card_id = p.repair_card_id AND l.party = 'insurance' AND l.line_type = 'do_component'
  ) li ON true
) g`
  const part = psqlJson(batchSql)
  rows.push(...part)
  console.error(`Batch ${i / BATCH + 1}/${Math.ceil(cohort.length / BATCH)} (${part.length} rows)`)
}

function classify(r) {
  const underMain = Math.max(0, r.tgt_main - r.posted_main)
  const overMain = Math.max(0, r.posted_main - r.tgt_main)
  const underGst = Math.max(0, r.tgt_gst - r.posted_gst)
  const underTds = Math.max(0, r.tgt_tds - r.posted_tds)
  const aligned =
    Math.abs(r.tgt_main - r.posted_main) <= 0.01 &&
    Math.abs(r.tgt_gst - r.posted_gst) <= 0.01 &&
    Math.abs(r.tgt_tds - r.posted_tds) <= 0.01
  let gapClass = 'other_mismatch'
  if (r.target_do <= 0.01) gapClass = 'unresolved_do_liability'
  else if (r.posted_main > r.tgt_main + 0.01) gapClass = 'overposted_main'
  else if (r.posted_gst > r.tgt_gst + 0.01) gapClass = 'overposted_gst'
  else if (r.posted_tds > r.tgt_tds + 0.01) gapClass = 'overposted_tds'
  else if (aligned) gapClass = 'aligned'
  else if (r.posted_main < r.tgt_main - 0.01 || r.posted_gst < r.tgt_gst - 0.01 || r.posted_tds < r.tgt_tds - 0.01)
    gapClass = 'underposted_component'

  const engineWouldAttempt =
    gapClass === 'underposted_component' &&
    r.target_do > 0.01 &&
    !r.mail_claim_conflict &&
    !(r.posted_main > r.tgt_main + 0.01)

  return {
    ...r,
    under_main: Math.round(underMain * 100) / 100,
    over_main: Math.round(overMain * 100) / 100,
    under_gst: Math.round(underGst * 100) / 100,
    under_tds: Math.round(underTds * 100) / 100,
    gap_class: gapClass,
    ledger_aligned: aligned,
    engine_would_attempt_align: engineWouldAttempt,
  }
}

const gaps = rows.map(classify)

const rollup = {
  matched_cards_with_validated_advice: gaps.length,
  ledger_aligned: gaps.filter((g) => g.ledger_aligned).length,
  underposted_any_component: gaps.filter((g) => g.gap_class === 'underposted_component').length,
  overposted_any: gaps.filter((g) => g.gap_class.startsWith('overposted')).length,
  unresolved_do_liability: gaps.filter((g) => g.gap_class === 'unresolved_do_liability').length,
  sum_under_main: gaps.reduce((s, g) => s + g.under_main, 0),
  sum_under_gst: gaps.reduce((s, g) => s + g.under_gst, 0),
  sum_under_tds: gaps.reduce((s, g) => s + g.under_tds, 0),
  sum_over_main: gaps.reduce((s, g) => s + g.over_main, 0),
  actionable_under_main_engine_eligible: gaps
    .filter((g) => g.gap_class === 'underposted_component' && g.engine_would_attempt_align)
    .reduce((s, g) => s + g.under_main, 0),
  actionable_under_main_engine_blocked: gaps
    .filter((g) => g.gap_class === 'underposted_component' && !g.engine_would_attempt_align)
    .reduce((s, g) => s + g.under_main, 0),
  count_post_missing_action: gaps.filter((g) => g.action_code === 'POST_MISSING').length,
  ingest_oauth_state: psqlJson(`SELECT get_insurance_recon_ingest_health()->'mcp_oauth_session_state'`),
}

const byGapClass = Object.entries(
  gaps.reduce((acc, g) => {
    const k = g.gap_class
    acc[k] = acc[k] || { gap_class: k, n: 0, under_main: 0, over_main: 0, under_gst: 0, under_tds: 0 }
    acc[k].n++
    acc[k].under_main += g.under_main
    acc[k].over_main += g.over_main
    acc[k].under_gst += g.under_gst
    acc[k].under_tds += g.under_tds
    return acc
  }, {}),
).map(([, v]) => ({ ...v, under_main: Math.round(v.under_main * 100) / 100 }))

const topDiscrepancies = gaps
  .filter((g) => !g.ledger_aligned)
  .sort((a, b) => b.under_main - a.under_main)
  .slice(0, 20)

// Dry-sync top 12 underposted engine-eligible
for (const g of topDiscrepancies.filter((x) => x.engine_would_attempt_align).slice(0, 12)) {
  const dry = psqlJson(
    `SELECT sync_bodyshop_insurance_recon_for_card(${g.repair_card_id}, true, false)::jsonb AS j`,
  )
  g.dry_outcome = dry?.outcome ?? dry?.j?.outcome
  g.dry_reason = dry?.reason ?? dry?.j?.reason
  if (typeof dry === 'object' && dry.outcome) {
    g.dry_outcome = dry.outcome
    g.dry_reason = dry.reason
  }
}

const report = {
  audited_at_ist: new Date().toISOString(),
  cohort_definition:
    'Single financial match key; pick_sync; validated payment advice; identity_eligible; excludes NO_CARD and cash/FOC',
  rollup,
  by_gap_class: byGapClass,
  top_discrepancies: topDiscrepancies,
}

const out = resolve(
  process.cwd(),
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-MATCHED-ADVICE-LEDGER-GAP-AUDIT_2026-12-21.json',
)
writeFileSync(out, JSON.stringify(report, null, 2))
console.log('Wrote', out)
console.log(JSON.stringify(rollup, null, 2))