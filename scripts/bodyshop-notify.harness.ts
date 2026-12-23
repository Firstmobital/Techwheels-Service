/**
 * Repair Tracker phase 7 harness (no DB, no network): message rules of bodyshop-notify and the
 * approval-copy reader. Also checks every template's {{n}} count in the DBL-0208 migration against
 * the parameters the sender builds, so Meta never gets a wrong count.
 * Run: npx tsx scripts/bodyshop-notify.harness.ts
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  ALL_TEMPLATES,
  buildCustomerParams,
  channelsFor,
  CUSTOMER_TEMPLATES,
  customerKindOf,
  customerPushText,
  firstName,
  formatInr,
  formatIstDate,
  morningSummaryParams,
  morningSummaryPush,
  pushScreenFor,
  teamAlertText,
  templateParamCount,
  toWhatsAppTo,
  workingTime,
  type CustomerContext,
  type CustomerKind,
} from '../supabase/functions/bodyshop-notify/messages.ts'
import { cleanReadResult, contentPartFor, sameRef } from '../supabase/functions/bodyshop-doc-read/extract.ts'

let n = 0
function check(name: string, fn: () => void) {
  fn()
  n++
  console.log(`ok  ${name}`)
}

const ctx: CustomerContext = {
  customerName: 'Anita Sharma',
  regNumber: 'RJ14CD5678',
  jobCardNo: 'JC-MBTPLT-JP1-2627-000010',
  advisorName: 'Amit Verma',
  advisorPhone: null,
  fallbackPhone: '+91 98290 11111',
  promisedAt: '2026-12-18T13:30:00Z',
  payload: { amount: 18500, customer_share: '4200.00', new_at: '2026-12-20T13:30:00Z', reason: 'Part aane mein\nder' },
}

check('customer kind from the queued row', () => {
  assert.equal(customerKindOf('customer_ready', 'customer'), 'ready')
  assert.equal(customerKindOf('promised_changed', 'customer'), 'promised_changed')
  assert.equal(customerKindOf('customer_ready', 'bodyshop_team'), null)
  assert.equal(customerKindOf('customer_hack', 'customer'), null)
  assert.equal(customerKindOf('overdue', 'bodyshop_team'), null)
})

check('phone numbers for Meta', () => {
  assert.equal(toWhatsAppTo('98290 12345'), '919829012345')
  assert.equal(toWhatsAppTo('+91-98290-12345'), '919829012345')
  assert.equal(toWhatsAppTo('09829012345'), '919829012345')
  assert.equal(toWhatsAppTo('12345'), null)
  assert.equal(toWhatsAppTo('1829012345'), null)
})

check('amounts and dates', () => {
  assert.equal(formatInr(4200), '4,200')
  assert.equal(formatInr('123456.5'), '1,23,456.5')
  assert.equal(formatInr(null), null)
  assert.equal(formatIstDate('2026-12-18T20:00:00Z'), '19 Dec 2026')
})

check('customer parameters', () => {
  assert.deepEqual(buildCustomerParams('received', ctx), ['Anita Sharma', 'RJ14CD5678', 'JC-MBTPLT-JP1-2627-000010', 'Amit Verma', '9829011111'])
  assert.deepEqual(buildCustomerParams('estimate', ctx), ['Anita Sharma', 'RJ14CD5678', '18,500', 'Amit Verma', '9829011111'])
  assert.deepEqual(buildCustomerParams('approved', ctx), ['Anita Sharma', 'RJ14CD5678', '4,200'])
  assert.deepEqual(buildCustomerParams('work_started', ctx), ['Anita Sharma', 'RJ14CD5678', '18 Dec 2026'])
  assert.deepEqual(buildCustomerParams('promised_changed', ctx), ['Anita Sharma', 'RJ14CD5678', '20 Dec 2026', 'Part aane mein der'])
  assert.deepEqual(buildCustomerParams('ready', { ...ctx, advisorPhone: '9876543210' }), ['Anita Sharma', 'RJ14CD5678', 'Amit Verma', '9876543210'])
})

check('customer parameters: missing must-have values', () => {
  assert.equal(buildCustomerParams('estimate', { ...ctx, payload: {} }), null)
  assert.equal(buildCustomerParams('promised_changed', { ...ctx, payload: {} }), null)
  assert.deepEqual(buildCustomerParams('approved', { ...ctx, payload: {} })?.[2], 'advisor batayenge')
  assert.deepEqual(buildCustomerParams('received', { ...ctx, customerName: null, advisorName: null, fallbackPhone: null })?.[0], 'Customer')
})

check('team alert text', () => {
  const o = teamAlertText('overdue', 4, { step_label: 'Survey & approval', owner: 'Insurance coordinator', due_at: '2026-12-12T09:30:00Z' })
  assert.equal(o.title, 'Overdue at step 4 Survey & approval')
  assert.equal(o.detail, 'Due 12 Dec, 3:00 pm. Owner: Insurance coordinator')
  assert.equal(teamAlertText('overdue', 4, { repeat: true }).title, 'Still overdue at step 4 Survey & approval')
  assert.equal(teamAlertText('moved_back', 3, { to_step: 3, reason: 'Wrong claim no.' }).detail, 'Reason: Wrong claim no.')
  assert.equal(teamAlertText('on_hold', 5, { reason: 'parts', note: 'Left fender' }).detail, 'Waiting for parts: Left fender')
  assert.equal(teamAlertText('on_hold', 5, { reason: 'parts', problem_label: 'Need a part', note: 'Bracket' }).detail, 'Need a part: Bracket')
  assert.equal(teamAlertText('extra_damage', 5, { note: 'Crack in apron' }).title, 'Extra damage found')
})

check('morning summary', () => {
  const c = { active: 42, overdue: 5, due_soon: 7, on_hold: 3, ready: 4, promised_today: 6, data_problems: 2, date: '13 Dec' }
  assert.deepEqual(morningSummaryParams(c), ['13 Dec', '42', '5', '7', '3', '4', '6', '2'])
  assert.deepEqual(morningSummaryParams({ date: '13 Dec', data_problems: null }), ['13 Dec', '0', '0', '0', '0', '0', '0', '-'])
  assert.equal(morningSummaryPush(c).detail, '42 cars · 5 overdue · 7 due soon · 3 on hold · 4 ready')
  assert.equal(firstName('Amit Kumar Verma'), 'Amit')
  assert.equal(firstName(null), 'Team')
})

check('channels follow the switches', () => {
  const on = { whatsappEnabled: true, alertsApp: true, alertsWhatsapp: true, customerMessages: { ready: true, received: false } }
  assert.deepEqual(channelsFor({ recipients: 'customer', alert_type: 'customer_ready' }, on), { push: true, whatsapp: true, reason: null })
  assert.equal(channelsFor({ recipients: 'customer', alert_type: 'customer_received' }, on).reason, 'switched_off')
  // DBL-0263: WhatsApp off still sends the app notification
  assert.deepEqual(channelsFor({ recipients: 'customer', alert_type: 'customer_ready' }, { ...on, whatsappEnabled: false }), { push: true, whatsapp: false, reason: null })
  assert.deepEqual(channelsFor({ recipients: 'customer', alert_type: 'customer_do_received' }, { ...on, alertsApp: false }), { push: true, whatsapp: true, reason: null })
  assert.deepEqual(channelsFor({ recipients: 'bodyshop_team', alert_type: 'overdue' }, { ...on, whatsappEnabled: false }), { push: true, whatsapp: false, reason: null })
  assert.equal(channelsFor({ recipients: 'bodyshop_team', alert_type: 'overdue' }, { ...on, alertsApp: false, alertsWhatsapp: false }).reason, 'alerts_off')
})

check('template {{n}} counts in the migration match the parameters', () => {
  const sql = readFileSync(new URL('../supabase/migrations/20261219140000_bodyshop_steps_v1_automation.sql', import.meta.url), 'utf8')
    + readFileSync(new URL('../supabase/migrations/20261231150000_bodyshop_customer_step_updates_DBL_0263.sql', import.meta.url), 'utf8')
    + readFileSync(new URL('../supabase/migrations/20261231180000_bodyshop_reinspection_before_invoice_DBL_0269.sql', import.meta.url), 'utf8')
  const body = (name: string) => {
    const m = sql.match(new RegExp(`\\('${name}',[^$]*\\$b\\$([\\s\\S]*?)\\$b\\$`))
    assert.ok(m, `template ${name} in migration`)
    return m![1]
  }
  for (const name of ALL_TEMPLATES) assert.ok(body(name).length > 20, name)
  for (const [kind, name] of Object.entries(CUSTOMER_TEMPLATES) as [CustomerKind, string][]) {
    assert.equal(templateParamCount(body(name)), buildCustomerParams(kind, ctx)!.length, name)
  }
  // DBL-0269: step 6 re-inspection message: {{1}} customer name, {{2}} reg number
  assert.equal(templateParamCount(body('bodyshop_reinspection_v1')), 2)
  assert.equal(templateParamCount(body('bodyshop_team_alert_v1')), 5)
  assert.equal(templateParamCount(body('bodyshop_morning_summary_v1')), 1 + morningSummaryParams({}).length)
})

check('step messages (DBL-0263): parameters and app notification text', () => {
  const p = { ...ctx, payload: { invoice_amount: '45600.00', customer_due: 5742 } }
  assert.deepEqual(buildCustomerParams('invoice_done', p), ['Anita Sharma', 'RJ14CD5678', 'Rs 45,600'])
  assert.deepEqual(buildCustomerParams('invoice_done', { ...ctx, payload: {} }), ['Anita Sharma', 'RJ14CD5678', 'advisor se poochhein'])
  assert.deepEqual(buildCustomerParams('do_received', p), ['Anita Sharma', 'RJ14CD5678', 'Aapka hissa: Rs 5,742', 'Amit Verma', '9829011111'])
  assert.equal(buildCustomerParams('do_received', { ...ctx, payload: { customer_due: 0 } })![2], 'Aapki taraf se koi rakam baki nahi hai.')
  for (const k of ['insurer_informed', 'survey', 'invoice_started', 'delivered'] as CustomerKind[]) {
    assert.deepEqual(buildCustomerParams(k, ctx), ['Anita Sharma', 'RJ14CD5678'], k)
  }
  assert.equal(customerKindOf('customer_do_received', 'customer'), 'do_received')
  const inv = customerPushText('invoice_done', p)
  assert.equal(inv.route, 'invoices')
  assert.match(inv.body, /Rs 45,600/)
  assert.match(inv.body, /waiting for the DO/)
  const doR = customerPushText('do_received', p)
  assert.match(doR.title, /collect your car/)
  assert.match(doR.body, /Your share: Rs 5,742/)
  assert.match(customerPushText('do_received', { ...ctx, payload: { customer_due: 0 } }).body, /Nothing is due from you/)
  // share not known yet: never say nothing is due
  assert.match(customerPushText('do_received', { ...ctx, payload: { customer_due: null } }).body, /advisor will tell you/)
  assert.equal(buildCustomerParams('do_received', { ...ctx, payload: {} })![2], 'Aapko kitna dena hai, yeh advisor batayenge.')
  for (const k of Object.keys(CUSTOMER_TEMPLATES) as CustomerKind[]) {
    const t = customerPushText(k, ctx)
    assert.ok(t.title.length > 3 && t.title.length <= 120 && t.body.length <= 240, k)
    assert.ok(['tracker', 'invoices', 'estimate'].includes(t.route), k)
  }
})

check('approval copy reading is cleaned', () => {
  const r = cleanReadResult({
    document_type: 'approval', insurer: '  ICICI  Lombard ', claim_no: 'CLM/123-45', approved_amount: '61,234',
    excess_amount: -5, labour_amount: 'n/a',
    lines: [{ description: 'Bumper front', kind: 'part', action: 'replace', amount: '8,000' }, { description: '' }, { description: 'Paint bumper', kind: 'paint' },
            { description: 'Odd', kind: 'sticker', action: 'glue', amount: 'x' }],
  })
  assert.equal(r.insurer, 'ICICI Lombard')
  assert.equal(r.approved_amount, 61234)
  assert.equal(r.excess_amount, null)
  assert.equal(r.labour_amount, null)
  assert.equal(r.lines.length, 3)
  assert.deepEqual(r.lines[0], { description: 'Bumper front', kind: 'part', action: 'replace', amount: 8000 })
  assert.deepEqual(r.lines[2], { description: 'Odd', kind: 'part', action: null, amount: null })
  assert.equal(cleanReadResult('garbage').document_type, 'other')
  assert.deepEqual(cleanReadResult(null).lines, [])
})

check('reading cross-checks and file types', () => {
  assert.equal(sameRef('CLM/123-45', 'clm12345'), true)
  assert.equal(sameRef('RJ14CD5678', 'RJ 14 CD 5679'), false)
  assert.equal(sameRef(null, 'x'), null)
  assert.equal(contentPartFor('image/jpeg', 'AAA')?.type, 'image_url')
  assert.equal(contentPartFor('application/pdf', 'AAA')?.type, 'file')
  assert.equal(contentPartFor('text/plain', 'AAA'), null)
})

check('floor v2 alerts: wording (DBL-0211)', () => {
  assert.deepEqual(teamAlertText('floor_waiting_team', 5, { used_minutes: 270, limit_minutes: 240, next: 'Next: pick the floor incharge' }), {
    title: 'Waiting for a team past 4h', detail: 'On the floor 4h 30m with no team. Next: pick the floor incharge',
  })
  assert.deepEqual(teamAlertText('floor_job_overdue', 5, { job: 'painting', job_label: 'Painting', people: 'MUKESH REGAR', used_minutes: 630, limit_minutes: 600 }), {
    title: 'Overdue: painting', detail: 'MUKESH REGAR. 10h 30m used, limit 10h.',
  })
  assert.equal(teamAlertText('floor_job_overdue', 5, { job: 'fitting', repeat: true }).title, 'Still overdue: fitting & electrical')
  assert.equal(teamAlertText('floor_job_overdue', 5, { job: 'rubbing' }).detail, 'No one on it.')
  assert.deepEqual(teamAlertText('floor_your_turn', 5, { job: 'painting', job_label: 'Painting' }), {
    title: 'Your turn: painting', detail: 'The job before is done. You can start now.',
  })
  assert.equal(teamAlertText('floor_your_turn', 5, { job: 'denting', first_job: true }).detail, 'You can start now.')
  assert.equal(teamAlertText('floor_your_turn', 5, { job: 'painting', redo: true }).detail, 'QC sent the car back. Please redo your part.')
  assert.deepEqual(teamAlertText('qc_fail', 5, { defect: 'orange_peel', back_to: 'painting', note: 'Bonnet' }), {
    title: 'QC failed: orange peel', detail: 'Back to painting. Bonnet',
  })
  assert.deepEqual(teamAlertText('floor_exception', 5, { reason: 'Customer took the car back', by: 'Ritu' }), {
    title: 'Manager exception: floor done without all jobs', detail: 'Reason: Customer took the car back. By Ritu',
  })
  assert.equal(teamAlertText('on_hold', 5, { reason: 'paint_booth' }).detail, 'Paint booth busy')
  assert.equal(workingTime(90), '1h 30m')
  assert.equal(workingTime(3000), '5d')
  assert.equal(workingTime(null), null)
})

check('floor v2 alerts: tap opens the right app screen; one worker uses the team channels', () => {
  assert.equal(pushScreenFor('floor_your_turn'), 'bodyshop-my-jobs')
  assert.equal(pushScreenFor('floor_waiting_team'), 'bodyshop-floor-team')
  assert.equal(pushScreenFor('floor_job_overdue'), 'bodyshop-floor')
  assert.equal(pushScreenFor('qc_fail'), 'bodyshop-floor')
  assert.equal(pushScreenFor('overdue'), 'bodyshop-repair-card')
  assert.equal(pushScreenFor('morning_summary'), 'bodyshop-repair')
  const sw = { whatsappEnabled: true, alertsApp: true, alertsWhatsapp: true, customerMessages: {} }
  assert.deepEqual(channelsFor({ recipients: 'employee:PNT6', alert_type: 'floor_your_turn' }, sw), { push: true, whatsapp: true, reason: null })
  assert.equal(channelsFor({ recipients: 'employee:PNT6', alert_type: 'floor_your_turn' }, { ...sw, alertsApp: false, alertsWhatsapp: false }).reason, 'alerts_off')
})

console.log(`\n${n} checks passed`)
