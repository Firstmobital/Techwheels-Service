#!/usr/bin/env node
/** Deep audit: 145 discrepant matched cards (no NO_CARD). Read-only. */
import { readFileSync, writeFileSync } from 'fs'
import { resolve } from 'path'
import { spawnSync } from 'child_process'

function loadEnv() {
  for (const line of readFileSync(resolve(process.cwd(), '.env.local'), 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

function psqlJson(sql) {
  const res = spawnSync(
    'psql',
    ['-h', process.env.SUPABASE_DB_HOST, '-U', process.env.SUPABASE_DB_USER, '-d', process.env.SUPABASE_DB_NAME, '-t', '-A', '-c', sql],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: process.env.SUPABASE_DB_PASSWORD }, maxBuffer: 120 * 1024 * 1024 },
  )
  if (res.status) throw new Error(res.stderr || res.stdout)
  const raw = String(res.stdout ?? '').trim()
  return raw ? JSON.parse(raw) : null
}

loadEnv()

const prev = JSON.parse(
  readFileSync(
    resolve(
      process.cwd(),
      'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-MATCHED-ADVICE-LEDGER-GAP-AUDIT_2026-12-21.json',
    ),
    'utf8',
  ),
)

// Rebuild full cohort gaps (same as ledger-gap script logic) — use stored rollup only; load cohort list
console.error('Loading cohort…')
const cohort = psqlJson(`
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
) x`)

function classify(r) {
  const underMain = Math.max(0, r.tgt_main - r.posted_main)
  const overMain = Math.max(0, r.posted_main - r.tgt_main)
  const underGst = Math.max(0, r.tgt_gst - r.posted_gst)
  const underTds = Math.max(0, r.tgt_tds - r.posted_tds)
  const overGst = Math.max(0, r.posted_gst - r.tgt_gst)
  const overTds = Math.max(0, r.posted_tds - r.tgt_tds)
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
  else if (underMain > 0.01 || underGst > 0.01 || underTds > 0.01) gapClass = 'underposted_component'
  return {
    ...r,
    under_main: Math.round(underMain * 100) / 100,
    over_main: Math.round(overMain * 100) / 100,
    under_gst: Math.round(underGst * 100) / 100,
    under_tds: Math.round(underTds * 100) / 100,
    over_gst: Math.round(overGst * 100) / 100,
    over_tds: Math.round(overTds * 100) / 100,
    gap_class: gapClass,
    ledger_aligned: aligned,
  }
}

const BATCH = 20
const rows = []
for (let i = 0; i < cohort.length; i += BATCH) {
  const slice = cohort.slice(i, i + BATCH)
  const batchSql = `
SELECT coalesce(json_agg(row_to_json(g)), '[]'::json)
FROM (
  SELECT
    p.repair_card_id,
    p.match_key,
    rc.job_card_no,
    rc.reg_number,
    rc.claim_intimation_no,
    cs.action_code,
    cs.match_confidence,
    split_part(p.match_key, '|', 2) AS match_key_claim,
    round(coalesce(public.bodyshop_recon_scoped_advice_target(p.match_key, 'MAIN'), 0), 2)::float AS tgt_main,
    round(coalesce(public.bodyshop_recon_scoped_advice_target(p.match_key, 'GST'), 0), 2)::float AS tgt_gst,
    round(coalesce(public.bodyshop_recon_scoped_advice_target(p.match_key, 'TDS'), 0), 2)::float AS tgt_tds,
    round(coalesce(public.sum_insurance_recon_effective_component(p.match_key, 'MAIN'), 0), 2)::float AS eff_main,
    round(coalesce(li.main_p, 0), 2)::float AS posted_main,
    round(coalesce(li.gst_p, 0), 2)::float AS posted_gst,
    round(coalesce(li.tds_p, 0), 2)::float AS posted_tds,
    coalesce(li.main_lines, 0)::int AS main_line_count,
    round(coalesce(dl.target_do, 0), 2)::float AS target_do,
    round(coalesce(s.invoice_amount, 0), 2)::float AS invoice_amount,
    round(coalesce(s.do_amount, 0), 2)::float AS do_amount,
    public.insurance_recon_repair_card_claim_compatible(p.repair_card_id, split_part(p.match_key, '|', 2)) AS claim_compatible,
    public._bodyshop_insurance_recon_mail_claim_conflicts_card(p.match_key, p.repair_card_id) AS mail_claim_conflict,
    public.insurance_recon_claim_intimation_is_placeholder(rc.claim_intimation_no) AS claim_placeholder,
    public.insurance_recon_card_tracker_claim_orphan_for_mail(p.repair_card_id, split_part(p.match_key, '|', 2)) AS claim_orphan,
    (SELECT nullif(btrim(public.normalize_insurance_claim_no(e.claim_raw)), '')
      FROM insurance_recon_events e
      WHERE e.match_key = p.match_key AND e.effective_status = 'active' AND NOT e.excluded_from_post
      ORDER BY e.email_date_ist DESC NULLS LAST, e.ingested_at DESC LIMIT 1) AS latest_event_claim_norm,
    public.normalize_insurance_claim_no(rc.claim_intimation_no) AS card_claim_norm,
    (SELECT count(*) FROM insurance_recon_events e
      WHERE e.match_key = p.match_key AND e.effective_status = 'active'
        AND lower(e.event_type) IN ('payment_advisory', 'mailbox_evidence'))::int AS advice_event_count,
    (SELECT round(coalesce(max(coalesce(e.net_advised_inr, e.net_inr, e.gross_inr, 0)), 0), 2)
      FROM insurance_recon_events e
      WHERE e.match_key = p.match_key AND e.effective_status = 'active')::float AS max_event_gross_main_hint
  FROM (VALUES ${slice.map((r) => `(${r.repair_card_id}, '${r.match_key.replace(/'/g, "''")}')`).join(',')})
    AS p(repair_card_id, match_key)
  JOIN bodyshop_repair_cards rc ON rc.id = p.repair_card_id
  JOIN insurance_recon_claim_status cs ON cs.match_key = p.match_key
  LEFT JOIN bodyshop_settlements s ON s.repair_card_id = p.repair_card_id
  LEFT JOIN LATERAL public.bodyshop_recon_do_liability(p.match_key, p.repair_card_id) dl ON true
  LEFT JOIN LATERAL (
    SELECT
      sum(CASE WHEN l.component = 'MAIN' AND NOT l.is_reversed THEN l.amount ELSE 0 END) AS main_p,
      sum(CASE WHEN l.component = 'GST' AND NOT l.is_reversed THEN l.amount ELSE 0 END) AS gst_p,
      sum(CASE WHEN l.component = 'TDS' AND NOT l.is_reversed THEN l.amount ELSE 0 END) AS tds_p,
      count(*) FILTER (WHERE l.component = 'MAIN' AND NOT l.is_reversed) AS main_lines
    FROM bodyshop_settlement_lines l
    WHERE l.repair_card_id = p.repair_card_id AND l.party = 'insurance' AND l.line_type = 'do_component'
  ) li ON true
) g`
  rows.push(...psqlJson(batchSql).map(classify))
  console.error(`Batch ${Math.floor(i / BATCH) + 1}/${Math.ceil(cohort.length / BATCH)}`)
}

const discrepant = rows.filter((r) => !r.ledger_aligned)
console.error('Discrepant', discrepant.length)

function overpostCause(r) {
  if (r.gap_class !== 'overposted_main' && r.gap_class !== 'overposted_gst' && r.gap_class !== 'overposted_tds')
    return null
  if (r.posted_main > r.eff_main + 0.01 && r.eff_main > 0) return 'ledger_above_mail_effective_authority'
  if (r.posted_main > r.tgt_main + 0.01 && r.max_event_gross_main_hint > r.tgt_main + 0.01)
    return 'likely_revised_advice_down_or_superseded_event'
  if (r.main_line_count > 1) return 'multiple_main_tranches_recorded'
  if (Math.abs(r.posted_main - r.tgt_main) <= 0.01 && (r.over_gst > 0.01 || r.over_tds > 0.01))
    return 'component_rounding_or_gst_tds_only'
  return 'advice_below_posted_structural_excess'
}

function underpostCause(r) {
  if (r.gap_class !== 'underposted_component') return null
  if (r.mail_claim_conflict && r.claim_compatible && !r.claim_placeholder) {
    if (r.latest_event_claim_norm && r.card_claim_norm && r.latest_event_claim_norm !== r.card_claim_norm)
      return 'engine_rule_mismatch_compatible_vs_strict_event_claim'
  }
  if (r.mail_claim_conflict && r.claim_orphan) return 'orphan_compatible_but_latest_event_claim_differs'
  if (r.mail_claim_conflict) return 'strict_latest_claim_raw_vs_card_intimation'
  if (r.dry_reason === 'multiple_financial_match_keys') return 'multiple_financial_match_keys'
  return 'other_underposted'
}

const enriched = discrepant.map((r) => ({
  ...r,
  overpost_root_cause: overpostCause(r),
  underpost_root_cause: underpostCause(r),
  net_main_adjustment_if_mail_authority: Math.round((r.tgt_main - r.posted_main) * 100) / 100,
}))

const under = enriched.filter((r) => r.gap_class === 'underposted_component')
for (const r of under) {
  const dry = psqlJson(
    `SELECT (sync_bodyshop_insurance_recon_for_card(${r.repair_card_id}, true, false)::jsonb) AS j`,
  )
  const d = dry?.j ?? dry
  r.dry_outcome = d?.outcome
  r.dry_reason = d?.reason
}
const overMain = enriched.filter((r) => r.gap_class === 'overposted_main')
const overGstTds = enriched.filter((r) => r.gap_class.startsWith('overposted_') && r.gap_class !== 'overposted_main')

const rollup = {
  discrepant_cards: discrepant.length,
  underposted: {
    n: under.length,
    sum_under_main: under.reduce((s, r) => s + r.under_main, 0),
    identity: Object.entries(
      under.reduce((a, r) => {
        const k = r.underpost_root_cause || 'unknown'
        a[k] = (a[k] || 0) + 1
        return a
      }, {}),
    ).map(([k, n]) => ({ cause: k, n })),
  },
  overposted_main: {
    n: overMain.length,
    sum_over_main: overMain.reduce((s, r) => s + r.over_main, 0),
    causes: Object.entries(
      overMain.reduce((a, r) => {
        const k = r.overpost_root_cause || 'unknown'
        a[k] = (a[k] || 0) + 1
        return a
      }, {}),
    ).map(([k, n]) => ({ cause: k, n, sum_over: overMain.filter((x) => x.overpost_root_cause === k).reduce((s, x) => s + x.over_main, 0) })),
  },
  net_outstanding_impact_main: {
    note: 'Sum of (mail MAIN target − posted MAIN): negative reduces insurer due if aligned; positive increases due',
    sum_if_engine_aligned_to_mail: enriched.reduce((s, r) => s + r.net_main_adjustment_if_mail_authority, 0),
    underposted_only: under.reduce((s, r) => s + r.net_main_adjustment_if_mail_authority, 0),
    overposted_main_only: overMain.reduce((s, r) => s + r.net_main_adjustment_if_mail_authority, 0),
  },
}

const out = resolve(
  process.cwd(),
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-DISCREPANT-145-DEEP-AUDIT_2026-12-21.json',
)
writeFileSync(
  out,
  JSON.stringify(
    {
      audited_at_ist: new Date().toISOString(),
      cohort: '617 matched; 145 discrepant',
      rollup,
      underposted_cases: under,
      overposted_main_cases: overMain.sort((a, b) => b.over_main - a.over_main),
      other_discrepant: enriched.filter((r) => !['underposted_component', 'overposted_main'].includes(r.gap_class)),
    },
    null,
    2,
  ),
)
console.log('Wrote', out)
console.log(JSON.stringify(rollup, null, 2))