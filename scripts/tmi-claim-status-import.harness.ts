import assert from 'node:assert/strict'
import { cleanTmiText, parseTmiDate, mapTmiClaimStatusHeaders, buildTmiClaimStatusRows } from '../src/lib/tmiClaimStatusColumnMapper'

assert.equal(cleanTmiText('`300084001'), '300084001')
assert.equal(cleanTmiText('`TP20047240'), 'TP20047240')
assert.equal(cleanTmiText('-'), null)
assert.equal(parseTmiDate('12/25/2026 14:30'), '2026-12-25T14:30:00+05:30')
assert.equal(parseTmiDate('12/25/26 14:30'), '2026-12-25T14:30:00+05:30')
assert.equal(parseTmiDate('1/5/2026 3:07:09 PM'), '2026-01-05T15:07:09+05:30')
assert.equal(parseTmiDate('12/5/2026 12:00:00 AM'), '2026-12-05T00:00:00+05:30')
assert.equal(parseTmiDate('05-Dec-26'), '2026-12-05T00:00:00+05:30')
assert.equal(parseTmiDate('13/45/2026'), null)

const { mapping, missing } = mapTmiClaimStatusHeaders(['POLICY_NO', 'IC_CLAIM_NUMBER', 'VEH_REGIST_NO', 'CLAIM_REG_NO', 'WorkshopCode'])
assert.deepEqual(missing, [])
const out = buildTmiClaimStatusRows(
  [
    { POLICY_NO: '`P1', IC_CLAIM_NUMBER: '`C1', VEH_REGIST_NO: 'RJ-14-UG-9882', CLAIM_REG_NO: 'R1', WorkshopCode: '`300084001' },
    { POLICY_NO: '', IC_CLAIM_NUMBER: '', VEH_REGIST_NO: '', CLAIM_REG_NO: '', WorkshopCode: '' },
    { POLICY_NO: 'P2', IC_CLAIM_NUMBER: 'C2', VEH_REGIST_NO: '', CLAIM_REG_NO: 'R1', WorkshopCode: '' },
  ],
  mapping,
  'f.csv',
)
assert.equal(out.rows.length, 1)
assert.equal(out.rows[0].record_key, 'REG:R1')
assert.equal(out.rows[0].policy_no, 'P1')
assert.equal(out.rows[0].workshop_code, '300084001')
assert.equal(out.skippedBlankRows, 1)
assert.equal(out.errors.length, 1)
console.log('tmi-claim-status-import harness OK')
