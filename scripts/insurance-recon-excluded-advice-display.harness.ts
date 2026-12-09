import {
  insuranceReconExcludedUnvalidatedPaymentMailEvent,
  pickInsuranceReconDisplayEvent,
} from '../src/lib/insuranceReconEvidenceSelection.ts'

type Ev = Parameters<typeof pickInsuranceReconDisplayEvent>[0]

function ev(partial: Partial<Ev> & Pick<Ev, 'event_type' | 'excluded_from_post'>): Ev {
  return {
    match_key: 'Tata AIG|3001590483',
    insurer: 'Tata AIG',
    claim_raw: '3001590483',
    vehicle: 'RJ14YC2062',
    evidence_type: null,
    email_subject: 'settlement mail',
    gmail_references: null,
    ingested_at: '2026-12-08T10:00:00+05:30',
    email_date_ist: null,
    utr: null,
    net_inr: null,
    gst_inr: null,
    tds_inr: null,
    source_event_id: 'test',
    ...partial,
  }
}

const advisory = ev({
  event_type: 'payment_advisory',
  excluded_from_post: false,
  source_event_id: 'adv',
  ingested_at: '2026-12-01T10:00:00+05:30',
  net_inr: 100,
  gst_inr: 18,
})

const exceptionExcluded = ev({
  event_type: 'exception',
  excluded_from_post: true,
  source_event_id: 'exc',
  ingested_at: '2026-12-08T15:00:00+05:30',
})

const excludedAdvice = ev({
  event_type: 'payment_advisory',
  excluded_from_post: true,
  source_event_id: 'excl-adv',
  ingested_at: '2026-12-08T12:00:00+05:30',
})

let failed = 0

if (pickInsuranceReconDisplayEvent(exceptionExcluded, advisory) !== true) {
  console.error('harness: active payment_advisory must win over newer excluded exception')
  failed++
}
if (pickInsuranceReconDisplayEvent(advisory, exceptionExcluded) !== false) {
  console.error('harness: must keep payment_advisory when exception ingested later')
  failed++
}
if (insuranceReconExcludedUnvalidatedPaymentMailEvent(exceptionExcluded)) {
  console.error('harness: exception row must not count as excluded payment mail')
  failed++
}
if (!insuranceReconExcludedUnvalidatedPaymentMailEvent(excludedAdvice)) {
  console.error('harness: excluded payment_advisory must count')
  failed++
}

if (failed > 0) process.exit(1)
console.log('insurance-recon-excluded-advice-display.harness: ok')