/** Reading the insurer's answer to a claim intimation (DBL-0306). npx tsx scripts/bodyshop-claim-reply.harness.ts */
import assert from 'node:assert/strict'
import { cleanReply, filesToRead, mailText, type ReplyJob } from '../supabase/functions/bodyshop-claim-reply/reply.ts'

const job = (p: Partial<ReplyJob> = {}): ReplyJob => ({
  from_address: 'officer@insurer.in', from_name: 'Officer One', subject: 'RE: CLAIM INTIMATION RJ14XX0001', html: null,
  text: 'Dear Mr.Test Surveyor, Surveyor, M -90000 00011,\n*has been deputed* Claim No. CL/27-0012345\nOfficer One Mob 9000000022\n> Workshop Person 9000000033 shop@x.in',
  reg_number: 'RJ14XX0001', policy_no: 'P/2027/998877', job_card_no: 'JC-1', names: ['Test Owner', 'Mr. Workshop Person', null], phones: ['9000000033', null], emails: ['shop@x.in'], files: [], ...p,
})
const raw = { claim_no: 'CL/27-0012345', surveyor_name: 'Mr. Test Surveyor', surveyor_mobile: '90000 00011', surveyor_email: null }
assert.deepEqual(cleanReply(raw, job(), false), {
  claim_no: { value: 'CL/27-0012345', sure: true }, surveyor_name: { value: 'Test Surveyor', sure: true }, surveyor_contact: { value: '9000000011', sure: true },
})
assert.deepEqual(cleanReply({ claim_no: 'XX99887766', surveyor_name: 'Nobody Here', surveyor_mobile: '9111111111' }, job(), false), {}, 'made-up values are dropped')
assert.deepEqual(cleanReply({ claim_no: 'XX99887766' }, job(), true), { claim_no: { value: 'XX99887766', sure: false } }, 'from a picture: to be checked')
for (const v of ['P/2027/998877', '2027/998877', 'RJ14 XX 0001', '9000000033', 'BY MAIL', 'null', 123]) assert.ok(!cleanReply({ claim_no: v }, job({ text: `${v}` }), true).claim_no, `not a claim no.: ${v}`)
assert.deepEqual(cleanReply({ surveyor_name: 'Workshop Person', surveyor_mobile: '9000000033' }, job(), false), {}, 'our own person is not the surveyor')
const own = cleanReply({ surveyor_name: 'Test Surveyor', surveyor_mobile: '9000000033', surveyor_email: 'SHOP@x.in' }, job(), false)
assert.ok(!own.surveyor_contact && !own.surveyor_email, 'our own number and address are never the surveyor\'s')
assert.deepEqual(cleanReply({ surveyor_mobile: '9000000011', surveyor_email: 'a@b.in' }, job(), true), {}, 'no name: no surveyor')
const self = cleanReply({ surveyor_name: 'Asha Rao', surveyor_email: 'asha@s.in' }, job({ from_address: 'asha@s.in', from_name: 'Asha Rao', text: 'Please send documents' }), false)
assert.ok(self.surveyor_name?.sure && self.surveyor_email?.sure, 'a surveyor who writes themselves')
assert.deepEqual(cleanReply(null, job(), false), {})
assert.equal(mailText({ text: ' ', html: '<style>x{}</style><p>Claim&nbsp;1</p><p>A &amp; B</p>' }), 'Claim 1\n A & B')
const f = (name: string, type: string, bytes: number) => ({ name, type, bytes, bucket: 'b', path: name })
assert.deepEqual(filesToRead(job({ files: [f('image001.png', 'image/png', 19000), f('shot.jpg', 'image/jpeg', 270000), f('RJ14XX0001-claim-form.pdf', 'application/pdf', 9e5), f('letter.pdf', 'application/pdf', 5e4), f('big.pdf', 'application/pdf', 9e6)] })).map((x) => x.name), ['shot.jpg', 'letter.pdf'])
console.log('claim reply harness: all checks passed')
