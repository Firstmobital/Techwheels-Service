import type { DateRange } from '../components/DateRangeFilter'
import {
  insuranceReconAdvisedAmounts,
  insuranceReconFinancialDedupActive,
  insuranceReconHasValidatedPaymentAdvice,
  insuranceReconMailClaimConflictsCard,
  insuranceReconTreatAsNoCard,
  normalizeInsuranceClaimNoForRecon,
  type InsuranceReconGapRow,
} from './insuranceReconAudit'
import { compareInvoiceToDms } from './invoiceDmsMatch'
import type { InvoiceRecoveryPreviewRow, RecoveryPreviewPeriod, UniqueInvoiceArTotals } from './bodyshopRecoveryPreview'
import { invoiceInPeriod, summarizeUniqueInvoiceAr } from './bodyshopRecoveryPreview'

export type PreviewTab = 'recovery' | 'invoice_recon' | 'insurance_recon' | 'excess' | 'issues'

export type ArDrillFocus =
  | 'all'
  | 'dms_invoice'
  | 'rc_invoice'
  | 'invoice_difference'
  | 'email_do'
  | 'email_main_advised'
  | 'email_gst_advised'
  | 'email_tds_advised'
  | 'email_total_advice'
  | 'email_comparable'
  | 'ins_payable'
  | 'cust_payable'
  | 'payable_total'
  | 'unresolved_liability'
  | 'rc_main_posted'
  | 'rc_gst_posted'
  | 'rc_tds_posted'
  | 'rc_total_insurer_posted'
  | 'ins_received'
  | 'cust_received'
  | 'received_total'
  | 'ins_adjusted'
  | 'cust_adjusted'
  | 'adjusted_total'
  | 'ins_outstanding'
  | 'cust_outstanding'
  | 'outstanding_total'
  | 'ins_excess'
  | 'cust_excess'
  | 'excess_total'
  | 'gap_main'
  | 'gap_gst'
  | 'gap_tds'
  | 'gap_total_posting'
  | 'advisory_not_received'
  | 'advice_received_still_due'
  | 'do_only_cleared'

/** Shown on KPIs until finance approves the mailbox liability / excess rules. */
export const RECOVERY_PREVIEW_EMAIL_INSURER_DUE_PENDING =
  'Insurer due from email is not shown until finance approves outstanding vs advice (effective_liability_inr vs advised MAIN+GST; TDS treatment).'
export const RECOVERY_PREVIEW_EMAIL_EXCESS_PENDING =
  'Excess advice is not shown until finance approves an email-side excess rule (no adjustment ledger in mailbox today).'
export const RECOVERY_PREVIEW_DO_GAP_PENDING =
  'DO difference is not shown until finance approves comparable mail DO vs billing DO on matched claims only.'

export type RecoveryPreviewFinancialPanels = {
  repair_card_count: number
  /** Dedup-active mailbox claim rows on linked repair cards in period. */
  email_dedup_claim_count: number
  email_linked_card_count: number
  email: {
    do_as_per_email: number
    main_advised: number
    gst_advised: number
    tds_advised: number
    total_advice: number
  }
  repair: {
    do_as_per_billing: number
    main_posted: number
    gst_posted: number
    tds_posted: number
    total_insurer_posted: number
    insurer_due: number
    adjusted: number
    excess: number
  }
  comparable_gap: {
    main: number
    gst: number
    tds: number
    total: number
  }
  customer: {
    payable: number
    received: number
    adjusted: number
    due: number
    excess: number
  }
  no_do_liability: number
}

export type RecoveryPreviewCaseEmailSlice = {
  has_validated_payment_advice: boolean
  has_dedup_claim: boolean
  /** Mailbox evidence exists for this JC claim but matcher has not linked repair_card_id (DBL-0180). */
  mailbox_unlinked?: boolean
  unlinked_match_key?: string | null
  /** Insurer claim no from mailbox evidence (first validated row on this card). */
  mail_claim_raw: string | null
  /** Claim intimation on linked repair card when matcher linked. */
  card_claim_raw: string | null
  /** Mail claim ≠ JC claim — fix on Insurance Recon / repair card. */
  claim_mismatch: boolean
  do_as_per_email: number | null
  main_advised: number | null
  gst_advised: number | null
  tds_advised: number | null
  gap_main: number | null
  gap_gst: number | null
  gap_tds: number | null
}

export type RecoveryPreviewCaseRow = {
  case_key: string
  preview: InvoiceRecoveryPreviewRow
  email: RecoveryPreviewCaseEmailSlice
  advisory?: import('./bodyshopRecoveryPreviewAdvisory').RecoveryPreviewCaseAdvisorySlice
}

export type RecoveryPreviewListFilters = {
  branch: string
  insurer: string
  search: string
  showHistorical: boolean
}

export type ArMatrixColumn = {
  insurance: number
  customer: number
  total: number
}

export type ArComponentTotals = {
  main: number
  gst: number
  tds: number
  total: number
}

export type RecoveryPreviewManagementSummary = UniqueInvoiceArTotals & {
  settled_pct: number | null
  excess_total: number
}

export type RecoveryPreviewArDashboard = {
  population_row_count: number
  /** Level 1–2 invoice-driven AR (unique valid invoices). */
  management: RecoveryPreviewManagementSummary
  invoicing: {
    dms_invoice: number
    dms_invoice_count: number
    repair_card_invoice: number
    repair_card_invoice_count: number
    invoice_difference: number
    unresolved_liability: number
  }
  matrix: {
    payable: ArMatrixColumn
    received: ArMatrixColumn
    adjusted: ArMatrixColumn
    outstanding: ArMatrixColumn
    excess: ArMatrixColumn
  }
  recovery_progress_pct: number | null
  insurance_recon: {
    ledger_posted: ArComponentTotals
    mailbox_validated: ArComponentTotals
    component_gap: ArComponentTotals
    validated_claim_rows: number
  }
  unverified_mail_balance: number
  panels: RecoveryPreviewFinancialPanels
}

function round2(n: number) {
  return Math.round(n * 100) / 100
}

function col(ins: number, cust: number): ArMatrixColumn {
  return { insurance: round2(ins), customer: round2(cust), total: round2(ins + cust) }
}

export function periodFromDateRange(range: DateRange): RecoveryPreviewPeriod {
  return { invoice_date_from: range.from, invoice_date_to: range.to }
}

export function matchesListFilters(
  row: InvoiceRecoveryPreviewRow,
  filters: RecoveryPreviewListFilters,
): boolean {
  if (!filters.showHistorical && row.scope === 'historical_dms') return false
  if (filters.branch !== 'all' && (row.branch ?? '') !== filters.branch) return false
  if (filters.insurer !== 'all' && (row.insurance_company ?? '') !== filters.insurer) return false
  const q = filters.search.trim().toLowerCase()
  if (q) {
    const blob = [
      row.job_card_no,
      row.reg_number,
      row.customer_name,
      row.invoice_number,
      row.branch,
      row.insurance_company,
      row.sa_name,
    ]
      .map((v) => String(v ?? '').toLowerCase())
      .join(' ')
    if (!blob.includes(q)) return false
  }
  return true
}

function cardInvoiceDateByPrimary(rows: InvoiceRecoveryPreviewRow[]) {
  const map = new Map<number, string>()
  for (const r of rows) {
    if (!r.settlement_primary || r.repair_card_id == null || !r.invoice_date) continue
    map.set(r.repair_card_id, r.invoice_date.slice(0, 10))
  }
  return map
}

function filterComparableMailboxClaims(
  mailboxRows: InsuranceReconGapRow[],
  ctx: {
    cardDates: Map<number, string>
    period: RecoveryPreviewPeriod
    allowedCardIds: Set<number>
    insurer: string
  },
): InsuranceReconGapRow[] {
  return mailboxRows.filter((m) => {
    if (m.repair_card_id == null || !ctx.allowedCardIds.has(m.repair_card_id)) return false
    if (!mailboxRowInInvoicePopulation(m, ctx.cardDates, ctx.period)) return false
    if (ctx.insurer !== 'all') {
      const ins = String(m.insurer ?? '').trim()
      if (ins && ins !== ctx.insurer) return false
    }
    return true
  })
}

function mailboxRowInInvoicePopulation(
  row: InsuranceReconGapRow,
  cardDates: Map<number, string>,
  period: RecoveryPreviewPeriod,
): boolean {
  if (row.repair_card_id != null) {
    const d = cardDates.get(row.repair_card_id)
    if (d) return invoiceInPeriod(d, period)
  }
  if (row.mail_received_date_ist) return invoiceInPeriod(row.mail_received_date_ist, period)
  return false
}

function sumComponents(main: number, gst: number, tds: number): ArComponentTotals {
  return {
    main: round2(main),
    gst: round2(gst),
    tds: round2(tds),
    total: round2(main + gst + tds),
  }
}

function subtractComponents(a: ArComponentTotals, b: ArComponentTotals): ArComponentTotals {
  return sumComponents(a.main - b.main, a.gst - b.gst, a.tds - b.tds)
}

export function buildRecoveryPreviewArDashboard(input: {
  rows: InvoiceRecoveryPreviewRow[]
  period: RecoveryPreviewPeriod
  filters: RecoveryPreviewListFilters
  mailboxRows: InsuranceReconGapRow[]
}): RecoveryPreviewArDashboard {
  const population = input.rows.filter((r) => r.in_period && matchesListFilters(r, input.filters))
  const primary = population.filter((r) => r.settlement_primary)
  const cardDates = cardInvoiceDateByPrimary(input.rows.filter((r) => r.in_period))

  const dmsIds = new Set<number>()
  let dmsTotal = 0
  for (const r of population) {
    if (r.dms_id == null || dmsIds.has(r.dms_id)) continue
    dmsIds.add(r.dms_id)
    dmsTotal += Number(r.dms_invoice_amount) || 0
  }

  let rcTotal = 0
  let rcCardCount = 0
  let unresolved = 0
  const cards = new Set<number>()
  const rcCards = new Set<number>()
  let payableIns = 0
  let payableCust = 0
  let recvIns = 0
  let recvCust = 0
  let adjIns = 0
  let adjCust = 0
  let outIns = 0
  let outCust = 0
  let excIns = 0
  let excCust = 0
  let outTotalAuth = 0

  let ledgerMain = 0
  let ledgerGst = 0
  let ledgerTds = 0

  for (const r of population) {
    if (!r.repair_card_primary || r.repair_card_id == null || rcCards.has(r.repair_card_id)) continue
    rcCards.add(r.repair_card_id)
    rcTotal += Number(r.repair_card_invoice_amount) || 0
  }
  rcCardCount = rcCards.size

  let appliedIns = 0
  let appliedCust = 0
  let recordedGross = 0
  let appliedTotal = 0
  let waiverTotal = 0
  let unallocatedTotal = 0

  for (const r of primary) {
    if (r.repair_card_id == null || cards.has(r.repair_card_id)) continue
    cards.add(r.repair_card_id)
    const fin = r.card_fin
    if (!fin) continue
    payableIns += fin.insurance_payable
    payableCust += fin.customer_payable
    unresolved += fin.unallocated_due
    recvIns += fin.insurance_received
    recvCust += fin.customer_received
    adjIns += fin.insurance_adjusted
    adjCust += fin.customer_adjusted
    outIns += fin.insurance_due
    outCust += fin.customer_due
    unallocatedTotal += fin.unallocated_due
    excIns += fin.insurance_excess
    excCust += fin.customer_excess
    outTotalAuth += fin.total_outstanding
    appliedIns += fin.insurance_applied
    appliedCust += fin.customer_applied
    recordedGross += fin.settlement_recorded_gross
    appliedTotal += fin.applied_settlement
    waiverTotal += fin.insurance_adjusted
    ledgerMain += Number(r.main_posted) || 0
    ledgerGst += Number(r.gst_posted) || 0
    ledgerTds += Number(r.tds_posted) || 0
  }

  const uniqueAr = summarizeUniqueInvoiceAr(population)
  const management: RecoveryPreviewManagementSummary = {
    ...uniqueAr,
    settled_pct:
      uniqueAr.total_invoice > 0
        ? round2((uniqueAr.applied_settlement / uniqueAr.total_invoice) * 100)
        : null,
    excess_total: round2(uniqueAr.insurance_excess + uniqueAr.customer_excess),
  }

  const recoveryPct = management.settled_pct

  const allowedCardIds = new Set(cards)
  const mailboxPop = filterComparableMailboxClaims(input.mailboxRows, {
    cardDates,
    period: input.period,
    allowedCardIds,
    insurer: input.filters.insurer,
  })

  let validatedClaims = 0
  let unverified = 0
  const emailLinkedCards = new Set<number>()
  const postedByCard = new Map<number, { main: number; gst: number; tds: number }>()
  for (const r of primary) {
    if (r.repair_card_id == null) continue
    postedByCard.set(r.repair_card_id, {
      main: Number(r.main_posted) || 0,
      gst: Number(r.gst_posted) || 0,
      tds: Number(r.tds_posted) || 0,
    })
  }
  for (const m of mailboxPop) {
    if (!insuranceReconFinancialDedupActive(m.integrity_flags)) continue
    if (m.evidence_excluded) continue
    validatedClaims += 1
    if (m.repair_card_id != null) emailLinkedCards.add(m.repair_card_id)
    const advised = insuranceReconAdvisedAmounts(m)
    const main = Number(advised.main ?? m.suggested_main ?? 0)
    const gst = Number(advised.gst ?? m.suggested_gst ?? 0)
    const tds = Number(advised.tds ?? m.suggested_tds ?? 0)
    const postedTotal =
      (Number(m.posted_main) || 0) + (Number(m.posted_gst) || 0) + (Number(m.posted_tds) || 0)
    const advisedTotal = main + gst + tds
    if (advisedTotal > postedTotal + 0.01) unverified += advisedTotal - postedTotal
  }

  const mailByCard = aggregateMailboxByCard(mailboxPop, postedByCard)
  let emailDoSum = 0
  let adviceMain = 0
  let adviceGst = 0
  let adviceTds = 0
  let gapMainComparable = 0
  let gapGstComparable = 0
  let gapTdsComparable = 0
  for (const em of mailByCard.values()) {
    emailDoSum += em.do_as_per_email ?? 0
    adviceMain += em.main_advised ?? 0
    adviceGst += em.gst_advised ?? 0
    adviceTds += em.tds_advised ?? 0
    gapMainComparable += em.gap_main ?? 0
    gapGstComparable += em.gap_gst ?? 0
    gapTdsComparable += em.gap_tds ?? 0
  }

  const ledgerPosted = sumComponents(ledgerMain, ledgerGst, ledgerTds)
  const mailboxAdvice = sumComponents(adviceMain, adviceGst, adviceTds)
  const comparableGapTotal = round2(gapMainComparable + gapGstComparable + gapTdsComparable)

  const panels: RecoveryPreviewFinancialPanels = {
    repair_card_count: cards.size,
    email_dedup_claim_count: validatedClaims,
    email_linked_card_count: emailLinkedCards.size,
    email: {
      do_as_per_email: round2(emailDoSum),
      main_advised: mailboxAdvice.main,
      gst_advised: mailboxAdvice.gst,
      tds_advised: mailboxAdvice.tds,
      total_advice: mailboxAdvice.total,
    },
    repair: {
      do_as_per_billing: round2(payableIns),
      main_posted: ledgerPosted.main,
      gst_posted: ledgerPosted.gst,
      tds_posted: ledgerPosted.tds,
      total_insurer_posted: ledgerPosted.total,
      insurer_due: round2(management.insurance_due),
      adjusted: round2(adjIns),
      excess: round2(management.insurance_excess),
    },
    comparable_gap: {
      main: round2(gapMainComparable),
      gst: round2(gapGstComparable),
      tds: round2(gapTdsComparable),
      total: comparableGapTotal,
    },
    customer: {
      payable: round2(payableCust),
      received: round2(appliedCust),
      adjusted: round2(adjCust),
      due: round2(outCust),
      excess: round2(excCust),
    },
    no_do_liability: round2(management.unallocated_due),
  }

  return {
    population_row_count: population.length,
    management,
    invoicing: {
      dms_invoice: round2(dmsTotal),
      dms_invoice_count: dmsIds.size,
      repair_card_invoice: round2(rcTotal),
      repair_card_invoice_count: rcCardCount,
      invoice_difference: round2(dmsTotal - rcTotal),
      unresolved_liability: round2(unresolved),
    },
    matrix: {
      payable: col(payableIns, payableCust),
      received: col(appliedIns, appliedCust),
      adjusted: col(adjIns, adjCust),
      outstanding: {
        insurance: management.insurance_due,
        customer: management.customer_due,
        total: management.total_outstanding,
      },
      excess: col(management.insurance_excess, management.customer_excess),
    },
    recovery_progress_pct: recoveryPct,
    insurance_recon: {
      ledger_posted: ledgerPosted,
      mailbox_validated: mailboxAdvice,
      component_gap: subtractComponents(mailboxAdvice, ledgerPosted),
      validated_claim_rows: validatedClaims,
    },
    unverified_mail_balance: round2(unverified),
    panels,
  }
}

export function aggregateMailboxByCard(
  mailboxPop: InsuranceReconGapRow[],
  postedByCard: Map<number, { main: number; gst: number; tds: number }>,
) {
  const byCard = new Map<number, RecoveryPreviewCaseEmailSlice>()
  for (const m of mailboxPop) {
    if (m.repair_card_id == null) continue
    if (!insuranceReconFinancialDedupActive(m.integrity_flags)) continue
    if (m.evidence_excluded) continue
    const id = m.repair_card_id
    const cur: RecoveryPreviewCaseEmailSlice = byCard.get(id) ?? {
      has_validated_payment_advice: false,
      has_dedup_claim: false,
      mail_claim_raw: null,
      card_claim_raw: null,
      claim_mismatch: false,
      do_as_per_email: null,
      main_advised: null,
      gst_advised: null,
      tds_advised: null,
      gap_main: null,
      gap_gst: null,
      gap_tds: null,
    }
    cur.has_dedup_claim = true
    if (insuranceReconHasValidatedPaymentAdvice(m)) cur.has_validated_payment_advice = true
    if (!cur.mail_claim_raw && m.claim_raw) cur.mail_claim_raw = String(m.claim_raw)
    if (!cur.card_claim_raw && m.card_claim_raw) cur.card_claim_raw = String(m.card_claim_raw)
    if (insuranceReconMailClaimConflictsCard(m)) cur.claim_mismatch = true
    const advised = insuranceReconAdvisedAmounts(m)
    const add = (key: 'do_as_per_email' | 'main_advised' | 'gst_advised' | 'tds_advised', v: number | null) => {
      if (v == null || !Number.isFinite(v)) return
      cur[key] = round2((cur[key] ?? 0) + v)
    }
    add('do_as_per_email', m.mail_do_inr != null ? Number(m.mail_do_inr) : null)
    add('main_advised', advised.main != null ? Number(advised.main) : null)
    add('gst_advised', advised.gst != null ? Number(advised.gst) : null)
    add('tds_advised', advised.tds != null ? Number(advised.tds) : null)
    byCard.set(id, cur)
  }
  for (const [id, cur] of byCard) {
    if (!cur.has_dedup_claim) continue
    const posted = postedByCard.get(id)
    if (!posted) continue
    if (cur.main_advised != null) cur.gap_main = round2(cur.main_advised - posted.main)
    if (cur.gst_advised != null) cur.gap_gst = round2(cur.gst_advised - posted.gst)
    if (cur.tds_advised != null) cur.gap_tds = round2(cur.tds_advised - posted.tds)
  }
  return byCard
}

function claimNormFromGapRow(row: InsuranceReconGapRow): string {
  const fromClaim = normalizeInsuranceClaimNoForRecon(row.claim_raw)
  if (fromClaim) return fromClaim
  const mk = String(row.match_key ?? '')
  const pipe = mk.indexOf('|')
  if (pipe >= 0) return normalizeInsuranceClaimNoForRecon(mk.slice(pipe + 1))
  return ''
}

function mailboxClaimHasOperationalSignal(row: InsuranceReconGapRow): boolean {
  if ((Number(row.mail_do_inr) || 0) > 0.01) return true
  if (
    (Number(row.suggested_main) || 0) > 0.01 ||
    (Number(row.effective_main) || 0) > 0.01 ||
    (Number(row.suggested_gst) || 0) > 0.01 ||
    (Number(row.effective_gst) || 0) > 0.01
  ) {
    return true
  }
  return Boolean(row.last_event_at)
}

/** NO_CARD / unlinked rows indexed by normalized claim for JC claim-intimation lookup. */
export function indexUnlinkedMailboxClaimsByClaimNorm(
  mailboxRows: InsuranceReconGapRow[],
): Map<string, InsuranceReconGapRow> {
  const map = new Map<string, InsuranceReconGapRow>()
  for (const m of mailboxRows) {
    if (m.repair_card_id != null) continue
    if (!insuranceReconTreatAsNoCard(m) && m.action_code !== 'NO_CARD') continue
    if (!mailboxClaimHasOperationalSignal(m)) continue
    const claim = claimNormFromGapRow(m)
    if (!claim) continue
    const prev = map.get(claim)
    if (!prev || (Number(m.mail_do_inr) || 0) > (Number(prev.mail_do_inr) || 0)) {
      map.set(claim, m)
    }
  }
  return map
}

export function enrichCaseEmailWithUnlinkedMailbox(
  email: RecoveryPreviewCaseEmailSlice,
  cardClaimIntimation: string | null | undefined,
  unlinkedByClaim: Map<string, InsuranceReconGapRow>,
): RecoveryPreviewCaseEmailSlice {
  if (email.has_dedup_claim) return email
  const claim = normalizeInsuranceClaimNoForRecon(cardClaimIntimation)
  if (!claim) return email
  const orphan = unlinkedByClaim.get(claim)
  if (!orphan) return email
  const doMail =
    orphan.mail_do_inr != null && Number.isFinite(Number(orphan.mail_do_inr))
      ? Number(orphan.mail_do_inr)
      : null
  return {
    ...email,
    mailbox_unlinked: true,
    unlinked_match_key: orphan.match_key ?? null,
    mail_claim_raw: email.mail_claim_raw ?? (orphan.claim_raw ? String(orphan.claim_raw) : null),
    card_claim_raw: email.card_claim_raw ?? (cardClaimIntimation ? String(cardClaimIntimation) : null),
    do_as_per_email: doMail ?? email.do_as_per_email,
  }
}

export function buildRecoveryPreviewCaseRows(input: {
  rows: InvoiceRecoveryPreviewRow[]
  period: RecoveryPreviewPeriod
  filters: RecoveryPreviewListFilters
  mailboxRows: InsuranceReconGapRow[]
  claimIntimationByCardId?: Map<number, string | null>
}): RecoveryPreviewCaseRow[] {
  const population = input.rows.filter((r) => r.in_period && matchesListFilters(r, input.filters))
  const primary = population.filter((r) => r.settlement_primary && r.repair_card_id != null)
  const cardDates = cardInvoiceDateByPrimary(input.rows.filter((r) => r.in_period))
  const allowedCardIds = new Set(primary.map((r) => r.repair_card_id as number))
  const mailboxPop = filterComparableMailboxClaims(input.mailboxRows, {
    cardDates,
    period: input.period,
    allowedCardIds,
    insurer: input.filters.insurer,
  })
  const postedByCard = new Map<number, { main: number; gst: number; tds: number }>()
  for (const r of primary) {
    if (r.repair_card_id == null) continue
    postedByCard.set(r.repair_card_id, {
      main: Number(r.main_posted) || 0,
      gst: Number(r.gst_posted) || 0,
      tds: Number(r.tds_posted) || 0,
    })
  }
  const mailByCard = aggregateMailboxByCard(mailboxPop, postedByCard)
  const unlinkedByClaim = indexUnlinkedMailboxClaimsByClaimNorm(input.mailboxRows)
  const seen = new Set<number>()
  const out: RecoveryPreviewCaseRow[] = []
  for (const r of primary) {
    const id = r.repair_card_id!
    if (seen.has(id)) continue
    seen.add(id)
    const baseEmail: RecoveryPreviewCaseEmailSlice =
      mailByCard.get(id) ?? {
        has_validated_payment_advice: false,
        has_dedup_claim: false,
        mail_claim_raw: null,
        card_claim_raw: null,
        claim_mismatch: false,
        do_as_per_email: null,
        main_advised: null,
        gst_advised: null,
        tds_advised: null,
        gap_main: null,
        gap_gst: null,
        gap_tds: null,
      }
    const cardClaim = input.claimIntimationByCardId?.get(id) ?? null
    out.push({
      case_key: `card:${id}`,
      preview: r,
      email: enrichCaseEmailWithUnlinkedMailbox(baseEmail, cardClaim, unlinkedByClaim),
    })
  }
  out.sort((a, b) => String(b.preview.invoice_date ?? '').localeCompare(String(a.preview.invoice_date ?? '')))
  return out
}

function hasPostingGap(email: RecoveryPreviewCaseEmailSlice, axis: 'main' | 'gst' | 'tds'): boolean {
  const g = axis === 'main' ? email.gap_main : axis === 'gst' ? email.gap_gst : email.gap_tds
  return g != null && Math.abs(g) > 0.01
}

export function rowMatchesRecoveryCaseDrill(caseRow: RecoveryPreviewCaseRow, focus: ArDrillFocus): boolean {
  const r = caseRow.preview
  const fin = r.card_fin
  const email = caseRow.email
  if (focus === 'all') return true
  if (focus === 'dms_invoice') return r.dms_id != null && (Number(r.dms_invoice_amount) || 0) > 0
  if (focus === 'rc_invoice') return caseRepairCardInvoiceAmount(r) > 0
  if (focus === 'invoice_difference') return rowMatchesInvoiceDifferenceDrill(r)
  if (focus === 'email_comparable') return email.has_dedup_claim
  if (focus === 'email_do') return (email.do_as_per_email ?? 0) > 0
  if (focus === 'email_main_advised') return (email.main_advised ?? 0) > 0
  if (focus === 'email_gst_advised') return (email.gst_advised ?? 0) > 0
  if (focus === 'email_tds_advised') return (email.tds_advised ?? 0) > 0
  if (focus === 'email_total_advice') {
    const t = (email.main_advised ?? 0) + (email.gst_advised ?? 0) + (email.tds_advised ?? 0)
    return t > 0.01
  }
  if (focus === 'ins_payable') return Boolean(fin && fin.insurance_payable > 0)
  if (focus === 'rc_main_posted') return (Number(r.main_posted) || 0) > 0
  if (focus === 'rc_gst_posted') return (Number(r.gst_posted) || 0) > 0
  if (focus === 'rc_tds_posted') return (Number(r.tds_posted) || 0) > 0
  if (focus === 'rc_total_insurer_posted') {
    return (Number(r.main_posted) || 0) + (Number(r.gst_posted) || 0) + (Number(r.tds_posted) || 0) > 0
  }
  if (focus === 'ins_outstanding') return Boolean(fin && fin.insurance_due > 0)
  if (focus === 'ins_adjusted') return Boolean(fin && fin.insurance_adjusted > 0)
  if (focus === 'ins_excess') return Boolean(fin && fin.insurance_excess > 0)
  if (focus === 'unresolved_liability') return Boolean(fin && fin.unresolved_liability > 0)
  if (focus === 'cust_payable') return Boolean(fin && fin.customer_payable > 0)
  if (focus === 'cust_received') return Boolean(fin && fin.customer_received > 0)
  if (focus === 'cust_adjusted') return Boolean(fin && fin.customer_adjusted > 0)
  if (focus === 'cust_outstanding') return Boolean(fin && fin.customer_due > 0)
  if (focus === 'cust_excess') return Boolean(fin && fin.customer_excess > 0)
  if (focus === 'gap_main') return email.has_dedup_claim && hasPostingGap(email, 'main')
  if (focus === 'gap_gst') return email.has_dedup_claim && hasPostingGap(email, 'gst')
  if (focus === 'gap_tds') return email.has_dedup_claim && hasPostingGap(email, 'tds')
  if (focus === 'gap_total_posting') {
    return (
      email.has_dedup_claim &&
      (hasPostingGap(email, 'main') || hasPostingGap(email, 'gst') || hasPostingGap(email, 'tds'))
    )
  }
  if (focus === 'advisory_not_received') {
    return caseRow.advisory?.advisory_status === 'advisory_not_received'
  }
  if (focus === 'advice_received_still_due') {
    return caseRow.advisory?.advisory_status === 'advice_received_still_due'
  }
  if (focus === 'do_only_cleared') {
    return caseRow.advisory?.advisory_status === 'do_only_cleared'
  }
  return rowMatchesArDrill(r, focus, 'recovery')
}

export function recoveryDrillLabel(focus: ArDrillFocus): string {
  const labels: Partial<Record<ArDrillFocus, string>> = {
    all: 'All cases',
    dms_invoice: 'DMS Invoice',
    rc_invoice: 'Repair Card Invoice',
    invoice_difference: 'Invoice Difference',
    email_do: 'DO as per Email',
    email_main_advised: 'MAIN Advised',
    email_gst_advised: 'GST Advised',
    email_tds_advised: 'TDS Advised',
    email_total_advice: 'Total Advice',
    email_comparable: 'Linked mailbox claims',
    ins_payable: 'DO as per Billing',
    rc_main_posted: 'MAIN Posted',
    rc_gst_posted: 'GST Posted',
    rc_tds_posted: 'TDS Posted',
    rc_total_insurer_posted: 'Total Insurer Posted',
    ins_outstanding: 'Insurer Due',
    ins_adjusted: 'Adjusted',
    ins_excess: 'Insurer Excess',
    unresolved_liability: 'Unallocated Due',
    cust_payable: 'Customer Payable',
    cust_received: 'Customer Received',
    cust_adjusted: 'Customer Adjusted',
    cust_outstanding: 'Customer Due',
    cust_excess: 'Customer Excess / Refundable',
    gap_main: 'MAIN Gap',
    gap_gst: 'GST Gap',
    gap_tds: 'TDS Gap',
    gap_total_posting: 'Total Posting Gap',
    advisory_not_received: 'Advisory not received (no validated advice)',
    advice_received_still_due: 'Advice received — still due',
    do_only_cleared: 'DO only — cleared (informational)',
  }
  return labels[focus] ?? focus
}

export function caseRepairCardInvoiceAmount(row: InvoiceRecoveryPreviewRow): number {
  const billed = Number(row.billed_amount)
  if (Number.isFinite(billed) && billed > 0) return round2(billed)
  const rc = Number(row.repair_card_invoice_amount)
  if (Number.isFinite(rc) && rc > 0) return round2(rc)
  const inv = Number(row.invoice_amount)
  if (Number.isFinite(inv) && inv > 0) return round2(inv)
  return 0
}

const UNIQUE_INVOICE_DRILL_KEYS: Partial<Record<ArDrillFocus, keyof UniqueInvoiceArTotals>> = {
  outstanding_total: 'total_outstanding',
  ins_outstanding: 'insurance_due',
  cust_outstanding: 'customer_due',
  unresolved_liability: 'unallocated_due',
  ins_excess: 'insurance_excess',
  cust_excess: 'customer_excess',
}

/** Management KPI drills use unique-invoice AR (includes DMS-only), not settlement case rows only. */
export function sumRecoveryUniqueInvoiceDrillColumn(
  population: InvoiceRecoveryPreviewRow[],
  focus: ArDrillFocus,
): number | null {
  const key = UNIQUE_INVOICE_DRILL_KEYS[focus]
  if (!key) return null
  const unique = summarizeUniqueInvoiceAr(population)
  if (focus === 'excess_total') {
    return round2(unique.insurance_excess + unique.customer_excess)
  }
  return unique[key] as number
}

export function sumRecoveryCaseDrillColumn(
  cases: RecoveryPreviewCaseRow[],
  focus: ArDrillFocus,
): number | null {
  if (focus === 'all') return null
  let total = 0
  for (const c of cases) {
    const r = c.preview
    const fin = r.card_fin
    const em = c.email
    switch (focus) {
      case 'dms_invoice':
        total += Number(r.dms_invoice_amount) || 0
        break
      case 'rc_invoice':
        total += caseRepairCardInvoiceAmount(r)
        break
      case 'invoice_difference': {
        const rc = caseRepairCardInvoiceAmount(r)
        const dms = Number(r.dms_invoice_amount) || 0
        if (r.dms_id != null && dms > 0) total += rc - dms
        break
      }
      case 'email_do':
        total += em.do_as_per_email ?? 0
        break
      case 'email_main_advised':
        total += em.main_advised ?? 0
        break
      case 'email_gst_advised':
        total += em.gst_advised ?? 0
        break
      case 'email_tds_advised':
        total += em.tds_advised ?? 0
        break
      case 'email_total_advice':
        total += (em.main_advised ?? 0) + (em.gst_advised ?? 0) + (em.tds_advised ?? 0)
        break
      case 'ins_payable':
        total += fin?.insurance_payable ?? 0
        break
      case 'rc_main_posted':
        total += Number(r.main_posted) || 0
        break
      case 'rc_gst_posted':
        total += Number(r.gst_posted) || 0
        break
      case 'rc_tds_posted':
        total += Number(r.tds_posted) || 0
        break
      case 'rc_total_insurer_posted':
        total += (Number(r.main_posted) || 0) + (Number(r.gst_posted) || 0) + (Number(r.tds_posted) || 0)
        break
      case 'ins_outstanding':
        total += fin?.insurance_due ?? 0
        break
      case 'ins_adjusted':
        total += fin?.insurance_adjusted ?? 0
        break
      case 'ins_excess':
        total += fin?.insurance_excess ?? 0
        break
      case 'unresolved_liability':
        total += fin?.unallocated_due ?? fin?.unresolved_liability ?? 0
        break
      case 'outstanding_total':
        total += fin?.total_outstanding ?? 0
        break
      case 'cust_payable':
        total += fin?.customer_payable ?? 0
        break
      case 'cust_received':
        total += fin?.customer_received ?? 0
        break
      case 'cust_adjusted':
        total += fin?.customer_adjusted ?? 0
        break
      case 'cust_outstanding':
        total += fin?.customer_due ?? 0
        break
      case 'cust_excess':
        total += fin?.customer_excess ?? 0
        break
      case 'gap_main':
        total += em.gap_main ?? 0
        break
      case 'gap_gst':
        total += em.gap_gst ?? 0
        break
      case 'gap_tds':
        total += em.gap_tds ?? 0
        break
      case 'gap_total_posting':
        total += (em.gap_main ?? 0) + (em.gap_gst ?? 0) + (em.gap_tds ?? 0)
        break
      case 'email_comparable':
        total +=
          (em.main_advised ?? 0) + (em.gst_advised ?? 0) + (em.tds_advised ?? 0)
        break
      case 'advisory_not_received':
      case 'advice_received_still_due':
      case 'do_only_cleared':
        total += fin?.insurance_due ?? 0
        break
      default:
        return null
    }
  }
  return round2(total)
}

export function rowMatchesInvoiceDifferenceDrill(row: InvoiceRecoveryPreviewRow): boolean {
  if (row.invoice_dms_recon_flag) return true
  if (row.row_kind === 'dms_only' && row.scope === 'in_coverage') return true
  if (row.repair_card_primary && row.dms_id == null) return true
  const rc = Number(row.repair_card_invoice_amount)
  const dms = Number(row.dms_invoice_amount)
  if (row.repair_card_primary && Number.isFinite(rc) && rc > 0 && row.dms_id != null && Number.isFinite(dms)) {
    if (compareInvoiceToDms(rc, dms).status === 'differs') return true
  }
  return row.dms_match === 'differs'
}

export function rowMatchesArDrill(
  row: InvoiceRecoveryPreviewRow,
  focus: ArDrillFocus,
  tab: PreviewTab,
): boolean {
  if (focus === 'all') {
    if (tab === 'invoice_recon') {
      return (
        row.invoice_dms_recon_flag ||
        row.dms_match === 'differs' ||
        (row.row_kind === 'dms_only' && row.scope === 'in_coverage') ||
        row.row_kind === 'settlement_only'
      )
    }
    if (tab === 'insurance_recon') {
      return row.settlement_primary && (Number(row.main_posted) || 0) > 0
    }
    if (tab === 'excess') {
      const fin = row.card_fin
      return Boolean(fin && (fin.insurance_excess > 0 || fin.customer_excess > 0))
    }
    if (tab === 'recovery') {
      return row.settlement_primary
    }
    return true
  }

  const fin = row.card_fin
  switch (focus) {
    case 'dms_invoice':
      return row.dms_id != null && (Number(row.dms_invoice_amount) || 0) > 0
    case 'rc_invoice':
      return row.repair_card_primary && (Number(row.repair_card_invoice_amount) || 0) > 0
    case 'invoice_difference':
      return rowMatchesInvoiceDifferenceDrill(row)
    case 'email_do':
    case 'email_main_advised':
    case 'email_gst_advised':
    case 'email_tds_advised':
    case 'email_total_advice':
    case 'email_comparable':
    case 'rc_main_posted':
    case 'rc_gst_posted':
    case 'rc_tds_posted':
    case 'rc_total_insurer_posted':
    case 'gap_main':
    case 'gap_gst':
    case 'gap_tds':
    case 'gap_total_posting':
      return row.settlement_primary
    case 'ins_payable':
      return Boolean(fin && fin.insurance_payable > 0)
    case 'cust_payable':
      return Boolean(fin && fin.customer_payable > 0)
    case 'payable_total':
      return Boolean(fin && fin.insurance_payable + fin.customer_payable > 0)
    case 'unresolved_liability':
      return Boolean(fin && fin.unresolved_liability > 0) || (row.row_kind === 'dms_only' && !row.settlement_primary)
    case 'ins_received':
      return Boolean(fin && fin.insurance_received > 0)
    case 'cust_received':
      return Boolean(fin && fin.customer_received > 0)
    case 'received_total':
      return Boolean(fin && fin.insurance_received + fin.customer_received > 0)
    case 'ins_adjusted':
      return Boolean(fin && fin.insurance_adjusted > 0)
    case 'cust_adjusted':
      return Boolean(fin && fin.customer_adjusted > 0)
    case 'adjusted_total':
      return Boolean(fin && fin.insurance_adjusted + fin.customer_adjusted > 0)
    case 'ins_outstanding':
      return Boolean(fin && fin.insurance_due > 0)
    case 'cust_outstanding':
      return Boolean(fin && fin.customer_due > 0)
    case 'outstanding_total':
      return Boolean(fin && fin.total_outstanding > 0)
    case 'ins_excess':
      return Boolean(fin && fin.insurance_excess > 0)
    case 'cust_excess':
      return Boolean(fin && fin.customer_excess > 0)
    case 'excess_total':
      return Boolean(fin && fin.insurance_excess + fin.customer_excess > 0)
    default:
      return true
  }
}

export function indianFyMonthRange(fyStartYear: number, monthIndex: number): DateRange {
  const calMonth = ((monthIndex + 3) % 12) + 1
  const year = monthIndex < 9 ? fyStartYear : fyStartYear + 1
  const y = String(year)
  const m = String(calMonth).padStart(2, '0')
  const lastDay = new Date(year, calMonth, 0).getDate()
  return { from: `${y}-${m}-01`, to: `${y}-${m}-${String(lastDay).padStart(2, '0')}` }
}

export function currentIndianFyStartYear(ref = new Date()): number {
  const ist = ref.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
  const y = Number(ist.slice(0, 4))
  const mo = Number(ist.slice(5, 7))
  return mo >= 4 ? y : y - 1
}

export function indianFyLabel(fyStartYear: number): string {
  const end = (fyStartYear + 1) % 100
  const start = fyStartYear % 100
  return `FY 20${String(start).padStart(2, '0')}–${String(end).padStart(2, '0')}`
}