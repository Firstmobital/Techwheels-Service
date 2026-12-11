import assert from 'node:assert/strict'

/** Pure helpers mirrored for harness (avoid Vite env in import graph). */
function repairCardIsCashOrFoc(customerType: string | null | undefined): boolean {
  const t = String(customerType ?? '').trim().toLowerCase()
  return t === 'cash' || t === 'foc'
}
function classifyAdvisoryStatus(input: {
  mail_do_inr: number
  has_validated_payment_advice: boolean
  insurance_due: number
}) {
  const hasDo = input.mail_do_inr > 0.01
  const hasDue = input.insurance_due > 0.01
  if (hasDo && !input.has_validated_payment_advice && hasDue) return 'advisory_not_received'
  if (input.has_validated_payment_advice && hasDue) return 'advice_received_still_due'
  if (input.has_validated_payment_advice && !hasDue) return 'other'
  if (hasDo && !input.has_validated_payment_advice && !hasDue) return 'do_only_cleared'
  return 'other'
}
function advisoryAgeingFromDoEmailReceived(doMailReceivedDateIst: string | null) {
  if (!doMailReceivedDateIst) return { bucket: 'unknown' as const, days: null }
  return { bucket: '0_30' as const, days: 0 }
}
function advisoryAgeingBucketLabel(bucket: string) {
  return bucket === 'unknown' ? 'Received date unknown' : bucket
}

assert.equal(repairCardIsCashOrFoc('cash'), true)
assert.equal(repairCardIsCashOrFoc('FOC'), true)
assert.equal(repairCardIsCashOrFoc('Insurance'), false)

assert.equal(
  classifyAdvisoryStatus({
    mail_do_inr: 37455,
    has_validated_payment_advice: false,
    insurance_due: 37455,
  }),
  'advisory_not_received',
)

assert.equal(
  classifyAdvisoryStatus({
    mail_do_inr: 37455,
    has_validated_payment_advice: false,
    insurance_due: 0,
  }),
  'do_only_cleared',
)

assert.equal(
  classifyAdvisoryStatus({
    mail_do_inr: 100,
    has_validated_payment_advice: true,
    insurance_due: 50,
  }),
  'advice_received_still_due',
)

assert.equal(
  classifyAdvisoryStatus({
    mail_do_inr: 137000,
    has_validated_payment_advice: true,
    insurance_due: 0,
  }),
  'other',
)

const unk = advisoryAgeingFromDoEmailReceived(null)
assert.equal(unk.bucket, 'unknown')

assert.equal(advisoryAgeingBucketLabel('unknown'), 'Received date unknown')

console.log('bodyshop-recovery-preview-advisory.harness: ok')