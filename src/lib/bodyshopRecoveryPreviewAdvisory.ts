import type { InvoiceRecoveryPreviewRow, RecoveryPreviewPeriod } from './bodyshopRecoveryPreview'
import type { RecoveryPreviewCaseRow, RecoveryPreviewListFilters } from './bodyshopRecoveryPreviewAr'
import { aggregateMailboxByCard, matchesListFilters } from './bodyshopRecoveryPreviewAr'
import {
  insuranceReconHasValidatedPaymentAdvice,
  insuranceReconTreatAsNoCard,
  type InsuranceReconGapRow,
} from './insuranceReconAudit'
import {
  advisoryAgeingFromDoMailboxTouch,
  resolveMailboxEmailTouch,
} from './insuranceReconEmailReceived'

export const RECOVERY_ADVISORY_KPI_SCOPE_NOTE =
  'Matched insurance repair cards (all invoice dates). The Period filter above applies to Email Recon and Repair Card panels only — not these advisory follow-up totals.'

export type AdvisoryAgeingBucket = '0_30' | '31_60' | '61_90' | 'above_90' | 'unknown'

export type AdvisoryAvailabilityStatus =
  | 'advisory_not_received'
  | 'advice_received_still_due'
  | 'do_only_cleared'
  | 'other'

export type RecoveryPreviewCaseAdvisorySlice = {
  mail_do_inr: number | null
  has_validated_payment_advice: boolean
  /** Fund-transfer / deferred-GST mail present but excluded from validated advice. */
  excluded_advice_mail_present: boolean
  excluded_advice_email_subject: string | null
  do_mail_received_date_ist: string | null
  do_info_gst_inr: number | null
  do_info_tds_inr: number | null
  advisory_ageing_bucket: AdvisoryAgeingBucket
  advisory_ageing_days: number | null
  advisory_status: AdvisoryAvailabilityStatus
  insurer_label: string | null
}

export type AdvisoryActionKpi = {
  card_count: number
  insurance_outstanding: number
}

export type AdvisoryInsurerRollup = {
  insurer: string
  card_count: number
  insurance_outstanding: number
}

export type RecoveryPreviewAdvisoryDashboard = {
  advisory_not_received: AdvisoryActionKpi
  advice_received_still_due: AdvisoryActionKpi
  do_only_cleared: AdvisoryActionKpi
  advisory_not_received_by_insurer: AdvisoryInsurerRollup[]
  advice_still_due_by_insurer: AdvisoryInsurerRollup[]
}

function round2(n: number) {
  return Math.round(n * 100) / 100
}

export function repairCardIsCashOrFoc(customerType: string | null | undefined): boolean {
  const t = String(customerType ?? '')
    .trim()
    .toLowerCase()
  return t === 'cash' || t === 'foc'
}

/** Ageing from DO email received only — never ingest, auto-apply, or invoice date. */
export function advisoryAgeingFromDoEmailReceived(
  doMailReceivedDateIst: string | null,
  doMailReceivedAt?: string | null,
  doMailReceivedPrecision?: string | null,
): {
  bucket: AdvisoryAgeingBucket
  days: number | null
} {
  return advisoryAgeingFromDoMailboxTouch(
    resolveMailboxEmailTouch({
      received_at: doMailReceivedAt,
      received_date_ist: doMailReceivedDateIst,
      precision: doMailReceivedPrecision,
      operational_ingest_at: null,
    }),
  )
}

export function advisoryAgeingBucketLabel(bucket: AdvisoryAgeingBucket): string {
  switch (bucket) {
    case '0_30':
      return '0–30 days'
    case '31_60':
      return '31–60 days'
    case '61_90':
      return '61–90 days'
    case 'above_90':
      return 'Above 90 days'
    default:
      return 'Received date unknown'
  }
}

export function isAdvisoryActionDrill(focus: string): boolean {
  return (
    focus === 'advisory_not_received' ||
    focus === 'advice_received_still_due' ||
    focus === 'do_only_cleared'
  )
}

function positiveMailDo(gap: InsuranceReconGapRow | undefined, emailDo: number | null): number {
  const mail = Number(gap?.mail_do_inr ?? emailDo ?? 0)
  return mail > 0.01 ? round2(mail) : 0
}

/** Recovery case Status column — uses {@link classifyAdvisoryStatus} + excluded-mail signal only (no duplicate rules). */
export function recoveryCaseAdvisoryStatusDisplay(
  adv: RecoveryPreviewCaseAdvisorySlice | undefined,
  em: Pick<
    import('./bodyshopRecoveryPreviewAr').RecoveryPreviewCaseEmailSlice,
    'has_validated_payment_advice' | 'has_dedup_claim' | 'do_as_per_email'
  >,
): { label: string; title?: string } {
  if (adv?.advisory_status === 'advice_received_still_due') {
    return {
      label: 'Advice · due',
      title: 'Validated MAIN/GST/TDS payment advice on file; insurer component still outstanding.',
    }
  }
  if (
    (adv?.has_validated_payment_advice || em.has_validated_payment_advice) &&
    adv?.advisory_status !== 'advice_received_still_due' &&
    adv?.advisory_status !== 'advisory_not_received'
  ) {
    return {
      label: 'Advice · cleared',
      title: 'Validated mailbox payment advice on file; insurer component cleared on card.',
    }
  }
  if (adv?.advisory_status === 'do_only_cleared') {
    return {
      label: 'DO only · cleared',
      title: 'DO mail without validated payment advice; insurer outstanding cleared on card.',
    }
  }
  if (adv?.advisory_status === 'advisory_not_received') {
    if (adv.excluded_advice_mail_present) {
      return {
        label: 'Advisory not validated',
        title:
          'DO mail is on file. Insurer payment / fund-transfer mail exists but is excluded from validated advice (e.g. deferred GST). Repair Card MAIN/GST/TDS are ledger postings, not mailbox-validated advice.',
      }
    }
    return {
      label: 'Advisory not received',
      title: 'DO or liability mail without validated MAIN/GST/TDS payment advice; insurer still due.',
    }
  }
  if (em.has_validated_payment_advice) {
    return { label: 'Validated advice', title: 'Validated mailbox payment advice present.' }
  }
  if (em.has_dedup_claim && em.do_as_per_email != null && !em.has_validated_payment_advice) {
    return {
      label: 'DO mail only',
      title: 'Mailbox claim linked with DO evidence only — no validated payment advice.',
    }
  }
  return { label: '—', title: undefined }
}

export const RECOVERY_ADVISORY_NOT_RECEIVED_KPI_HINT =
  'DO on file, insurer still due, and no validated MAIN/GST/TDS advice — includes excluded / unvalidated payment mail.'

export function classifyAdvisoryStatus(input: {
  mail_do_inr: number
  has_validated_payment_advice: boolean
  insurance_due: number
}): AdvisoryAvailabilityStatus {
  const hasDo = input.mail_do_inr > 0.01
  const hasDue = input.insurance_due > 0.01
  if (hasDo && !input.has_validated_payment_advice && hasDue) return 'advisory_not_received'
  if (input.has_validated_payment_advice && hasDue) return 'advice_received_still_due'
  if (input.has_validated_payment_advice && !hasDue) return 'other'
  if (hasDo && !input.has_validated_payment_advice && !hasDue) return 'do_only_cleared'
  return 'other'
}

function eligibleAdvisoryRepairCard(
  row: InvoiceRecoveryPreviewRow,
  gap: InsuranceReconGapRow | undefined,
): boolean {
  if (!row.settlement_primary || row.repair_card_id == null) return false
  if (String(row.overall_status ?? 'active').toLowerCase() === 'cancelled') return false
  if (repairCardIsCashOrFoc(row.customer_type)) return false
  if (gap && insuranceReconTreatAsNoCard(gap)) return false
  return true
}

/** Prefer the mailbox row with advice/DO/UTR when insurer alias keys share one repair_card_id. */
export function insuranceReconGapAdvisoryRichness(row: InsuranceReconGapRow): number {
  let score = 0
  if (insuranceReconHasValidatedPaymentAdvice(row)) score += 1_000_000
  if ((Number(row.mail_do_inr) || 0) > 0.01) score += 100_000
  if ((Number(row.suggested_main) || Number(row.effective_main) || 0) > 0.01) score += 10_000
  if ((Number(row.suggested_gst) || Number(row.effective_gst) || 0) > 0.01) score += 1_000
  if ((Number(row.suggested_tds) || Number(row.effective_tds) || 0) > 0.01) score += 1_000
  if (String(row.suggested_reference ?? '').trim()) score += 500
  if (row.do_mail_received_date_ist) score += 200
  if (row.do_mail_received_at) score += 100
  return score
}

function preferInsuranceReconGapForCard(
  prev: InsuranceReconGapRow,
  next: InsuranceReconGapRow,
): InsuranceReconGapRow {
  const prevScore = insuranceReconGapAdvisoryRichness(prev)
  const nextScore = insuranceReconGapAdvisoryRichness(next)
  if (nextScore !== prevScore) return nextScore > prevScore ? next : prev
  const prevT = prev.last_event_at ? Date.parse(prev.last_event_at) : 0
  const nextT = next.last_event_at ? Date.parse(next.last_event_at) : 0
  if (nextT !== prevT) return nextT > prevT ? next : prev
  return String(next.match_key ?? '').length >= String(prev.match_key ?? '').length ? next : prev
}

export function gapByRepairCard(mailboxRows: InsuranceReconGapRow[]): Map<number, InsuranceReconGapRow> {
  const map = new Map<number, InsuranceReconGapRow>()
  for (const m of mailboxRows) {
    if (m.repair_card_id == null) continue
    const id = m.repair_card_id
    const prev = map.get(id)
    if (!prev) {
      map.set(id, m)
      continue
    }
    map.set(id, preferInsuranceReconGapForCard(prev, m))
  }
  return map
}

export function enrichRecoveryCaseAdvisorySlice(
  caseRow: RecoveryPreviewCaseRow,
  gap: InsuranceReconGapRow | undefined,
): RecoveryPreviewCaseAdvisorySlice {
  const fin = caseRow.preview.card_fin
  const mailDo = positiveMailDo(gap, caseRow.email.do_as_per_email)
  const hasAdvice =
    caseRow.email.has_validated_payment_advice ||
    Boolean(gap && insuranceReconHasValidatedPaymentAdvice(gap))
  const insDue = Math.max(0, Number(fin?.insurance_due ?? caseRow.preview.insurance_due_amount) || 0)
  const doRecv = gap?.do_mail_received_date_ist ?? null
  const ageing = advisoryAgeingFromDoEmailReceived(
    doRecv,
    gap?.do_mail_received_at ?? null,
    gap?.do_mail_received_precision ?? null,
  )
  const insurer =
    gap?.insurer ??
    caseRow.preview.insurance_company ??
    (gap?.match_key?.includes('|') ? gap.match_key.split('|')[0] : null)

  return {
    mail_do_inr: mailDo > 0 ? mailDo : null,
    has_validated_payment_advice: hasAdvice,
    excluded_advice_mail_present: Boolean(gap?.excluded_advice_mail_present),
    excluded_advice_email_subject: gap?.excluded_advice_email_subject ?? null,
    do_mail_received_date_ist: doRecv,
    do_info_gst_inr: gap?.do_info_gst_inr ?? null,
    do_info_tds_inr: gap?.do_info_tds_inr ?? null,
    advisory_ageing_bucket: ageing.bucket,
    advisory_ageing_days: ageing.days,
    advisory_status: classifyAdvisoryStatus({
      mail_do_inr: mailDo,
      has_validated_payment_advice: hasAdvice,
      insurance_due: insDue,
    }),
    insurer_label: insurer ?? null,
  }
}

/** Matched-book case rows for advisory KPIs (not limited to invoice period). */
export function buildRecoveryPreviewMatchedBookCaseRows(input: {
  rows: InvoiceRecoveryPreviewRow[]
  filters: RecoveryPreviewListFilters
  mailboxRows: InsuranceReconGapRow[]
}): RecoveryPreviewCaseRow[] {
  const population = input.rows.filter(
    (r) => r.settlement_primary && r.repair_card_id != null && matchesListFilters(r, input.filters),
  )
  const gaps = gapByRepairCard(input.mailboxRows)
  const postedByCard = new Map<number, { main: number; gst: number; tds: number }>()
  for (const r of population) {
    if (r.repair_card_id == null) continue
    postedByCard.set(r.repair_card_id, {
      main: Number(r.main_posted) || 0,
      gst: Number(r.gst_posted) || 0,
      tds: Number(r.tds_posted) || 0,
    })
  }
  const mailboxForCards = input.mailboxRows.filter(
    (m) => m.repair_card_id != null && postedByCard.has(m.repair_card_id),
  )
  const mailByCard = aggregateMailboxByCard(mailboxForCards, postedByCard)
  const seen = new Set<number>()
  const out: RecoveryPreviewCaseRow[] = []
  for (const r of population) {
    const id = r.repair_card_id!
    if (seen.has(id)) continue
    seen.add(id)
    const gap = gaps.get(id)
    const email =
      mailByCard.get(id) ??
      ({
        has_validated_payment_advice: gap ? insuranceReconHasValidatedPaymentAdvice(gap) : false,
        has_dedup_claim: Boolean(gap),
        mail_claim_raw: gap?.claim_raw ?? null,
        card_claim_raw: gap?.card_claim_raw ?? null,
        claim_mismatch: false,
        do_as_per_email: gap?.mail_do_inr != null ? Number(gap.mail_do_inr) : null,
        main_advised: null,
        gst_advised: null,
        tds_advised: null,
        gap_main: null,
        gap_gst: null,
        gap_tds: null,
      } as RecoveryPreviewCaseRow['email'])
    const caseRow: RecoveryPreviewCaseRow = {
      case_key: `card:${id}`,
      preview: r,
      email,
      advisory: enrichRecoveryCaseAdvisorySlice(
        { case_key: `card:${id}`, preview: r, email },
        gap,
      ),
    }
    if (!eligibleAdvisoryRepairCard(r, gap)) continue
    out.push(caseRow)
  }
  out.sort((a, b) => String(b.preview.invoice_date ?? '').localeCompare(String(a.preview.invoice_date ?? '')))
  return out
}

function rollupByInsurer(
  cases: RecoveryPreviewCaseRow[],
  status: AdvisoryAvailabilityStatus,
): AdvisoryInsurerRollup[] {
  const map = new Map<string, AdvisoryInsurerRollup>()
  for (const c of cases) {
    if (c.advisory?.advisory_status !== status) continue
    const ins = c.advisory.insurer_label ?? c.preview.insurance_company ?? 'Unknown'
    const due = Number(c.preview.card_fin?.insurance_due ?? 0)
    const cur = map.get(ins) ?? { insurer: ins, card_count: 0, insurance_outstanding: 0 }
    cur.card_count += 1
    cur.insurance_outstanding = round2(cur.insurance_outstanding + due)
    map.set(ins, cur)
  }
  return [...map.values()].sort((a, b) => b.insurance_outstanding - a.insurance_outstanding)
}

function sumKpi(cases: RecoveryPreviewCaseRow[], status: AdvisoryAvailabilityStatus): AdvisoryActionKpi {
  let card_count = 0
  let insurance_outstanding = 0
  for (const c of cases) {
    if (c.advisory?.advisory_status !== status) continue
    card_count += 1
    insurance_outstanding += Number(c.preview.card_fin?.insurance_due ?? 0)
  }
  return { card_count, insurance_outstanding: round2(insurance_outstanding) }
}

export function buildRecoveryPreviewAdvisoryDashboard(
  matchedBookCases: RecoveryPreviewCaseRow[],
): RecoveryPreviewAdvisoryDashboard {
  return {
    advisory_not_received: sumKpi(matchedBookCases, 'advisory_not_received'),
    advice_received_still_due: sumKpi(matchedBookCases, 'advice_received_still_due'),
    do_only_cleared: sumKpi(matchedBookCases, 'do_only_cleared'),
    advisory_not_received_by_insurer: rollupByInsurer(matchedBookCases, 'advisory_not_received'),
    advice_still_due_by_insurer: rollupByInsurer(matchedBookCases, 'advice_received_still_due'),
  }
}

export function attachAdvisoryToInvoicePeriodCases(
  caseRows: RecoveryPreviewCaseRow[],
  mailboxRows: InsuranceReconGapRow[],
): RecoveryPreviewCaseRow[] {
  const gaps = gapByRepairCard(mailboxRows)
  const orphanByKey = new Map(
    mailboxRows
      .filter((m) => m.match_key)
      .map((m) => [String(m.match_key), m] as const),
  )
  return caseRows.map((c) => {
    const id = c.preview.repair_card_id
    let gap = id != null ? gaps.get(id) : undefined
    if (!gap && c.email.unlinked_match_key) {
      gap = orphanByKey.get(c.email.unlinked_match_key)
    }
    return { ...c, advisory: enrichRecoveryCaseAdvisorySlice(c, gap) }
  })
}

/** Export rows for insurer follow-up (selected actionable drill population). */
export function advisoryFollowUpExportRows(cases: RecoveryPreviewCaseRow[]) {
  return cases.map((c) => {
    const r = c.preview
    const em = c.email
    const adv = c.advisory
    const fin = r.card_fin
    return {
      job_card_no: r.job_card_no,
      repair_card_id: r.repair_card_id,
      insurer: adv?.insurer_label ?? r.insurance_company ?? '',
      claim_no: em.mail_claim_raw ?? '',
      invoice_number: r.invoice_number ?? '',
      invoice_date: r.invoice_date ?? '',
      email_do_inr: adv?.mail_do_inr ?? em.do_as_per_email ?? '',
      billing_do_inr: fin?.insurance_payable ?? r.do_amount ?? '',
      insurance_outstanding: fin?.insurance_due ?? '',
      advice_main: em.main_advised ?? '',
      advice_gst: em.gst_advised ?? '',
      advice_tds: em.tds_advised ?? '',
      posted_main: r.main_posted ?? '',
      posted_gst: r.gst_posted ?? '',
      posted_tds: r.tds_posted ?? '',
      do_info_gst_inr: adv?.do_info_gst_inr ?? '',
      do_info_tds_inr: adv?.do_info_tds_inr ?? '',
      do_email_received: adv?.do_mail_received_date_ist ?? '',
      ageing: adv ? advisoryAgeingBucketLabel(adv.advisory_ageing_bucket) : '',
      advisory_status: adv?.advisory_status ?? '',
    }
  })
}

export function invoicePeriodAdvisorySubsetCount(
  matchedBookCases: RecoveryPreviewCaseRow[],
  period: RecoveryPreviewPeriod,
  status: AdvisoryAvailabilityStatus,
): number {
  return matchedBookCases.filter((c) => {
    if (c.advisory?.advisory_status !== status) return false
    const d = c.preview.invoice_date?.slice(0, 10) ?? ''
    if (!d) return false
    return d >= period.invoice_date_from && d <= period.invoice_date_to
  }).length
}