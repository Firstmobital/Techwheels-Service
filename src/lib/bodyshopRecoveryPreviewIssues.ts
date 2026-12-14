import {
  authoritativeInvoiceAmountOnRow,
  type BodyshopRecoveryPreviewDataset,
  type InvoiceRecoveryPreviewRow,
} from './bodyshopRecoveryPreview'
import type { RecoveryPreviewListFilters } from './bodyshopRecoveryPreviewAr'
import {
  issueCaseMatchesPageFilters,
  type RecoveryPreviewIssueChaseExportContext,
} from './bodyshopRecoveryPreviewIssuesExport'
import {
  buildRecoveryPreviewFollowUpIssueCases,
  RECOVERY_FOLLOW_UP_SHORT_PAYMENT_DEFAULT_PCT,
} from './bodyshopRecoveryPreviewFollowUp'
import {
  insuranceReconExceptionLabel,
  insuranceReconFinancialDedupActive,
  insuranceReconHasValidatedPaymentAdvice,
  insuranceReconPartialAdvisoryAuthority,
  insuranceReconMailClaimConflictsCard,
  insuranceReconRowExceptions,
  insuranceReconTreatAsNoCard,
  reconRowNeedsAction,
  rowHasInsuranceReconException,
  rowTrackerDoCaptureMissing,
  type InsuranceReconGapRow,
  type InsuranceReconManagedExceptionRow,
} from './insuranceReconAudit'

export type RecoveryPreviewIssueKind =
  | 'dms_invoice_mismatch'
  | 'dms_invoice_review_flag'
  | 'settlement_without_dms'
  | 'claim_card_mismatch'
  | 'no_card'
  | 'missing_email_received'
  | 'excluded_only_advisory'
  | 'excluded_evidence'
  | 'ingest_revision_stale'
  | 'do_capture_missing'
  | 'do_amount_mismatch'
  | 'post_missing'
  | 'ref_missing'
  | 'amount_mismatch'
  | 'unposted_component_gap'
  | 'batch_leak'
  | 'duplicate_financial_evidence'
  | 'gst_double_count_risk'
  | 'multiple_match_keys'
  | 'accounts_review_flagged'
  | 'managed_exception_open'
  | 'follow_up_no_advisory'
  | 'follow_up_short_payment'
  | 'follow_up_shared_advisory'

export type RecoveryPreviewIssueNature =
  | 'automation_defect'
  | 'missing_evidence'
  | 'valid_exclusion'
  | 'ineligible'
  | 'financial_conflict'
  | 'historical_data'

export type RecoveryPreviewIssueAutomationStatus =
  | 'open'
  | 'flagged'
  | 'skipped'
  | 'resolved_ok'
  | 'valid_exclusion'

export type RecoveryPreviewIssueKpiId =
  | 'no_card'
  | 'claim_card_mismatch'
  | 'dms_invoice'
  | 'settlement_without_dms'
  | 'missing_email_ts'
  | 'excluded_only_advisory'
  | 'excluded_evidence'
  | 'do_gaps'
  | 'post_missing'
  | 'ref_missing'
  | 'amount_mismatch'
  | 'unposted_gap'
  | 'batch_leak'
  | 'duplicate_evidence'
  | 'gst_double_count'
  | 'multiple_match_keys'
  | 'accounts_review'
  | 'managed_queue'
  | 'ingest_revision'
  | 'no_advisory'
  | 'short_payment'

export type RecoveryPreviewIssueCase = {
  issue_row_key: string
  match_key: string | null
  kinds: RecoveryPreviewIssueKind[]
  primary_kpi: RecoveryPreviewIssueKpiId
  nature: RecoveryPreviewIssueNature
  automation_status: RecoveryPreviewIssueAutomationStatus
  blocking_reason: string
  action_code: string | null
  exception_codes: string[]
  insurer: string | null
  claim_raw: string | null
  claim_norm: string | null
  vehicle: string | null
  job_card_no: string | null
  repair_card_id: number | null
  invoice_number: string | null
  advised_main: number | null
  advised_gst: number | null
  advised_tds: number | null
  posted_main: number | null
  posted_gst: number | null
  posted_tds: number | null
  gap_main: number | null
  gap_gst: number | null
  gap_tds: number | null
  suggested_reference: string | null
  advised_utr: string | null
  evidence_label: string | null
  evidence_excluded: boolean
  source_event_id: string | null
  gmail_references: string | null
  email_subject: string | null
  mail_received_label: string | null
  managed_codes: string[]
  integrity_flags: Record<string, unknown> | null
  last_event_at: string | null
  invoice_amount: number | null
  invoice_date: string | null
  customer_name: string | null
  branch: string | null
  do_amount: number | null
  insurance_due_amount: number | null
}

export type RecoveryPreviewIssueKpi = {
  id: RecoveryPreviewIssueKpiId
  label: string
  hint: string
  group_id: RecoveryPreviewIssueGroupId
  unique_claims: number
  issue_tags: number
}

export type RecoveryPreviewIssueGroupId =
  | 'follow_up'
  | 'dms_claim'
  | 'email_ingest'
  | 'financial_recon'
  | 'auto_apply'
  | 'integrity'

export type RecoveryPreviewIssuesDashboard = {
  loaded_at: string
  mailbox_rows_loaded: number
  managed_open_loaded: number
  unique_claims_with_issues: number
  total_issue_tags: number
  kpis: RecoveryPreviewIssueKpi[]
  cases: RecoveryPreviewIssueCase[]
  groups: { id: RecoveryPreviewIssueGroupId; title: string; description: string }[]
  baseline_note: string
  follow_up_mailbox_status: 'ok' | 'empty' | 'failed' | 'unavailable'
  follow_up_mailbox_error: string | null
  follow_up_skipped_mailbox_unavailable: boolean
}

export const RECOVERY_PREVIEW_ISSUES_BASELINE_NOTE =
  'Live matcher + managed exceptions (DBL-0177 on main). Counts refresh with preview load — not audit snapshots. Unique claims ≠ issue tags when one claim has multiple codes.'

const KPI_META: Record<
  RecoveryPreviewIssueKpiId,
  { label: string; hint: string; group_id: RecoveryPreviewIssueGroupId; kinds: RecoveryPreviewIssueKind[] }
> = {
  no_card: {
    label: 'NO_CARD',
    hint: 'Mailbox claim not linked to a repair card',
    group_id: 'dms_claim',
    kinds: ['no_card'],
  },
  claim_card_mismatch: {
    label: 'Claim ≠ JC',
    hint: 'Mail claim conflicts claim on linked repair card',
    group_id: 'dms_claim',
    kinds: ['claim_card_mismatch'],
  },
  dms_invoice: {
    label: 'DMS / card invoice',
    hint: 'DMS vs repair card invoice mismatch or review flag',
    group_id: 'dms_claim',
    kinds: ['dms_invoice_mismatch', 'dms_invoice_review_flag'],
  },
  settlement_without_dms: {
    label: 'Settlement-only',
    hint: 'Tracker/settlement invoice with no linked non-cancelled Accident DMS row',
    group_id: 'dms_claim',
    kinds: ['settlement_without_dms'],
  },
  missing_email_ts: {
    label: 'Email timestamp',
    hint: 'Operational advice/DO missing Gmail received instant',
    group_id: 'email_ingest',
    kinds: ['missing_email_received'],
  },
  excluded_only_advisory: {
    label: 'Excluded-only advice',
    hint: 'Only excluded payment mail — no validated postable advisory',
    group_id: 'email_ingest',
    kinds: ['excluded_only_advisory'],
  },
  excluded_evidence: {
    label: 'Excluded evidence',
    hint: 'Latest mail row excluded (batch/bank) — not a posting defect',
    group_id: 'email_ingest',
    kinds: ['excluded_evidence'],
  },
  ingest_revision: {
    label: 'Stale KPI revision',
    hint: 'Claim status not on dedup KPI revision',
    group_id: 'email_ingest',
    kinds: ['ingest_revision_stale'],
  },
  do_gaps: {
    label: 'DO gaps',
    hint: 'DO capture missing or mail vs tracker DO mismatch',
    group_id: 'financial_recon',
    kinds: ['do_capture_missing', 'do_amount_mismatch'],
  },
  post_missing: {
    label: 'POST_MISSING',
    hint: 'Validated advice not posted to MAIN',
    group_id: 'financial_recon',
    kinds: ['post_missing'],
  },
  ref_missing: {
    label: 'REF_MISSING',
    hint: 'MAIN posted but UTR/reference missing on mail',
    group_id: 'auto_apply',
    kinds: ['ref_missing'],
  },
  amount_mismatch: {
    label: 'Amount mismatch',
    hint: 'Posted ledger ≠ validated mailbox advice',
    group_id: 'financial_recon',
    kinds: ['amount_mismatch'],
  },
  unposted_gap: {
    label: 'Component gap',
    hint: 'Positive advice vs ledger gap (eligible auto gap-fill)',
    group_id: 'auto_apply',
    kinds: ['unposted_component_gap'],
  },
  batch_leak: {
    label: 'BATCH_LEAK',
    hint: 'Posted amount matches excluded batch control',
    group_id: 'integrity',
    kinds: ['batch_leak'],
  },
  duplicate_evidence: {
    label: 'Duplicate evidence',
    hint: 'Repeated UTR/amount/component on advisories',
    group_id: 'integrity',
    kinds: ['duplicate_financial_evidence'],
  },
  gst_double_count: {
    label: 'GST_DOUBLE_COUNT',
    hint: 'P2 GST double-count risk (managed + matcher flag)',
    group_id: 'integrity',
    kinds: ['gst_double_count_risk'],
  },
  multiple_match_keys: {
    label: 'Multi match key',
    hint: 'One repair card linked to multiple insurer claims',
    group_id: 'integrity',
    kinds: ['multiple_match_keys'],
  },
  accounts_review: {
    label: 'Accounts review',
    hint: 'Settlement flagged needs_accounts_review (sync conflict)',
    group_id: 'integrity',
    kinds: ['accounts_review_flagged'],
  },
  managed_queue: {
    label: 'Managed (other)',
    hint: 'Open P8 managed exception without dedicated KPI',
    group_id: 'integrity',
    kinds: ['managed_exception_open'],
  },
  no_advisory: {
    label: 'No Advisory',
    hint: 'DMS invoice with insurer on bill-to — no validated payment advice in Email Recon',
    group_id: 'follow_up',
    kinds: ['follow_up_no_advisory'],
  },
  short_payment: {
    label: 'Short Payment',
    hint: 'Validated advisory total below invoice minus configurable tolerance %',
    group_id: 'follow_up',
    kinds: ['follow_up_short_payment'],
  },
}

export const RECOVERY_PREVIEW_ISSUE_GROUPS: {
  id: RecoveryPreviewIssueGroupId
  title: string
  description: string
}[] = [
  {
    id: 'follow_up',
    title: 'Follow-Up',
    description:
      'Insurance payment advisory chase on DMS invoices with insurer on bill-to (invoice period + page branch/insurer filters). Short Payment uses advisory MAIN+GST+TDS vs gross DMS invoice; shared card-level advice on multiple invoices is listed in the table only (not KPI-counted).',
  },
  {
    id: 'dms_claim',
    title: 'DMS invoice & claim association',
    description:
      'Repair card, job card, invoice and mailbox claim linkage — including settlement billed without DMS.',
  },
  {
    id: 'email_ingest',
    title: 'Email evidence & Dot ingestion',
    description: 'Gmail timestamps, exclusions, and ingest revision alignment.',
  },
  {
    id: 'financial_recon',
    title: 'Financial reconciliation',
    description: 'DO, MAIN/GST/TDS advice vs ledger and matcher exceptions.',
  },
  {
    id: 'auto_apply',
    title: 'Auto Apply & ledger posting',
    description: 'Reference on posted lines and eligible unposted components.',
  },
  {
    id: 'integrity',
    title: 'Financial integrity & unresolved exceptions',
    description: 'Batch leak, duplicate evidence, GST risk, multi-key cards, P8 queue.',
  },
]

function mailReceivedLabel(r: InsuranceReconGapRow): string {
  const p = r.advice_mail_received_precision ?? r.mail_received_precision ?? 'unknown'
  if (p === 'instant' && r.advice_mail_received_at) return `instant ${r.advice_mail_received_at}`
  if (r.advice_mail_received_date_ist) return `date ${r.advice_mail_received_date_ist}`
  if (r.mail_received_date_ist) return `date ${r.mail_received_date_ist}`
  return 'unknown'
}

function natureForKind(kind: RecoveryPreviewIssueKind, row: InsuranceReconGapRow): RecoveryPreviewIssueNature {
  switch (kind) {
    case 'excluded_evidence':
      return 'valid_exclusion'
    case 'excluded_only_advisory':
      return 'missing_evidence'
    case 'no_card':
    case 'missing_email_received':
    case 'ref_missing':
      return 'missing_evidence'
    case 'gst_double_count_risk':
    case 'duplicate_financial_evidence':
    case 'batch_leak':
    case 'amount_mismatch':
    case 'multiple_match_keys':
      return 'financial_conflict'
    case 'ingest_revision_stale':
      return 'historical_data'
    default:
      if (row.action_code === 'OK') return 'automation_defect'
      return reconRowNeedsAction(row) ? 'automation_defect' : 'ineligible'
  }
}

function automationStatus(row: InsuranceReconGapRow, kinds: RecoveryPreviewIssueKind[]): RecoveryPreviewIssueAutomationStatus {
  if (kinds.includes('excluded_evidence') && kinds.length === 1) return 'valid_exclusion'
  if (row.action_code === 'OK' && kinds.some((k) => k !== 'ingest_revision_stale')) return 'flagged'
  if (kinds.includes('gst_double_count_risk') || kinds.includes('multiple_match_keys')) return 'flagged'
  return 'open'
}

function blockingReason(row: InsuranceReconGapRow, kinds: RecoveryPreviewIssueKind[], managed: string[]): string {
  const parts: string[] = []
  for (const code of insuranceReconRowExceptions(row)) {
    parts.push(insuranceReconExceptionLabel(code))
  }
  for (const k of kinds) {
    if (k === 'excluded_only_advisory') parts.push('Only excluded payment mail — Dot postable advisory or UTR enrich (§5.4)')
    if (k === 'missing_email_received') parts.push('Gmail received_at unknown — Dot duplicate ingest (§5.3)')
    if (k === 'multiple_match_keys') parts.push('Card linked to >1 match_key — insurer alias / sync flagged')
    if (k === 'ingest_revision_stale') parts.push('Refresh match to align KPI revision')
    if (k === 'unposted_component_gap') parts.push('Eligible for sync_bodyshop_insurance_recon_for_card gap-fill')
  }
  for (const c of managed) {
    if (!parts.some((p) => p.includes(c))) parts.push(`Managed: ${c}`)
  }
  if (parts.length === 0) parts.push(row.action_code ?? 'Open issue')
  return [...new Set(parts)].join(' · ')
}

function kindsFromGapRow(
  row: InsuranceReconGapRow,
  multiMatchCards: Set<number>,
): RecoveryPreviewIssueKind[] {
  const kinds: RecoveryPreviewIssueKind[] = []
  if (insuranceReconTreatAsNoCard(row)) kinds.push('no_card')
  if (insuranceReconMailClaimConflictsCard(row)) kinds.push('claim_card_mismatch')
  if (row.evidence_excluded && !insuranceReconPartialAdvisoryAuthority(row)) {
    kinds.push('excluded_evidence')
  }
  if (
    row.excluded_advice_mail_present &&
    !insuranceReconHasValidatedPaymentAdvice(row) &&
    !row.evidence_excluded
  ) {
    kinds.push('excluded_only_advisory')
  }
  if (
    insuranceReconHasValidatedPaymentAdvice(row) &&
    (row.advice_mail_received_precision === 'unknown' || row.advice_mail_received_precision == null) &&
    !row.advice_mail_received_at &&
    !row.advice_mail_received_date_ist
  ) {
    kinds.push('missing_email_received')
  }
  if (!insuranceReconFinancialDedupActive(row.integrity_flags) && reconRowNeedsAction(row)) {
    kinds.push('ingest_revision_stale')
  }
  if (rowTrackerDoCaptureMissing(row)) kinds.push('do_capture_missing')
  if (rowHasInsuranceReconException(row, 'DO_AMOUNT_MISMATCH')) kinds.push('do_amount_mismatch')
  if (rowHasInsuranceReconException(row, 'POST_MISSING')) kinds.push('post_missing')
  if (rowHasInsuranceReconException(row, 'REF_MISSING')) kinds.push('ref_missing')
  if (
    rowHasInsuranceReconException(row, 'AMOUNT_MISMATCH') &&
    !insuranceReconMailClaimConflictsCard(row)
  ) {
    kinds.push('amount_mismatch')
  }
  if (rowHasInsuranceReconException(row, 'BATCH_LEAK')) kinds.push('batch_leak')
  if (rowHasInsuranceReconException(row, 'DUPLICATE_FINANCIAL_EVIDENCE')) {
    kinds.push('duplicate_financial_evidence')
  }
  if (
    row.integrity_flags?.gst_double_count_risk === true &&
    row.integrity_flags?.partial_advisory_authority !== true
  ) {
    kinds.push('gst_double_count_risk')
  }
  if (row.repair_card_id != null && multiMatchCards.has(row.repair_card_id)) {
    kinds.push('multiple_match_keys')
  }
  if (
    (!row.evidence_excluded || insuranceReconPartialAdvisoryAuthority(row)) &&
    insuranceReconHasValidatedPaymentAdvice(row)
  ) {
    const gMain = row.gap_main ?? 0
    const gGst = row.gap_gst ?? 0
    const gTds = row.gap_tds ?? 0
    if (gMain > 0.01 || gGst > 0.01 || gTds > 0.01) kinds.push('unposted_component_gap')
  }
  return [...new Set(kinds)]
}

function primaryKpiForKinds(kinds: RecoveryPreviewIssueKind[]): RecoveryPreviewIssueKpiId {
  const order: RecoveryPreviewIssueKpiId[] = [
    'no_card',
    'claim_card_mismatch',
    'multiple_match_keys',
    'gst_double_count',
    'duplicate_evidence',
    'batch_leak',
    'ref_missing',
    'post_missing',
    'amount_mismatch',
    'unposted_gap',
    'do_gaps',
    'excluded_only_advisory',
    'missing_email_ts',
    'excluded_evidence',
    'dms_invoice',
    'settlement_without_dms',
    'accounts_review',
    'managed_queue',
    'ingest_revision',
  ]
  for (const id of order) {
    const meta = KPI_META[id]
    if (meta.kinds.some((k) => kinds.includes(k))) return id
  }
  return 'managed_queue'
}

function claimNormFromMatchKey(matchKey: string | null): string | null {
  if (!matchKey || !matchKey.includes('|')) return null
  return matchKey.split('|').slice(1).join('|')
}

const EMPTY_CHASE_FIELDS = {
  invoice_amount: null,
  invoice_date: null,
  customer_name: null,
  branch: null,
  do_amount: null,
  insurance_due_amount: null,
} satisfies Pick<
  RecoveryPreviewIssueCase,
  | 'invoice_amount'
  | 'invoice_date'
  | 'customer_name'
  | 'branch'
  | 'do_amount'
  | 'insurance_due_amount'
>

function chaseFieldsFromInvoiceRow(row: InvoiceRecoveryPreviewRow): Pick<
  RecoveryPreviewIssueCase,
  | 'invoice_amount'
  | 'invoice_date'
  | 'customer_name'
  | 'branch'
  | 'do_amount'
  | 'insurance_due_amount'
> {
  return {
    invoice_amount: authoritativeInvoiceAmountOnRow(row),
    invoice_date: row.invoice_date,
    customer_name: row.customer_name,
    branch: row.branch,
    do_amount: row.do_amount,
    insurance_due_amount:
      row.insurance_due_amount ?? row.card_fin?.insurance_due ?? null,
  }
}

function enrichIssueCaseInvoiceChase(
  c: RecoveryPreviewIssueCase,
  row: InvoiceRecoveryPreviewRow,
  claimIntimation: string | null | undefined,
): void {
  Object.assign(c, chaseFieldsFromInvoiceRow(row))
  if (row.invoice_number ?? row.dms_invoice_number) {
    c.invoice_number = row.invoice_number ?? row.dms_invoice_number
  }
  if (!c.claim_raw && !c.claim_norm && claimIntimation?.trim()) {
    c.claim_raw = claimIntimation.trim()
  }
}

function caseFromGapRow(
  row: InsuranceReconGapRow,
  kinds: RecoveryPreviewIssueKind[],
  managedCodes: string[],
): RecoveryPreviewIssueCase | null {
  if (kinds.length === 0 && managedCodes.length === 0) return null
  const nature = kinds.length
    ? natureForKind(kinds[0]!, row)
    : managedCodes.includes('GST_DOUBLE_COUNT_RISK')
      ? 'financial_conflict'
      : 'automation_defect'
  return {
    issue_row_key: row.match_key,
    match_key: row.match_key,
    kinds,
    primary_kpi: primaryKpiForKinds(kinds),
    nature,
    automation_status: automationStatus(row, kinds),
    blocking_reason: blockingReason(row, kinds, managedCodes),
    action_code: row.action_code ?? null,
    exception_codes: insuranceReconRowExceptions(row),
    insurer: row.insurer,
    claim_raw: row.claim_raw,
    claim_norm: claimNormFromMatchKey(row.match_key),
    vehicle: row.vehicle,
    job_card_no: row.job_card_no ?? null,
    repair_card_id: row.repair_card_id ?? null,
    invoice_number: null,
    advised_main: row.suggested_main ?? null,
    advised_gst: row.suggested_gst ?? null,
    advised_tds: row.suggested_tds ?? null,
    posted_main: row.posted_main ?? null,
    posted_gst: row.posted_gst ?? null,
    posted_tds: row.posted_tds ?? null,
    gap_main: row.gap_main ?? null,
    gap_gst: row.gap_gst ?? null,
    gap_tds: row.gap_tds ?? null,
    suggested_reference: row.suggested_reference ?? null,
    advised_utr: row.advised_utr ?? null,
    evidence_label: row.evidence_label ?? null,
    evidence_excluded: row.evidence_excluded,
    source_event_id: row.source_event_id ?? null,
    gmail_references: row.gmail_references ?? null,
    email_subject: row.email_subject ?? null,
    mail_received_label: mailReceivedLabel(row),
    managed_codes: managedCodes,
    integrity_flags: row.integrity_flags ?? null,
    last_event_at: row.last_event_at ?? null,
    ...EMPTY_CHASE_FIELDS,
  }
}

function dmsIssueKinds(row: InvoiceRecoveryPreviewRow): RecoveryPreviewIssueKind[] {
  const kinds: RecoveryPreviewIssueKind[] = []
  if (row.dms_match === 'differs' && row.settlement_primary) kinds.push('dms_invoice_mismatch')
  if (row.invoice_dms_recon_flag) kinds.push('dms_invoice_review_flag')
  return kinds
}

function caseFromSettlementOnlyRow(row: InvoiceRecoveryPreviewRow): RecoveryPreviewIssueCase {
  const amt = Number(row.invoice_amount) || 0
  return {
    issue_row_key: `settlement-only:${row.repair_card_id ?? row.row_key}`,
    match_key: null,
    kinds: ['settlement_without_dms'],
    primary_kpi: 'settlement_without_dms',
    nature: 'missing_evidence',
    automation_status: 'open',
    blocking_reason:
      amt > 0
        ? `Settlement invoice ${inrDiff(amt)} — no matching non-cancelled Accident DMS row for this JC/invoice`
        : 'Settlement billed — no matching non-cancelled Accident DMS row',
    action_code: null,
    exception_codes: [],
    insurer: row.insurance_company,
    claim_raw: null,
    claim_norm: null,
    vehicle: row.reg_number,
    job_card_no: row.job_card_no,
    repair_card_id: row.repair_card_id,
    invoice_number: row.invoice_number,
    advised_main: null,
    advised_gst: null,
    advised_tds: null,
    posted_main: row.main_posted,
    posted_gst: row.gst_posted,
    posted_tds: row.tds_posted,
    gap_main: null,
    gap_gst: null,
    gap_tds: null,
    suggested_reference: null,
    advised_utr: null,
    evidence_label: null,
    evidence_excluded: false,
    source_event_id: null,
    gmail_references: null,
    email_subject: null,
    mail_received_label: null,
    managed_codes: [],
    integrity_flags: null,
    last_event_at: row.invoice_date,
    ...chaseFieldsFromInvoiceRow(row),
  }
}

function caseFromInvoiceRow(row: InvoiceRecoveryPreviewRow, kinds: RecoveryPreviewIssueKind[]): RecoveryPreviewIssueCase {
  return {
    issue_row_key: `inv:${row.row_key}`,
    match_key: null,
    kinds,
    primary_kpi: 'dms_invoice',
    nature: row.invoice_dms_recon_flag ? 'financial_conflict' : 'automation_defect',
    automation_status: 'open',
    blocking_reason:
      row.dms_match === 'differs'
        ? `DMS invoice ≠ repair card (${inrDiff(row.dms_diff)})`
        : 'Settlement flagged needs_accounts_review (invoice/DMS recon)',
    action_code: null,
    exception_codes: [],
    insurer: row.insurance_company,
    claim_raw: null,
    claim_norm: null,
    vehicle: row.reg_number,
    job_card_no: row.job_card_no,
    repair_card_id: row.repair_card_id,
    invoice_number: row.invoice_number ?? row.dms_invoice_number,
    advised_main: null,
    advised_gst: null,
    advised_tds: null,
    posted_main: row.main_posted,
    posted_gst: row.gst_posted,
    posted_tds: row.tds_posted,
    gap_main: null,
    gap_gst: null,
    gap_tds: null,
    suggested_reference: null,
    advised_utr: null,
    evidence_label: null,
    evidence_excluded: false,
    source_event_id: null,
    gmail_references: null,
    email_subject: null,
    mail_received_label: null,
    managed_codes: [],
    integrity_flags: null,
    last_event_at: row.invoice_date,
    ...chaseFieldsFromInvoiceRow(row),
  }
}

function inrDiff(v: number | null) {
  if (v == null) return '—'
  return `₹${Number(v).toLocaleString('en-IN')}`
}

const MANAGED_TO_KIND: Record<string, RecoveryPreviewIssueKind> = {
  GST_DOUBLE_COUNT_RISK: 'gst_double_count_risk',
  NO_CARD: 'no_card',
  REF_MISSING: 'ref_missing',
  DUPLICATE_FINANCIAL_EVIDENCE: 'duplicate_financial_evidence',
  POST_MISSING: 'post_missing',
  AMOUNT_MISMATCH: 'amount_mismatch',
  BATCH_LEAK: 'batch_leak',
}

function managedKind(code: string): RecoveryPreviewIssueKind {
  return MANAGED_TO_KIND[code] ?? 'managed_exception_open'
}

function caseFromManagedOnly(
  m: InsuranceReconManagedExceptionRow,
  kinds: RecoveryPreviewIssueKind[],
): RecoveryPreviewIssueCase {
  const mk = m.match_key ?? m.fingerprint
  return {
    issue_row_key: mk,
    match_key: m.match_key,
    kinds,
    primary_kpi: primaryKpiForKinds(kinds),
    nature: 'financial_conflict',
    automation_status: 'flagged',
    blocking_reason: `Managed: ${m.exception_code}`,
    action_code: null,
    exception_codes: [],
    insurer: m.match_key?.includes('|') ? m.match_key.split('|')[0]! : null,
    claim_raw: null,
    claim_norm: claimNormFromMatchKey(m.match_key),
    vehicle: null,
    job_card_no: null,
    repair_card_id: null,
    invoice_number: null,
    advised_main: null,
    advised_gst: null,
    advised_tds: null,
    posted_main: null,
    posted_gst: null,
    posted_tds: null,
    gap_main: null,
    gap_gst: null,
    gap_tds: null,
    suggested_reference: null,
    advised_utr: null,
    evidence_label: null,
    evidence_excluded: false,
    source_event_id: null,
    gmail_references: null,
    email_subject: null,
    mail_received_label: null,
    managed_codes: [m.exception_code],
    integrity_flags: null,
    last_event_at: m.updated_at,
    ...EMPTY_CHASE_FIELDS,
  }
}

function followUpIssueClaimKey(c: RecoveryPreviewIssueCase): string {
  if (c.kinds.some((k) => k.startsWith('follow_up_'))) return c.issue_row_key
  return c.match_key ?? `card:${c.repair_card_id ?? c.issue_row_key}`
}

export function buildRecoveryPreviewIssuesDashboard(
  dataset: BodyshopRecoveryPreviewDataset,
  options?: {
    invoiceRows?: InvoiceRecoveryPreviewRow[]
    followUpShortPaymentPct?: number
    listFilters?: RecoveryPreviewListFilters
  },
): RecoveryPreviewIssuesDashboard {
  const invoiceRows = options?.invoiceRows ?? dataset.rows
  const followUpPct = options?.followUpShortPaymentPct ?? RECOVERY_FOLLOW_UP_SHORT_PAYMENT_DEFAULT_PCT
  const gapByKey = new Map(dataset.mailbox_recon.map((r) => [r.match_key, r]))
  const managedByKey = new Map<string, string[]>()
  for (const m of dataset.managed_exceptions_open) {
    const k = m.match_key ?? `managed:${m.fingerprint}`
    const arr = managedByKey.get(k) ?? []
    arr.push(m.exception_code)
    managedByKey.set(k, arr)
  }

  const cardKeys = new Map<number, Set<string>>()
  for (const r of dataset.mailbox_recon) {
    if (r.repair_card_id == null) continue
    const s = cardKeys.get(r.repair_card_id) ?? new Set()
    s.add(r.match_key)
    cardKeys.set(r.repair_card_id, s)
  }
  const multiMatchCards = new Set<number>()
  for (const [cardId, keys] of cardKeys) {
    if (keys.size > 1) multiMatchCards.add(cardId)
  }

  const invoiceByCard = new Map<number, InvoiceRecoveryPreviewRow>()
  for (const row of invoiceRows) {
    if (row.repair_card_id != null && row.settlement_primary) {
      invoiceByCard.set(row.repair_card_id, row)
    }
  }

  const cases: RecoveryPreviewIssueCase[] = []
  const seenKeys = new Set<string>()

  for (const row of dataset.mailbox_recon) {
    const managed = managedByKey.get(row.match_key) ?? []
    const kinds = kindsFromGapRow(row, multiMatchCards)
    for (const c of managed) {
      const mk = managedKind(c)
      if (!kinds.includes(mk)) kinds.push(mk)
    }
    if (kinds.length === 0 && managed.length === 0) continue
    if (kinds.length === 1 && kinds[0] === 'excluded_evidence' && row.action_code === 'OK') {
      continue
    }
    const inv = row.repair_card_id != null ? invoiceByCard.get(row.repair_card_id) : undefined
    if (inv) {
      const invKinds = dmsIssueKinds(inv)
      for (const ik of invKinds) {
        if (!kinds.includes(ik)) kinds.push(ik)
      }
      if (inv.invoice_dms_recon_flag && !kinds.includes('accounts_review_flagged')) {
        kinds.push('accounts_review_flagged')
      }
    }
    const c = caseFromGapRow(row, kinds, managed)
    if (!c) continue
    if (inv) {
      enrichIssueCaseInvoiceChase(
        c,
        inv,
        row.repair_card_id != null
          ? dataset.claim_intimation_by_card_id[row.repair_card_id]
          : null,
      )
    }
    cases.push(c)
    seenKeys.add(row.match_key)
  }

  for (const m of dataset.managed_exceptions_open) {
    if (!m.match_key || seenKeys.has(m.match_key)) continue
    const gap = gapByKey.get(m.match_key)
    const kinds = [managedKind(m.exception_code)]
    const c =
      gap != null
        ? caseFromGapRow(gap, kinds, [m.exception_code])
        : caseFromManagedOnly(m, kinds)
    if (c) cases.push(c)
  }

  const settlementOnlyCardIds = new Set<number>()

  for (const row of invoiceRows) {
    if (!row.settlement_primary || !row.in_period) continue
    if (row.row_kind === 'settlement_only' && row.repair_card_id != null) {
      if (!settlementOnlyCardIds.has(row.repair_card_id)) {
        settlementOnlyCardIds.add(row.repair_card_id)
        cases.push(caseFromSettlementOnlyRow(row))
      }
    }
    const kinds = dmsIssueKinds(row)
    if (row.invoice_dms_recon_flag && row.repair_card_id != null) {
      const already = cases.some(
        (c) => c.repair_card_id === row.repair_card_id && c.kinds.includes('accounts_review_flagged'),
      )
      if (!already) kinds.push('accounts_review_flagged')
    }
    if (kinds.length === 0) continue
    if (row.repair_card_id != null && cases.some((c) => c.repair_card_id === row.repair_card_id && c.match_key)) {
      continue
    }
    cases.push(caseFromInvoiceRow(row, kinds))
  }

  const followUp = buildRecoveryPreviewFollowUpIssueCases(
    dataset,
    invoiceRows,
    followUpPct,
    options?.listFilters,
  )
  for (const fc of followUp.cases) {
    cases.push(fc)
  }

  cases.sort((a, b) => {
    const ta = a.last_event_at ? Date.parse(a.last_event_at) : 0
    const tb = b.last_event_at ? Date.parse(b.last_event_at) : 0
    return tb - ta
  })

  const kpis: RecoveryPreviewIssueKpi[] = (Object.keys(KPI_META) as RecoveryPreviewIssueKpiId[]).map((id) => {
    const meta = KPI_META[id]
    const tagged = cases.filter((c) => meta.kinds.some((k) => c.kinds.includes(k)))
    const unique = new Set(tagged.map(followUpIssueClaimKey))
    return {
      id,
      label: meta.label,
      hint: meta.hint,
      group_id: meta.group_id,
      unique_claims: unique.size,
      issue_tags: tagged.length,
    }
  })

  const uniqueClaims = new Set(cases.map(followUpIssueClaimKey))

  const mb = followUp.mailbox_state
  const followUpMailboxStatus = followUp.skipped_mailbox_unavailable
    ? 'unavailable'
    : mb.status

  return {
    loaded_at: dataset.loaded_at,
    mailbox_rows_loaded: dataset.sources.mailbox_recon,
    managed_open_loaded: dataset.sources.managed_exceptions_open,
    unique_claims_with_issues: uniqueClaims.size,
    total_issue_tags: cases.reduce((n, c) => n + c.kinds.length, 0),
    kpis,
    cases,
    groups: RECOVERY_PREVIEW_ISSUE_GROUPS,
    baseline_note: RECOVERY_PREVIEW_ISSUES_BASELINE_NOTE,
    follow_up_mailbox_status: followUpMailboxStatus,
    follow_up_mailbox_error: mb.error_message,
    follow_up_skipped_mailbox_unavailable: followUp.skipped_mailbox_unavailable,
  }
}

export type RecoveryPreviewIssueListFilters = {
  insurer: string
  search: string
}

function issueCaseSearchHaystack(c: RecoveryPreviewIssueCase): string {
  return [
    c.match_key,
    c.issue_row_key,
    c.claim_raw,
    c.claim_norm,
    c.vehicle,
    c.job_card_no,
    c.invoice_number,
    c.insurer,
    c.blocking_reason,
    c.action_code,
    c.source_event_id,
    c.email_subject,
    c.gmail_references,
    c.suggested_reference,
    c.advised_utr,
    c.repair_card_id != null ? String(c.repair_card_id) : null,
    ...c.exception_codes,
    ...c.managed_codes,
    ...c.kinds,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
}

export function issueCaseMatchesListFilters(
  c: RecoveryPreviewIssueCase,
  filters: RecoveryPreviewIssueListFilters,
): boolean {
  if (filters.insurer !== 'all') {
    const ins = (c.insurer ?? '').toLowerCase()
    if (!ins.includes(filters.insurer.toLowerCase())) return false
  }
  const q = filters.search.trim().toLowerCase()
  if (q && !issueCaseSearchHaystack(c).includes(q)) return false
  return true
}

export type RecoveryPreviewIssueSearchHit = {
  id: RecoveryPreviewIssueKpiId
  label: string
  group_id: RecoveryPreviewIssueGroupId
  unique_claims: number
  issue_tags: number
}

/** Global search: which KPI cards contain matches (insurer filter applied). */
export function recoveryPreviewIssueSearchHits(
  cases: RecoveryPreviewIssueCase[],
  filters: RecoveryPreviewIssueListFilters | RecoveryPreviewListFilters,
  pageFilterCtx?: {
    ctx: RecoveryPreviewIssueChaseExportContext
    invoiceRows: InvoiceRecoveryPreviewRow[]
  },
): { query: string; total_unique_claims: number; hits: RecoveryPreviewIssueSearchHit[] } {
  const q = filters.search.trim()
  const matched = cases.filter((c) => {
    if (pageFilterCtx && 'branch' in filters) {
      return issueCaseMatchesPageFilters(
        c,
        filters as RecoveryPreviewListFilters,
        pageFilterCtx.ctx,
        pageFilterCtx.invoiceRows,
      )
    }
    return issueCaseMatchesListFilters(c, filters as RecoveryPreviewIssueListFilters)
  })
  const claimKey = followUpIssueClaimKey

  const hits: RecoveryPreviewIssueSearchHit[] = []
  for (const id of Object.keys(KPI_META) as RecoveryPreviewIssueKpiId[]) {
    const meta = KPI_META[id]
    const tagged = matched.filter((c) => meta.kinds.some((k) => c.kinds.includes(k)))
    if (tagged.length === 0) continue
    hits.push({
      id,
      label: meta.label,
      group_id: meta.group_id,
      unique_claims: new Set(tagged.map(claimKey)).size,
      issue_tags: tagged.length,
    })
  }
  hits.sort((a, b) => b.unique_claims - a.unique_claims || b.issue_tags - a.issue_tags)

  return {
    query: q,
    total_unique_claims: new Set(matched.map(claimKey)).size,
    hits,
  }
}

export function filterRecoveryPreviewIssueCases(
  cases: RecoveryPreviewIssueCase[],
  filters: RecoveryPreviewIssueListFilters | RecoveryPreviewListFilters,
  kpiId: RecoveryPreviewIssueKpiId | 'all',
  pageFilterCtx?: {
    ctx: RecoveryPreviewIssueChaseExportContext
    invoiceRows: InvoiceRecoveryPreviewRow[]
  },
): RecoveryPreviewIssueCase[] {
  const meta = kpiId === 'all' ? null : KPI_META[kpiId]
  return cases.filter((c) => {
    if (meta && !meta.kinds.some((k) => c.kinds.includes(k))) return false
    if (pageFilterCtx && 'branch' in filters) {
      return issueCaseMatchesPageFilters(
        c,
        filters as RecoveryPreviewListFilters,
        pageFilterCtx.ctx,
        pageFilterCtx.invoiceRows,
      )
    }
    return issueCaseMatchesListFilters(c, filters as RecoveryPreviewIssueListFilters)
  })
}

export function recoveryPreviewIssueNatureLabel(n: RecoveryPreviewIssueNature): string {
  switch (n) {
    case 'automation_defect':
      return 'Automation defect'
    case 'missing_evidence':
      return 'Missing evidence'
    case 'valid_exclusion':
      return 'Valid exclusion'
    case 'ineligible':
      return 'Ineligible'
    case 'financial_conflict':
      return 'Financial conflict'
    case 'historical_data':
      return 'Historical / stale'
    default:
      return n
  }
}

export function emailReconDeepLink(
  matchKey: string | null,
  filter?: string,
): string {
  const params = new URLSearchParams()
  params.set('recon', 'mailbox')
  if (filter) params.set('filter', filter)
  if (matchKey) params.set('q', matchKey)
  return `/bodyshop-recovery?${params.toString()}`
}

export {
  RECOVERY_PREVIEW_ISSUE_CHASE_EXPORT_HEADERS,
  buildRecoveryPreviewIssueChaseExportContext,
  recoveryPreviewIssueChaseExportFilename,
  recoveryPreviewIssueChaseExportRows,
  dedupeIssueCasesForChaseExport,
} from './bodyshopRecoveryPreviewIssuesExport'