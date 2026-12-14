import {
  authoritativeInvoiceAmountOnRow,
  type BodyshopRecoveryPreviewDataset,
  type InvoiceRecoveryPreviewRow,
} from './bodyshopRecoveryPreview'
import { matchesListFilters, type RecoveryPreviewListFilters } from './bodyshopRecoveryPreviewAr'
import { gapByRepairCard } from './bodyshopRecoveryPreviewAdvisory'
import { followUpInsurerLabel } from './bodyshopRecoveryPreviewFollowUp'
import type { InsuranceReconGapRow } from './insuranceReconAudit'
import { normalizeInsuranceClaimNoForRecon } from './insuranceReconAudit'
import type { RecoveryPreviewIssueCase, RecoveryPreviewIssueKpiId } from './bodyshopRecoveryPreviewIssues'

export const RECOVERY_PREVIEW_ISSUE_CHASE_EXPORT_HEADERS = [
  'Registration No',
  'Job Card No',
  'Invoice No',
  'Invoice Date',
  'Invoice Amount (INR)',
  'Insurer (standardized)',
  'Insurer Claim No (mailbox)',
  'Workshop Claim Intimation No',
  'DO Amount (INR)',
  'DO Received Date',
  'Last Insurer Email Date',
  'Pending Days (since invoice, no validated advice)',
  'Insurance Due (INR)',
  'Customer Name',
  'Branch',
  'Repair Card ID',
  'Email Recon Match Key',
  'Issue KPI',
  'Issue kinds',
  'Notes',
] as const

export type RecoveryPreviewIssueChaseExportContext = {
  claimIntimationByCardId: Record<number, string | null>
  invoiceByRepairCard: Map<number, InvoiceRecoveryPreviewRow>
  gapByCard: Map<number, InsuranceReconGapRow>
  gapByMatchKey: Map<string, InsuranceReconGapRow>
  lastInsurerEmailDateByCard: Map<number, string>
  exportedAtIstDate: string
}

function istTodayYmd(ref = new Date()): string {
  return ref.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
}

function ymdFromIso(iso: string | null | undefined): string {
  if (!iso) return ''
  const s = String(iso).trim()
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10)
  const t = Date.parse(s)
  if (Number.isNaN(t)) return ''
  return new Date(t).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
}

function daysBetweenYmd(fromYmd: string, toYmd: string): number | null {
  if (!fromYmd || !toYmd) return null
  const a = Date.parse(`${fromYmd}T00:00:00+05:30`)
  const b = Date.parse(`${toYmd}T00:00:00+05:30`)
  if (Number.isNaN(a) || Number.isNaN(b)) return null
  return Math.max(0, Math.round((b - a) / 86_400_000))
}

function exportNum(v: number | null | undefined): string | number {
  if (v == null || Number.isNaN(Number(v))) return ''
  return Math.round(Number(v) * 100) / 100
}

function claimNormFromMatchKey(matchKey: string | null | undefined): string {
  const mk = String(matchKey ?? '')
  const pipe = mk.indexOf('|')
  if (pipe < 0) return ''
  return normalizeInsuranceClaimNoForRecon(mk.slice(pipe + 1))
}

function insurerClaimFromGap(gap: InsuranceReconGapRow | undefined): string {
  if (!gap) return ''
  if (gap.repair_card_id == null) return ''
  const fromNorm = normalizeInsuranceClaimNoForRecon(gap.claim_raw)
  if (fromNorm) return fromNorm
  return claimNormFromMatchKey(gap.match_key)
}

function standardizedInsurerName(
  inv: InvoiceRecoveryPreviewRow | undefined,
  gap: InsuranceReconGapRow | undefined,
  caseInsurer: string | null,
): string {
  return (
    inv?.invoice_business_display_name?.trim() ||
    inv?.business_display_name?.trim() ||
    (inv ? followUpInsurerLabel(inv) : null) ||
    gap?.insurer?.trim() ||
    caseInsurer?.trim() ||
    ''
  )
}

function latestIstDay(...parts: (string | null | undefined)[]): string {
  let best = ''
  for (const p of parts) {
    const d = ymdFromIso(p)
    if (d && d > best) best = d
  }
  return best
}

function mailboxDatesForCard(rows: InsuranceReconGapRow[]): {
  doReceived: string
  lastEmail: string
} {
  let doReceived = ''
  let lastEmail = ''
  for (const m of rows) {
    doReceived = latestIstDay(doReceived, m.do_mail_received_date_ist)
    lastEmail = latestIstDay(
      lastEmail,
      m.mail_received_date_ist,
      m.do_mail_received_date_ist,
      m.advice_mail_received_date_ist,
      m.mail_received_at,
      m.do_mail_received_at,
      m.advice_mail_received_at,
    )
  }
  return { doReceived, lastEmail }
}

/** Repair-card + invoice aware lookup for page filters and export enrichment. */
export function invoiceRowForIssueCase(
  c: RecoveryPreviewIssueCase,
  invoiceByRepairCard: Map<number, InvoiceRecoveryPreviewRow>,
  allInvoiceRows: InvoiceRecoveryPreviewRow[],
): InvoiceRecoveryPreviewRow | undefined {
  if (c.repair_card_id == null) return undefined
  const primary = invoiceByRepairCard.get(c.repair_card_id)
  const invNo = c.invoice_number?.trim()
  if (invNo) {
    const exact = allInvoiceRows.find(
      (r) =>
        r.repair_card_id === c.repair_card_id &&
        (r.invoice_number === invNo ||
          r.dms_invoice_number === invNo ||
          r.dms_invoice_number?.replace(/\s/g, '') === invNo.replace(/\s/g, '')),
    )
    if (exact) return exact
  }
  return primary
}

export function buildRecoveryPreviewIssueChaseExportContext(
  dataset: BodyshopRecoveryPreviewDataset,
  invoiceRows: InvoiceRecoveryPreviewRow[],
): RecoveryPreviewIssueChaseExportContext {
  const invoiceByRepairCard = new Map<number, InvoiceRecoveryPreviewRow>()
  for (const r of invoiceRows) {
    if (r.repair_card_id == null) continue
    if (r.settlement_primary) invoiceByRepairCard.set(r.repair_card_id, r)
    else if (!invoiceByRepairCard.has(r.repair_card_id)) invoiceByRepairCard.set(r.repair_card_id, r)
  }

  const gapByCard = gapByRepairCard(dataset.mailbox_recon)
  const gapByMatchKey = new Map<string, InsuranceReconGapRow>()
  for (const m of dataset.mailbox_recon) {
    if (m.match_key) gapByMatchKey.set(m.match_key, m)
  }

  const mailboxByCard = new Map<number, InsuranceReconGapRow[]>()
  for (const m of dataset.mailbox_recon) {
    if (m.repair_card_id == null) continue
    const arr = mailboxByCard.get(m.repair_card_id) ?? []
    arr.push(m)
    mailboxByCard.set(m.repair_card_id, arr)
  }

  const lastInsurerEmailDateByCard = new Map<number, string>()
  for (const [cardId, rows] of mailboxByCard) {
    lastInsurerEmailDateByCard.set(cardId, mailboxDatesForCard(rows).lastEmail)
  }

  return {
    claimIntimationByCardId: dataset.claim_intimation_by_card_id,
    invoiceByRepairCard,
    gapByCard,
    gapByMatchKey,
    lastInsurerEmailDateByCard,
    exportedAtIstDate: istTodayYmd(),
  }
}

function chaseExportDedupKey(c: RecoveryPreviewIssueCase): string {
  if (c.kinds.some((k) => k.startsWith('follow_up_'))) return c.issue_row_key
  if (c.repair_card_id != null && c.invoice_number?.trim()) {
    return `inv:${c.repair_card_id}:${c.invoice_number.trim().toUpperCase()}`
  }
  if (c.match_key) return `mk:${c.match_key}`
  return c.issue_row_key
}

function chaseExportRowScore(c: RecoveryPreviewIssueCase): number {
  let s = 0
  if (c.invoice_amount != null) s += 4
  if (c.invoice_number) s += 2
  if (c.kinds.some((k) => k.startsWith('follow_up_'))) s += 8
  if (c.repair_card_id != null) s += 1
  return s
}

/** One chase row per invoice / claim for insurer mail — keeps highest-value issue tag when overlaps exist. */
export function dedupeIssueCasesForChaseExport(
  cases: RecoveryPreviewIssueCase[],
): RecoveryPreviewIssueCase[] {
  const best = new Map<string, RecoveryPreviewIssueCase>()
  for (const c of cases) {
    const key = chaseExportDedupKey(c)
    const prev = best.get(key)
    if (!prev || chaseExportRowScore(c) > chaseExportRowScore(prev)) best.set(key, c)
  }
  return [...best.values()]
}

export function issueCaseMatchesPageFilters(
  c: RecoveryPreviewIssueCase,
  filters: RecoveryPreviewListFilters,
  ctx: RecoveryPreviewIssueChaseExportContext,
  allInvoiceRows: InvoiceRecoveryPreviewRow[],
): boolean {
  const inv = invoiceRowForIssueCase(c, ctx.invoiceByRepairCard, allInvoiceRows)
  if (inv) {
    if (!matchesListFilters(inv, { ...filters, search: '' })) return false
  } else if (filters.branch !== 'all' || filters.insurer.startsWith('business:')) {
    return false
  } else if (filters.insurer !== 'all') {
    const ins = (c.insurer ?? '').toLowerCase()
    if (!ins.includes(filters.insurer.toLowerCase())) return false
  }

  const q = filters.search.trim().toLowerCase()
  if (!q) return true
  if (inv && matchesListFilters(inv, filters)) return true
  const hay = [
    c.match_key,
    c.issue_row_key,
    c.claim_raw,
    c.claim_norm,
    c.vehicle,
    c.job_card_no,
    c.invoice_number,
    c.insurer,
    c.blocking_reason,
    c.repair_card_id != null ? String(c.repair_card_id) : '',
  ]
    .join(' ')
    .toLowerCase()
  return hay.includes(q)
}

export function recoveryPreviewIssueChaseExportFilename(
  kpi: RecoveryPreviewIssueKpiId | 'all',
  kpiLabel?: string,
): string {
  const date = istTodayYmd()
  const slug =
    kpi === 'all'
      ? 'all-issues'
      : (kpiLabel ?? kpi)
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
  return `bodyshop-issues-${slug}-${date}`
}

export type RecoveryPreviewIssueChaseExportInput = {
  cases: RecoveryPreviewIssueCase[]
  ctx: RecoveryPreviewIssueChaseExportContext
  allInvoiceRows: InvoiceRecoveryPreviewRow[]
  kpiLabels?: Partial<Record<RecoveryPreviewIssueKpiId, string>>
  dedupe?: boolean
}

export function recoveryPreviewIssueChaseExportRows(
  input: RecoveryPreviewIssueChaseExportInput,
): Array<Record<string, string | number>> {
  const { cases, ctx, allInvoiceRows, dedupe = true } = input
  const rows = dedupe ? dedupeIssueCasesForChaseExport(cases) : cases

  return rows.map((c) => {
    const inv = invoiceRowForIssueCase(c, ctx.invoiceByRepairCard, allInvoiceRows)
    const gap =
      (c.match_key ? ctx.gapByMatchKey.get(c.match_key) : undefined) ??
      (c.repair_card_id != null ? ctx.gapByCard.get(c.repair_card_id) : undefined)

    const invoiceAmount =
      c.invoice_amount ??
      (inv ? authoritativeInvoiceAmountOnRow(inv) : null)

    const workshopClaim =
      c.repair_card_id != null
        ? (ctx.claimIntimationByCardId[c.repair_card_id] ?? '')
        : ''

    const insurerClaim = insurerClaimFromGap(gap) || claimNormFromMatchKey(c.match_key) || ''

    const doReceived = ymdFromIso(gap?.do_mail_received_date_ist)

    const lastEmail =
      (c.repair_card_id != null ? ctx.lastInsurerEmailDateByCard.get(c.repair_card_id) : '') ||
      latestIstDay(
        gap?.mail_received_date_ist,
        gap?.do_mail_received_date_ist,
        gap?.advice_mail_received_date_ist,
      )

    const invoiceYmd = ymdFromIso(c.invoice_date ?? inv?.invoice_date)
    const pendingDays =
      c.kinds.includes('follow_up_no_advisory') ||
      c.kinds.includes('follow_up_short_payment') ||
      c.primary_kpi === 'no_advisory'
        ? daysBetweenYmd(invoiceYmd, ctx.exportedAtIstDate)
        : null

    const kpiLabel = input.kpiLabels?.[c.primary_kpi] ?? c.primary_kpi

    return {
      'Registration No': c.vehicle ?? inv?.reg_number ?? '',
      'Job Card No': c.job_card_no ?? inv?.job_card_no ?? '',
      'Invoice No': c.invoice_number ?? inv?.dms_invoice_number ?? inv?.invoice_number ?? '',
      'Invoice Date': invoiceYmd,
      'Invoice Amount (INR)': exportNum(invoiceAmount),
      'Insurer (standardized)': standardizedInsurerName(inv, gap, c.insurer),
      'Insurer Claim No (mailbox)': insurerClaim,
      'Workshop Claim Intimation No': String(workshopClaim ?? '').trim(),
      'DO Amount (INR)': exportNum(c.do_amount ?? inv?.do_amount ?? gap?.mail_do_inr ?? null),
      'DO Received Date': doReceived,
      'Last Insurer Email Date': lastEmail,
      'Pending Days (since invoice, no validated advice)':
        pendingDays != null ? pendingDays : '',
      'Insurance Due (INR)': exportNum(
        c.insurance_due_amount ?? inv?.insurance_due_amount ?? inv?.card_fin?.insurance_due ?? null,
      ),
      'Customer Name': c.customer_name ?? inv?.customer_name ?? '',
      Branch: c.branch ?? inv?.branch ?? '',
      'Repair Card ID': c.repair_card_id ?? '',
      'Email Recon Match Key': c.match_key ?? gap?.match_key ?? '',
      'Issue KPI': kpiLabel,
      'Issue kinds': c.kinds.join('; '),
      Notes: c.blocking_reason,
    }
  })
}