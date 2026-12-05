#!/usr/bin/env node
/**
 * Read-only: compare Dot verified evidence vs appendix proposed payloads.
 * No ingest, correction, delete, or posting.
 *
 * Usage:
 *   node scripts/compare-dot-bajaj2269-verification.mjs dot-verified.json
 *   node scripts/compare-dot-bajaj2269-verification.mjs  # stdin JSON array or dry-run object
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, existsSync } from 'fs'
import { resolve } from 'path'

const ROUNDING_INR = 0.02
const APPENDIX = resolve(
  'docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_DOT_APPENDIX_BAJAJ_OC2269_OCT_ADVISORIES.json',
)

const FIELD_MAP = [
  ['claim_raw', 'proposed_ingest_payload.claim_raw'],
  ['claim_norm', 'proposed_ingest_payload.claim_norm'],
  ['vehicle', 'proposed_ingest_payload.vehicle'],
  ['invoice_reference', 'invoice_reference'],
  ['gross_inr', 'source_financials_as_reported.gross_inr'],
  ['gst_inr', 'source_financials_as_reported.gst_inr'],
  ['tds_inr', 'source_financials_as_reported.tds_inr'],
  ['net_inr', 'source_financials_as_reported.net_inr'],
  ['utr', 'proposed_ingest_payload.utr'],
  ['payment_component', 'eligible_financial_contribution.payment_component'],
  ['email_subject', 'proposed_ingest_payload.email_subject'],
  ['source_event_id', 'proposed_ingest_payload.source_event_id'],
]

function loadEnvLocal() {
  const p = resolve(process.cwd(), '.env.local')
  if (!existsSync(p)) return
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
  }
}

function getPath(obj, path) {
  return path.split('.').reduce((a, k) => (a == null ? undefined : a[k]), obj)
}

function numClose(a, b) {
  if (a == null && b == null) return true
  if (a == null || b == null) return false
  return Math.abs(Number(a) - Number(b)) <= ROUNDING_INR
}

function normStr(v) {
  if (v == null) return null
  const s = String(v).trim()
  return s === '' ? null : s
}

function normClaim(v) {
  const s = normStr(v)
  if (!s) return null
  return s.toUpperCase().replace(/[^A-Z0-9]/g, '')
}

function approvalFromSourceEventId(id) {
  if (!id) return null
  const m = String(id).match(/(?:payment-)?approval-(\d+)(?:G)?$/i)
  return m ? m[1] : null
}

/** Normalize Dot dry-run object or array into per-approval comparison rows. */
function normalizeDotInput(raw) {
  if (Array.isArray(raw)) {
    return raw.map((dot) => ({
      approval_reference:
        normStr(dot.approval_reference) ??
        normStr(dot.approval_no) ??
        normStr(dot.approval_number) ??
        approvalFromSourceEventId(dot.source_event_id),
      claim_raw: dot.claim_raw ?? dot.claim,
      claim_norm: dot.claim_norm,
      vehicle: dot.vehicle ?? dot.registration,
      invoice_reference: dot.invoice_reference ?? dot.bill,
      gross_inr: dot.gross_inr ?? dot.base,
      gst_inr: dot.gst_inr ?? dot.gst,
      tds_inr: dot.tds_inr ?? dot.tds,
      net_inr: dot.net_inr ?? dot.net,
      utr: dot.utr,
      payment_component: dot.payment_component,
      email_subject: dot.email_subject,
      source_event_id: dot.source_event_id,
      proposed_payload: dot,
    }))
  }

  const doc = raw
  const byApproval = new Map()

  for (const row of doc.october?.original_rows ?? []) {
    const approval = normStr(row.approval)
    const orig = row.original ?? {}
    byApproval.set(approval, {
      approval_reference: approval,
      claim_raw: orig['BAGIC Claim Ref'] ?? doc.claim,
      claim_norm: normClaim(doc.claim ?? orig['BAGIC Claim Ref']),
      vehicle: orig['Registration Id'] ?? doc.registration,
      invoice_reference: orig['Bill No'] ?? doc.bill,
      gross_inr: row.base,
      gst_inr: row.gst,
      tds_inr: row.tds,
      net_inr: row.net,
      workbook_row: row.row,
      workbook_original: orig,
    })
  }

  for (const p of doc.proposed_ingestion_payloads ?? []) {
    const approval = approvalFromSourceEventId(p.source_event_id)
    const base = byApproval.get(approval) ?? { approval_reference: approval }
    byApproval.set(approval, {
      ...base,
      utr: p.utr,
      payment_component: p.payment_component,
      email_subject: p.email_subject,
      source_event_id: p.source_event_id,
      gross_inr: base.gross_inr ?? p.gross_inr,
      tds_inr: base.tds_inr ?? p.tds_inr,
      net_inr: base.net_inr ?? p.net_inr,
      proposed_payload: p,
      monetary_gst_inr: p.gst_inr ?? null,
    })
  }

  return [...byApproval.values()].filter((r) => r.approval_reference)
}

async function loadProductionContext(sb, matchKey, proposedIds) {
  const { data: byKey, error: e1 } = await sb
    .from('insurance_recon_events')
    .select(
      'id, source_event_id, insurer, claim_raw, claim_norm, vehicle, utr, net_inr, gst_inr, tds_inr, payment_component, evidence_type, excluded_from_post, ingested_at',
    )
    .eq('match_key', matchKey)
  if (e1) throw e1

  const alt = []
  const seen = new Set()
  for (const id of proposedIds) {
    const { data: row } = await sb
      .from('insurance_recon_events')
      .select('id, source_event_id')
      .eq('source_event_id', id)
      .maybeSingle()
    if (row && !seen.has(row.id)) {
      alt.push(row)
      seen.add(row.id)
    }
    const suffix = id.split(':').pop()
    if (suffix) {
      const altSuffix = suffix.replace(/^payment-approval-/i, 'approval-')
      for (const pat of [suffix, altSuffix, suffix.replace(/^approval-/i, 'payment-approval-')]) {
        const { data: fuzzy } = await sb
          .from('insurance_recon_events')
          .select('id, source_event_id')
          .ilike('source_event_id', `%${pat}%`)
        for (const r of fuzzy ?? []) {
          if (!seen.has(r.id)) {
            alt.push(r)
            seen.add(r.id)
          }
        }
      }
    }
  }

  return { events_on_claim: byKey ?? [], by_proposed_or_alt_id: alt }
}

function finishReport(report, appendix, dotRows) {
  const allMatch = report.rows.every((r) => r.match)
  const claimOk = !report.notes.some((n) => n.includes('Multiple distinct claim'))
  report.technical_ingestion_ready = allMatch && claimOk && dotRows.length === 3
  report.ingestion_ready = report.technical_ingestion_ready && appendix.production_ingest_authorized === true
  report.ingest_go_no_go =
    report.technical_ingestion_ready && !report.production_evidence?.duplicate_blocking?.length
      ? 'GO_PENDING_EXPLICIT_INGEST_AUTHORIZATION'
      : 'NO-GO'
  if (!appendix.production_ingest_authorized) {
    report.notes.push('Explicit production ingest approval still required (production_ingest_authorized=false).')
  }
}

async function main() {
  loadEnvLocal()
  const appendix = JSON.parse(readFileSync(APPENDIX, 'utf8'))
  const matchKey = appendix.match_key

  let raw
  const arg = process.argv[2]
  if (arg && arg !== '-') {
    raw = JSON.parse(readFileSync(resolve(arg), 'utf8'))
  } else if (!process.stdin.isTTY) {
    raw = JSON.parse(readFileSync(0, 'utf8'))
  } else {
    console.error('Provide Dot verification JSON file path or pipe JSON on stdin.')
    process.exit(2)
  }

  const dotRows = normalizeDotInput(raw)

  const proposedByApproval = new Map()
  for (const p of appendix.proposed_october_payment_advisories ?? []) {
    proposedByApproval.set(String(p.approval_no), p)
  }

  const canonicalIds =
    appendix.canonical_october_source_event_ids ??
    appendix.proposed_october_payment_advisories?.map((p) => p.proposed_ingest_payload.source_event_id) ??
    []

  const report = {
    appendix_id: appendix.appendix_id,
    appendix_status: appendix.status,
    rounding_tolerance_inr: ROUNDING_INR,
    compared_at: new Date().toISOString(),
    dot_verification_file_shape: Array.isArray(raw) ? 'array' : 'dry_run_object',
    rows: [],
    technical_ingestion_ready: false,
    ingestion_ready: false,
    ingest_go_no_go: 'NO-GO',
    posting_ready: false,
    notes: [
      'Ingestion readiness is separate from settlement posting (card #1132 posting hold).',
      'Dot values are never auto-overwritten to match the appendix.',
      'Canonical source_event_id suffix: approval-{PayAppNo} (matches Nov events 237–239 on same mailbox pattern).',
    ],
  }

  const claimsSeen = new Set()

  for (const dot of dotRows) {
    const approval = String(dot.approval_reference ?? '').replace(/G$/i, '')
    const prop = proposedByApproval.get(approval)
    const rowReport = { approval_reference: approval, diffs: [], match: true, notes: [] }

    if (!prop) {
      rowReport.match = false
      rowReport.diffs.push({ field: 'approval', dot: approval, appendix: null, note: 'No appendix row for this approval' })
      report.rows.push(rowReport)
      continue
    }

    const dotClaim = normClaim(dot.claim_raw ?? dot.claim_norm)
    const expClaim = normClaim(prop.proposed_ingest_payload.claim_norm)
    if (dotClaim && expClaim && dotClaim !== expClaim) {
      rowReport.diffs.push({ field: 'claim_identity', dot: dotClaim, appendix: expClaim })
      rowReport.match = false
    }
    claimsSeen.add(dotClaim ?? expClaim)

    for (const [dotField, appPath] of FIELD_MAP) {
      const dotVal =
        dot[dotField] ??
        (dotField === 'invoice_reference' ? dot.invoice_reference : undefined) ??
        getPath(dot.proposed_payload, dotField)
      const appVal = getPath(prop, appPath)
      if (dotVal == null && appVal == null) continue
      if (dotField.endsWith('_inr') && dotField !== 'gst_inr') {
        if (!numClose(dotVal, appVal)) {
          rowReport.match = false
          rowReport.diffs.push({ field: dotField, dot: dotVal, appendix: appVal })
        }
      } else if (dotField === 'gst_inr') {
        if (dot.monetary_gst_inr != null && Number(dot.monetary_gst_inr) !== 0) {
          rowReport.notes.push('Dot payload includes monetary gst_inr; canonical ingest omits top-level gst_inr')
        }
        if (!numClose(dotVal, appVal)) {
          rowReport.diffs.push({
            field: 'source_gst_inr',
            dot: dotVal,
            appendix: appVal,
            note: 'Compare workbook source GST only',
          })
        }
      } else if (dotField === 'claim_raw' || dotField === 'claim_norm') {
        if (normClaim(dotVal) !== normClaim(appVal)) {
          rowReport.match = false
          rowReport.diffs.push({ field: dotField, dot: dotVal, appendix: appVal })
        }
      } else if (dotField === 'source_event_id') {
        const canon = prop.proposed_ingest_payload.source_event_id
        if (normStr(dotVal) !== normStr(canon)) {
          rowReport.diffs.push({
            field: 'source_event_id',
            dot: dotVal,
            appendix: canon,
            note: 'Legacy payment-approval-* superseded by canonical approval-*',
          })
        }
      } else if (normStr(dotVal) !== normStr(appVal)) {
        rowReport.match = false
        rowReport.diffs.push({ field: dotField, dot: dotVal, appendix: appVal })
      }
    }

    if (dot.payment_component && prop.eligible_financial_contribution?.payment_component) {
      if (normStr(dot.payment_component) !== normStr(prop.eligible_financial_contribution.payment_component)) {
        rowReport.match = false
        rowReport.diffs.push({
          field: 'payment_component',
          dot: dot.payment_component,
          appendix: prop.eligible_financial_contribution.payment_component,
        })
      }
    }

    report.rows.push(rowReport)
  }

  if (claimsSeen.size > 1) {
    report.notes.push('Multiple distinct claim identities across Dot rows — verify source before ingest.')
  }

  report.posting_ready = false
  report.posting_blockers = [
    'posting_hold repair_card_id 1132',
    'Accounts bank credit verification for Oct and Nov UTRs',
    'tracker DO not verified on card',
    'explicit posting approval not in scope',
  ]

  const url = process.env.VITE_SUPABASE_URL
  const key = process.env.VITE_SUPABASE_SERVICE_KEY

  if (url && key) {
    const sb = createClient(url, key)
    const ctx = await loadProductionContext(sb, matchKey, canonicalIds)
    const exactDupes = ctx.by_proposed_or_alt_id.filter((r) => canonicalIds.includes(r.source_event_id))
    report.production_evidence = {
      match_key: matchKey,
      active_event_count: ctx.events_on_claim.length,
      preserve_event_ids: appendix.preserve_production_events_unchanged?.map((e) => e.id),
      duplicate_exact_canonical_source_event_id: exactDupes,
      related_source_event_ids: [...new Set(ctx.by_proposed_or_alt_id.map((r) => r.source_event_id))],
      duplicate_blocking: exactDupes,
      october_insurer_rows_present: ctx.events_on_claim.some(
        (e) =>
          !e.excluded_from_post &&
          e.payment_component === 'MAIN' &&
          String(e.source_event_id).includes('1a148d0f40e49908'),
      ),
    }
    if (exactDupes.length > 0) {
      report.technical_ingestion_ready = false
      report.notes.push('Canonical source_event_id already exists in production — do not blind re-ingest.')
    }
    finishReport(report, appendix, dotRows)
    console.log(JSON.stringify(report, null, 2))
    process.exit(report.technical_ingestion_ready ? 0 : 1)
  }

  finishReport(report, appendix, dotRows)
  console.log(JSON.stringify(report, null, 2))
  process.exit(report.technical_ingestion_ready ? 0 : 1)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})