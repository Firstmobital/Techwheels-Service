/**
 * Bodyshop Floor list: operational stages 11–14 only.
 */
import assert from 'node:assert/strict'
import { isBodyshopFloorStageRepairCard } from '../src/lib/bodyshopFloorLive.ts'

assert.equal(isBodyshopFloorStageRepairCard({ operational_stage: 11 }), true)
assert.equal(isBodyshopFloorStageRepairCard({ operational_stage: 14 }), true)
assert.equal(isBodyshopFloorStageRepairCard({ operational_stage: 10 }), false)
assert.equal(isBodyshopFloorStageRepairCard({ operational_stage: 15 }), false)
assert.equal(isBodyshopFloorStageRepairCard({ current_stage: 12, operational_stage: 18 }), false)
assert.equal(isBodyshopFloorStageRepairCard({ current_stage: 13 }), true)
assert.equal(isBodyshopFloorStageRepairCard({ operational_stage: 11, overall_status: 'delivered' }), false)

console.log('bodyshop-floor-live harness: OK')