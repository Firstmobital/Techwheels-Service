import {
  getBodyshopSettlement,
  postDoRelease,
  postedDoComponentAmounts,
  reverseSettlementLine,
  upsertBodyshopSettlementHeader,
  type BodyshopSettlementLine,
} from './api/bodyshopSettlement'
import { supabase } from './supabase'
import {
  insuranceReconExcludedUnvalidatedPaymentMailEvent,
  pickInsuranceReconDisplayEvent,
} from './insuranceReconEvidenceSelection'

export {
  insuranceReconExcludedUnvalidatedPaymentMailEvent,
  pickInsuranceReconDisplayEvent,
} from './insuranceReconEvidenceSelection'

/** IST start of bodyshop mailbox queue FY window (Mar 2026 → present). */
export const INSURANCE_RECON_QUEUE_SINCE_ISO = '2026-03-01T00:00:00+05:30'

export type InsuranceReconMailboxTimeScope = 'realtime_7d' | 'since_mar_2026' | 'all_loaded'

export function insuranceReconSinceForScope(scope: InsuranceReconMailboxTimeScope): string | null {
  if (scope === 'realtime_7d') {
    return new Date(Date.now() - 7 * 86400000).toISOString()
  }
  if (scope === 'since_mar_2026') return INSURANCE_RECON_QUEUE_SINCE_ISO
  return null
}

export type InsuranceReconActionCode =
  | 'OK'
  | 'NO_CARD'
  | 'DO_CAPTURE_MISSING'
  | 'DO_AMOUNT_MISMATCH'
  | 'POST_MISSING'
  | 'REF_MISSING'
  | 'AMOUNT_MISMATCH'
  | 'BATCH_LEAK'
  | string

/** Approved KPI revision stamped on claim_status after gated refresh (DBL-0129). */
export const INSURANCE_RECON_KPI_REVISION_ACTIVE = '20261205-dbl-0128'

/** Phase 2 P1 financial duplicate dedup revision (pilot + batched refresh). */
export const INSURANCE_RECON_DEDUP_REVISION_ACTIVE = '20261205-dbl-0130'

/** Phase 2 P2 tranche classification revision (production DB-wide). */
export const INSURANCE_RECON_P2_REVISION_ACTIVE = '20261205-dbl-0149-phase2'

export function insuranceReconP2ClassificationActive(
  integrityFlags?: Record<string, unknown> | null,
): boolean {
  return (
    integrityFlags?.p2_classification_active === true ||
    integrityFlags?.p2_classification_revision === INSURANCE_RECON_P2_REVISION_ACTIVE
  )
}

export function insuranceReconKpiRevisionActive(
  integrityFlags?: Record<string, unknown> | null,
): boolean {
  return integrityFlags?.kpi_calculation_revision === INSURANCE_RECON_KPI_REVISION_ACTIVE
}

export function insuranceReconFinancialDedupActive(
  integrityFlags?: Record<string, unknown> | null,
): boolean {
  return (
    integrityFlags?.financial_duplicate_dedup === true &&
    (integrityFlags?.financial_duplicate_dedup_revision === INSURANCE_RECON_DEDUP_REVISION_ACTIVE ||
      integrityFlags?.financial_duplicate_dedup_revision == null)
  )
}

/** Mixed revision when global dedup is on but some loaded rows lack the dedup stamp. */
export function insuranceReconRevisionCoverage(rows: InsuranceReconGapRow[]) {
  const dedupStamped = rows.filter((r) => insuranceReconFinancialDedupActive(r.integrity_flags)).length
  return {
    total: rows.length,
    dedup_stamped: dedupStamped,
    stale_calculation: rows.length - dedupStamped,
    fully_aligned: dedupStamped === rows.length && rows.length > 0,
  }
}

/** Sum advised Main/GST/TDS only for rows on the active dedup revision (validated subset). */
export function insuranceReconValidatedFinancialTotals(rows: InsuranceReconGapRow[]) {
  let main = 0
  let gst = 0
  let tds = 0
  for (const r of rows) {
    if (!insuranceReconFinancialDedupActive(r.integrity_flags)) continue
    const a = insuranceReconAdvisedAmounts(r)
    main += Number(a.main ?? 0)
    gst += Number(a.gst ?? 0)
    tds += Number(a.tds ?? 0)
  }
  return { main, gst, tds, row_count: rows.filter((r) => insuranceReconFinancialDedupActive(r.integrity_flags)).length }
}

/**
 * Validated payment advice for UI eligibility (not DO liability).
 * Prefers `insurance_recon_claim_status.effective_*` maintained with `bodyshop_recon_has_validated_payment_advice`.
 * Falls back to `insuranceReconAdvisedAmounts` only when effective components are blank (pre-refresh rows).
 */
/** DBL-0183/0186: effective MAIN/TDS/GST despite source `excluded_from_post` on the advisory row. */
export function insuranceReconPartialAdvisoryAuthority(
  row: Pick<
    InsuranceReconClaimStatusRow,
    | 'suggested_main'
    | 'suggested_gst'
    | 'suggested_tds'
    | 'effective_main'
    | 'effective_gst'
    | 'effective_tds'
    | 'integrity_flags'
  > & { evidence_excluded?: boolean },
): boolean {
  if (!row.evidence_excluded) return false
  if (row.integrity_flags?.partial_advisory_authority === true) return true
  return insuranceReconHasValidatedPaymentAdvice(row)
}

/** Mailbox KPI / Recovery aggregate eligibility (immutable Dot exclusion flags preserved on events). */
export function insuranceReconMailboxFinancialRowActive(
  row: Pick<
    InsuranceReconClaimStatusRow,
    | 'integrity_flags'
    | 'suggested_main'
    | 'suggested_gst'
    | 'suggested_tds'
    | 'effective_main'
    | 'effective_gst'
    | 'effective_tds'
  > & { evidence_excluded?: boolean },
): boolean {
  if (!insuranceReconFinancialDedupActive(row.integrity_flags)) return false
  if (!row.evidence_excluded) return true
  return insuranceReconPartialAdvisoryAuthority(row)
}

export function insuranceReconHasValidatedPaymentAdvice(
  row: Pick<
    InsuranceReconClaimStatusRow,
    'suggested_main' | 'suggested_gst' | 'suggested_tds' | 'effective_main' | 'effective_gst' | 'effective_tds' | 'integrity_flags'
  >,
): boolean {
  const fromEffective =
    (Number(row.effective_main) || 0) > 0.01 ||
    (Number(row.effective_gst) || 0) > 0.01 ||
    (Number(row.effective_tds) || 0) > 0.01
  if (fromEffective) return true
  const a = insuranceReconAdvisedAmounts(row)
  return (
    (Number(a.main) || 0) > 0.01 ||
    (Number(a.gst) || 0) > 0.01 ||
    (Number(a.tds) || 0) > 0.01
  )
}

export function insuranceReconAdvisedAmounts(
  row: Pick<
    InsuranceReconClaimStatusRow,
    'suggested_main' | 'suggested_gst' | 'suggested_tds' | 'effective_main' | 'effective_gst' | 'effective_tds' | 'integrity_flags'
  >,
): { main: number | null; gst: number | null; tds: number | null } {
  const dedupActive = insuranceReconFinancialDedupActive(row.integrity_flags)
  const kpiActive = insuranceReconKpiRevisionActive(row.integrity_flags)
  const p2Active = insuranceReconP2ClassificationActive(row.integrity_flags)
  const p2TrancheSplit = row.integrity_flags?.p2_tranche_split === true
  const partialAdvisoryAuthority = row.integrity_flags?.partial_advisory_authority === true
  const gstDoubleCountRisk =
    row.integrity_flags?.gst_double_count_risk === true &&
    !p2TrancheSplit &&
    !partialAdvisoryAuthority
  // Component sums (MAIN vs GST_ONLY tranches) live on effective_* after P1 dedup refresh.
  if (dedupActive || p2Active) {
    return {
      main: row.effective_main ?? row.suggested_main ?? null,
      gst: row.effective_gst ?? row.suggested_gst ?? null,
      tds: row.effective_tds ?? row.suggested_tds ?? null,
    }
  }
  if (kpiActive) {
    return {
      main: row.suggested_main ?? row.effective_main ?? null,
      gst: row.suggested_gst ?? row.effective_gst ?? null,
      tds: row.suggested_tds ?? row.effective_tds ?? null,
    }
  }
  if (gstDoubleCountRisk) {
    return {
      main: row.effective_main ?? row.suggested_main ?? null,
      gst: row.effective_gst ?? row.suggested_gst ?? null,
      tds: row.effective_tds ?? row.suggested_tds ?? null,
    }
  }
  return {
    main: row.suggested_main ?? null,
    gst: row.suggested_gst ?? null,
    tds: row.suggested_tds ?? null,
  }
}

/** P4 dev: outstanding vs advice from authoritative backend fields (no local formula duplication when effective_* present). */
export function insuranceReconOutstandingVsAdvice(
  row: Pick<
    InsuranceReconClaimStatusRow,
    | 'suggested_main'
    | 'suggested_gst'
    | 'suggested_tds'
    | 'effective_main'
    | 'effective_gst'
    | 'effective_tds'
    | 'effective_liability_inr'
    | 'integrity_flags'
  >,
): { outstanding: number | null; liability_known: boolean; net_advised: number | null } {
  const advised = insuranceReconAdvisedAmounts(row)
  const main = advised.main ?? 0
  const gst = advised.gst ?? 0
  const netAdvised = advised.main != null || advised.gst != null ? main + gst : null
  const liab = row.effective_liability_inr
  const liabilityKnown = liab != null && !Number.isNaN(Number(liab))
  if (!liabilityKnown || netAdvised == null) {
    return { outstanding: null, liability_known: liabilityKnown, net_advised: netAdvised }
  }
  return { outstanding: Number(liab) - netAdvised, liability_known: true, net_advised: netAdvised }
}

export interface InsuranceReconClaimStatusRow {
  match_key: string
  repair_card_id: number | null
  match_confidence: number | null
  last_event_at: string | null
  action_code: InsuranceReconActionCode | null
  exception_codes?: string[] | null
  mail_do_inr?: number | null
  internal_do_inr?: number | null
  suggested_main: number | null
  suggested_gst: number | null
  suggested_tds: number | null
  suggested_reference: string | null
  effective_main?: number | null
  effective_gst?: number | null
  effective_tds?: number | null
  effective_liability_inr?: number | null
  integrity_flags?: Record<string, unknown> | null
  matcher_version_used?: string | null
  messages: unknown
  updated_at?: string | null
}

export interface InsuranceReconRecentEventRow {
  id: number
  source_event_id: string
  match_key: string | null
  event_type: string
  insurer: string | null
  claim_raw: string | null
  vehicle: string | null
  net_inr: number | null
  gst_inr?: number | null
  tds_inr?: number | null
  utr: string | null
  evidence_type: string | null
  excluded_from_post: boolean
  ingested_at: string
  repair_card_id?: number | null
  action_code?: string | null
  match_confidence?: number | null
  email_subject?: string | null
  gmail_references?: string | null
  email_date_ist?: string | null
}

type InsuranceReconEventEvidence = Pick<
  InsuranceReconRecentEventRow,
  | 'match_key'
  | 'insurer'
  | 'claim_raw'
  | 'vehicle'
  | 'event_type'
  | 'evidence_type'
  | 'excluded_from_post'
  | 'email_subject'
  | 'gmail_references'
  | 'ingested_at'
  | 'email_date_ist'
  | 'utr'
  | 'net_inr'
  | 'gst_inr'
  | 'tds_inr'
  | 'source_event_id'
> & {
  source_email_date?: string | null
  source_email_received_at?: string | null
  email_received_precision?: string | null
  effective_status?: string | null
}

type OperationalDoMailMeta = {
  earliestDoEmailReceivedAt: string | null
  earliestDoEmailReceivedPrecision: string | null
  earliestDoEmailDateIst: string | null
  /** Earliest ingest of operational DO rows when insurer email received is unknown. */
  earliestDoOperationalIngestAt: string | null
  latestDoGstInr: number | null
  latestDoTdsInr: number | null
}

type OperationalAdviceMailMeta = {
  earliestAdviceEmailReceivedAt: string | null
  earliestAdviceEmailReceivedPrecision: string | null
  earliestAdviceEmailDateIst: string | null
  earliestAdviceOperationalIngestAt: string | null
}

function insuranceReconOperationalDoEvent(
  e: Pick<
    InsuranceReconEventEvidence,
    'event_type' | 'excluded_from_post' | 'effective_status' | 'source_event_id'
  >,
): boolean {
  if (String(e.event_type ?? '') !== 'insurance_do') return false
  if (e.excluded_from_post) return false
  if (isInsuranceReconSmokeSourceId(e.source_event_id)) return false
  const st = String(e.effective_status ?? 'active').toLowerCase()
  return st === 'active'
}

function operationalEmailReceivedFromEvent(
  e: Pick<
    InsuranceReconEventEvidence,
    'source_email_received_at' | 'source_email_date' | 'email_date_ist' | 'email_received_precision'
  >,
): { at: string | null; day: string | null; precision: string | null } {
  const at = e.source_email_received_at ? String(e.source_email_received_at) : null
  const rawDay = e.source_email_date ?? e.email_date_ist
  const day =
    at != null
      ? new Date(at).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
      : rawDay
        ? String(rawDay).slice(0, 10)
        : null
  const precision = at
    ? e.email_received_precision === 'date_only'
      ? 'date_only'
      : 'instant'
    : day
      ? 'date_only'
      : null
  return {
    at,
    day: day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null,
    precision,
  }
}

function earliestReceivedAt(cur: string | null, next: string | null): string | null {
  if (!next) return cur
  if (!cur) return next
  return Date.parse(next) < Date.parse(cur) ? next : cur
}

function insuranceReconOperationalAdviceEvent(
  e: Pick<
    InsuranceReconEventEvidence,
    'event_type' | 'excluded_from_post' | 'effective_status' | 'source_event_id'
  >,
): boolean {
  if (String(e.event_type ?? '') !== 'payment_advisory') return false
  if (e.excluded_from_post) return false
  if (isInsuranceReconSmokeSourceId(e.source_event_id)) return false
  const st = String(e.effective_status ?? 'active').toLowerCase()
  return st === 'active'
}

/** Mailbox rows that may carry payment-advice timestamps before engine validates MAIN/GST/TDS. */
function insuranceReconAdviceMailTimelineEvent(
  e: Pick<
    InsuranceReconEventEvidence,
    'event_type' | 'excluded_from_post' | 'effective_status' | 'source_event_id' | 'email_subject'
  >,
): boolean {
  if (insuranceReconOperationalAdviceEvent(e)) return true
  const t = String(e.event_type ?? '')
  if (t === 'mailbox_evidence') return true
  if (t === 'exception') {
    const blob = `${e.source_event_id ?? ''} ${e.email_subject ?? ''}`.toLowerCase()
    if (blob.includes('fund transfer') || blob.includes('exception-deferred-gst')) return true
  }
  return false
}

function absorbOperationalAdviceMailMeta(
  meta: OperationalAdviceMailMeta | undefined,
  e: InsuranceReconEventEvidence,
): OperationalAdviceMailMeta {
  const next: OperationalAdviceMailMeta = meta ?? {
    earliestAdviceEmailReceivedAt: null,
    earliestAdviceEmailReceivedPrecision: null,
    earliestAdviceEmailDateIst: null,
    earliestAdviceOperationalIngestAt: null,
  }
  if (!insuranceReconAdviceMailTimelineEvent(e)) return next
  const recv = operationalEmailReceivedFromEvent(e)
  next.earliestAdviceEmailReceivedAt = earliestReceivedAt(
    next.earliestAdviceEmailReceivedAt,
    recv.at,
  )
  if (recv.at && !next.earliestAdviceEmailReceivedPrecision) {
    next.earliestAdviceEmailReceivedPrecision = recv.precision
  }
  if (recv.day && (!next.earliestAdviceEmailDateIst || recv.day < next.earliestAdviceEmailDateIst)) {
    next.earliestAdviceEmailDateIst = recv.day
  }
  const ing = e.ingested_at ? String(e.ingested_at) : null
  if (
    ing &&
    (!next.earliestAdviceOperationalIngestAt || ing < next.earliestAdviceOperationalIngestAt)
  ) {
    next.earliestAdviceOperationalIngestAt = ing
  }
  return next
}

function absorbOperationalDoMailMeta(
  meta: OperationalDoMailMeta | undefined,
  e: InsuranceReconEventEvidence,
): OperationalDoMailMeta {
  const next: OperationalDoMailMeta = meta ?? {
    earliestDoEmailReceivedAt: null,
    earliestDoEmailReceivedPrecision: null,
    earliestDoEmailDateIst: null,
    earliestDoOperationalIngestAt: null,
    latestDoGstInr: null,
    latestDoTdsInr: null,
  }
  if (!insuranceReconOperationalDoEvent(e)) return next
  const recv = operationalEmailReceivedFromEvent(e)
  next.earliestDoEmailReceivedAt = earliestReceivedAt(next.earliestDoEmailReceivedAt, recv.at)
  if (recv.at && !next.earliestDoEmailReceivedPrecision) {
    next.earliestDoEmailReceivedPrecision = recv.precision
  }
  if (recv.day && (!next.earliestDoEmailDateIst || recv.day < next.earliestDoEmailDateIst)) {
    next.earliestDoEmailDateIst = recv.day
  }
  const ing = e.ingested_at ? String(e.ingested_at) : null
  if (ing && (!next.earliestDoOperationalIngestAt || ing < next.earliestDoOperationalIngestAt)) {
    next.earliestDoOperationalIngestAt = ing
  }
  const gst = e.gst_inr != null ? Number(e.gst_inr) : 0
  const tds = e.tds_inr != null ? Number(e.tds_inr) : 0
  if (gst > 0.01) next.latestDoGstInr = gst
  if (tds > 0.01) next.latestDoTdsInr = tds
  return next
}

/** Payment-advice-only mailbox fallback; insurance_do net_inr is DO liability, not MAIN advice. */
export function insuranceReconMailboxEventAdvisedFallback(
  ev: Pick<
    InsuranceReconRecentEventRow,
    'event_type' | 'excluded_from_post' | 'net_inr' | 'gst_inr' | 'tds_inr'
  > | undefined,
  advised: { main: number | null; gst: number | null; tds: number | null },
): { main: number | null; gst: number | null; tds: number | null } {
  if (!ev || ev.excluded_from_post) return { main: null, gst: null, tds: null }
  const paymentAdvice = String(ev.event_type ?? '') === 'payment_advisory'
  return {
    main:
      advised.main ??
      (paymentAdvice && ev.net_inr != null ? Number(ev.net_inr) : null),
    gst:
      advised.gst ??
      (paymentAdvice && ev.gst_inr != null ? Number(ev.gst_inr) : null),
    tds:
      advised.tds ??
      (paymentAdvice && ev.tds_inr != null ? Number(ev.tds_inr) : null),
  }
}

type MailTimelineMeta = {
  earliestEmailReceivedAt: string | null
  earliestEmailReceivedPrecision: string | null
  earliestEmailDateIst: string | null
  firstIngestedAt: string | null
  latestIngestedAt: string | null
}

/** PostgREST rejects very long `in.(...)` filters on match_key (~1.3k keys → HTTP 400). */
const RECON_IN_QUERY_CHUNK = 120

function chunkArray<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

function absorbInsuranceReconMailTimeline(
  meta: MailTimelineMeta | undefined,
  e: Pick<
    InsuranceReconEventEvidence,
    'email_date_ist' | 'ingested_at' | 'source_email_received_at' | 'source_email_date' | 'email_received_precision'
  >,
): MailTimelineMeta {
  const next: MailTimelineMeta = meta ?? {
    earliestEmailReceivedAt: null,
    earliestEmailReceivedPrecision: null,
    earliestEmailDateIst: null,
    firstIngestedAt: null,
    latestIngestedAt: null,
  }
  const recv = operationalEmailReceivedFromEvent(e)
  next.earliestEmailReceivedAt = earliestReceivedAt(next.earliestEmailReceivedAt, recv.at)
  if (recv.at && !next.earliestEmailReceivedPrecision) {
    next.earliestEmailReceivedPrecision = recv.precision
  }
  if (
    recv.day &&
    (!next.earliestEmailDateIst || recv.day < next.earliestEmailDateIst)
  ) {
    next.earliestEmailDateIst = recv.day
  }
  const ingested = e.ingested_at ? String(e.ingested_at) : null
  if (ingested) {
    if (!next.firstIngestedAt || ingested < next.firstIngestedAt) next.firstIngestedAt = ingested
    if (!next.latestIngestedAt || ingested > next.latestIngestedAt) next.latestIngestedAt = ingested
  }
  return next
}

function asRowArray(data: unknown): InsuranceReconClaimStatusRow[] {
  if (Array.isArray(data)) return data as InsuranceReconClaimStatusRow[]
  if (typeof data === 'string') {
    try {
      const parsed = JSON.parse(data) as unknown
      return Array.isArray(parsed) ? (parsed as InsuranceReconClaimStatusRow[]) : []
    } catch {
      return []
    }
  }
  return []
}

export async function listInsuranceReconAudit(params?: {
  since?: string
  insurer?: string
  actionCode?: string
}): Promise<InsuranceReconClaimStatusRow[]> {
  const { data, error } = await supabase.rpc('list_bodyshop_insurance_recon_audit', {
    p_since: params?.since ?? null,
    p_insurer: params?.insurer ?? null,
    p_action_code: params?.actionCode && params.actionCode !== 'all' ? params.actionCode : null,
  })
  if (error) throw error
  return asRowArray(data)
}

export interface ReconDoPaymentPrefill {
  main: number | null
  gst: number | null
  tds: number | null
  reference: string | null
  /** When posting from mailbox recon — matcher refresh after DO payment. */
  matchKey?: string | null
}

const EXCEPTION_SHORT_LABELS: Record<string, string> = {
  NO_CARD: 'No job card',
  DO_CAPTURE_MISSING: 'DO not on tracker',
  DO_AMOUNT_MISMATCH: 'DO amount mismatch',
  POST_MISSING: 'Payment not posted',
  REF_MISSING: 'Missing UTR/ref',
  AMOUNT_MISMATCH: 'Amount mismatch',
  BATCH_LEAK: 'Batch control leak',
  DUPLICATE_FINANCIAL_EVIDENCE: 'Duplicate payment evidence',
}

export function insuranceReconExceptionLabel(code: string): string {
  return EXCEPTION_SHORT_LABELS[code] ?? code.replace(/_/g, ' ').toLowerCase()
}

export function formatInsuranceReconMessages(msgs: unknown): string {
  if (msgs == null) return ''
  if (Array.isArray(msgs)) {
    return msgs
      .map((m) => {
        if (typeof m === 'string') return m
        if (m && typeof m === 'object' && 'text' in m) return String((m as { text?: string }).text ?? '')
        if (m && typeof m === 'object' && 'code' in m) {
          const c = (m as { code?: string }).code
          return c ? insuranceReconExceptionLabel(c) : ''
        }
        return ''
      })
      .filter(Boolean)
      .join(' · ')
  }
  if (typeof msgs === 'object') return ''
  return String(msgs)
}

export function buildReconDoPaymentPrefill(row: InsuranceReconGapRow): ReconDoPaymentPrefill | null {
  if (row.evidence_excluded && !insuranceReconPartialAdvisoryAuthority(row)) return null
  if (insuranceReconRowExceptions(row).includes('DUPLICATE_FINANCIAL_EVIDENCE')) return null
  const reference = (row.advised_utr ?? row.suggested_reference ?? '').trim() || null
  const pos = (n: number | null | undefined) => {
    if (n == null || Number.isNaN(Number(n))) return null
    const v = Number(n)
    return v > 0.005 ? Math.round(v * 100) / 100 : null
  }
  const main = pos(row.gap_main) ?? pos(row.suggested_main != null ? Number(row.suggested_main) - row.posted_main : null)
  const gst = pos(row.gap_gst) ?? pos(row.suggested_gst != null ? Number(row.suggested_gst) - row.posted_gst : null)
  const tds = pos(row.gap_tds) ?? pos(row.suggested_tds != null ? Number(row.suggested_tds) - row.posted_tds : null)
  if (!reference && main == null && gst == null && tds == null) return null
  return { main, gst, tds, reference, matchKey: row.match_key }
}

function roundInr2(n: number): number {
  return Math.round(n * 100) / 100
}

function positiveInrDelta(n: number | null | undefined): number | null {
  if (n == null || Number.isNaN(Number(n))) return null
  const v = roundInr2(Number(n))
  return v > 0.005 ? v : null
}

/** Main vs GST rounding on mismatch rows (₹0.03 slips are common). */
const RECON_COMPONENT_SWAP_TOLERANCE_INR = 0.05

export function reconDoPaymentPrefillHasDoAmounts(plan: ReconDoPaymentPrefill): boolean {
  return (plan.main ?? 0) > 0.005 || (plan.gst ?? 0) > 0.005 || (plan.tds ?? 0) > 0.005
}

type InsuranceDoPosted = { main: number; gst: number; tds: number }

type PostedDoLinePick = Pick<
  BodyshopSettlementLine,
  'party' | 'line_type' | 'component' | 'amount' | 'is_reversed'
>

function postedTotalsFromSettlementLines(lines: PostedDoLinePick[]): InsuranceDoPosted {
  const p = postedDoComponentAmounts(lines)
  return {
    main: roundInr2(p.basicAmount ?? 0),
    gst: roundInr2(p.gstAmount ?? 0),
    tds: roundInr2(p.tdsAmount ?? 0),
  }
}

async function fetchPostedInsuranceDoComponents(repairCardId: number): Promise<InsuranceDoPosted> {
  const { data: lines, error } = await supabase
    .from('bodyshop_settlement_lines')
    .select('party, line_type, component, amount, is_reversed')
    .eq('repair_card_id', repairCardId)
    .eq('party', 'insurance')
  if (error) throw error
  return postedTotalsFromSettlementLines((lines ?? []) as PostedDoLinePick[])
}

function detectMainGstComponentSwap(
  posted: InsuranceDoPosted,
  advised: { main: number | null; gst: number | null; tds: number | null },
): { mainReduce: number; gstPost: number } | null {
  if (advised.main == null || advised.gst == null) return null
  const mainExcess = roundInr2(posted.main - advised.main)
  const gstShort = roundInr2(advised.gst - posted.gst)
  if (mainExcess <= 0.005 || gstShort <= 0.005) return null
  if (Math.abs(mainExcess - gstShort) <= RECON_COMPONENT_SWAP_TOLERANCE_INR) {
    return { mainReduce: mainExcess, gstPost: gstShort }
  }
  return null
}

/** Main over-posted with GST/TDS under-posted (amount landed in the wrong component bucket). */
export function insuranceReconComponentSwapFix(row: InsuranceReconGapRow): {
  mainReduce: number
  gstPost?: number
  tdsPost?: number
} | null {
  const advised = insuranceReconAdvisedAmounts(row)
  const fromPosted = detectMainGstComponentSwap(
    { main: row.posted_main, gst: row.posted_gst, tds: row.posted_tds },
    advised,
  )
  if (fromPosted) {
    return { mainReduce: fromPosted.mainReduce, gstPost: fromPosted.gstPost }
  }
  const gapMain = row.gap_main != null ? Number(row.gap_main) : null
  if (gapMain == null || gapMain >= -0.005) return null
  const mainReduce = roundInr2(-gapMain)
  const gstPost = positiveInrDelta(row.gap_gst)
  const tdsPost = positiveInrDelta(row.gap_tds)
  if (!gstPost && !tdsPost) return null
  if (gstPost != null && Math.abs(mainReduce - roundInr2(gstPost)) <= RECON_COMPONENT_SWAP_TOLERANCE_INR) {
    return { mainReduce, gstPost, ...(tdsPost ? { tdsPost } : {}) }
  }
  const other = roundInr2((gstPost ?? 0) + (tdsPost ?? 0))
  if (other > 0.005 && Math.abs(mainReduce - other) <= RECON_COMPONENT_SWAP_TOLERANCE_INR) {
    return { mainReduce, ...(gstPost ? { gstPost } : {}), ...(tdsPost ? { tdsPost } : {}) }
  }
  return null
}

export function insuranceReconRowNeedsComponentAlignFix(row: InsuranceReconGapRow): boolean {
  if (!row.repair_card_id) return false
  if (row.evidence_excluded && !insuranceReconPartialAdvisoryAuthority(row)) return false
  if (insuranceReconMailClaimConflictsCard(row)) return false
  if (insuranceReconRowExceptions(row).includes('DUPLICATE_FINANCIAL_EVIDENCE')) return false
  const advised = insuranceReconAdvisedAmounts(row)
  const posted = { main: row.posted_main, gst: row.posted_gst, tds: row.posted_tds }
  if (detectMainGstComponentSwap(posted, advised)) return true
  if (insuranceReconComponentSwapFix(row)) return true
  if (advised.main != null && Math.abs(posted.main - advised.main) > 0.01) return true
  if (advised.gst != null && Math.abs(posted.gst - advised.gst) > 0.01) return true
  if (advised.tds != null && Math.abs(posted.tds - advised.tds) > 0.01) return true
  return (
    positiveInrDelta(row.gap_main) != null ||
    positiveInrDelta(row.gap_gst) != null ||
    positiveInrDelta(row.gap_tds) != null
  )
}

/** Ledger deltas for confirm UI; Fix applies full align to mail advice. */
export function insuranceReconAmountMismatchFixPlan(row: InsuranceReconGapRow): ReconDoPaymentPrefill | null {
  if (!row.repair_card_id) return null
  if (row.evidence_excluded && !insuranceReconPartialAdvisoryAuthority(row)) return null
  if (!rowHasInsuranceReconException(row, 'AMOUNT_MISMATCH')) return null
  if (insuranceReconRowExceptions(row).includes('DUPLICATE_FINANCIAL_EVIDENCE')) return null
  if (!insuranceReconRowNeedsComponentAlignFix(row)) return null

  const reference = (row.advised_utr ?? row.suggested_reference ?? '').trim() || null
  const main =
    positiveInrDelta(row.gap_main) ??
    positiveInrDelta(
      row.suggested_main != null ? Number(row.suggested_main) - row.posted_main : null,
    )
  const gst =
    positiveInrDelta(row.gap_gst) ??
    positiveInrDelta(row.suggested_gst != null ? Number(row.suggested_gst) - row.posted_gst : null)
  const tds =
    positiveInrDelta(row.gap_tds) ??
    positiveInrDelta(row.suggested_tds != null ? Number(row.suggested_tds) - row.posted_tds : null)
  return { main, gst, tds, reference, matchKey: row.match_key }
}

async function listUnreversedInsuranceComponentLines(repairCardId: number, component: 'MAIN' | 'GST' | 'TDS') {
  const { data: lines, error } = await supabase
    .from('bodyshop_settlement_lines')
    .select('id, amount')
    .eq('repair_card_id', repairCardId)
    .eq('party', 'insurance')
    .eq('line_type', 'do_component')
    .eq('component', component)
    .eq('is_reversed', false)
    .order('amount', { ascending: false })
  if (error) throw error
  return lines ?? []
}

async function listUnreversedInsuranceMainLines(repairCardId: number) {
  return listUnreversedInsuranceComponentLines(repairCardId, 'MAIN')
}

async function postInsuranceDoComponentDelta(
  repairCardId: number,
  component: 'MAIN' | 'GST' | 'TDS',
  amount: number,
  reference: string | null,
  txnDate: string | null,
  importRowToken: string,
  remarks: string,
): Promise<void> {
  const delta = roundInr2(amount)
  if (delta <= 0.005) return
  await postDoRelease({
    repairCardId,
    mainAmount: component === 'MAIN' ? delta : null,
    gstAmount: component === 'GST' ? delta : null,
    tdsAmount: component === 'TDS' ? delta : null,
    reference,
    remarks,
    txnDate,
    importRowToken,
  })
}

/** Reverse / rebook insurance do_component lines until component total matches mail advice. */
async function rebookInsuranceDoComponentToTarget(
  repairCardId: number,
  component: 'MAIN' | 'GST' | 'TDS',
  targetAmount: number,
  reference: string | null,
  txnDate: string | null,
  importRowToken: string,
): Promise<void> {
  const lines = await listUnreversedInsuranceComponentLines(repairCardId, component)
  const current = roundInr2(lines.reduce((s, line) => s + Number(line.amount ?? 0), 0))
  const target = roundInr2(targetAmount)
  if (Math.abs(current - target) <= 0.01) return

  if (current < target - 0.01) {
    await postInsuranceDoComponentDelta(
      repairCardId,
      component,
      target - current,
      reference,
      txnDate,
      importRowToken,
      'Mailbox recon gap fix',
    )
    return
  }

  const reduce = roundInr2(current - target)
  const exact = lines.find((line) => Math.abs(Number(line.amount ?? 0) - reduce) <= RECON_COMPONENT_SWAP_TOLERANCE_INR)
  if (exact?.id) {
    await reverseSettlementLine(Number(exact.id), 'Mailbox recon component reclass')
    return
  }

  const host = lines.find((line) => Number(line.amount ?? 0) >= reduce - 0.02)
  if (!host?.id) {
    throw new Error(
      `Cannot auto-adjust insurance ${component} — need to remove ₹${reduce.toLocaleString('en-IN')} but no suitable ledger line exists.`,
    )
  }
  const newAmt = roundInr2(Number(host.amount) - reduce)
  await reverseSettlementLine(Number(host.id), 'Mailbox recon component reclass')
  if (newAmt > 0.005) {
    await postInsuranceDoComponentDelta(
      repairCardId,
      component,
      newAmt,
      reference,
      txnDate,
      `${importRowToken}:rebook-${component.toLowerCase()}`,
      'Mailbox recon component reclass',
    )
  }
}

/** Move ₹ from MAIN bucket into GST/TDS: reverse a MAIN host line and repost split amounts. */
async function applyInsuranceComponentSwapRebook(
  repairCardId: number,
  swap: { mainReduce: number; gstPost?: number; tdsPost?: number },
  reference: string | null,
  txnDate: string | null,
  importRowToken: string,
): Promise<void> {
  const target = roundInr2(swap.mainReduce)
  const lines = await listUnreversedInsuranceMainLines(repairCardId)

  const postReclass = async (mainAmount: number | null, gstAmount: number | null, tokenSuffix: string) => {
    if (
      (mainAmount == null || mainAmount <= 0.005) &&
      (gstAmount == null || gstAmount <= 0.005) &&
      (swap.tdsPost ?? 0) <= 0.005
    ) {
      throw new Error('No component amounts to post after reclass')
    }
    await postDoRelease({
      repairCardId,
      mainAmount,
      gstAmount,
      tdsAmount: swap.tdsPost ?? null,
      reference,
      remarks: 'Mailbox recon component reclass',
      txnDate,
      importRowToken: `${importRowToken}:${tokenSuffix}`,
    })
  }

  const exact = lines.find(
    (line) => Math.abs(Number(line.amount ?? 0) - target) <= RECON_COMPONENT_SWAP_TOLERANCE_INR,
  )
  if (exact?.id) {
    await reverseSettlementLine(Number(exact.id), 'Mailbox recon component reclass')
    await postReclass(null, swap.gstPost ?? null, 'reclass-slice')
    return
  }

  const host = lines.find((line) => Number(line.amount ?? 0) >= target - 0.02)
  if (!host?.id) {
    throw new Error(
      `No insurance MAIN line of at least ₹${target.toLocaleString('en-IN')} to reclassify — use Post Payment to adjust the ledger manually.`,
    )
  }
  const oldMain = roundInr2(Number(host.amount))
  const newMain = roundInr2(oldMain - target)
  await reverseSettlementLine(Number(host.id), 'Mailbox recon component reclass')
  await postReclass(
    newMain > 0.005 ? newMain : null,
    swap.gstPost ?? null,
    'reclass-rebook',
  )
}

async function alignInsuranceLedgerToMailboxAdvice(
  row: InsuranceReconGapRow,
  reference: string | null,
  importRowToken: string,
): Promise<void> {
  if (!row.repair_card_id) return
  const repairCardId = row.repair_card_id
  const txnDate = row.mail_received_date_ist?.slice(0, 10) ?? null
  const advised = insuranceReconAdvisedAmounts(row)

  let posted = await fetchPostedInsuranceDoComponents(repairCardId)
  const swap = detectMainGstComponentSwap(posted, advised) ?? insuranceReconComponentSwapFix(row)
  if (swap) {
    const gstStillShort = positiveInrDelta((advised.gst ?? 0) - posted.gst)
    await applyInsuranceComponentSwapRebook(
      repairCardId,
      {
        mainReduce: swap.mainReduce,
        ...(gstStillShort != null ? { gstPost: gstStillShort } : {}),
      },
      reference,
      txnDate,
      importRowToken,
    )
    posted = await fetchPostedInsuranceDoComponents(repairCardId)
  }

  if (advised.tds != null && posted.tds > roundInr2(advised.tds) + 0.01) {
    await rebookInsuranceDoComponentToTarget(
      repairCardId,
      'TDS',
      advised.tds,
      reference,
      txnDate,
      `${importRowToken}:align-tds`,
    )
    posted = await fetchPostedInsuranceDoComponents(repairCardId)
  }

  if (advised.main != null && posted.main > roundInr2(advised.main) + 0.01) {
    await rebookInsuranceDoComponentToTarget(
      repairCardId,
      'MAIN',
      advised.main,
      reference,
      txnDate,
      `${importRowToken}:align-main`,
    )
    posted = await fetchPostedInsuranceDoComponents(repairCardId)
  }

  if (advised.gst != null && Math.abs(posted.gst - advised.gst) > 0.01) {
    await rebookInsuranceDoComponentToTarget(
      repairCardId,
      'GST',
      advised.gst,
      reference,
      txnDate,
      `${importRowToken}:align-gst`,
    )
    posted = await fetchPostedInsuranceDoComponents(repairCardId)
  }

  const main = positiveInrDelta((advised.main ?? 0) - posted.main)
  const gst = positiveInrDelta((advised.gst ?? 0) - posted.gst)
  const tds = positiveInrDelta((advised.tds ?? 0) - posted.tds)
  if (main != null || gst != null || tds != null) {
    await postDoRelease({
      repairCardId,
      mainAmount: main,
      gstAmount: gst,
      tdsAmount: tds,
      reference,
      remarks: 'Mailbox recon gap fix',
      txnDate,
      importRowToken: `${importRowToken}:top-up`,
    })
  }
}

export function insuranceReconGapFixImportToken(matchKey: string): string {
  const safe = matchKey.replace(/[^a-zA-Z0-9|:_-]/g, '_').slice(0, 100)
  return `ins-recon-amt-fix:${safe}`
}

function settlementImportDuplicateMessage(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '')
  return /duplicate key|uq_bodyshop_settlement_lines_import_row_token/i.test(msg)
}

async function refreshInsuranceReconAfterLedgerPost(row: InsuranceReconGapRow): Promise<void> {
  if (!row.repair_card_id) return
  await refreshInsuranceReconForRepairCard(row.repair_card_id)
  await refreshInsuranceReconMatchAdmin(row.match_key)
  const { data, error } = await supabase
    .from('insurance_recon_claim_status')
    .select('exception_codes, action_code')
    .eq('match_key', row.match_key)
    .maybeSingle()
  if (error) throw error
  if (data && rowHasInsuranceReconException(data as InsuranceReconClaimStatusRow, 'AMOUNT_MISMATCH')) {
    throw new Error(
      'Gap amounts were posted, but this claim still shows amount mismatch. Use Refresh recon, or post the remaining difference via Post Payment.',
    )
  }
}

export async function applyInsuranceReconAmountMismatchFix(row: InsuranceReconGapRow): Promise<'posted' | 'already_posted'> {
  const plan = insuranceReconAmountMismatchFixPlan(row)
  if (!plan || !row.repair_card_id || !insuranceReconRowNeedsComponentAlignFix(row)) {
    throw new Error(
      'No ledger correction available for this row. If Main or TDS is over-posted, use Post Payment to reverse lines manually.',
    )
  }
  const token = insuranceReconGapFixImportToken(row.match_key)
  try {
    await alignInsuranceLedgerToMailboxAdvice(row, plan.reference, token)
    await refreshInsuranceReconAfterLedgerPost(row)
    return 'posted'
  } catch (e) {
    if (!settlementImportDuplicateMessage(e)) throw e
    await refreshInsuranceReconAfterLedgerPost(row)
    return 'already_posted'
  }
}

/** Apply posted fix amounts to a gap row for immediate UI (Amount mismatch tab). */
export function insuranceReconGapRowAfterAmountFix(
  row: InsuranceReconGapRow,
  plan: ReconDoPaymentPrefill,
): InsuranceReconGapRow {
  const bump = (n: number | null | undefined) => (n != null && n > 0 ? n : 0)
  const swap = insuranceReconComponentSwapFix(row)
  const gstB = bump(swap?.gstPost ?? plan.gst)
  const tdsB = bump(swap?.tdsPost ?? plan.tds)
  const mainB = bump(plan.main)
  let posted_main = row.posted_main
  if (swap) {
    posted_main = roundInr2(Math.max(row.posted_main - swap.mainReduce, 0) + mainB)
  } else {
    posted_main = roundInr2(row.posted_main + mainB)
  }
  const posted_gst = roundInr2(row.posted_gst + gstB)
  const posted_tds = roundInr2(row.posted_tds + tdsB)
  let next = insuranceReconRowWithoutException(row, 'AMOUNT_MISMATCH')
  return {
    ...next,
    posted_main,
    posted_gst,
    posted_tds,
    gap_main:
      row.gap_main != null
        ? roundInr2(row.gap_main + (swap ? swap.mainReduce : 0) - mainB)
        : null,
    gap_gst: row.gap_gst != null ? roundInr2(row.gap_gst - gstB) : null,
    gap_tds: row.gap_tds != null ? roundInr2(row.gap_tds - tdsB) : null,
  }
}

export interface InsuranceReconGapRow extends InsuranceReconClaimStatusRow {
  insurer: string | null
  claim_raw: string | null
  vehicle: string | null
  job_card_no: string | null
  /** Settlement/card DO amount for UI when DB internal_do_inr not backfilled yet. */
  tracker_do_inr?: number | null
  evidence_type: string | null
  evidence_excluded: boolean
  evidence_label: string
  email_subject: string | null
  gmail_references: string | null
  /** Earliest insurer email received instant across mailbox events for this claim. */
  mail_received_at: string | null
  mail_received_precision: string | null
  /** Earliest insurer email date (IST day) — period filters; derived from mail_received_at when set. */
  mail_received_date_ist: string | null
  /** Earliest email received on operational `insurance_do` rows. */
  do_mail_received_at: string | null
  do_mail_received_precision: string | null
  do_mail_received_date_ist: string | null
  do_mail_first_operational_ingest_at: string | null
  advice_mail_received_at: string | null
  advice_mail_received_precision: string | null
  advice_mail_received_date_ist: string | null
  advice_mail_first_operational_ingest_at: string | null
  /** Informational GST/TDS on latest operational DO row — not payment advice or ledger. */
  do_info_gst_inr: number | null
  do_info_tds_inr: number | null
  /** Earliest dot/API ingest timestamp when email date is unknown. */
  mail_first_ingested_at: string | null
  /** Latest dot/API ingest for this claim (not matcher refresh). */
  mail_last_ingested_at: string | null
  posted_main: number
  posted_gst: number
  posted_tds: number
  advised_utr: string | null
  gap_main: number | null
  gap_gst: number | null
  gap_tds: number | null
  source_event_id: string | null
  /** Claim on matched repair card (Survey / SA), when matcher linked a card. */
  card_claim_raw?: string | null
  /** Excluded insurer payment / fund-transfer mail on this claim (not validated advice). */
  excluded_advice_mail_present?: boolean
  excluded_advice_email_subject?: string | null
}

/** Align with DB `normalize_insurance_claim_no` (alphanumeric only, upper). */
export function normalizeInsuranceClaimNoForRecon(raw: string | null | undefined): string {
  return String(raw ?? '')
    .replace(/[^0-9A-Za-z]/g, '')
    .toUpperCase()
}

/**
 * One insurer claim (`match_key`) → at most one repair card on `insurance_recon_claim_status`.
 * Every mail/event with that claim shares the same match_key and counts toward that card’s recon (any mail date).
 * Linking only: invoice → claim on JC → weak VRN+insurer (+ invoice±15d). UTR does not pick a card.
 */
/** Mail claim ≠ claim on linked JC — matcher must not post; treat as NO_CARD after DBL-0154 refresh. */
export function insuranceReconMailClaimConflictsCard(row: InsuranceReconGapRow): boolean {
  const mail = normalizeInsuranceClaimNoForRecon(row.claim_raw)
  const card = normalizeInsuranceClaimNoForRecon(row.card_claim_raw)
  if (!mail || !card) return false
  return mail !== card
}

/** UI + queue: wrong-card link behaves like unmatched until matcher refresh (DBL-0154). */
export function insuranceReconTreatAsNoCard(row: InsuranceReconGapRow): boolean {
  return rowHasInsuranceReconException(row, 'NO_CARD') || insuranceReconMailClaimConflictsCard(row)
}

const ACTIONABLE_EXCEPTIONS = new Set([
  'NO_CARD',
  'DO_CAPTURE_MISSING',
  'DO_AMOUNT_MISMATCH',
  'POST_MISSING',
  'REF_MISSING',
  'AMOUNT_MISMATCH',
  'BATCH_LEAK',
  'DUPLICATE_FINANCIAL_EVIDENCE',
])

/** Authoritative exception list from DB (`exception_codes`), with legacy fallback to lone `action_code`. */
export function insuranceReconRowExceptions(
  row: Pick<InsuranceReconClaimStatusRow, 'exception_codes' | 'action_code'>,
): string[] {
  const codes = row.exception_codes
  if (Array.isArray(codes) && codes.length > 0) {
    return codes.filter((c) => ACTIONABLE_EXCEPTIONS.has(c) || String(c).startsWith('EXCEPTION'))
  }
  const primary = row.action_code
  if (!primary || primary === 'OK') return []
  return [primary]
}

export function rowHasInsuranceReconException(
  row: Pick<InsuranceReconClaimStatusRow, 'exception_codes' | 'action_code'>,
  code: string,
): boolean {
  return insuranceReconRowExceptions(row).includes(code)
}

const RECON_EXCEPTION_ACTION_PRIORITY: string[] = [
  'NO_CARD',
  'DO_CAPTURE_MISSING',
  'DO_AMOUNT_MISMATCH',
  'POST_MISSING',
  'REF_MISSING',
  'AMOUNT_MISMATCH',
  'BATCH_LEAK',
  'DUPLICATE_FINANCIAL_EVIDENCE',
]

export function insuranceReconPrimaryActionCode(codes: string[]): InsuranceReconActionCode {
  if (codes.length === 0) return 'OK'
  for (const code of RECON_EXCEPTION_ACTION_PRIORITY) {
    if (codes.includes(code)) return code
  }
  return codes[0] as InsuranceReconActionCode
}

export function insuranceReconRowWithoutException<T extends Pick<InsuranceReconClaimStatusRow, 'exception_codes' | 'action_code'>>(
  row: T,
  code: string,
): T {
  const nextCodes = insuranceReconRowExceptions(row).filter((c) => c !== code)
  return {
    ...row,
    exception_codes: nextCodes,
    action_code: insuranceReconPrimaryActionCode(nextCodes),
  }
}

/** Align with billing stage 16: DO captured only when status is received and amount > 0. */
export function effectiveTrackerDoInr(input: {
  cardDoAmount?: number | null
  cardDoStatus?: string | null
  settlementDoAmount?: number | null
  settlementDoStatus?: string | null
}): number | null {
  const status = String(input.settlementDoStatus ?? input.cardDoStatus ?? '')
    .trim()
    .toLowerCase()
  if (status !== 'received' && status !== 'captured') return null
  const amtRaw = input.settlementDoAmount ?? input.cardDoAmount
  if (amtRaw == null || Number.isNaN(Number(amtRaw))) return null
  const amt = Number(amtRaw)
  return amt > 0.005 ? amt : null
}

/** Tracker DO blank/zero but mailbox has actionable evidence (mail DO event or payment advice). */
export function rowTrackerDoCaptureMissing(
  row: Pick<
    InsuranceReconGapRow,
    | 'repair_card_id'
    | 'exception_codes'
    | 'action_code'
    | 'mail_do_inr'
    | 'internal_do_inr'
    | 'tracker_do_inr'
    | 'suggested_main'
    | 'evidence_excluded'
  >,
): boolean {
  if (!row.repair_card_id) return false
  if (rowHasInsuranceReconException(row, 'DO_CAPTURE_MISSING')) return true
  const captured = row.tracker_do_inr ?? row.internal_do_inr
  if (captured != null && Number(captured) > 0.005) return false
  const mailDo = Number(row.mail_do_inr ?? 0)
  if (mailDo > 0) return true
  if (
    row.evidence_excluded &&
    !insuranceReconPartialAdvisoryAuthority(row as InsuranceReconGapRow)
  ) {
    return false
  }
  const advised = Number(row.suggested_main ?? 0)
  return advised > 0.01
}

export function reconNeedsAction(actionCode: string | null | undefined): boolean {
  if (!actionCode) return false
  return ACTIONABLE_EXCEPTIONS.has(actionCode) || actionCode.startsWith('EXCEPTION')
}

export function reconRowNeedsAction(row: InsuranceReconClaimStatusRow): boolean {
  if (row.exception_codes && row.exception_codes.length > 0) {
    return insuranceReconRowExceptions(row).length > 0
  }
  return reconNeedsAction(row.action_code)
}

/** Platform / edge / SQL smoke — never show in production UI or operator exports. */
export function isInsuranceReconSmokeSourceId(sourceEventId: string | null | undefined): boolean {
  const id = String(sourceEventId ?? '').trim().toLowerCase()
  if (!id) return false
  if (id.startsWith('w1-smoke')) return true
  if (id.startsWith('w2-edge-smoke')) return true
  if (id.startsWith('mcp-smoke')) return true
  if (id.includes('-smoke-') || id.includes('smoke-test')) return true
  return false
}

export function isInsuranceReconSmokeMarker(value: string | null | undefined): boolean {
  const v = String(value ?? '').trim().toUpperCase()
  if (!v) return false
  if (v === 'EDGE-SMOKE-UTR' || v === 'TESTUTR') return true
  if (v.startsWith('EDGE-SMOKE')) return true
  return false
}

export function isInsuranceReconSmokeEvent(ev: {
  source_event_id?: string | null
  utr?: string | null
  email_subject?: string | null
}): boolean {
  if (isInsuranceReconSmokeSourceId(ev.source_event_id ?? null)) return true
  if (isInsuranceReconSmokeMarker(ev.utr ?? null)) return true
  const subj = String(ev.email_subject ?? '').toLowerCase()
  if (subj.includes('edge-smoke') || subj.includes('w1-smoke')) return true
  return false
}

export function isInsuranceReconGapRowSmoke(
  row: Pick<
    InsuranceReconGapRow,
    'suggested_reference' | 'advised_utr' | 'source_event_id' | 'email_subject' | 'gmail_references'
  >,
): boolean {
  if (isInsuranceReconSmokeSourceId(row.source_event_id ?? null)) return true
  if (isInsuranceReconSmokeMarker(row.suggested_reference)) return true
  if (isInsuranceReconSmokeMarker(row.advised_utr)) return true
  if (!row.gmail_references && !row.email_subject) {
    if (isInsuranceReconSmokeMarker(row.suggested_reference) || isInsuranceReconSmokeMarker(row.advised_utr)) {
      return true
    }
  }
  return false
}

export type InsuranceReconMailboxFilter =
  | 'needs_action'
  | 'NO_CARD'
  | 'DO_CAPTURE_MISSING'
  | 'DO_AMOUNT_MISMATCH'
  | 'POST_MISSING'
  | 'REF_MISSING'
  | 'AMOUNT_MISMATCH'
  | 'BATCH_LEAK'
  | 'excluded'
  | 'all'

export function filterInsuranceReconMailboxRows(
  rows: InsuranceReconGapRow[],
  filter: InsuranceReconMailboxFilter,
): InsuranceReconGapRow[] {
  switch (filter) {
    case 'needs_action':
      return rows.filter((r) => reconRowNeedsAction(r))
    case 'NO_CARD':
      return rows.filter((r) => insuranceReconTreatAsNoCard(r))
    case 'DO_AMOUNT_MISMATCH':
    case 'POST_MISSING':
    case 'REF_MISSING':
    case 'BATCH_LEAK':
      return rows.filter((r) => rowHasInsuranceReconException(r, filter))
    case 'AMOUNT_MISMATCH':
      return rows.filter(
        (r) =>
          rowHasInsuranceReconException(r, 'AMOUNT_MISMATCH') &&
          !insuranceReconMailClaimConflictsCard(r),
      )
    case 'DO_CAPTURE_MISSING':
      return rows.filter((r) => rowTrackerDoCaptureMissing(r))
    case 'excluded':
      return rows.filter((r) => r.evidence_excluded)
    case 'all':
    default:
      return rows
  }
}

export function insuranceReconMailboxCounts(rows: InsuranceReconGapRow[]) {
  return {
    needs_action: rows.filter((r) => reconRowNeedsAction(r)).length,
    NO_CARD: rows.filter((r) => insuranceReconTreatAsNoCard(r)).length,
    DO_CAPTURE_MISSING: rows.filter((r) => rowTrackerDoCaptureMissing(r)).length,
    DO_AMOUNT_MISMATCH: rows.filter((r) => rowHasInsuranceReconException(r, 'DO_AMOUNT_MISMATCH')).length,
    POST_MISSING: rows.filter((r) => rowHasInsuranceReconException(r, 'POST_MISSING')).length,
    REF_MISSING: rows.filter((r) => rowHasInsuranceReconException(r, 'REF_MISSING')).length,
    AMOUNT_MISMATCH: rows.filter(
      (r) =>
        rowHasInsuranceReconException(r, 'AMOUNT_MISMATCH') &&
        !insuranceReconMailClaimConflictsCard(r),
    ).length,
    BATCH_LEAK: rows.filter((r) => rowHasInsuranceReconException(r, 'BATCH_LEAK')).length,
    excluded: rows.filter((r) => r.evidence_excluded).length,
    all: rows.length,
  }
}

function evidenceLabel(
  evidenceType: string | null,
  excluded: boolean,
  partialAuthority: boolean,
): string {
  const t = String(evidenceType ?? '').toLowerCase()
  if (t.includes('batch control')) return 'Batch control (excluded — not a posting suggestion)'
  if (t.includes('bank advice')) return 'Bank advice only (excluded — not confirmed per-claim credit)'
  if (excluded && partialAuthority) {
    return 'Insurer advice (partial authority — MAIN/TDS validated; GST may be unresolved)'
  }
  if (excluded) return 'Excluded from posting'
  if (t.includes('insurer advice') || t === 'insurer advice') return 'Insurer advice (eligible for preview)'
  return evidenceType ?? 'Unknown evidence'
}

export async function loadInsuranceReconGapRows(params: {
  since?: string | null
  insurer?: string
  actionCode?: string
  needsActionOnly?: boolean
}): Promise<InsuranceReconGapRow[]> {
  const auditRows = await listInsuranceReconAudit({
    since: params.since ?? undefined,
    insurer: params.insurer,
    actionCode: params.actionCode,
  })
  let rows = params.needsActionOnly ? auditRows.filter((r) => reconNeedsAction(r.action_code)) : auditRows

  if (params.actionCode && params.actionCode !== 'all') {
    rows = rows.filter((r) => r.action_code === params.actionCode)
  }

  const matchKeys = [...new Set(rows.map((r) => r.match_key).filter(Boolean))]
  const cardIds = [...new Set(rows.map((r) => r.repair_card_id).filter((id): id is number => id != null))]

  const eventByKey = new Map<string, InsuranceReconEventEvidence>()
  const mailTimelineByKey = new Map<string, MailTimelineMeta>()
  const doMailMetaByKey = new Map<string, OperationalDoMailMeta>()
  const adviceMailMetaByKey = new Map<string, OperationalAdviceMailMeta>()
  const excludedAdviceByKey = new Map<
    string,
    { subject: string | null; source_event_id: string | null; ingested_at: string | null }
  >()
  const validatedOperationalAdviceByKey = new Set<string>()
  if (matchKeys.length > 0) {
    const eventSelect =
      'match_key, source_event_id, insurer, claim_raw, vehicle, event_type, evidence_type, excluded_from_post, effective_status, email_subject, gmail_references, ingested_at, email_date_ist, source_email_date, source_email_received_at, email_received_precision, utr, net_inr, gst_inr, tds_inr'
    for (const keyChunk of chunkArray(matchKeys, RECON_IN_QUERY_CHUNK)) {
      const { data: evData, error: evErr } = await supabase
        .from('insurance_recon_events')
        .select(eventSelect)
        .in('match_key', keyChunk)
      if (evErr) throw evErr
      for (const e of (evData ?? []) as InsuranceReconEventEvidence[]) {
        if (isInsuranceReconSmokeEvent(e)) continue
        const k = e.match_key
        if (!k) continue
        const prev = eventByKey.get(k)
        if (!prev || pickInsuranceReconDisplayEvent(prev, e)) {
          eventByKey.set(k, e)
        }
        mailTimelineByKey.set(k, absorbInsuranceReconMailTimeline(mailTimelineByKey.get(k), e))
        doMailMetaByKey.set(k, absorbOperationalDoMailMeta(doMailMetaByKey.get(k), e))
        adviceMailMetaByKey.set(k, absorbOperationalAdviceMailMeta(adviceMailMetaByKey.get(k), e))
        if (insuranceReconOperationalAdviceEvent(e)) {
          validatedOperationalAdviceByKey.add(k)
        }
        if (insuranceReconExcludedUnvalidatedPaymentMailEvent(e)) {
          const prev = excludedAdviceByKey.get(k)
          const ing = e.ingested_at ? String(e.ingested_at) : ''
          if (!prev || ing >= String(prev.ingested_at ?? '')) {
            excludedAdviceByKey.set(k, {
              subject: e.email_subject ?? null,
              source_event_id: e.source_event_id ?? null,
              ingested_at: e.ingested_at ?? null,
            })
          }
        }
      }
    }
  }

  const cardMap = new Map<
    number,
    {
      job_card_no: string | null
      reg_number: string | null
      tracker_do_inr: number | null
      claim_intimation_no: string | null
    }
  >()
  if (cardIds.length > 0) {
    const { data: cards, error: cardErr } = await supabase
      .from('bodyshop_repair_cards')
      .select('id, job_card_no, reg_number, do_amount, do_status, claim_intimation_no')
      .in('id', cardIds)
    if (cardErr) throw cardErr
    const { data: settlements, error: setErr } = await supabase
      .from('bodyshop_settlements')
      .select('repair_card_id, do_amount, do_status')
      .in('repair_card_id', cardIds)
    if (setErr) throw setErr
    const settlementByCard = new Map<
      number,
      { do_amount: number | null; do_status: string | null }
    >()
    for (const s of settlements ?? []) {
      settlementByCard.set(s.repair_card_id as number, {
        do_amount: s.do_amount != null ? Number(s.do_amount) : null,
        do_status: (s.do_status as string | null) ?? null,
      })
    }
    for (const c of cards ?? []) {
      const id = c.id as number
      const set = settlementByCard.get(id)
      const tracker = effectiveTrackerDoInr({
        cardDoAmount: c.do_amount != null ? Number(c.do_amount) : null,
        cardDoStatus: (c.do_status as string | null) ?? null,
        settlementDoAmount: set?.do_amount ?? null,
        settlementDoStatus: set?.do_status ?? null,
      })
      cardMap.set(id, {
        job_card_no: c.job_card_no as string | null,
        reg_number: c.reg_number as string | null,
        tracker_do_inr: tracker,
        claim_intimation_no: (c.claim_intimation_no as string | null) ?? null,
      })
    }
  }

  const posted = new Map<number, { main: number; gst: number; tds: number }>()
  if (cardIds.length > 0) {
    const linesByCard = new Map<number, PostedDoLinePick[]>()
    for (const idChunk of chunkArray(cardIds, RECON_IN_QUERY_CHUNK)) {
      const { data: lines, error: lineErr } = await supabase
        .from('bodyshop_settlement_lines')
        .select('repair_card_id, party, line_type, component, amount, is_reversed')
        .in('repair_card_id', idChunk)
        .eq('party', 'insurance')
      if (lineErr) throw lineErr
      for (const line of lines ?? []) {
        const id = line.repair_card_id as number
        const bucket = linesByCard.get(id) ?? []
        bucket.push(line as PostedDoLinePick)
        linesByCard.set(id, bucket)
      }
    }
    for (const [id, cardLines] of linesByCard) {
      posted.set(id, postedTotalsFromSettlementLines(cardLines))
    }
  }

  const enriched = rows.map((r) => {
    const ev = eventByKey.get(r.match_key)
    const card = r.repair_card_id != null ? cardMap.get(r.repair_card_id) : undefined
    const post = r.repair_card_id != null ? posted.get(r.repair_card_id) : undefined
    const insurer = ev?.insurer ?? (r.match_key.includes('|') ? r.match_key.split('|')[0] : null)
    const excluded = Boolean(ev?.excluded_from_post)
    const advised = insuranceReconAdvisedAmounts(r)
    const partialAuthority = insuranceReconPartialAdvisoryAuthority({
      ...r,
      evidence_excluded: excluded,
    })
    const mailboxAdvised =
      excluded && !partialAuthority
        ? { main: null, gst: null, tds: null }
        : insuranceReconMailboxEventAdvisedFallback(
            excluded && partialAuthority
              ? { ...ev!, event_type: 'payment_advisory', excluded_from_post: false }
              : ev,
            advised,
          )
    const advisedMain = mailboxAdvised.main ?? (partialAuthority ? advised.main : null)
    const advisedGst = mailboxAdvised.gst ?? (partialAuthority ? advised.gst : null)
    const advisedTds = mailboxAdvised.tds ?? (partialAuthority ? advised.tds : null)
    const gapEligible = !excluded || partialAuthority
    const gapMain =
      advisedMain != null && gapEligible ? Number(advisedMain) - (post?.main ?? 0) : null
    const gapGst =
      advisedGst != null && gapEligible ? Number(advisedGst) - (post?.gst ?? 0) : null
    const gapTds =
      advisedTds != null && gapEligible ? Number(advisedTds) - (post?.tds ?? 0) : null
    const referenceForRow =
      (ev?.utr ?? r.suggested_reference ?? '').trim() || null
    return {
      ...r,
      suggested_main: advisedMain,
      suggested_gst: advisedGst,
      suggested_tds: advisedTds,
      insurer: insurer ?? null,
      claim_raw: ev?.claim_raw ?? null,
      vehicle: ev?.vehicle ?? card?.reg_number ?? null,
      job_card_no: card?.job_card_no ?? null,
      tracker_do_inr: card?.tracker_do_inr ?? r.internal_do_inr ?? null,
      evidence_type: ev?.evidence_type ?? null,
      evidence_excluded: excluded,
      evidence_label: evidenceLabel(ev?.evidence_type ?? null, excluded, partialAuthority),
      email_subject: ev?.email_subject ?? null,
      gmail_references: ev?.gmail_references ?? null,
      mail_received_at: mailTimelineByKey.get(r.match_key)?.earliestEmailReceivedAt ?? null,
      mail_received_precision:
        mailTimelineByKey.get(r.match_key)?.earliestEmailReceivedPrecision ?? null,
      mail_received_date_ist: mailTimelineByKey.get(r.match_key)?.earliestEmailDateIst ?? null,
      do_mail_received_at: doMailMetaByKey.get(r.match_key)?.earliestDoEmailReceivedAt ?? null,
      do_mail_received_precision:
        doMailMetaByKey.get(r.match_key)?.earliestDoEmailReceivedPrecision ?? null,
      do_mail_received_date_ist: doMailMetaByKey.get(r.match_key)?.earliestDoEmailDateIst ?? null,
      do_mail_first_operational_ingest_at:
        doMailMetaByKey.get(r.match_key)?.earliestDoOperationalIngestAt ?? null,
      advice_mail_received_at:
        adviceMailMetaByKey.get(r.match_key)?.earliestAdviceEmailReceivedAt ?? null,
      advice_mail_received_precision:
        adviceMailMetaByKey.get(r.match_key)?.earliestAdviceEmailReceivedPrecision ?? null,
      advice_mail_received_date_ist:
        adviceMailMetaByKey.get(r.match_key)?.earliestAdviceEmailDateIst ?? null,
      advice_mail_first_operational_ingest_at:
        adviceMailMetaByKey.get(r.match_key)?.earliestAdviceOperationalIngestAt ?? null,
      do_info_gst_inr: doMailMetaByKey.get(r.match_key)?.latestDoGstInr ?? null,
      do_info_tds_inr: doMailMetaByKey.get(r.match_key)?.latestDoTdsInr ?? null,
      mail_first_ingested_at: mailTimelineByKey.get(r.match_key)?.firstIngestedAt ?? null,
      mail_last_ingested_at: mailTimelineByKey.get(r.match_key)?.latestIngestedAt ?? ev?.ingested_at ?? null,
      posted_main: post?.main ?? 0,
      posted_gst: post?.gst ?? 0,
      posted_tds: post?.tds ?? 0,
      advised_utr: partialAuthority ? referenceForRow : ev?.utr ?? null,
      gap_main: gapMain,
      gap_gst: gapGst,
      gap_tds: gapTds,
      source_event_id: ev?.source_event_id ?? null,
      card_claim_raw: card?.claim_intimation_no ?? null,
      excluded_advice_mail_present:
        !insuranceReconHasValidatedPaymentAdvice(r) &&
        !validatedOperationalAdviceByKey.has(r.match_key) &&
        excludedAdviceByKey.has(r.match_key),
      excluded_advice_email_subject:
        !insuranceReconHasValidatedPaymentAdvice(r) &&
        !validatedOperationalAdviceByKey.has(r.match_key)
          ? (excludedAdviceByKey.get(r.match_key)?.subject ?? null)
          : null,
    }
  })
  const filtered = enriched.filter((r) => {
    if (isInsuranceReconGapRowSmoke(r)) return false
    if (!eventByKey.has(r.match_key) && isInsuranceReconSmokeMarker(r.suggested_reference)) return false
    return true
  })
  return filtered.sort((a, b) => {
    const ta = a.last_event_at ? Date.parse(a.last_event_at) : 0
    const tb = b.last_event_at ? Date.parse(b.last_event_at) : 0
    return tb - ta
  })
}

export async function listInsuranceReconRecent(since: string): Promise<InsuranceReconRecentEventRow[]> {
  const { data, error } = await supabase.rpc('list_bodyshop_insurance_recon_recent', {
    p_since: since,
  })
  if (error) throw error
  const rows = data as unknown
  if (Array.isArray(rows)) return rows.filter((r) => !isInsuranceReconSmokeEvent(r)) as InsuranceReconRecentEventRow[]
  return []
}

export interface InsuranceReconMatchCandidate {
  repair_card_id: number
  job_card_no: string | null
  reg_number: string | null
  claim_intimation_no: string | null
  insurance_company: string | null
  invoice_number: string | null
  invoice_date: string | null
  invoice_account: string | null
  insurance_due_amount: number | null
  score: number
  reasons: string[]
}

function asCandidateArray(data: unknown): InsuranceReconMatchCandidate[] {
  if (!Array.isArray(data)) return []
  return data as InsuranceReconMatchCandidate[]
}

export interface InsuranceReconUtrHit {
  repair_card_id: number
  job_card_no: string | null
  component: string | null
  amount: number | null
  reference: string | null
  created_at: string | null
  same_card: boolean
}

export interface InsuranceReconCandidateBundle {
  candidates: InsuranceReconMatchCandidate[]
  utr_hits: InsuranceReconUtrHit[]
}

function parseCandidateBundle(data: unknown): InsuranceReconCandidateBundle {
  if (Array.isArray(data)) {
    return { candidates: asCandidateArray(data), utr_hits: [] }
  }
  if (data && typeof data === 'object') {
    const o = data as Record<string, unknown>
    return {
      candidates: asCandidateArray(o.candidates),
      utr_hits: Array.isArray(o.utr_hits) ? (o.utr_hits as InsuranceReconUtrHit[]) : [],
    }
  }
  return { candidates: [], utr_hits: [] }
}

export async function listInsuranceReconCandidatesBatch(
  matchKeys: string[],
): Promise<Record<string, InsuranceReconCandidateBundle>> {
  const keys = [...new Set(matchKeys.map((k) => k.trim()).filter(Boolean))]
  if (keys.length === 0) return {}
  const { data, error } = await supabase.rpc('list_bodyshop_insurance_recon_candidates_batch', {
    p_match_keys: keys,
  })
  if (error) throw error
  const raw = (data ?? {}) as Record<string, unknown>
  const out: Record<string, InsuranceReconCandidateBundle> = {}
  for (const key of keys) {
    out[key] = parseCandidateBundle(raw[key])
  }
  return out
}

export async function refreshInsuranceReconMatchAdmin(matchKey: string): Promise<void> {
  const { error } = await supabase.rpc('refresh_bodyshop_insurance_recon_match_admin', {
    p_match_key: matchKey,
  })
  if (error) throw error
}

export async function refreshInsuranceReconMatchAll(since?: string): Promise<number> {
  const { data, error } = await supabase.rpc('refresh_insurance_recon_match_all', {
    p_since: since ?? null,
  })
  if (error) throw error
  return typeof data === 'number' ? data : Number(data ?? 0)
}

export async function refreshInsuranceReconBackfill(since?: string): Promise<number> {
  const { data, error } = await supabase.rpc('refresh_insurance_recon_backfill', {
    p_since: since ?? INSURANCE_RECON_QUEUE_SINCE_ISO,
  })
  if (error) throw error
  return typeof data === 'number' ? data : Number(data ?? 0)
}

export type MailboxDoOffer = {
  matchKey: string
  mailDoInr: number
  internalDoInr: number | null
  claimRaw: string | null
}

/** Mailbox DO available for a repair card (payment advisory / DO evidence ingested). */
export async function getMailboxDoOfferForCard(
  repairCardId: number,
): Promise<MailboxDoOffer | null> {
  if (!Number.isFinite(repairCardId) || repairCardId <= 0) return null
  const { data, error } = await supabase
    .from('insurance_recon_claim_status')
    .select('match_key, mail_do_inr, internal_do_inr, repair_card_id')
    .eq('repair_card_id', repairCardId)
    .order('updated_at', { ascending: false })
  if (error) throw error
  const rows = data ?? []
  for (const row of rows) {
    const mail = row.mail_do_inr != null ? Number(row.mail_do_inr) : 0
    const internal = row.internal_do_inr != null ? Number(row.internal_do_inr) : 0
    if (!(mail > 0)) continue
    if (internal > 0 && Math.abs(internal - mail) <= 0.5) continue
    let claimRaw: string | null = null
    const mk = String(row.match_key ?? '')
    const { data: ev } = await supabase
      .from('insurance_recon_events')
      .select('claim_raw')
      .eq('match_key', mk)
      .order('ingested_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    claimRaw = ev?.claim_raw != null ? String(ev.claim_raw) : null
    return {
      matchKey: mk,
      mailDoInr: mail,
      internalDoInr: row.internal_do_inr != null ? Number(row.internal_do_inr) : null,
      claimRaw,
    }
  }
  return null
}

/** Rows eligible for one-click mailbox DO capture (Bodyshop Recovery or Repair “Mail DO”). */
/** P8: open managed exceptions (review queue). Table may be absent until DBL-0142 on project. */
export async function countInsuranceReconManagedExceptionsOpen(): Promise<number> {
  const { count, error } = await supabase
    .from('insurance_recon_managed_exceptions')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'open')
  if (error) return 0
  return count ?? 0
}

export type InsuranceReconManagedExceptionRow = {
  id: number
  match_key: string | null
  exception_code: string
  status: string
  severity: string
  fingerprint: string
  detail: Record<string, unknown> | null
  created_at: string
  updated_at: string
}

/** P8 managed review queue (open rows only). */
export async function listInsuranceReconManagedExceptionsOpen(): Promise<InsuranceReconManagedExceptionRow[]> {
  const { data, error } = await supabase
    .from('insurance_recon_managed_exceptions')
    .select(
      'id, match_key, exception_code, status, severity, fingerprint, detail, created_at, updated_at',
    )
    .eq('status', 'open')
    .order('updated_at', { ascending: false })
    .limit(5000)
  if (error) throw error
  return (data ?? []).map((row) => ({
    id: Number(row.id),
    match_key: row.match_key != null ? String(row.match_key) : null,
    exception_code: String(row.exception_code),
    status: String(row.status),
    severity: String(row.severity),
    fingerprint: String(row.fingerprint),
    detail: (row.detail as Record<string, unknown> | null) ?? null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  }))
}

export async function loadMailDoCaptureRows(since?: string | null): Promise<InsuranceReconGapRow[]> {
  const rows = await loadInsuranceReconGapRows({
    since: since ?? INSURANCE_RECON_QUEUE_SINCE_ISO,
    needsActionOnly: false,
  })
  return rows.filter((r) => rowTrackerDoCaptureMissing(r))
}

/** Capture settlement DO from mailbox evidence via existing `upsert_bodyshop_settlement_header`. */
export async function captureInsuranceReconDoFromMail(
  repairCardId: number,
  mailDoInr: number,
): Promise<void> {
  if (!Number.isFinite(mailDoInr) || mailDoInr <= 0) {
    throw new Error('Mailbox DO amount is missing or invalid')
  }
  const current = await getBodyshopSettlement(repairCardId)
  const h = current.header
  const cardParts = current.card?.parts_entry_status ?? 'billed'
  await upsertBodyshopSettlementHeader({
    repairCardId,
    partsEntryStatus: cardParts,
    invoiceNumber: h?.invoice_number ?? null,
    invoiceDate: h?.invoice_date ?? null,
    invoiceAmount: h?.invoice_amount ?? null,
    invoiceLabourAmount: h?.invoice_labour_amount ?? null,
    invoiceSparesAmount: h?.invoice_spares_amount ?? null,
    invoiceAccount: h?.invoice_account ?? null,
    invoiceSource: h?.invoice_source ?? null,
    doAmount: mailDoInr,
    doStatus: 'received',
    doReference: h?.do_reference ?? null,
  })
  await refreshInsuranceReconForRepairCard(repairCardId)
}

export async function refreshInsuranceReconForRepairCard(repairCardId: number): Promise<number> {
  const { data, error } = await supabase.rpc('refresh_insurance_recon_for_repair_card', {
    p_repair_card_id: repairCardId,
  })
  if (error) throw error
  return typeof data === 'number' ? data : Number(data ?? 0)
}

export interface InsuranceReconIntegrityRow extends InsuranceReconClaimStatusRow {
  effective_main?: number | null
  effective_gst?: number | null
  effective_tds?: number | null
  effective_liability_inr?: number | null
  matcher_version_used?: string | null
  integrity_flags?: Record<string, unknown> | null
}

export async function listInsuranceReconIntegrityAlerts(
  sinceIso?: string | null,
): Promise<InsuranceReconIntegrityRow[]> {
  const { data, error } = await supabase.rpc('list_insurance_recon_integrity_alerts', {
    p_since: sinceIso ?? INSURANCE_RECON_QUEUE_SINCE_ISO,
  })
  if (error) throw error
  return (data ?? []) as InsuranceReconIntegrityRow[]
}

export async function fetchInsuranceReconClaimState(matchKey: string): Promise<unknown> {
  const { data, error } = await supabase.rpc('get_insurance_recon_claim_state', {
    p_match_key: matchKey,
  })
  if (error) throw error
  return data
}