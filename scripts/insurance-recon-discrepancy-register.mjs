#!/usr/bin/env node
/**
 * Complete all-insurer discrepancy register (read-only production). No top-500 cap.
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, writeFileSync, existsSync, createWriteStream } from 'fs'
import { resolve } from 'path'
import { createHash } from 'crypto'

const SINCE = '2026-03-01T00:00:00+05:30'
const OUT_JSON = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_COMPLETE_DISCREPANCY_REGISTER.json',
)
const OUT_NDJSON = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_COMPLETE_DISCREPANCY_REGISTER.ndjson',
)
const PAGE = 1000

const GOLDEN = new Set([
  'Bajaj General|OC271401187000002269',
  'ICICI Lombard|MOT18182634',
  'Tata AIG|TP20038298',
  'Tata AIG|3001672209',
  'SBI General|MVO4114047',
])

function loadEnvLocal() {
  const p = resolve(process.cwd(), '.env.local')
  if (!existsSync(p)) return
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

function classifyEvent(e) {
  const findings = []
  let resolution = 'valid_or_review'
  const excluded = !!e.excluded_from_post
  const gst = Number(e.gst_inr ?? 0)
  const net = Number(e.net_inr ?? 0)
  const ev = (e.evidence_type || '').toLowerCase()

  if (!e.match_key && !e.claim_norm) {
    findings.push({ code: 'missing_claim_identity', category: 'E' })
    resolution = 'missing_source_evidence'
  }

  if (excluded) {
    if (ev.includes('insurer') && net > 0) {
      findings.push({ code: 'excluded_insurer_shaped', category: 'F', note: 'may be valid bank/batch exclusion' })
      resolution = 'incorrectly_excluded_review'
    }
    return { findings, resolution, inferred: 'EXCLUDED' }
  }

  if (e.event_type === 'payment_advisory') {
    if (/approval-\d+G$/i.test(e.source_event_id || '') || `${e.gmail_references}`.toUpperCase().includes('GST PAID')) {
      if (gst > 0 && net > 0 && Math.abs(gst - net) > 0.02) {
        findings.push({ code: 'gst_release_row_anomaly', category: 'B' })
      }
    } else if (gst > 0 && net > 0 && Math.abs(gst - net) > 0.02) {
      findings.push({ code: 'combined_main_gst_on_row', category: 'F', note: 'not auto-wrong — insurer layout review' })
      resolution = 'payment_classification_review'
    } else if (gst > 0 && net > 0 && Math.abs(gst - net) < 0.02) {
      findings.push({ code: 'gst_only_shape', category: 'valid_or_review' })
    }
    const srcGst = Number(e.payload?.source_workbook?.service_tax_gst_inr ?? 0)
    if (srcGst > 0 && gst === 0 && net > 0) {
      findings.push({ code: 'main_with_deferred_gst_metadata', category: 'valid_or_review' })
    }
    if (net === 0 && gst === 0) findings.push({ code: 'zero_amount_advisory', category: 'E' })
  }

  return { findings, resolution, inferred: 'review' }
}

function fp(e) {
  return createHash('sha256')
    .update([e.match_key, e.utr, e.net_inr, e.gst_inr, e.tds_inr, e.source_event_id].join('|'))
    .digest('hex')
    .slice(0, 20)
}

async function fetchPaged(sb, table, select, filter, orderCol = 'id') {
  const rows = []
  let from = 0
  while (true) {
    let q = sb.from(table).select(select).order(orderCol).range(from, from + PAGE - 1)
    if (filter) q = filter(q)
    const { data, error } = await q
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
    console.error('Need VITE_SUPABASE_URL + SERVICE_KEY')
    process.exit(2)
  }
  const sb = createClient(url, key)

  const events = await fetchPaged(
    sb,
    'insurance_recon_events',
    'id, source_event_id, insurer, claim_norm, match_key, event_type, net_inr, gst_inr, tds_inr, utr, payment_component, evidence_type, excluded_from_post, payload, ingested_at, effective_status',
    (q) => q.gte('ingested_at', SINCE).eq('effective_status', 'active'),
  )

  const claims = await fetchPaged(
    sb,
    'insurance_recon_claim_status',
    'match_key, repair_card_id, effective_main, effective_gst, effective_tds, effective_liability_inr, suggested_main, suggested_gst, integrity_flags, exception_codes, mail_do_inr, internal_do_inr',
    undefined,
    'match_key',
  )

  const nd = createWriteStream(OUT_NDJSON, { flags: 'w' })
  const eventRollup = new Map()
  const claimRecords = []
  const fpMap = new Map()
  let confirmedFinancialImpactInr = 0

  for (const e of events) {
    const { findings, resolution } = classifyEvent(e)
    if (findings.length) {
      for (const f of findings) {
        eventRollup.set(f.code, (eventRollup.get(f.code) || 0) + 1)
      }
      nd.write(
        JSON.stringify({
          type: 'event',
          event_id: e.id,
          match_key: e.match_key,
          insurer: e.insurer,
          source_event_id: e.source_event_id,
          findings,
          resolution_path: resolution,
          financial_impact_inr: null,
        }) + '\n',
      )
    }
    if (e.match_key && !e.excluded_from_post) {
      const k = `${e.match_key}|${fp(e)}`
      if (!fpMap.has(k)) fpMap.set(k, [])
      fpMap.get(k).push(e.id)
    }
  }

  const dupGroups = [...fpMap.entries()].filter(([, ids]) => ids.length > 1)

  for (const c of claims) {
    const problems = []
    const flags = c.integrity_flags || {}
    let resolution = 'valid_or_review'
    let impact = null

    if (flags.gst_double_count_risk) {
      problems.push({ code: 'gst_double_count_risk', category: 'C', note: 'backend/kpi review' })
      resolution = 'backend_calculation_defect_review'
    }
    if (c.effective_main == null && (c.effective_gst ?? 0) > 0) {
      problems.push({ code: 'gst_without_main', category: 'A', note: 'may resolve when missing MAIN ingested' })
      resolution = 'missing_source_evidence'
    }
    if (c.effective_liability_inr == null && (c.effective_main != null || c.effective_gst != null)) {
      problems.push({ code: 'advice_without_liability', category: 'E' })
    }
    if ((c.exception_codes?.length || 0) > 0) {
      problems.push({ code: 'open_exceptions', category: 'F' })
    }
    if (problems.length === 0 && !GOLDEN.has(c.match_key)) continue

    if (GOLDEN.has(c.match_key) && problems.length === 0) {
      problems.push({ code: 'golden_regression_key', category: 'valid_or_review' })
    }

    const rec = {
      type: 'claim',
      match_key: c.match_key,
      repair_card_id: c.repair_card_id,
      effective_main: c.effective_main,
      effective_gst: c.effective_gst,
      effective_tds: c.effective_tds,
      effective_liability_inr: c.effective_liability_inr,
      problems,
      resolution_path: resolution,
      confirmed_financial_impact_inr: impact,
    }
    claimRecords.push(rec)
    nd.write(JSON.stringify(rec) + '\n')
  }

  for (const [key, ids] of dupGroups) {
    nd.write(
      JSON.stringify({
        type: 'duplicate_fingerprint_group',
        fingerprint_key: key,
        event_ids: ids,
        resolution_path: 'D_duplicate_exclusion_review',
        confirmed_financial_impact_inr: null,
        note: 'not auto-merge',
      }) + '\n',
    )
  }
  nd.end()

  const insurerWise = new Map()
  for (const c of claimRecords) {
    const ins = (c.match_key || '').split('|')[0] || '(unknown)'
    if (!insurerWise.has(ins)) insurerWise.set(ins, { claims: 0, with_problems: 0 })
    const b = insurerWise.get(ins)
    b.claims++
    if (c.problems?.length) b.with_problems++
  }

  const summary = {
    generated_at: new Date().toISOString(),
    scope_since: SINCE,
    totals: {
      event_count: events.length,
      claim_keys: claims.length,
      claim_rows_in_register: claimRecords.length,
      duplicate_fingerprint_groups: dupGroups.length,
      confirmed_financial_impact_inr_total: confirmedFinancialImpactInr,
      confirmed_impact_note: 'No confirmed financial impact quantified to date — investigation findings only',
    },
    event_finding_rollup: Object.fromEntries(eventRollup),
    insurer_wise: [...insurerWise.entries()].map(([insurer, v]) => ({ insurer, ...v })),
    resolution_categories: {
      A: 'missing verified evidence — MCP ingest',
      B: 'incorrect extraction — evidence revision',
      C: 'backend rule defect — centralized correction + refresh',
      D: 'duplicate — dedup exclusion',
      E: 'missing/ambiguous — managed exception',
      F: 'financial ambiguity — Accounts review',
    },
    outputs: { json_summary: OUT_JSON, full_ndjson: OUT_NDJSON },
  }

  writeFileSync(OUT_JSON, JSON.stringify({ summary, claim_register: claimRecords, duplicate_groups: dupGroups.length }, null, 2))
  console.log(JSON.stringify(summary.totals, null, 2))
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})