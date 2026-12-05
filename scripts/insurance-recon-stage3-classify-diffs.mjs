#!/usr/bin/env node
/**
 * Stage 3 — classify all material matcher v2 vs v3 shadow diffs (production read-only).
 * Full export (PII): evidence/BODYSHOP-INS-RECON-001_STAGE3_MATCHER_DIFF_FULL.json (gitignored)
 * Summary (commit-safe): evidence/BODYSHOP-INS-RECON-001_STAGE3_MATCHER_DIFF_SUMMARY.json
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, existsSync, writeFileSync } from 'fs'
import { resolve } from 'path'

const SINCE = '2026-03-01T00:00:00+05:30'
const EVIDENCE = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence',
)
const FULL_OUT = resolve(EVIDENCE, 'BODYSHOP-INS-RECON-001_STAGE3_MATCHER_DIFF_FULL.json')
const SUMMARY_OUT = resolve(EVIDENCE, 'BODYSHOP-INS-RECON-001_STAGE3_MATCHER_DIFF_SUMMARY.json')

function loadEnvLocal() {
  const p = resolve(process.cwd(), '.env.local')
  if (!existsSync(p)) return
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

function n(v) {
  if (v == null || Number.isNaN(Number(v))) return null
  return Math.round(Number(v) * 100) / 100
}

function insurerFromKey(matchKey) {
  const i = String(matchKey).indexOf('|')
  return i > 0 ? matchKey.slice(0, i) : matchKey
}

function claimFromKey(matchKey) {
  const i = String(matchKey).indexOf('|')
  return i > 0 ? matchKey.slice(i + 1) : matchKey
}

function materialDiff(v2, v3) {
  const dm = Math.abs(n(v2.suggested_main) - n(v3.effective_main))
  const dg = Math.abs(n(v2.suggested_gst) - n(v3.effective_gst))
  const dt = Math.abs(n(v2.suggested_tds) - n(v3.effective_tds))
  return dm > 0.02 || dg > 0.02 || dt > 0.02
}

function classifyRootCause(events, v2, v3, cs) {
  const codes = cs?.exception_codes ?? []
  const hasGstOnly = events.some(
    (e) =>
      e.event_type === 'payment_advisory' &&
      e.payment_component === 'GST_ONLY' &&
      e.effective_status === 'active',
  )
  const hasInferredGstInMain =
    !hasGstOnly &&
    events.some(
      (e) =>
        e.event_type === 'payment_advisory' &&
        !e.payment_component &&
        n(e.gst_inr) > 0.01 &&
        n(e.net_inr) > 0.01 &&
        Math.abs(n(e.net_inr) - n(e.gst_inr)) <= 0.02,
    )
  const hasDo = events.some((e) => e.event_type === 'insurance_do' && e.effective_status === 'active')
  const dm = n(v2.suggested_main) - n(v3.effective_main)
  const dg = n(v2.suggested_gst) - n(v3.effective_gst)

  if (codes.includes('BATCH_LEAK') || codes.includes('NO_CARD')) {
    return {
      root_cause: 'EXCEPTION_QUEUE',
      v3_trust: 'review',
      expected_correction: 'Resolve exception before matcher flip',
    }
  }
  if (hasGstOnly && dm > 0.02 && Math.abs(dg) <= 0.02) {
    return {
      root_cause: 'V2_DOUBLE_COUNTS_GST_IN_MAIN',
      v3_trust: 'likely_correct',
      expected_correction: 'Classification GST_ONLY on advisories; v2 suggested_main overstated',
    }
  }
  if (hasInferredGstInMain && dm > 0.02) {
    return {
      root_cause: 'MISSING_PAYMENT_COMPONENT_ON_INGEST',
      v3_trust: 'likely_correct',
      expected_correction: 'dotApplyCorrection classification or ingest payment_component',
    }
  }
  if (hasDo && n(v3.effective_liability) > 0 && Math.abs(dm) > 0.02) {
    return {
      root_cause: 'LIABILITY_DO_VS_MAIN_ADVISORY_SPLIT',
      v3_trust: 'review',
      expected_correction: 'Confirm DO vs remittance mapping; possible supersede_liability',
    }
  }
  if (Math.abs(dm) > 100000) {
    return {
      root_cause: 'LARGE_MAIN_DELTA',
      v3_trust: 'review',
      expected_correction: 'Manual evidence review — do not auto-accept v3',
    }
  }
  if (Math.abs(dg) > 0.02 && Math.abs(dm) <= 0.02) {
    return {
      root_cause: 'GST_COMPONENT_DELTA',
      v3_trust: 'review',
      expected_correction: 'Verify gst_inr on source events',
    }
  }
  if (Math.abs(n(v2.suggested_tds) - n(v3.effective_tds)) > 0.02) {
    return {
      root_cause: 'TDS_COMPONENT_DELTA',
      v3_trust: 'review',
      expected_correction: 'Verify tds_inr / TDS_ONLY classification',
    }
  }
  return {
    root_cause: 'UNCLASSIFIED_MATERIAL_DIFF',
    v3_trust: 'review',
    expected_correction: 'Analyst review with Gmail source',
  }
}

function validationStatus(v3Trust, cs) {
  if (v3Trust === 'likely_correct') return 'V3_ALIGNED_PENDING_ACCOUNTS'
  if ((cs?.exception_codes ?? []).length > 0) return 'BLOCKED_BY_EXCEPTION'
  return 'MANUAL_REVIEW_REQUIRED'
}

loadEnvLocal()
const url = process.env.VITE_SUPABASE_URL
const key = process.env.VITE_SUPABASE_SERVICE_KEY
if (!url || !key) {
  console.error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_SERVICE_KEY')
  process.exit(1)
}

const sb = createClient(url, key)
const { data: settings } = await sb
  .from('insurance_recon_settings')
  .select('value')
  .eq('key', 'matcher_version')
  .maybeSingle()

const { data: statusRows } = await sb
  .from('insurance_recon_claim_status')
  .select(
    'match_key, action_code, exception_codes, suggested_main, suggested_gst, suggested_tds, internal_do_inr, mail_do_inr, repair_card_id',
  )
  .gte('last_event_at', SINCE)

const keys = (statusRows ?? []).map((r) => r.match_key)
const statusByKey = new Map((statusRows ?? []).map((r) => [r.match_key, r]))

const claims = []
const byInsurer = new Map()
const byRoot = new Map()

for (const match_key of keys) {
  const cs = statusByKey.get(match_key)
  const { data: shadow, error: shErr } = await sb.rpc('compare_insurance_recon_matcher_v2_v3', {
    p_match_key: match_key,
  })
  if (shErr) continue
  const v2 = shadow?.matcher_v2 ?? {}
  const v3 = shadow?.matcher_v3_shadow ?? {}
  if (!materialDiff(v2, v3)) continue

  const { data: events } = await sb
    .from('insurance_recon_events')
    .select(
      'id, source_event_id, event_type, payment_component, net_inr, gst_inr, tds_inr, do_amount_inr, liability_amount_inr, excluded_from_post, effective_status, utr',
    )
    .eq('match_key', match_key)
    .order('id', { ascending: true })

  const { root_cause, v3_trust, expected_correction } = classifyRootCause(events ?? [], v2, v3, cs)
  const dMain = n(v2.suggested_main) - n(v3.effective_main)
  const dGst = n(v2.suggested_gst) - n(v3.effective_gst)
  const dTds = n(v2.suggested_tds) - n(v3.effective_tds)
  const impact = Math.abs(dMain ?? 0) + Math.abs(dGst ?? 0) + Math.abs(dTds ?? 0)

  const row = {
    claim_number: claimFromKey(match_key),
    match_key,
    insurer: insurerFromKey(match_key),
    v2: {
      main: n(v2.suggested_main),
      gst: n(v2.suggested_gst),
      tds: n(v2.suggested_tds),
      mail_do_inr: n(cs?.mail_do_inr),
      internal_do_inr: n(cs?.internal_do_inr),
    },
    v3_shadow: {
      main: n(v3.effective_main),
      gst: n(v3.effective_gst),
      tds: n(v3.effective_tds),
      liability: n(v3.effective_liability),
    },
    delta: { main: n(dMain), gst: n(dGst), tds: n(dTds) },
    source_event_ids: (events ?? [])
      .filter((e) => e.effective_status === 'active')
      .map((e) => ({ id: e.id, source_event_id: e.source_event_id, type: e.event_type })),
    root_cause,
    v3_trust,
    expected_correction,
    validation_status: validationStatus(v3_trust, cs),
    financial_impact_inr: n(impact),
    unresolved_exceptions: cs?.exception_codes ?? [],
    action_code: cs?.action_code ?? null,
  }
  claims.push(row)

  const ins = row.insurer
  const ia = byInsurer.get(ins) ?? {
    insurer: ins,
    claims: 0,
    sum_impact: 0,
    likely_correct: 0,
    review: 0,
  }
  ia.claims += 1
  ia.sum_impact += impact
  if (v3_trust === 'likely_correct') ia.likely_correct += 1
  else ia.review += 1
  byInsurer.set(ins, ia)

  byRoot.set(root_cause, (byRoot.get(root_cause) ?? 0) + 1)
}

claims.sort((a, b) => (b.financial_impact_inr ?? 0) - (a.financial_impact_inr ?? 0))

const full = {
  generated_at: new Date().toISOString(),
  queue_since: SINCE,
  matcher_version_live: settings?.value ?? 'v2',
  claims_classified: claims.length,
  claims,
  by_root_cause: Object.fromEntries(byRoot),
  insurer_rollup: [...byInsurer.values()].map((a) => ({
    ...a,
    sum_impact: n(a.sum_impact),
  })),
}

const summary = {
  generated_at: full.generated_at,
  queue_since: SINCE,
  matcher_version_live: full.matcher_version_live,
  claims_classified: claims.length,
  by_root_cause: full.by_root_cause,
  insurer_rollup: full.insurer_rollup,
  v3_trust_counts: {
    likely_correct: claims.filter((c) => c.v3_trust === 'likely_correct').length,
    review: claims.filter((c) => c.v3_trust !== 'likely_correct').length,
  },
  validation_status_counts: claims.reduce((acc, c) => {
    acc[c.validation_status] = (acc[c.validation_status] ?? 0) + 1
    return acc
  }, {}),
  mandatory_cases: claims.filter((c) =>
    [
      'ICICI Lombard|MOT18182634',
      'Tata AIG|TP20038298',
      'Tata AIG|3001672209',
      'SBI General|MVO4114047',
      'SBI General Insurance|MVO4114047',
    ].includes(c.match_key),
  ),
  note: 'Full per-claim rows with event IDs in STAGE3_MATCHER_DIFF_FULL.json (gitignored).',
}

writeFileSync(FULL_OUT, JSON.stringify(full, null, 2))
writeFileSync(SUMMARY_OUT, JSON.stringify(summary, null, 2))
console.log(
  JSON.stringify(
    {
      full: FULL_OUT,
      summary: SUMMARY_OUT,
      claims: claims.length,
      v3_likely: summary.v3_trust_counts.likely_correct,
      review: summary.v3_trust_counts.review,
    },
    null,
    2,
  ),
)