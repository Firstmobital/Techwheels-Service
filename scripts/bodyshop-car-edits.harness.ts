// Checks for the 9-step car screen edits that replaced the classic Repair Tracker page.
// Run: npx tsx scripts/bodyshop-car-edits.harness.ts
import { explainStageBlock, stage5DocKeys, stage5MissingDetails, stage5MissingDocs } from '../src/lib/bodyshopStageBlock'
import { applyExtraDecision, cleanSurveyorEmail, parseApprovedParts, parseExtraApprovals, rejectedDocReason, stripRejectedDoc } from '../src/lib/bodyshopCarEditsParse'

let pass = 0
let fail = 0
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) { pass += 1; console.log(`ok   ${name}`) } else { fail += 1; console.log(`FAIL ${name}`, detail ?? '') }
}
function throws(fn: () => unknown, re: RegExp): boolean {
  try { fn(); return false } catch (e) { return re.test(e instanceof Error ? e.message : String(e)) }
}

// approved parts: classic JSON, approval-copy text, empty
const json = JSON.stringify({ version: 1, parts: [{ part_index: 0, part_no: 'P1', part_description: 'Bumper', approved_at: 'x', approved_by: 'y' }], finalized_at: 'x', finalized_by: 'y' })
check('approved parts JSON', parseApprovedParts(json).parts.length === 1 && parseApprovedParts(json).text === null)
check('approved parts text', parseApprovedParts('Bumper (replace) ₹4,000\nGrille').text === 'Bumper (replace) ₹4,000\nGrille')
check('approved parts empty', parseApprovedParts('  ').parts.length === 0 && parseApprovedParts(null).text === null)

// rejected docs: "key" and "key::reason" entries
const rej = ['doc_rc::Photo Blurred', 'doc_dl']
check('reject reason', rejectedDocReason(rej, 'doc_rc') === 'Photo Blurred')
check('reject no reason', rejectedDocReason(rej, 'doc_dl') === null)
check('not rejected', rejectedDocReason(rej, 'doc_insurance') === undefined)
check('strip keeps others', JSON.stringify(stripRejectedDoc(rej, 'doc_rc')) === '["doc_dl"]')
check('strip does not touch prefixes', stripRejectedDoc(['doc_rc_back'], 'doc_rc').length === 1)

// extra approvals: multi-part shape as stored in production
const aa = JSON.stringify({
  version: 1,
  request: { parts: [
    { part_no: 'A1', part_description: 'Door', reason: 'dent', part_image_bucket: 'autodoc', part_image_path: 'p/1.png' },
    { part_no: 'B2', part_description: 'Mirror', reason: 'crack' },
  ], requested_at: '2026-12-10T10:00:00Z', requested_by: 'floor' },
  decision: { status: 'pending' },
  keep_me: 1,
})
const x = parseExtraApprovals(aa)
check('extra: 2 parts, both pending', x.parts.length === 2 && x.parts.every((p) => p.status === 'pending'))
check('extra: request image kept', x.parts[0].image?.path === 'p/1.png')
check('extra: approve needs photo', throws(() => applyExtraDecision(aa, 0, { status: 'approved', photo: null, by: 'me', now: 'n' }), /approval photo/))
const photo = { bucket: 'autodoc', path: 'd/1.jpg', name: '1.jpg' }
const s1 = applyExtraDecision(aa, 0, { status: 'approved', photo, by: 'me', now: 't1' })
const x1 = parseExtraApprovals(s1)
check('extra: part 0 approved, part 1 still pending', x1.parts[0].status === 'approved' && x1.parts[1].status === 'pending')
check('extra: legacy status pending while one is open', JSON.parse(s1).decision.status === 'pending')
check('extra: other keys kept', JSON.parse(s1).keep_me === 1 && JSON.parse(s1).request.requested_by === 'floor')
const s2 = applyExtraDecision(s1, 1, { status: 'rejected', photo: null, by: 'me', now: 't2' })
check('extra: mixed → legacy pending, nothing open', JSON.parse(s2).decision.status === 'pending' && parseExtraApprovals(s2).parts.every((p) => p.status !== 'pending'))
const s3 = applyExtraDecision(s2, 1, { status: 'approved', photo, by: 'me', now: 't3' })
check('extra: all approved → approved', JSON.parse(s3).decision.status === 'approved')
const s4 = applyExtraDecision(aa, 1, { photo, by: 'me', now: 't4' })
check('extra: photo only keeps pending', parseExtraApprovals(s4).parts[1].status === 'pending' && parseExtraApprovals(s4).parts[1].photo?.path === 'd/1.jpg')
check('extra: plain text shown as text', parseExtraApprovals('need bumper').text === 'need bumper')
const legacy = JSON.stringify({ request: { part_no: 'Z', part_description: 'Hood' }, decision: { status: 'approved', approval_photo_path: 'old.jpg' } })
check('extra: old single-part shape', parseExtraApprovals(legacy).parts.length === 1 && parseExtraApprovals(legacy).parts[0].status === 'approved' && parseExtraApprovals(legacy).parts[0].photo?.path === 'old.jpg')

// old-stage refusals in plain words
const dbErr = 'bodyshop_operational_write_guard: cannot update estimated_amount while operational stage is 5 (requires stage 6)'
const insDetails = { insurance_company: 'GO DIGIT', insurance_policy_no: 'P-1', insurance_valid_date: '2027-03-01', insurance_type: 'TMI' }
const ind = { customer_type: 'individual', doc_claim_form: true, doc_rc: true, doc_rc_back: true, doc_insurance: true, doc_dl: true, doc_dl_back: true, doc_aadhaar: false, doc_aadhaar_back: true, doc_pan: false, ...insDetails }
check('stage 5 names the missing docs', explainStageBlock(ind, dbErr) === 'Not saved yet: first the system needs these documents approved: Aadhaar, PAN.', explainStageBlock(ind, dbErr))
check('stage 5 names missing back sides', stage5MissingDocs({ ...ind, doc_aadhaar: true, doc_pan: true, doc_rc_back: false, doc_dl_back: false }).join() === 'RC (back),driving licence (back)')
check('stage 5 names missing insurance details', explainStageBlock({ ...ind, doc_aadhaar: true, doc_pan: true, insurance_policy_no: ' ', insurance_valid_date: null }, dbErr)
  === 'Not saved yet: first the system needs the policy no. and policy valid till filled in.', explainStageBlock({ ...ind, doc_aadhaar: true, doc_pan: true, insurance_policy_no: ' ', insurance_valid_date: null }, dbErr))
check('stage 5 docs and details together', explainStageBlock({ ...ind, insurance_company: '' }, dbErr) === 'Not saved yet: first the system needs these documents approved: Aadhaar, PAN, and the insurance company filled in.', explainStageBlock({ ...ind, insurance_company: '' }, dbErr))
check('stage 5 names the missing policy type', stage5MissingDetails({ ...ind, insurance_type: null }).join() === 'policy type (TMI or Non-TMI)')
check('cash needs no insurance details', stage5MissingDetails({ customer_type: 'cash' }).length === 0)
check('client guard message too', /estimate approved/.test(explainStageBlock(ind, 'Cannot update claim_intimation_no while operational stage is 7. Complete Stage 8 work first.') ?? ''))
check('other errors pass through', explainStageBlock(ind, 'network down') === null)
check('firm needs GST etc.', stage5MissingDocs({ ...ind, customer_type: 'firm', doc_aadhaar: true, doc_pan: true }).join() === 'GST certificate,company PAN,bank details')
check('cash needs no docs', stage5MissingDocs({ customer_type: 'cash' }).length === 0 && stage5DocKeys('foc').length === 0)
check('individual doc keys', stage5DocKeys('individual').length === 9 && stage5DocKeys('firm').length === 12)

// surveyor email on the Survey & approval form (DBL-0300)
check('surveyor email blank saves as null', cleanSurveyorEmail('') === null && cleanSurveyorEmail('   ') === null && cleanSurveyorEmail(null) === null)
check('surveyor email trimmed', cleanSurveyorEmail('  ravi.s@icici-lombard.com ') === 'ravi.s@icici-lombard.com')
check('surveyor email without @ refused', throws(() => cleanSurveyorEmail('ravi.gmail.com'), /surveyor email does not look right/))
check('surveyor email without domain dot refused', throws(() => cleanSurveyorEmail('ravi@gmail'), /surveyor email does not look right/))
check('surveyor email with spaces refused', throws(() => cleanSurveyorEmail('ravi s@gmail.com'), /surveyor email does not look right/))
check('surveyor email with two @ refused', throws(() => cleanSurveyorEmail('a@b@c.com'), /surveyor email does not look right/))

console.log(`\n${pass} passed, ${fail} failed`)
if (fail) process.exit(1)
