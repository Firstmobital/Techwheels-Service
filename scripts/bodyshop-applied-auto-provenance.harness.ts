import assert from 'node:assert/strict'
import {
  claimNormFromMatchKey,
  resolveAutoApplyMatchKey,
} from '../src/lib/bodyshopRecoveryPreviewAppliedAutoProvenance'
import type { BodyshopAutoApplyEvent } from '../src/lib/bodyshopRecoveryPreviewAppliedAuto'

const ev: BodyshopAutoApplyEvent = {
  repair_card_id: 594,
  apply_category: 'advice',
  amount_inr: 13978.08,
  applied_at: '2026-12-22T10:36:00+05:30',
  first_applied_at: '2026-12-22T10:36:00+05:30',
  last_activity_at: '2026-12-22T10:36:00+05:30',
  source_system: 'insurance_recon_auto',
  detail: 'mail_recon_ledger_align',
  evidence: { match_key: 'Tata AIG|3001248332' },
}

assert.equal(
  resolveAutoApplyMatchKey({
    event: ev,
    repair_card_id: 594,
    mailboxRows: [{ match_key: 'Tata AIG|3001248332', repair_card_id: 594 } as never],
  }),
  'Tata AIG|3001248332',
)
assert.equal(claimNormFromMatchKey('Tata AIG|3001248332'), '3001248332')
assert.equal(
  resolveAutoApplyMatchKey({
    event: { ...ev, apply_category: 'advice', evidence: {} },
    repair_card_id: 1,
    mailboxRows: [],
  }),
  null,
)

console.log('bodyshop-applied-auto-provenance.harness: OK')