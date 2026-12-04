/**
 * isLiveOnFloorRepairCard — pre-billing waiver must not keep billing-phase cars on floor.
 */
import assert from 'node:assert/strict'
import { isLiveOnFloorRepairCard } from '../src/lib/bodyshopFloorLive.ts'

assert.equal(
  isLiveOnFloorRepairCard({
    current_stage: 11,
    bodyshop_floor: 'Floor 2',
    pre_billing_stages_waived_at: '2026-12-01T00:00:00Z',
    billed_amount: 5000,
    operational_stage: 16,
  }),
  false,
)

assert.equal(
  isLiveOnFloorRepairCard({
    current_stage: 11,
    bodyshop_floor: 'Floor 2',
    pre_billing_stages_waived_at: '2026-12-01T00:00:00Z',
    billed_amount: 1000,
    operational_stage: 11,
  }),
  false,
  'stale pointer 11 + waiver still off floor',
)

assert.equal(
  isLiveOnFloorRepairCard({
    current_stage: 11,
    bodyshop_floor: 'Floor 2',
    operational_stage: 12,
  }),
  true,
)

assert.equal(
  isLiveOnFloorRepairCard({
    current_stage: 15,
    operational_stage: 15,
    pre_billing_stages_waived_at: '2026-12-01T00:00:00Z',
  }),
  false,
)

assert.equal(
  isLiveOnFloorRepairCard({
    current_stage: 16,
    operational_stage: 16,
    pre_billing_stages_waived_at: '2026-12-01T00:00:00Z',
    hasOpenFloorAssignment: true,
  }),
  true,
)

console.log('bodyshop-floor-live harness: OK')