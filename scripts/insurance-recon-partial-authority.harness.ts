import {
  insuranceReconHasValidatedPaymentAdvice,
  insuranceReconMailboxFinancialRowActive,
  insuranceReconPartialAdvisoryAuthority,
} from '../src/lib/insuranceReconAudit.ts'

const partialRow = {
  evidence_excluded: true,
  effective_main: 15487.05,
  effective_tds: 263.93,
  effective_gst: null,
  suggested_main: 15487.05,
  suggested_gst: null,
  suggested_tds: 263.93,
  integrity_flags: {
    partial_advisory_authority: true,
    financial_duplicate_dedup: true,
    financial_duplicate_dedup_revision: '20261205-dbl-0130',
    gst_component_unresolved: true,
  },
}

const batchExcluded = {
  evidence_excluded: true,
  effective_main: null,
  effective_gst: null,
  effective_tds: null,
  suggested_main: null,
  suggested_gst: null,
  suggested_tds: null,
  integrity_flags: { financial_duplicate_dedup: true, financial_duplicate_dedup_revision: '20261205-dbl-0130' },
}

let failed = 0

if (!insuranceReconPartialAdvisoryAuthority(partialRow)) {
  console.error('partial authority expected for excluded row with effective MAIN')
  failed++
}
if (!insuranceReconHasValidatedPaymentAdvice(partialRow)) {
  console.error('validated payment advice expected under partial authority')
  failed++
}
if (!insuranceReconMailboxFinancialRowActive(partialRow)) {
  console.error('mailbox financial row should be active under partial authority')
  failed++
}
if (insuranceReconMailboxFinancialRowActive(batchExcluded)) {
  console.error('batch excluded row without effective components must stay inactive')
  failed++
}

if (failed > 0) process.exit(1)
console.log('insurance-recon-partial-authority.harness: ok')