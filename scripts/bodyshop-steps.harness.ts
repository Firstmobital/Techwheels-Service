/**
 * Repair Tracker 9 steps harness (no DB). Same cases as the SQL tests in
 * supabase/tests/bodyshop_steps/10_steps.test.sql so TS and DB logic agree.
 * Run: npx tsx scripts/bodyshop-steps.harness.ts
 */
import assert from 'node:assert/strict'
import {
  addWorkingMinutes,
  compareBoardCards,
  formatLimitLabel,
  formatRegNumber,
  needsInvoiceMail,
  nextText,
  shortJobCard,
  customerNameCheck,
  formatStepTime,
  formatWorkingDuration,
  isJobCardNoOk,
  isRegNumberOk,
  legacyCustomerType,
  neighbourStep,
  splitLegacyCustomerType,
  stepForOldStage,
  stepTiming,
  visibleSteps,
  workingMinutes,
  attachmentName,
  badEmails,
  buildInvoiceEmail,
  buildReinspectionEmail,
  checkAttachments,
  defaultPhotoPick,
  REINSPECTION_MAX_BYTES,
  splitEmails,
} from '../src/lib/bodyshopSteps/index.ts'

let n = 0
function check(name: string, fn: () => void) {
  fn()
  n++
  console.log(`ok  ${name}`)
}

// ── mapping ──────────────────────────────────────────────────────────────────
check('18 old stages → 9 steps (insurance)', () => {
  const got = Array.from({ length: 18 }, (_, i) => stepForOldStage(i + 1, 'insurance'))
  assert.deepEqual(got, [1, 1, 1, 1, 1, 2, 2, 3, 4, 5, 5, 5, 5, 6, 7, 8, 9, 9])
})
check('cash never lands on steps 3, 4, 6, 8', () => {
  const got = Array.from({ length: 18 }, (_, i) => stepForOldStage(i + 1, 'cash'))
  assert.deepEqual(got, [1, 1, 1, 1, 1, 2, 2, 5, 5, 5, 5, 5, 5, 7, 7, 9, 9, 9])
})
check('check 2: cash/FOC board shows steps 1, 2, 5, 7, 9', () => {
  assert.deepEqual(visibleSteps('cash').map((s) => s.step), [1, 2, 5, 7, 9])
  assert.deepEqual(visibleSteps('foc').map((s) => s.step), [1, 2, 5, 7, 9])
  assert.equal(visibleSteps('insurance').length, 9)
  assert.equal(visibleSteps('all').length, 9)
  assert.equal(neighbourStep(2, 'cash', 1), 5)
  assert.equal(neighbourStep(5, 'foc', 1), 7)
  assert.equal(neighbourStep(9, 'cash', -1), 7)
  assert.equal(neighbourStep(5, 'insurance', 1), 6)
  assert.equal(neighbourStep(1, 'insurance', -1), null)
})
check('payment type ⇄ legacy customer_type', () => {
  assert.deepEqual(splitLegacyCustomerType('individual'), { paymentType: 'insurance', customerGroup: 'individual' })
  assert.deepEqual(splitLegacyCustomerType('Firm '), { paymentType: 'insurance', customerGroup: 'firm' })
  assert.deepEqual(splitLegacyCustomerType('cash'), { paymentType: 'cash', customerGroup: null })
  assert.deepEqual(splitLegacyCustomerType(null), { paymentType: null, customerGroup: null })
  assert.equal(legacyCustomerType('insurance', 'firm'), 'firm')
  assert.equal(legacyCustomerType('foc', 'individual'), 'foc')
  assert.equal(legacyCustomerType('insurance', null), null)
})

// ── clock (check 3) — 2026-12-12 is a Saturday, 13th a Sunday ──────────────
check('only 9 am – 7 pm counts', () => {
  assert.equal(workingMinutes('2026-12-12T08:00:00+05:30', '2026-12-12T20:00:00+05:30'), 600)
})
check('night does not count, Sunday does', () => {
  assert.equal(workingMinutes('2026-12-12T18:00:00+05:30', '2026-12-13T10:00:00+05:30'), 120)
})
check('add working minutes across the night', () => {
  assert.equal(addWorkingMinutes('2026-12-12T18:30:00+05:30', 60)?.toISOString(), new Date('2026-12-13T09:30:00+05:30').toISOString())
  assert.equal(addWorkingMinutes('2026-12-12T07:00:00+05:30', 1800)?.toISOString(), new Date('2026-12-14T19:00:00+05:30').toISOString())
})
check('closed days are skipped when configured', () => {
  const noSunday = { openMinute: 540, closeMinute: 1140, workDays: [1, 2, 3, 4, 5, 6], utcOffsetMinutes: 330, workingHoursOnly: true }
  assert.equal(workingMinutes('2026-12-12T18:00:00+05:30', '2026-12-14T10:00:00+05:30', noSunday), 120)
})
check('status thresholds: 50% On time, 75% Due soon, past limit Overdue', () => {
  const start = '2026-12-12T09:00:00+05:30'
  assert.equal(stepTiming({ stepStartedAt: start, limitMinutes: 120, now: '2026-12-12T10:00:00+05:30' }).status, 'on_time')
  assert.equal(stepTiming({ stepStartedAt: start, limitMinutes: 120, now: '2026-12-12T10:30:00+05:30' }).status, 'due_soon')
  const late = stepTiming({ stepStartedAt: start, limitMinutes: 120, now: '2026-12-12T11:01:00+05:30' })
  assert.equal(late.status, 'overdue')
  assert.equal(late.dueAt?.toISOString(), new Date('2026-12-12T11:00:00+05:30').toISOString())
})
check('check 4: hold pauses the clock and moves the due time', () => {
  const t = stepTiming({
    stepStartedAt: '2026-12-12T09:00:00+05:30',
    limitMinutes: 120,
    now: '2026-12-12T11:00:00+05:30',
    holds: [{ startedAt: '2026-12-12T10:00:00+05:30', endedAt: '2026-12-12T10:45:00+05:30' }],
  })
  assert.equal(t.usedMinutes, 75)
  assert.equal(t.heldMinutes, 45)
  assert.equal(t.status, 'on_time')
  assert.equal(t.dueAt?.toISOString(), new Date('2026-12-12T11:45:00+05:30').toISOString())
})
check('time text "2d 4h of 3d" / "4d 6h (limit 3d)"', () => {
  assert.equal(formatStepTime({ usedMinutes: 2 * 600 + 240, limitMinutes: 1800, status: 'due_soon' }), '2d 4h of 3d')
  assert.equal(formatStepTime({ usedMinutes: 4 * 600 + 360, limitMinutes: 1800, status: 'overdue' }), '4d 6h (limit 3d)')
  assert.equal(formatWorkingDuration(80), '1h 20m')
  assert.equal(formatWorkingDuration(45), '45m')
  assert.equal(formatWorkingDuration(240), '4h')
})

// ── data checks (check 9) ────────────────────────────────────────────────────
check('job card format', () => {
  assert.ok(isJobCardNoOk('JC-MBTPLT-JP1-2627-001234'))
  assert.ok(isJobCardNoOk('jc-mbtplt-jp2-2627-000001 '))
  assert.ok(!isJobCardNoOk('JC-AAAAA-DFDF-0000-000000'))
  assert.ok(!isJobCardNoOk('RJ14AB1234'))
  assert.ok(!isJobCardNoOk('JC-MBTPLT-JP3-2627-001234'))
})
check('registration format incl. BH series', () => {
  for (const ok of ['RJ14AB1234', 'RJ-14-C-1234', '26BH7301T', 'DL1CAB1234']) assert.ok(isRegNumberOk(ok), ok)
  for (const bad of ['ABC', '1234RJ14', '']) assert.ok(!isRegNumberOk(bad), bad)
})
check('names: real names pass', () => {
  assert.equal(customerNameCheck('RAMESH KUMAR'), 'ok')
  assert.equal(customerNameCheck('Komal  Gupta'), 'ok')
  assert.equal(customerNameCheck('M/S SHARMA & SONS', 'firm'), 'ok')
  assert.equal(customerNameCheck('SANT ENGINEERING WORKS', 'firm'), 'ok')
})
check('names: junk blocked, odd ones flagged', () => {
  for (const junk of ['GVHFGJG', '...........', '00', 'N/A', 'TEST VINOD', 'MR.']) assert.equal(customerNameCheck(junk), 'junk', junk)
  assert.equal(customerNameCheck('M/S SHARMA & SONS'), 'junk') // individual: letters only
  assert.equal(customerNameCheck('IUGGUIHIH'), 'suspect')
})

// ── board wording ────────────────────────────────────────────────────────────
check('reg and job card display', () => {
  assert.equal(formatRegNumber('rj60ka2140'), 'RJ60 KA 2140')
  assert.equal(formatRegNumber('RJ14C1234'), 'RJ14 C 1234')
  assert.equal(formatRegNumber('26BH7301T'), '26BH7301T')
  assert.equal(formatRegNumber(null), '—')
  assert.equal(shortJobCard('JC-MBTPLT-JP1-2627-011077'), 'JC 011077')
  assert.equal(shortJobCard('RJ14AB1234', 'RJ14 AB 1234'), null)
  assert.equal(shortJobCard(''), null)
  assert.equal(shortJobCard('PENDING'), null)
})
check('limit labels', () => {
  assert.equal(formatLimitLabel(120), '2 hrs')
  assert.equal(formatLimitLabel(240), '4 hrs')
  assert.equal(formatLimitLabel(600), '1 day')
  assert.equal(formatLimitLabel(1800), '3 days')
})
check('card line: next / missing / money', () => {
  const base = { step: 1, paymentType: 'insurance' as const, overallStatus: 'active' }
  assert.equal(nextText({ ...base, missing: ['Claim form (scan)'] }), 'Next: claim form (scan)')
  assert.equal(nextText({ ...base, missing: ['Car photos', 'Claim form (scan)'] }), 'Missing: car photos, claim form (scan)')
  assert.equal(nextText({ ...base, missing: ['Car photos', 'Claim form', 'Job card no.'] }), 'Missing: car photos, claim form +1 more')
  assert.equal(nextText({ ...base, step: 4, missing: ['RC', 'Approval copy uploaded'] }), 'Missing: RC, approval copy uploaded')
  assert.equal(nextText({ ...base, missing: [] }), 'Ready to move on')
  assert.equal(nextText({ ...base, step: 5, floor: 'Floor 3', missing: ['Quality check passed'] }), 'Floor 3 · Next: quality check passed')
  assert.equal(nextText({ ...base, step: 9, missing: ['Gate pass'], customerSettlementKind: 'due', customerDiffAmount: 7300 }), 'Customer pays ₹7,300')
  assert.equal(nextText({ ...base, step: 9, missing: [], customerSettlementKind: 'refund', customerDiffAmount: -4200 }), 'Refund ₹4,200 to customer')
  assert.equal(nextText({ ...base, step: 9, paymentType: 'foc', missing: [] }), 'Free of cost: ready to hand over')
  assert.equal(nextText({ ...base, missing: null, oldStageLabel: 'Survey' }), 'Now: Survey')
})
check('board order: overdue, due soon, on time; most time used first', () => {
  const cards = [
    { id: 1, status: 'on_time' as const, usedMinutes: 50 },
    { id: 2, status: 'overdue' as const, usedMinutes: 10 },
    { id: 3, status: 'due_soon' as const, usedMinutes: 90 },
    { id: 4, status: 'overdue' as const, usedMinutes: 500 },
    { id: 5, status: null, usedMinutes: null },
  ]
  assert.deepEqual([...cards].sort(compareBoardCards).map((c) => c.id), [4, 2, 3, 1, 5])
})

// ── re-inspection email (step 6, DBL-0209 / DBL-0269) ──────────────────────────────────
check('reinspection email: addresses split, cleaned and checked', () => {
  assert.deepEqual(splitEmails(' A@B.com, a@b.com; c@d.in  e@f.co '), ['a@b.com', 'c@d.in', 'e@f.co'])
  assert.deepEqual(badEmails(['a@b.com', 'nope', 'x@y']), ['nope', 'x@y'])
})
check('reinspection email: no invoice needed (step 6 comes first), photo limits and 25 MB budget', () => {
  const MB = 1024 * 1024
  assert.deepEqual(checkAttachments([{ kind: 'photo', filename: 'p.jpg', bytes: MB }]).problems, [])
  assert.deepEqual(checkAttachments([{ kind: 'estimate', filename: 'e.pdf', bytes: MB }, { kind: 'photo', filename: 'p.jpg', bytes: MB }]).problems, [])
  assert.deepEqual(checkAttachments([{ kind: 'invoice', filename: 'i.pdf', bytes: MB }]).problems, ['Choose at least one photo.'])
  const many = Array.from({ length: 21 }, (_, i) => ({ kind: 'photo' as const, filename: `p${i}.jpg`, bytes: 100_000 }))
  assert.ok(checkAttachments([{ kind: 'invoice', filename: 'i.pdf', bytes: MB }, ...many]).problems[0].startsWith('Choose at most 20'))
  const big = checkAttachments([{ kind: 'invoice', filename: 'i.pdf', bytes: 5 * MB }, { kind: 'photo', filename: 'p.jpg', bytes: 21 * MB }])
  assert.equal(big.bytes, 26 * MB)
  assert.ok(big.problems[0].startsWith('Attachments are 26 MB'))
  // size not stored → counted as 1.5 MB per photo
  assert.equal(checkAttachments([{ kind: 'invoice', filename: 'i.pdf', bytes: 0 }, { kind: 'photo', filename: 'p.jpg', bytes: null }]).bytes, 1.5 * MB)
})
check('reinspection email: newest after-repair photos picked within the budget', () => {
  const MB = 1024 * 1024
  const photos = [
    { key: 'a1', when: 'after' as const, bytes: 4 * MB },
    { key: 'a2', when: 'after' as const, bytes: 4 * MB },
    { key: 'a3', when: 'after' as const, bytes: 4 * MB },
    { key: 'b1', when: 'before' as const, bytes: MB },
  ]
  assert.deepEqual([...defaultPhotoPick(photos, 9 * MB)], ['a1', 'a2'])
  assert.deepEqual([...defaultPhotoPick(photos.filter((p) => p.when === 'before'), REINSPECTION_MAX_BYTES)], ['b1'])
  assert.equal(defaultPhotoPick(Array.from({ length: 30 }, (_, i) => ({ key: `x${i}`, when: 'after' as const, bytes: 1000 })), REINSPECTION_MAX_BYTES).size, 12)
})
check('reinspection email: subject, body and safe attachment names', () => {
  const e = buildReinspectionEmail({
    regNumber: 'RJ14CC0012', jobCardNo: 'JC-MBTPLT-JP1-2627-000012', customerName: 'Anil <b>Verma</b>', insuranceCompany: 'Sample Insurance Co.',
    claimNo: '1-9VCCF2WS', surveyorName: 'R K Sharma', surveyDate: '2026-12-10', invoiceNumber: 'INV-1', invoiceDate: '2026-12-15',
    invoiceAmount: 48000, branch: 'JP1', senderName: 'Ritu', senderPhone: '+91 98000 00000', note: 'Parked at Floor 2',
  }, [{ kind: 'invoice', filename: 'i.pdf', bytes: 1 }, { kind: 'photo', filename: 'p.jpg', bytes: 1 }, { kind: 'photo', filename: 'q.jpg', bytes: 1 }])
  assert.equal(e.subject, 'Vehicle ready for re-inspection – RJ14 CC 0012 | Claim 1-9VCCF2WS | JC JC-MBTPLT-JP1-2627-000012')
  assert.ok(e.text.startsWith('Dear R K Sharma,'))
  assert.ok(e.text.includes('Invoice amount: Rs 48,000') && e.text.includes('Invoice date: 15/12/2026') && e.text.includes('- 2 photographs of the vehicle'))
  assert.ok(e.html.includes('Anil &lt;b&gt;Verma&lt;/b&gt;') && !e.html.includes('<b>Verma'))
  assert.ok(e.text.endsWith('Ritu · +91 98000 00000'))
  assert.equal(attachmentName('RJ14CC0012', 'after', 3, 'x/y/IMG 001.JPEG', 'jpg'), 'RJ14CC0012-after-03.jpeg')
  assert.equal(attachmentName('', 'invoice', null, null, 'pdf'), 'car-invoice.pdf')
})
check('invoice mail: asks for the DO only while it is pending, lists the files, escapes text', () => {
  const facts = {
    regNumber: 'RJ14CC0012', jobCardNo: 'JC-1', customerName: 'Anil <b>V</b>', insuranceCompany: 'Sample Insurance', claimNo: 'C-1',
    invoiceNumber: 'INV-1', invoiceDate: '2026-12-24', invoiceAmount: 48000.5, doPending: true, senderName: null, senderPhone: null, note: null,
  }
  const files = [{ kind: 'invoice' as const, filename: 'i.pdf', bytes: 1 }, { kind: 'other' as const, filename: 'Labour sheet.xlsx', bytes: 1 }, { kind: 'photo' as const, filename: 'p.jpg', bytes: 1 }]
  const e = buildInvoiceEmail(facts, files)
  assert.equal(e.subject, 'Tax invoice and repair photos – RJ14 CC 0012 | Claim C-1 | DO requested')
  assert.ok(e.text.includes('delivery order (DO)') && e.text.includes('- Labour sheet.xlsx') && e.text.includes('Rs 48,000.5') && e.text.includes('24/12/2026'))
  assert.ok(e.text.endsWith('Regards,\nBodyshop team, Techwheels') && !e.html.includes('<b>V'))
  const done = buildInvoiceEmail({ ...facts, doPending: false }, files.slice(0, 1))
  assert.ok(!done.text.includes('delivery order') && done.subject === 'Tax invoice – RJ14 CC 0012 | Claim C-1')
  assert.deepEqual(checkAttachments(files.slice(0, 1), false).problems, [])
})
check('invoice mail: button only for an active insurance car with an invoice and no DO', () => {
  const c = { paymentType: 'insurance', overallStatus: 'active', invoiceNumber: 'INV-1', doAmount: null }
  assert.ok(needsInvoiceMail(c) && needsInvoiceMail({ ...c, paymentType: null }))
  for (const x of [{ paymentType: 'cash' }, { overallStatus: 'delivered' }, { invoiceNumber: ' ' }, { doAmount: 5 }]) assert.ok(!needsInvoiceMail({ ...c, ...x }))
})
check('reinspection email: estimate file attached and listed, its size counted', () => {
  const MB = 1024 * 1024
  const facts = {
    regNumber: 'RJ14CC0012', jobCardNo: null, customerName: null, insuranceCompany: null, claimNo: null, surveyorName: null,
    surveyDate: null, invoiceNumber: null, invoiceDate: null, invoiceAmount: null, branch: null, senderName: null, senderPhone: null, note: null,
  }
  const withEst = buildReinspectionEmail({ ...facts, estimateAmount: 52000 },
    [{ kind: 'invoice', filename: 'i.pdf', bytes: 1 }, { kind: 'estimate', filename: 'e.pdf', bytes: 1 }, { kind: 'photo', filename: 'p.jpg', bytes: 1 }])
  assert.ok(withEst.text.includes('- Repair estimate') && withEst.html.includes('<li>Repair estimate</li>'))
  assert.ok(withEst.text.includes('Estimate amount: Rs 52,000'))
  const without = buildReinspectionEmail(facts, [{ kind: 'invoice', filename: 'i.pdf', bytes: 1 }, { kind: 'photo', filename: 'p.jpg', bytes: 1 }])
  assert.ok(!without.text.includes('Repair estimate') && !without.text.includes('Estimate amount'))
  // no invoice yet (re-inspection is before the invoice): no invoice rows, the text names estimate and photos
  const noInv = buildReinspectionEmail({ ...facts, estimateAmount: 52000 },
    [{ kind: 'estimate', filename: 'e.pdf', bytes: 1 }, { kind: 'photo', filename: 'p.jpg', bytes: 1 }])
  assert.ok(!noInv.text.includes('Invoice') && !noInv.html.includes('Invoice'))
  assert.ok(noInv.text.includes('We have attached the repair estimate and photographs of the vehicle.'))
  const chk = checkAttachments([{ kind: 'invoice', filename: 'i.pdf', bytes: MB }, { kind: 'estimate', filename: 'e.pdf', bytes: 3 * MB }, { kind: 'photo', filename: 'p.jpg', bytes: MB }])
  assert.equal(chk.bytes, 5 * MB)
  assert.equal(chk.photos, 1)
  assert.deepEqual(chk.problems, [])
  assert.equal(attachmentName('RJ14CC0012', 'estimate', null, 'Estimate Final.PDF', 'pdf'), 'RJ14CC0012-estimate.pdf')
})

console.log(`\n${n} checks passed`)
