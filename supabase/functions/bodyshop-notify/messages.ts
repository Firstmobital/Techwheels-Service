/**
 * bodyshop-notify/messages.ts — pure message rules for the Repair Tracker sender (redesign phase 7).
 * No Deno / network imports, so scripts/bodyshop-notify.harness.ts can test it with tsx.
 * Template names and {{n}} order must match the DBL-0208 seed
 * (supabase/migrations/20261219140000_bodyshop_steps_v1_automation.sql), DBL-0263 and DBL-0269 (bodyshop_reinspection_v1).
 */

export type CustomerKind =
  | 'received' | 'estimate' | 'approved' | 'work_started' | 'promised_changed' | 'ready'
  // DBL-0263: a message at every step
  | 'estimate_started' | 'insurer_informed' | 'survey' | 'invoice_started' | 'invoice_done' | 'do_received' | 'delivered'
  // DBL-0269: step 6 is re-inspection (insurance), before the invoice
  | 'reinspection'

export const CUSTOMER_TEMPLATES: Record<CustomerKind, string> = {
  received: 'bodyshop_car_received_v1',
  estimate: 'bodyshop_estimate_ready_v1',
  approved: 'bodyshop_insurance_approved_v1',
  work_started: 'bodyshop_work_started_v1',
  promised_changed: 'bodyshop_promised_changed_v1',
  ready: 'bodyshop_car_ready_v1',
  estimate_started: 'bodyshop_estimate_started_v1',
  insurer_informed: 'bodyshop_insurer_informed_v1',
  survey: 'bodyshop_survey_v1',
  reinspection: 'bodyshop_reinspection_v1',
  invoice_started: 'bodyshop_repair_done_v1',
  invoice_done: 'bodyshop_invoice_done_v1',
  do_received: 'bodyshop_do_received_v1',
  delivered: 'bodyshop_car_delivered_v1',
}
export const TEAM_TEMPLATE = 'bodyshop_team_alert_v1'
export const SUMMARY_TEMPLATE = 'bodyshop_morning_summary_v1'
export const ALL_TEMPLATES: readonly string[] = [...Object.values(CUSTOMER_TEMPLATES), TEAM_TEMPLATE, SUMMARY_TEMPLATE]

export const STEP_LABELS: Record<number, string> = {
  1: 'Receive the car',
  2: 'Estimate',
  3: 'Tell the insurance company',
  4: 'Survey & approval',
  5: 'Repair on the floor',
  6: 'Re-inspection',
  7: 'Make the invoice',
  8: 'Delivery order (DO)',
  9: 'Collect payment & deliver',
}

const HOLD_LABELS: Record<string, string> = {
  parts: 'Waiting for parts',
  insurance_approval: 'Waiting for insurance approval',
  customer_approval: 'Waiting for customer approval',
  surveyor: 'Waiting for surveyor',
  payment: 'Waiting for payment',
  paint_booth: 'Paint booth busy',
  colour_mismatch: 'Colour mismatch',
  other: 'Other',
}

const QC_DEFECT_LABELS: Record<string, string> = {
  colour_mismatch: 'colour mismatch',
  dust: 'dust',
  orange_peel: 'orange peel',
  runs_sags: 'runs / sags',
  denting_finish: 'denting finish',
  fitting_gap: 'fitting gap',
  other: 'other',
}

const FLOOR_JOB_LABELS: Record<string, string> = {
  denting: 'Denting',
  painting: 'Painting',
  rubbing: 'Rubbing & polish',
  fitting: 'Fitting & electrical',
  qc: 'Quality check',
}

/** Working minutes as "4h", "10h 30m"; days ("2d 3h", a working day is 10 h) from two working days up. */
export function workingTime(minutes: unknown, dayMinutes = 600): string | null {
  const v = Number(minutes)
  if (minutes == null || !Number.isFinite(v)) return null
  const m = Math.max(0, Math.floor(v))
  const mm = m % 60
  if (m >= 2 * dayMinutes) {
    const d = Math.floor(m / dayMinutes)
    const h = Math.floor((m % dayMinutes) / 60)
    return h ? `${d}d ${h}h` : `${d}d`
  }
  const h = Math.floor(m / 60)
  if (h) return mm ? `${h}h ${mm}m` : `${h}h`
  return `${mm}m`
}

/** Which app screen a team alert opens when tapped. */
export function pushScreenFor(alertType: string): string {
  if (alertType === 'morning_summary') return 'bodyshop-repair'
  if (alertType === 'floor_your_turn') return 'bodyshop-my-jobs'
  if (alertType === 'floor_waiting_team') return 'bodyshop-floor-team'
  if (alertType.startsWith('floor_') || alertType === 'qc_fail') return 'bodyshop-floor'
  return 'bodyshop-repair-card'
}

/** alert_type of a queued customer message → its kind (null for team alerts). */
export function customerKindOf(alertType: string, recipients: string): CustomerKind | null {
  if (recipients !== 'customer') return null
  if (alertType === 'promised_changed') return 'promised_changed'
  const k = alertType.startsWith('customer_') ? alertType.slice('customer_'.length) : ''
  return k in CUSTOMER_TEMPLATES ? (k as CustomerKind) : null
}

/** Meta template parameter: single line, trimmed, max 1024, never empty. */
export function metaParam(value: string | number | null | undefined, fallback = '-'): string {
  const cleaned = String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 1024)
  return cleaned || fallback
}

/** Indian mobile -> '91XXXXXXXXXX' for the Meta API, or null. */
export function toWhatsAppTo(mobile: string | null | undefined): string | null {
  const digits = String(mobile ?? '').replace(/\D/g, '')
  if (!digits) return null
  let local10 = digits
  if (digits.length === 12 && digits.startsWith('91')) local10 = digits.slice(2)
  else if (digits.length === 11 && digits.startsWith('0')) local10 = digits.slice(1)
  if (local10.length !== 10 || !/^[6-9]/.test(local10)) return null
  return `91${local10}`
}

export function displayPhone(mobile: string | null | undefined): string | null {
  const to = toWhatsAppTo(mobile)
  return to ? to.slice(2) : null
}

/** 4200 -> "4,200" (Indian grouping, no decimals unless needed). */
export function formatInr(n: number | string | null | undefined): string | null {
  if (n == null || n === '') return null
  const v = Number(n)
  if (!Number.isFinite(v)) return null
  return new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(v)
}

/** "18 Dec 2026" in IST, or null. */
export function formatIstDate(iso: string | null | undefined): string | null {
  if (!iso) return null
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return null
  return new Date(t).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' })
}

/** "12 Dec, 3:00 pm" in IST, or null. */
export function formatIstDateTime(iso: string | null | undefined): string | null {
  if (!iso) return null
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return null
  return new Date(t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
}

export type CustomerContext = {
  customerName: string | null
  regNumber: string | null
  jobCardNo: string | null
  advisorName: string | null
  advisorPhone: string | null
  /** Service centre number used when the advisor has no valid mobile. */
  fallbackPhone: string | null
  promisedAt: string | null
  payload: Record<string, unknown>
}

/** Body parameters {{1}}..{{n}} for a customer template, in order. Null when a must-have value is missing. */
export function buildCustomerParams(kind: CustomerKind, ctx: CustomerContext): string[] | null {
  const customer = metaParam(ctx.customerName, 'Customer')
  const reg = metaParam(ctx.regNumber, 'aapki gaadi')
  const advisor = metaParam(ctx.advisorName, 'service advisor')
  const phone = metaParam(displayPhone(ctx.advisorPhone) ?? displayPhone(ctx.fallbackPhone) ?? ctx.fallbackPhone, 'service centre')
  const p = ctx.payload ?? {}
  switch (kind) {
    case 'received':
      return [customer, reg, metaParam(ctx.jobCardNo), advisor, phone]
    case 'estimate': {
      const amount = formatInr(p.amount as number | string | null)
      return amount ? [customer, reg, amount, advisor, phone] : null
    }
    case 'approved': {
      const share = formatInr(p.customer_share as number | string | null)
      return [customer, reg, share ?? 'advisor batayenge']
    }
    case 'work_started':
      return [customer, reg, metaParam(formatIstDate(ctx.promisedAt), 'advisor batayenge')]
    case 'promised_changed': {
      const when = formatIstDate((p.new_at as string) ?? null)
      return when ? [customer, reg, when, metaParam(p.reason as string, 'Kaam mein samay lag raha hai')] : null
    }
    case 'ready':
      return [customer, reg, advisor, phone]
    case 'estimate_started':
      return [customer, reg, advisor, phone]
    case 'insurer_informed':
    case 'survey':
    case 'reinspection':
    case 'invoice_started':
    case 'delivered':
      return [customer, reg]
    case 'invoice_done': {
      const amount = formatInr(p.invoice_amount as number | string | null)
      return [customer, reg, amount ? `Rs ${amount}` : 'advisor se poochhein']
    }
    case 'do_received':
      return [customer, reg, doReceivedShareLine(p.customer_due), advisor, phone]
  }
}

/** {{3}} of "DO received": what the customer still pays. */
export function doReceivedShareLine(due: unknown): string {
  const v = due === null || due === undefined || due === '' ? NaN : Number(due)
  if (!Number.isFinite(v)) return 'Aapko kitna dena hai, yeh advisor batayenge.'
  const amount = v > 0 ? formatInr(v) : null
  return amount ? `Aapka hissa: Rs ${amount}` : 'Aapki taraf se koi rakam baki nahi hai.'
}

export type CustomerPush = { title: string; body: string; route: 'tracker' | 'invoices' | 'estimate' }

/** App notification for a customer message (sent to the customer app, opens that car). */
export function customerPushText(kind: CustomerKind, ctx: CustomerContext): CustomerPush {
  const reg = metaParam(ctx.regNumber, 'Your car')
  const p = ctx.payload ?? {}
  const promised = formatIstDate(ctx.promisedAt)
  switch (kind) {
    case 'received':
      return { title: 'Car received', body: `${reg} is at our bodyshop.${ctx.jobCardNo ? ` Job card ${metaParam(ctx.jobCardNo)}.` : ''} We will update you at every step.`, route: 'tracker' }
    case 'estimate_started':
      return { title: 'Estimate in progress', body: `${reg} has been checked. We are making the repair estimate.`, route: 'tracker' }
    case 'estimate': {
      const amount = formatInr(p.amount as number | string | null)
      return { title: 'Estimate ready', body: `Repair estimate for ${reg}${amount ? `: Rs ${amount}` : ''}. Please approve so work can start.`, route: 'estimate' }
    }
    case 'insurer_informed':
      return { title: 'Insurance company informed', body: `Your insurance company has been told about the claim for ${reg}. Now waiting for the surveyor.`, route: 'tracker' }
    case 'survey':
      return { title: 'Survey and approval', body: `Survey and insurance approval for ${reg} are in progress. Repair starts once approved.`, route: 'tracker' }
    case 'approved': {
      const share = formatInr(p.customer_share as number | string | null)
      return { title: 'Insurance approved', body: `Insurance has approved the repair of ${reg}.${share ? ` Your expected share: Rs ${share}.` : ''}`, route: 'tracker' }
    }
    case 'work_started':
      return { title: 'Repair started', body: `Work on ${reg} has started.${promised ? ` Expected delivery: ${promised}.` : ''}`, route: 'tracker' }
    case 'promised_changed': {
      const when = formatIstDate((p.new_at as string) ?? null)
      return { title: 'Delivery date changed', body: `New delivery date for ${reg}${when ? `: ${when}` : ''}.`, route: 'tracker' }
    }
    case 'reinspection':
      return { title: 'Repair done', body: `Repair of ${reg} is complete. The insurance surveyor will now re-inspect the car, then the invoice is made.`, route: 'tracker' }
    case 'invoice_started':
      return { title: 'Repair done', body: `Repair of ${reg} is complete. We are making the invoice.`, route: 'tracker' }
    case 'invoice_done': {
      const amount = formatInr(p.invoice_amount as number | string | null)
      return { title: 'Invoice done', body: `Invoice for ${reg} is done${amount ? ` (Rs ${amount})` : ''}. Now waiting for the DO from your insurance company.`, route: 'invoices' }
    }
    case 'do_received': {
      const raw = p.customer_due
      const v = raw === null || raw === undefined || raw === '' ? NaN : Number(raw)
      const share = !Number.isFinite(v) ? 'Your advisor will tell you the amount to pay.'
        : v > 0 ? `Your share: Rs ${formatInr(v)}.` : 'Nothing is due from you.'
      return {
        title: 'DO received: collect your car',
        body: `The DO for ${reg} has come from your insurance company. ${share} You can collect your car; please bring the original RC.`,
        route: 'tracker',
      }
    }
    case 'ready':
      return { title: 'Your car is ready', body: `${reg} is ready. Contact your advisor for payment and delivery; please bring the original RC.`, route: 'tracker' }
    case 'delivered':
      return { title: 'Car delivered', body: `${reg} has been delivered. Thank you for choosing Techwheels.`, route: 'tracker' }
  }
}

export type TeamAlert = { title: string; detail: string }

/** Short text for a team alert (push title/body and the WhatsApp {{2}} / {{5}}). */
export function teamAlertText(alertType: string, step: number | null, payload: Record<string, unknown>): TeamAlert {
  const p = payload ?? {}
  const stepText = step ? `step ${step} ${STEP_LABELS[step] ?? ''}`.trim() : ''
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
  switch (alertType) {
    case 'overdue': {
      const label = str(p.step_label) ?? (step ? STEP_LABELS[step] : null)
      const due = formatIstDateTime(str(p.due_at))
      return {
        title: `${p.repeat ? 'Still overdue' : 'Overdue'}${step ? ` at step ${step}` : ''}${label ? ` ${label}` : ''}`,
        detail: [due ? `Due ${due}.` : null, str(p.owner) ? `Owner: ${str(p.owner)}` : null].filter(Boolean).join(' ') || 'Past its time limit.',
      }
    }
    case 'moved_back':
      return {
        title: `Moved back to step ${p.to_step ?? step ?? ''}`.trim(),
        detail: str(p.reason) ? `Reason: ${str(p.reason)}` : 'Moved back a step.',
      }
    case 'on_hold': {
      const why = str(p.problem_label) ?? HOLD_LABELS[String(p.reason ?? '')] ?? 'On hold'
      return { title: `On hold${stepText ? ` at ${stepText}` : ''}`, detail: [why, str(p.note)].filter(Boolean).join(': ') }
    }
    case 'hold_cleared':
      return { title: 'Hold ended', detail: stepText ? `Back to work at ${stepText}.` : 'Back to work.' }
    case 'extra_damage':
      return { title: 'Extra damage found', detail: str(p.note) ? `${str(p.note)}. Needs approval.` : 'Needs approval.' }
    case 'floor_waiting_team': {
      const used = workingTime(p.used_minutes)
      const limit = workingTime(p.limit_minutes)
      return {
        title: `Waiting for a team${limit ? ` past ${limit}` : ''}`,
        detail: [used ? `On the floor ${used} with no team.` : null, str(p.next)].filter(Boolean).join(' ') || 'Pick the team.',
      }
    }
    case 'floor_job_overdue': {
      const job = str(p.job_label) ?? FLOOR_JOB_LABELS[String(p.job ?? '')] ?? 'Floor job'
      const used = workingTime(p.used_minutes)
      const limit = workingTime(p.limit_minutes)
      return {
        title: `${p.repeat ? 'Still overdue' : 'Overdue'}: ${job.toLowerCase()}`,
        detail: [str(p.people) ? `${str(p.people)}.` : 'No one on it.', used && limit ? `${used} used, limit ${limit}.` : null]
          .filter(Boolean).join(' '),
      }
    }
    case 'floor_your_turn': {
      const job = (str(p.job_label) ?? FLOOR_JOB_LABELS[String(p.job ?? '')] ?? 'your job').toLowerCase()
      return {
        title: `Your turn: ${job}`,
        detail: p.redo ? 'QC sent the car back. Please redo your part.'
          : p.first_job ? 'You can start now.' : 'The job before is done. You can start now.',
      }
    }
    case 'qc_fail': {
      const defect = QC_DEFECT_LABELS[String(p.defect ?? '')] ?? 'defect'
      const back = FLOOR_JOB_LABELS[String(p.back_to ?? '')]
      return {
        title: `QC failed: ${defect}`,
        detail: [back ? `Back to ${back.toLowerCase()}.` : null, str(p.note)].filter(Boolean).join(' ') || 'Car sent back for rework.',
      }
    }
    case 'floor_exception':
      return {
        title: 'Manager exception: floor done without all jobs',
        detail: [str(p.reason) ? `Reason: ${str(p.reason)}` : null, str(p.by) ? `By ${str(p.by)}` : null].filter(Boolean).join('. ') || 'See Manager control.',
      }
    case 'data_problem':
      return { title: 'Data problem', detail: str(p.detail) ?? str(p.note) ?? 'Check the car screen.' }
    default:
      return { title: alertType.replace(/_/g, ' '), detail: stepText || 'See the Repair Tracker.' }
  }
}

export type MorningCounts = {
  active?: number
  overdue?: number
  due_soon?: number
  on_hold?: number
  ready?: number
  promised_today?: number
  data_problems?: number | null
  date?: string
}

/** WhatsApp {{2}}..{{9}} of the morning summary (recipient name is {{1}}). */
export function morningSummaryParams(c: MorningCounts): string[] {
  const n = (v: number | null | undefined) => String(Number.isFinite(Number(v)) && v != null ? Number(v) : 0)
  return [
    metaParam(c.date, 'today'),
    n(c.active),
    n(c.overdue),
    n(c.due_soon),
    n(c.on_hold),
    n(c.ready),
    n(c.promised_today),
    c.data_problems == null ? '-' : n(c.data_problems),
  ]
}

/** Push text of the morning summary. */
export function morningSummaryPush(c: MorningCounts): TeamAlert {
  const p = morningSummaryParams(c)
  return {
    title: `Bodyshop, ${p[0]}`,
    detail: `${p[1]} cars · ${p[2]} overdue · ${p[3]} due soon · ${p[4]} on hold · ${p[5]} ready`,
  }
}

/** First name for "Namaste {{1}}". */
export function firstName(name: string | null | undefined): string {
  const t = metaParam(name, 'Team')
  return t.split(' ')[0] || 'Team'
}

/** Template body with {{n}} filled in (for the WhatsApp inbox log). */
export function renderTemplateBody(bodyText: string, params: readonly string[]): string {
  return bodyText.replace(/\{\{(\d+)\}\}/g, (m, n: string) => params[Number(n) - 1] ?? m)
}

/** Highest {{n}} in a template body (must equal the parameter count Meta expects). */
export function templateParamCount(bodyText: string): number {
  let max = 0
  for (const m of bodyText.matchAll(/\{\{(\d+)\}\}/g)) max = Math.max(max, Number(m[1]))
  return max
}

/** Which channels a queued row may use, from the switches. */
export function channelsFor(
  row: { recipients: string; alert_type: string },
  sw: { whatsappEnabled: boolean; alertsApp: boolean; alertsWhatsapp: boolean; customerMessages: Record<string, unknown> },
): { push: boolean; whatsapp: boolean; reason: string | null } {
  const kind = customerKindOf(row.alert_type, row.recipients)
  if (row.recipients === 'customer') {
    if (!kind) return { push: false, whatsapp: false, reason: 'unknown_message' }
    if (sw.customerMessages?.[kind] === false) return { push: false, whatsapp: false, reason: 'switched_off' }
    // DBL-0263: the customer app notification always goes; WhatsApp when sending is on
    return { push: true, whatsapp: sw.whatsappEnabled, reason: null }
  }
  const push = sw.alertsApp
  const whatsapp = sw.whatsappEnabled && sw.alertsWhatsapp
  return { push, whatsapp, reason: push || whatsapp ? null : 'alerts_off' }
}
