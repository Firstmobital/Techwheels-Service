#!/usr/bin/env node
/**
 * Read-only all-insurer historical audit (production). Since 2026-03-01 ingest scope.
 * Shadow P2-style classification in Node — does not require DBL-0142 on production.
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { resolve } from 'path'
import { createHash } from 'crypto'

const SINCE = '2026-03-01T00:00:00+05:30'
const OUT = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_ALL_INSURER_HISTORICAL_AUDIT.json',
)
const PAGE = 1000

function loadEnvLocal() {
  const p = resolve(process.cwd(), '.env.local')
  if (!existsSync(p)) return
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

function classifyEvent(e) {
  const issues = []
  const excluded = !!e.excluded_from_post
  const gst = Number(e.gst_inr ?? 0)
  const net = Number(e.net_inr ?? 0)
  const component = (e.payment_component || '').trim()
  const srcGst = Number(
    e.payload?.source_workbook?.service_tax_gst_inr ?? e.payload?.source_workbook?.gst_inr ?? e.gst_inr ?? 0,
  )
  let inferred = component || 'MAIN'
  const sid = e.source_event_id || ''
  const refs = `${e.gmail_references || ''} ${e.payment_notes || ''}`

  if (excluded) {
    if ((e.evidence_type || '').toLowerCase().includes('insurer advice') && net > 0) {
      issues.push('excluded_but_insurer_shaped')
    }
    return { inferred: 'EXCLUDED', issues }
  }

  if (
    /approval-\d+G$/i.test(sid) ||
    refs.toUpperCase().includes('GST PAID') ||
    (gst > 0 && net > 0 && Math.abs(gst - net) < 0.02) ||
    component === 'GST_ONLY'
  ) {
    inferred = 'GST_ONLY'
  } else if (component === 'MAIN' || (!component && net > 0 && gst === 0)) {
    inferred = 'MAIN'
    if (srcGst > 0 && gst === 0) issues.push('main_with_workbook_gst_metadata')
  }

  if (gst > 0 && net > 0 && Math.abs(gst - net) > 0.02 && inferred !== 'GST_ONLY') {
    issues.push('combined_main_gst_on_row')
  }
  if (!e.claim_norm && !e.match_key) issues.push('missing_claim_identity')
  if (e.event_type === 'payment_advisory' && net === 0 && gst === 0 && !excluded) issues.push('zero_amount_advisory')

  return { inferred, issues, srcGst }
}

function financialFingerprint(e) {
  const parts = [
    e.insurer,
    e.claim_norm,
    e.utr,
    e.net_inr,
    e.gst_inr,
    e.tds_inr,
    e.payment_date,
  ]
  return createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 16)
}

async function fetchAllEvents(sb) {
  const rows = []
  let from = 0
  while (true) {
    const { data, error } = await sb
      .from('insurance_recon_events')
      .select(
        'id, source_event_id, insurer, claim_norm, match_key, event_type, net_inr, gross_inr, gst_inr, tds_inr, utr, payment_component, evidence_type, excluded_from_post, vehicle, payment_date, ingested_at, email_date_ist, payload, effective_status',
      )
      .gte('ingested_at', SINCE)
      .eq('effective_status', 'active')
      .order('id')
      .range(from, from + PAGE - 1)
    if (error) throw error
    if (!data?.length) break
    rows.push(...data)
    if (data.length < PAGE) break
    from += PAGE
  }
  return rows
}

async function fetchClaimStatus(sb) {
  const rows = []
  let from = 0
  while (true) {
    const { data, error } = await sb
      .from('insurance_recon_claim_status')
      .select(
        'match_key, repair_card_id, effective_main, effective_gst, effective_tds, effective_liability_inr, suggested_main, suggested_gst, suggested_tds, exception_codes, integrity_flags, matcher_version_used, mail_do_inr, internal_do_inr, updated_at',
      )
      .order('match_key')
      .range(from, from + PAGE - 1)
    if (error) throw error
    if (!data?.length) break
    rows.push(...data)
    if (data.length < PAGE) break
    from += PAGE
  }
  return rows
}

async function main() {
  loadEnvLocal()
  const url = process.env.VITE_SUPABASE_URL
  const key = process.env.VITE_SUPABASE_SERVICE_KEY
  if (!url || !key) {
    console.error('VITE_SUPABASE_URL + VITE_SUPABASE_SERVICE_KEY required')
    process.exit(2)
  }
  const sb = createClient(url, key)

  const [events, claims] = await Promise.all([fetchAllEvents(sb), fetchClaimStatus(sb)])

  const byInsurer = new Map()
  const claimFindings = []
  const eventIssues = { by_code: new Map(), samples: [] }
  const fpGroups = new Map()

  for (const e of events) {
    const ins = e.insurer || '(unknown)'
    if (!byInsurer.has(ins)) byInsurer.set(ins, { events: 0, payment: 0, excluded: 0, issues: new Map() })
    const bucket = byInsurer.get(ins)
    bucket.events++
    if (e.event_type === 'payment_advisory') bucket.payment++
    if (e.excluded_from_post) bucket.excluded++

    const { inferred, issues } = classifyEvent(e)
    for (const code of issues) {
      bucket.issues.set(code, (bucket.issues.get(code) || 0) + 1)
      eventIssues.by_code.set(code, (eventIssues.by_code.get(code) || 0) + 1)
      if (eventIssues.samples.length < 200) {
        eventIssues.samples.push({ code, event_id: e.id, source_event_id: e.source_event_id, match_key: e.match_key, inferred })
      }
    }

    if (e.match_key && e.event_type === 'payment_advisory' && !e.excluded_from_post) {
      const fp = financialFingerprint(e)
      const k = `${e.match_key}|${fp}`
      if (!fpGroups.has(k)) fpGroups.set(k, [])
      fpGroups.get(k).push(e.id)
    }
  }

  let dupFp = 0
  for (const [, ids] of fpGroups) {
    if (ids.length > 1) dupFp++
  }

  for (const c of claims) {
    const flags = c.integrity_flags || {}
    const problems = []
    if (flags.gst_double_count_risk) problems.push('gst_double_count_risk')
    if (c.effective_main != null && c.suggested_main != null && Math.abs(Number(c.effective_main) - Number(c.suggested_main)) > 0.02) {
      problems.push('effective_vs_suggested_main_mismatch')
    }
    if (c.effective_gst != null && c.suggested_gst != null && Math.abs(Number(c.effective_gst) - Number(c.suggested_gst)) > 0.02) {
      problems.push('effective_vs_suggested_gst_mismatch')
    }
    if ((c.exception_codes?.length || 0) > 0) problems.push('open_exception_codes')
    if (c.effective_liability_inr == null && (c.effective_main != null || c.effective_gst != null)) {
      problems.push('advice_without_effective_liability')
    }
    if (c.effective_main == null && (c.effective_gst ?? 0) > 0) problems.push('gst_without_main')
    if (problems.length) {
      claimFindings.push({
        match_key: c.match_key,
        repair_card_id: c.repair_card_id,
        effective_main: c.effective_main,
        effective_gst: c.effective_gst,
        effective_tds: c.effective_tds,
        effective_liability_inr: c.effective_liability_inr,
        problems,
        exception_codes: c.exception_codes,
      })
    }
  }

  claimFindings.sort((a, b) => b.problems.length - a.problems.length)

  const insurerSummary = [...byInsurer.entries()].map(([insurer, v]) => ({
    insurer,
    events: v.events,
    payment_advisories: v.payment,
    excluded: v.excluded,
    issue_counts: Object.fromEntries(v.issues),
  }))

  const report = {
    generated_at: new Date().toISOString(),
    scope: { ingested_since: SINCE, read_only: true },
    totals: {
      events: events.length,
      claim_keys: claims.length,
      claims_with_findings: claimFindings.length,
      duplicate_fingerprint_groups: dupFp,
      null_match_key_events: events.filter((e) => !e.match_key).length,
    },
    issue_rollup: Object.fromEntries(eventIssues.by_code),
    insurer_wise: insurerSummary.sort((a, b) => b.events - a.events),
    claim_wise_top_findings: claimFindings.slice(0, 500),
    golden_regression_keys: [
      'Bajaj General|OC271401187000002269',
      'ICICI Lombard|MOT18182634',
      'Tata AIG|TP20038298',
      'Tata AIG|3001672209',
      'SBI General|MVO4114047',
    ],
    resolution_paths: {
      missing_evidence: 'authorized Dot MCP ingest',
      incorrect_extraction: 'insurance_recon_evidence_revisions (DBL-0143, gated)',
      duplicate_financial: 'P1 financial_duplicate_dedup (active)',
      backend_rule_defect: 'centralized migration + batched refresh (gated)',
      missing_operational: 'managed exceptions P8',
      accounts_review: 'P7 authenticated approval',
    },
  }

  writeFileSync(OUT, JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ out: OUT, totals: report.totals, insurers: insurerSummary.length }, null, 2))
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})