#!/usr/bin/env node
/**
 * Read-only production validation for DBL-0128 approval (no writes).
 * Outputs multiple JSON artifacts under docs/.../evidence/
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, existsSync, writeFileSync, mkdirSync } from 'fs'
import { resolve, dirname } from 'path'

const SINCE = '2026-03-01T00:00:00+05:30'
const EVIDENCE_DIR = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence',
)

function loadEnvLocal() {
  const p = resolve(process.cwd(), '.env.local')
  if (!existsSync(p)) return
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

function num(v) {
  const n = Number(v ?? 0)
  return Number.isFinite(n) ? n : 0
}

function round2(v) {
  return Math.round(num(v) * 100) / 100
}

function claimFromKey(k) {
  const i = String(k).indexOf('|')
  return i > 0 ? k.slice(i + 1) : k
}

function insurerFromKey(k) {
  const i = String(k).indexOf('|')
  return i > 0 ? k.slice(0, i) : k
}

function normReg(s) {
  return String(s ?? '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
}

function gstStrict(e) {
  const net = num(e.net_inr)
  const gst = num(e.gst_inr)
  return (
    e.event_type === 'payment_advisory' &&
    !e.excluded_from_post &&
    gst > 0.01 &&
    net > 0.01 &&
    Math.abs(net - gst) <= 0.02 &&
    gst >= net * 0.99
  )
}

/** Simulate 0128 suggested_* = effective_* (already on claim_status) */
function proposedAmounts(row) {
  return {
    main: row.effective_main,
    gst: row.effective_gst,
    tds: row.effective_tds,
    liability: row.effective_liability_inr,
    mail_do: row.mail_do_inr,
    internal_do: row.internal_do_inr,
  }
}

function existingAmounts(row) {
  return {
    main: row.suggested_main,
    gst: row.suggested_gst,
    tds: row.suggested_tds,
    liability: row.effective_liability_inr,
    mail_do: row.mail_do_inr,
    internal_do: row.internal_do_inr,
  }
}

function classifyMainDelta(row, dMain) {
  if (Math.abs(dMain) <= 0.02) return 'unchanged'
  const flags = row.integrity_flags ?? {}
  if (flags.gst_double_count_risk) return 'definition_gst_channel_split'
  const ex = row.exception_codes ?? []
  if (ex.includes('NO_CARD')) return 'definition_or_exception_state'
  if (num(row.effective_main) > num(row.suggested_main) && num(row.suggested_gst) > 0) {
    return 'likely_main_vs_gst_double_count_correction'
  }
  if (num(row.effective_main) < num(row.suggested_main)) return 'likely_raw_sum_inflation_correction'
  return 'mixed_or_liability_allocation'
}

async function fetchAll(sb, table, select, filterFn, pageSize = 1000) {
  const out = []
  let from = 0
  for (;;) {
    let q = sb.from(table).select(select).range(from, from + pageSize - 1)
    q = filterFn(q)
    const { data, error } = await q
    if (error) throw error
    if (!data?.length) break
    out.push(...data)
    if (data.length < pageSize) break
    from += pageSize
  }
  return out
}

loadEnvLocal()
const url = process.env.VITE_SUPABASE_URL
const key = process.env.VITE_SUPABASE_SERVICE_KEY
if (!url || !key) {
  console.error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_SERVICE_KEY')
  process.exit(1)
}
const sb = createClient(url, key)

mkdirSync(EVIDENCE_DIR, { recursive: true })

const statusSelect =
  'match_key, action_code, exception_codes, repair_card_id, suggested_main, suggested_gst, suggested_tds, effective_main, effective_gst, effective_tds, effective_liability_inr, mail_do_inr, internal_do_inr, integrity_flags, matcher_version_used, suggested_reference'

console.log('Loading claim_status...')
const statusRows = await fetchAll(sb, 'insurance_recon_claim_status', statusSelect, (q) =>
  q.gte('last_event_at', SINCE),
)

console.log('Loading repair cards (claim index)...')
const { data: allCards, error: cardErr } = await sb
  .from('bodyshop_repair_cards')
  .select('id, job_card_no, reg_number, claim_intimation_no, updated_at')
  .not('claim_intimation_no', 'is', null)
if (cardErr) throw cardErr

const claimToCards = new Map()
const regToCards = new Map()
for (const c of allCards ?? []) {
  const norm = String(c.claim_intimation_no ?? '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
  if (!norm) continue
  const arr = claimToCards.get(norm) ?? []
  arr.push(c)
  claimToCards.set(norm, arr)
  const reg = normReg(c.reg_number)
  if (reg) {
    const rarr = regToCards.get(reg) ?? []
    rarr.push(c)
    regToCards.set(reg, rarr)
  }
}

// --- Financial simulation ---
const perClaim = []
const byInsurer = new Map()
let sumAbsMain = 0
let sumSignedMain = 0
let posMain = 0
let negMain = 0
let statusChanges = 0

for (const r of statusRows) {
  const ex = existingAmounts(r)
  const pr = proposedAmounts(r)
  const dMain = round2(num(pr.main) - num(ex.main))
  const dGst = round2(num(pr.gst) - num(ex.gst))
  const dTds = round2(num(pr.tds) - num(ex.tds))
  const material = Math.abs(dMain) > 0.02 || Math.abs(dGst) > 0.02 || Math.abs(dTds) > 0.02
  if (material) {
    sumAbsMain += Math.abs(dMain)
    sumSignedMain += dMain
    if (dMain > 0.02) posMain += dMain
    if (dMain < -0.02) negMain += dMain
    const ins = insurerFromKey(r.match_key)
    const cur = byInsurer.get(ins) ?? {
      keys: 0,
      abs_main: 0,
      signed_main: 0,
      pos_main: 0,
      neg_main: 0,
    }
    cur.keys += 1
    cur.abs_main += Math.abs(dMain)
    cur.signed_main += dMain
    if (dMain > 0.02) cur.pos_main += dMain
    if (dMain < -0.02) cur.neg_main += dMain
    byInsurer.set(ins, cur)
  }

  const exGapMain = num(ex.main) - 0 // posted loaded separately below
  const prGapMain = num(pr.main)
  const deltaClass = classifyMainDelta(r, dMain)

  let proposedAction = r.action_code
  if (material && num(pr.main) > 0.01 && r.repair_card_id && r.action_code === 'OK') {
    // refresh may elevate POST_MISSING when eff_main used — rough sim
    proposedAction = r.action_code
  }
  if (material && Math.abs(num(pr.main) - num(ex.main)) > 0.01) {
    const wasOkish = !['POST_MISSING', 'AMOUNT_MISMATCH'].includes(r.action_code)
    const effHigher = num(pr.main) > num(ex.main) + 0.02
    if (wasOkish && effHigher && r.repair_card_id) statusChanges += 1
  }

  perClaim.push({
    match_key: r.match_key,
    existing: ex,
    proposed: pr,
    delta: { main: dMain, gst: dGst, tds: dTds },
    delta_class: deltaClass,
    action_code_existing: r.action_code,
    action_code_proposed_sim: proposedAction,
    exception_codes: r.exception_codes,
    repair_card_id: r.repair_card_id,
    material,
  })
}

// Posted totals for outstanding sim
const cardIds = [...new Set(statusRows.map((r) => r.repair_card_id).filter(Boolean))]
const postedByCard = new Map()
for (let i = 0; i < cardIds.length; i += 200) {
  const chunk = cardIds.slice(i, i + 200)
  const { data: lines, error: le } = await sb
    .from('bodyshop_settlement_lines')
    .select('repair_card_id, component, amount')
    .in('repair_card_id', chunk)
    .eq('party', 'insurance')
    .eq('is_reversed', false)
  if (le) throw le
  for (const line of lines ?? []) {
    const id = line.repair_card_id
    const cur = postedByCard.get(id) ?? { main: 0, gst: 0, tds: 0 }
    const comp = String(line.component ?? '')
    const amt = num(line.amount)
    if (comp === 'MAIN') cur.main += amt
    else if (comp === 'GST') cur.gst += amt
    else if (comp === 'TDS') cur.tds += amt
    postedByCard.set(id, cur)
  }
}

let outstandingExisting = 0
let outstandingProposed = 0
for (const r of statusRows) {
  if (!r.repair_card_id) continue
  const post = postedByCard.get(r.repair_card_id) ?? { main: 0, gst: 0, tds: 0 }
  outstandingExisting += Math.max(0, num(r.suggested_main) - post.main)
  outstandingProposed += Math.max(0, num(r.effective_main) - post.main)
}

const financialSim = {
  generated_at: new Date().toISOString(),
  queue_keys: statusRows.length,
  material_diff_keys: perClaim.filter((p) => p.material).length,
  main_delta: {
    sum_absolute_inr: round2(sumAbsMain),
    sum_signed_inr: round2(sumSignedMain),
    sum_positive_inr: round2(posMain),
    sum_negative_inr: round2(negMain),
    note: 'Sum absolute is sum of per-claim |Δmain| (prior report ~1.45Cr). Signed net can differ materially.',
  },
  outstanding_main_gap_sum: {
    existing_suggested_minus_posted: round2(outstandingExisting),
    proposed_effective_minus_posted: round2(outstandingProposed),
    delta: round2(outstandingProposed - outstandingExisting),
  },
  delta_class_counts: perClaim.filter((p) => p.material).reduce((acc, p) => {
    acc[p.delta_class] = (acc[p.delta_class] ?? 0) + 1
    return acc
  }, {}),
  by_insurer: Object.fromEntries(
    [...byInsurer.entries()].sort((a, b) => b[1].abs_main - a[1].abs_main),
  ),
  per_claim: perClaim,
}

writeFileSync(
  resolve(EVIDENCE_DIR, 'BODYSHOP-INS-RECON-001_PHASE1_FINANCIAL_SIMULATION.json'),
  JSON.stringify(financialSim, null, 2),
)
console.log('Financial simulation keys:', statusRows.length, 'material:', financialSim.material_diff_keys)

// --- NO_CARD ---
const noCardRows = statusRows.filter(
  (r) => r.action_code === 'NO_CARD' || (r.exception_codes ?? []).includes('NO_CARD'),
)
console.log('NO_CARD investigation:', noCardRows.length)

const noCardKeys = noCardRows.map((r) => r.match_key)
const eventsByKey = new Map()
for (let i = 0; i < noCardKeys.length; i += 80) {
  const chunk = noCardKeys.slice(i, i + 80)
  const { data: evs, error: evErr } = await sb
    .from('insurance_recon_events')
    .select(
      'match_key, insurer, claim_raw, claim_norm, vehicle, payload, email_subject, payment_notes, evidence_type, ingested_at',
    )
    .in('match_key', chunk)
  if (evErr) throw evErr
  for (const e of evs ?? []) {
    const k = e.match_key
    const prev = eventsByKey.get(k)
    if (!prev || String(e.ingested_at ?? '') > String(prev.ingested_at ?? '')) eventsByKey.set(k, e)
  }
}

const noCardClass = {
  insurer_alias_mismatch: 0,
  claim_number_mismatch: 0,
  vehicle_format_mismatch: 0,
  invoice_reference_mismatch: 0,
  job_card_matching_defect: 0,
  missing_job_card_information: 0,
  genuinely_unavailable_job_card: 0,
  ambiguous_matching: 0,
  other_verified: 0,
  internally_resolvable: 0,
}

const noCardDetail = []
for (const r of noCardRows) {
  const ev = eventsByKey.get(r.match_key) ?? {}
  const claimNorm = ev.claim_norm ?? claimFromKey(r.match_key)
  const claimKey = String(claimNorm ?? '')
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
  const cardsByClaim = claimKey ? (claimToCards.get(claimKey) ?? []) : []
  const vehicle = normReg(ev.vehicle)
  const cardsByReg = vehicle ? (regToCards.get(vehicle) ?? []) : []
  const invoice = [
    ev.payload?.invoice_number,
    ev.payload?.invoice_no,
    ev.payload?.invoice,
  ]
    .map((x) => (x != null ? String(x).trim() : ''))
    .find(Boolean)

  let cause = 'genuinely_unavailable_job_card'
  let resolvable = false

  const insurerPrefix = insurerFromKey(r.match_key)
  const canonicalPrefix = insurerPrefix // prod normalize not on historical keys
  const aliasPeer = statusRows.some(
    (o) =>
      o.match_key !== r.match_key &&
      claimFromKey(o.match_key) === claimFromKey(r.match_key) &&
      insurerFromKey(o.match_key).toLowerCase() !== insurerPrefix.toLowerCase(),
  )
  if (aliasPeer) {
    cause = 'insurer_alias_mismatch'
    resolvable = true
  } else if (cardsByClaim.length > 1 && !vehicle) {
    cause = 'ambiguous_matching'
  } else if (cardsByClaim.length === 1 && cardsByClaim[0].id) {
    cause = 'job_card_matching_defect'
    resolvable = true
  } else if (cardsByClaim.length > 1 && vehicle) {
    const filtered = cardsByClaim.filter((c) => normReg(c.reg_number) === vehicle)
    if (filtered.length === 1) cause = 'job_card_matching_defect'
    else if (filtered.length > 1) cause = 'ambiguous_matching'
    else cause = 'vehicle_format_mismatch'
    if (cause === 'job_card_matching_defect') resolvable = true
  } else if (cardsByClaim.length === 0 && cardsByReg.length > 0 && !claimKey) {
    cause = 'missing_job_card_information'
  } else if (cardsByClaim.length === 0 && invoice) {
    cause = 'invoice_reference_mismatch'
  } else if (cardsByClaim.length === 0 && claimKey) {
    cause = 'genuinely_unavailable_job_card'
  } else {
    cause = 'other_verified'
  }

  noCardClass[cause] = (noCardClass[cause] ?? 0) + 1
  if (resolvable) noCardClass.internally_resolvable += 1

  noCardDetail.push({
    match_key: r.match_key,
    cause,
    internally_resolvable: resolvable,
    claim_norm: claimNorm,
    cards_by_claim_count: cardsByClaim.length,
    cards_by_reg_count: cardsByReg.length,
    has_invoice_in_payload: Boolean(invoice),
    vehicle: ev.vehicle ?? null,
  })
}

writeFileSync(
  resolve(EVIDENCE_DIR, 'BODYSHOP-INS-RECON-001_PHASE1_NOCARD_ROOT_CAUSE.json'),
  JSON.stringify({ counts: noCardClass, details: noCardDetail }, null, 2),
)

// --- Null match_key (all) ---
console.log('Null match_key events...')
const nullEvents = await fetchAll(
  sb,
  'insurance_recon_events',
  'id, source_event_id, insurer, claim_raw, claim_norm, event_type, email_subject, payment_notes, exception_detail, payload, evidence_type, vehicle, ingested_at',
  (q) => q.gte('ingested_at', SINCE).is('match_key', null),
)

function extractClaimHints(ev) {
  const hints = []
  const payload = ev.payload ?? {}
  for (const k of [
    'claim_raw',
    'claim_number',
    'claim_norm',
    'claim_no',
    'claim',
    'policy_claim_no',
  ]) {
    if (payload[k]) hints.push({ field: `payload.${k}`, value: String(payload[k]) })
  }
  if (ev.claim_raw) hints.push({ field: 'claim_raw', value: ev.claim_raw })
  if (ev.claim_norm) hints.push({ field: 'claim_norm', value: ev.claim_norm })
  const subj = String(ev.email_subject ?? '')
  const claimLike = subj.match(/\b([A-Z]{2,}\d{5,}|\d{10,})\b/g)
  if (claimLike) hints.push({ field: 'email_subject_regex', value: claimLike.join(',') })
  return hints
}

const nullAnalysis = {
  count: nullEvents.length,
  recoverable_internally: 0,
  needs_dot_evidence: 0,
  events: [],
}
for (const ev of nullEvents) {
  const hints = extractClaimHints(ev)
  const recoverable = hints.length > 0 && !ev.claim_raw && !ev.claim_norm
  if (hints.length > 0) nullAnalysis.recoverable_internally += 1
  else nullAnalysis.needs_dot_evidence += 1
  nullAnalysis.events.push({
    id: ev.id,
    source_event_id: ev.source_event_id,
    event_type: ev.event_type,
    insurer: ev.insurer,
    claim_raw: ev.claim_raw,
    claim_norm: ev.claim_norm,
    hints,
    evidence_type: ev.evidence_type,
    email_subject: ev.email_subject,
  })
}

writeFileSync(
  resolve(EVIDENCE_DIR, 'BODYSHOP-INS-RECON-001_PHASE1_NULL_MATCH_KEY.json'),
  JSON.stringify(nullAnalysis, null, 2),
)

// --- GST strict (all operational advisories) ---
console.log('GST strict scan...')
const advisories = await fetchAll(
  sb,
  'insurance_recon_events',
  'id, match_key, insurer, net_inr, gst_inr, payment_component, evidence_type, payment_notes, email_subject, excluded_from_post, event_type, utr',
  (q) =>
    q
      .gte('ingested_at', SINCE)
      .eq('event_type', 'payment_advisory')
      .eq('excluded_from_post', false),
)

const gstStrictRows = advisories.filter(gstStrict)
const gstReport = {
  strict_count: gstStrictRows.length,
  with_explicit_gst_only_component: gstStrictRows.filter((e) => e.payment_component === 'GST_ONLY').length,
  with_null_component: gstStrictRows.filter((e) => !e.payment_component).length,
  evidence_backed: 0,
  amount_only: 0,
  rows: [],
}
for (const e of gstStrictRows) {
  const notes = `${e.payment_notes ?? ''} ${e.email_subject ?? ''} ${e.evidence_type ?? ''}`.toLowerCase()
  const evidenceBacked =
    e.payment_component === 'GST_ONLY' ||
    notes.includes('gst') ||
    notes.includes('igst') ||
    notes.includes('cgst') ||
    notes.includes('tax')
  if (evidenceBacked) gstReport.evidence_backed += 1
  else gstReport.amount_only += 1
  gstReport.rows.push({
    id: e.id,
    match_key: e.match_key,
    net_inr: e.net_inr,
    gst_inr: e.gst_inr,
    payment_component: e.payment_component,
    evidence_backed: evidenceBacked,
    utr: e.utr,
  })
}
writeFileSync(
  resolve(EVIDENCE_DIR, 'BODYSHOP-INS-RECON-001_PHASE1_GST_VALIDATION.json'),
  JSON.stringify(gstReport, null, 2),
)

// --- Duplicate financial (sim 0128 rule) ---
const activeAdvisory = await fetchAll(
  sb,
  'insurance_recon_events',
  'id, match_key, utr, net_inr, gst_inr, payment_component, source_event_id',
  (q) =>
    q
      .gte('ingested_at', SINCE)
      .eq('event_type', 'payment_advisory')
      .eq('effective_status', 'active')
      .eq('excluded_from_post', false),
)
const evsByKey = new Map()
for (const e of activeAdvisory) {
  if (!e.match_key) continue
  const arr = evsByKey.get(e.match_key) ?? []
  arr.push(e)
  evsByKey.set(e.match_key, arr)
}
const dupByKey = []
let dupFalsePositiveRisk = 0
for (const [match_key, evs] of evsByKey) {
  const groups = new Map()
  for (const e of evs) {
    if (!e.utr || !String(e.utr).trim()) continue
    const gk = `${String(e.utr).toUpperCase().trim()}|${e.net_inr}|${e.gst_inr}|${e.payment_component ?? ''}`
    const arr = groups.get(gk) ?? []
    arr.push(e)
    groups.set(gk, arr)
  }
  for (const [gk, arr] of groups) {
    if (arr.length > 1) {
      const distinctSource = new Set(arr.map((a) => a.source_event_id)).size
      dupByKey.push({ match_key, group: gk, event_ids: arr.map((a) => a.id), distinct_sources: distinctSource })
      if (distinctSource > 1) dupFalsePositiveRisk += 1
    }
  }
}

const { data: sbi75 } = await sb.from('insurance_recon_events').select('*').eq('id', 75).maybeSingle()
const sbi2806 = (await sb.from('insurance_recon_events').select('*').eq('id', 2806).maybeSingle()).data

writeFileSync(
  resolve(EVIDENCE_DIR, 'BODYSHOP-INS-RECON-001_PHASE1_DUPLICATE_FINANCIAL.json'),
  JSON.stringify(
    {
      duplicate_groups_within_claim: dupByKey.length,
      groups_with_distinct_source_event_ids: dupFalsePositiveRisk,
      note: 'Same UTR+amount+component within one match_key flags DUPLICATE_FINANCIAL_EVIDENCE; distinct source_event_id pairs need human review (forwarded mail, not double-count in effective sums).',
      sbi_events: { id_75: sbi75, id_2806: sbi2806 },
      groups_sample: dupByKey.slice(0, 50),
    },
    null, 2,
  ),
)

// Golden cases excerpt
const GOLDEN = [
  'ICICI Lombard|MOT18182634',
  'Tata AIG|TP20038298',
  'Tata AIG|3001672209',
  'SBI General|MVO4114047',
  'SBI General Insurance|MVO4114047',
]
const golden = {}
for (const k of GOLDEN) {
  const st = statusRows.find((r) => r.match_key === k)
  const sim = perClaim.find((p) => p.match_key === k)
  golden[k] = { status: st, simulation: sim }
}
writeFileSync(
  resolve(EVIDENCE_DIR, 'BODYSHOP-INS-RECON-001_PHASE1_GOLDEN_REGRESSION.json'),
  JSON.stringify(golden, null, 2),
)

console.log('Done. Artifacts in', EVIDENCE_DIR)