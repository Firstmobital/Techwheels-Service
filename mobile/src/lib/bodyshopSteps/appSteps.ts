/**
 * Repair Tracker (9 steps) — app logic shared by the "Receive a car" and "My jobs today" screens.
 * Mirrors the web rules in src/lib/bodyshopSteps (job card format, legacy customer_type sync).
 * Pure functions only, so they can be unit-tested.
 */

export type PaymentType = 'insurance' | 'cash' | 'foc'
export type CustomerGroup = 'individual' | 'firm'

export const STEP_NAMES: Record<number, string> = {
  1: 'Receive the car',
  2: 'Make the estimate',
  3: 'Tell the insurance company',
  4: 'Survey & approval',
  5: 'Repair on the floor',
  6: 'Re-inspection',
  7: 'Make the invoice',
  8: 'Delivery order (DO)',
  9: 'Collect payment & deliver',
}

/** Steps only insurance cars go through; cash / FOC skip them (DBL-0269: re-inspection is step 6). */
export const INSURANCE_ONLY_STEPS: readonly number[] = [3, 4, 6, 8]

/** Steps every car goes through, whatever the payment type. */
export const CORE_STEPS: readonly number[] = [1, 2, 5, 7, 9]

/** Next step for this payment type (cash / FOC skip 3, 4, 6 and 8). */
export function nextStep(step: number, paymentType: PaymentType | null | undefined): number | null {
  const skip = paymentType === 'cash' || paymentType === 'foc' ? INSURANCE_ONLY_STEPS : []
  for (let s = step + 1; s <= 9; s++) if (!skip.includes(s)) return s
  return null
}

// ── receive photos ──────────────────────────────────────────────────────────
export type IntakeSlot = { id: string; label: string; required: boolean }

/** The 8 photos asked for at receiving (file names carry the slot id so the app can tick them). */
export const INTAKE_SLOTS: IntakeSlot[] = [
  { id: 'front', label: 'Front', required: true },
  { id: 'back', label: 'Back', required: true },
  { id: 'left', label: 'Left', required: true },
  { id: 'right', label: 'Right', required: true },
  { id: 'odometer', label: 'Odometer', required: true },
  { id: 'damage1', label: 'Damage 1', required: true },
  { id: 'damage2', label: 'Damage 2', required: true },
  { id: 'chassis', label: 'Chassis no.', required: true },
]

export function intakeFileName(slotId: string, now = Date.now()): string {
  return `intake_${slotId}_${now}.jpg`
}

/** Slot of an uploaded intake photo, from its file name (photos from the web have none). */
export function intakeSlotOf(fileName: string | null | undefined): string | null {
  const m = /(?:^|[_/])intake_([a-z0-9]+)_/i.exec(String(fileName ?? ''))
  if (!m) return null
  const id = m[1].toLowerCase()
  return INTAKE_SLOTS.some((s) => s.id === id) ? id : null
}

export function intakeSlotsDone(fileNames: (string | null | undefined)[]): Set<string> {
  const out = new Set<string>()
  for (const f of fileNames) {
    const s = intakeSlotOf(f)
    if (s) out.add(s)
  }
  return out
}

// ── data checks (same as web) ───────────────────────────────────────────────
export const JOB_CARD_RE = /^JC-MBTPLT-JP[12]-\d{4}-\d{6}$/

export function normaliseJobCardNo(value: string): string {
  return value.trim().toUpperCase().replace(/\s+/g, '')
}

export function isJobCardNoOk(value: string | null | undefined): boolean {
  return JOB_CARD_RE.test(normaliseJobCardNo(String(value ?? '')))
}

export function legacyCustomerType(
  paymentType: PaymentType | null | undefined,
  customerGroup: CustomerGroup | null | undefined,
): 'individual' | 'firm' | 'cash' | 'foc' | null {
  if (paymentType === 'cash' || paymentType === 'foc') return paymentType
  if (paymentType === 'insurance') return customerGroup ?? null
  return null
}

/** "98XXXXXX20" — enough to recognise the number on screen without showing it whole. */
export function maskPhone(phone: string | null | undefined): string {
  const d = String(phone ?? '').replace(/\D/g, '')
  if (d.length < 6) return d
  const last10 = d.slice(-10)
  return `${last10.slice(0, 2)}${'X'.repeat(Math.max(0, last10.length - 4))}${last10.slice(-2)}`
}

// ── what is left ─────────────────────────────────────────────────────────────
export type MissingItem = { key: string; label: string }

const SHORT_LABELS: Record<string, string> = {
  receive_photos: 'photos',
  before_photos: 'before-photos',
  claim_form: 'claim form',
  job_card_no: 'job card no.',
  customer_group: 'customer group',
  payment_type: 'payment type',
  promised_delivery: 'promised date',
}

/** "Left: 2 photos, job card no." — the footer line of a step screen. */
export function leftSummary(missing: MissingItem[], photosLeft?: number): string {
  if (!missing.length) return 'All done. You can move the car on.'
  const parts = missing.map((m) => {
    if (m.key === 'receive_photos' && photosLeft && photosLeft > 0) return `${photosLeft} photo${photosLeft === 1 ? '' : 's'}`
    return SHORT_LABELS[m.key] ?? m.label.toLowerCase()
  })
  return `Left: ${parts.join(', ')}`
}

// ── clock ───────────────────────────────────────────────────────────────────
/** Working-time duration as "1h 40m" / "2d 3h" (one working day = dayMinutes, default 600). */
export function formatWorkingMinutes(minutes: number, dayMinutes = 600): string {
  const m = Math.max(0, Math.floor(minutes))
  const d = Math.floor(m / dayMinutes)
  const h = Math.floor((m % dayMinutes) / 60)
  const mm = m % 60
  if (d) return h ? `${d}d ${h}h` : `${d}d`
  if (h) return mm ? `${h}h ${mm}m` : `${h}h`
  return `${mm}m`
}

/** Plain clock duration, for "3h 10m" since a floor job started. */
export function formatClockMinutes(minutes: number): string {
  const m = Math.max(0, Math.floor(minutes))
  const h = Math.floor(m / 60)
  const mm = m % 60
  if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h`
  if (h) return mm ? `${h}h ${mm}m` : `${h}h`
  return `${mm}m`
}

export type StepStatus = 'on_time' | 'due_soon' | 'overdue'

// ── floor jobs ──────────────────────────────────────────────────────────────
export type FloorJobState = 'ready' | 'in_progress' | 'waiting' | 'done'

export type MyFloorJob = {
  assignment_id: number
  repair_card_id: number | null
  job_card_number: string
  floor_role: 'DENTOR' | 'DENTOR_HELPER' | 'PAINTER' | 'PAINTER_HELPER' | 'TECHNICIAN' | 'FITTING_HELPER' | 'RUBBING'
  role_label: string
  state: FloorJobState
  waiting_for: string | null
  waiting_for_name: string | null
  started_at: string | null
  assigned_at: string | null
  done_at: string | null
  reg_number: string | null
  customer_name: string | null
  payment_type: PaymentType | null
  bodyshop_floor: string | null
  step: number | null
  step_status: StepStatus | null
  hold_reason_code: string | null
  hold_note: string | null
  promised_delivery_at: string | null
  /** Extra worker on this job (DBL-0230): adds photos; the main worker starts it and marks it Done. Set by the app. */
  is_extra?: boolean
}

export type ChipTone = 'late' | 'warn' | 'ok' | 'info' | 'muted'

const JOB_OF_ROLE_LABEL: Record<string, string> = {
  denter: 'denting',
  'denter helper': 'denting',
  dentor: 'denting',
  'dentor helper': 'denting',
  painter: 'painting',
  'painter helper': 'painting',
  technician: 'fitting & electrical',
  'fitting helper': 'fitting & electrical',
  rubbing: 'rubbing & polish',
}

/** The job a worker is waiting for, from the role label the server sends ("Denter" → "denting"). */
export function waitingForJob(waitingFor: string | null | undefined): string {
  const key = String(waitingFor ?? '').trim().toLowerCase()
  if (!key) return 'the job before'
  return JOB_OF_ROLE_LABEL[key] ?? key
}

/** The chip on a job card: overdue / due soon win, then on hold, then the job's own state. */
export function floorJobChip(j: Pick<MyFloorJob, 'state' | 'step_status' | 'hold_reason_code' | 'waiting_for'> & { is_extra?: boolean }): { label: string; tone: ChipTone } {
  if (j.state === 'done') return { label: 'Done', tone: 'ok' }
  if (j.hold_reason_code) return { label: 'On hold', tone: 'warn' }
  if (j.is_extra && j.state === 'waiting') return { label: 'Waiting for main worker', tone: 'muted' }
  if (j.state === 'waiting') return { label: `Waiting for ${waitingForJob(j.waiting_for)}`, tone: 'muted' }
  if (j.step_status === 'overdue') return { label: 'Overdue', tone: 'late' }
  if (j.step_status === 'due_soon') return { label: 'Due soon', tone: 'warn' }
  if (j.state === 'in_progress') return { label: 'In progress', tone: 'info' }
  return { label: 'Ready for you', tone: 'ok' }
}

const ROLE_WORK: Record<MyFloorJob['floor_role'], string> = {
  DENTOR: 'Denting',
  DENTOR_HELPER: 'Denting (helper)',
  PAINTER: 'Painting',
  PAINTER_HELPER: 'Painting (helper)',
  TECHNICIAN: 'Fitting & electrical',
  FITTING_HELPER: 'Fitting & electrical (helper)',
  RUBBING: 'Rubbing & polish',
}

export function floorJobTitle(j: Pick<MyFloorJob, 'floor_role'>): string {
  return ROLE_WORK[j.floor_role] ?? 'Floor work'
}

/** Second line: "Started 2:00 pm · 3h 10m" / "Starts after denting (Mahesh)" / "Assigned 11 Dec". */
export function floorJobLine(
  j: Pick<MyFloorJob, 'state' | 'started_at' | 'assigned_at' | 'waiting_for' | 'waiting_for_name' | 'done_at' | 'payment_type'> & { is_extra?: boolean },
  now = new Date(),
): string {
  const kind = j.payment_type === 'foc' ? 'FOC job' : j.payment_type === 'cash' ? 'Cash job' : null
  let line: string
  if (j.state === 'done') line = j.done_at ? `Finished ${istTime(j.done_at)}` : 'Finished'
  else if (j.state === 'waiting' && j.is_extra) {
    line = j.waiting_for_name ? `Extra worker · starts when ${j.waiting_for_name} starts` : 'Extra worker · starts when the main worker starts'
  } else if (j.state === 'waiting') {
    const job = waitingForJob(j.waiting_for)
    line = j.waiting_for_name ? `Starts after ${job} (${j.waiting_for_name})` : `Starts after ${job}`
  } else if (j.state === 'in_progress' && j.started_at) {
    line = `Started ${istTime(j.started_at)} · ${formatClockMinutes((now.getTime() - new Date(j.started_at).getTime()) / 60000)}`
  } else if (j.state === 'in_progress') line = 'In progress'
  else line = j.assigned_at ? `Assigned ${istDayTime(j.assigned_at, now)}` : 'Ready to start'
  return kind ? `${kind} · ${line}` : line
}

export function floorJobCounts(jobs: Pick<MyFloorJob, 'state' | 'step_status'>[]): { open: number; dueSoon: number; overdue: number } {
  const open = jobs.filter((j) => j.state !== 'done')
  return {
    open: open.length,
    dueSoon: open.filter((j) => j.step_status === 'due_soon').length,
    overdue: open.filter((j) => j.step_status === 'overdue').length,
  }
}

export const FLOOR_PROBLEMS: { value: 'need_part' | 'extra_damage' | 'colour' | 'booth' | 'other'; label: string }[] = [
  { value: 'need_part', label: 'Need a part' },
  { value: 'extra_damage', label: 'Found extra damage' },
  { value: 'colour', label: 'Colour not matching' },
  { value: 'booth', label: 'Booth not free' },
  { value: 'other', label: 'Other' },
]

// ── IST formatting (devices may not be on IST) ─────────────────────────────
const IST_MS = 330 * 60_000
function ist(d: string | Date): Date {
  return new Date(new Date(d).getTime() + IST_MS)
}
export function istTime(iso: string | Date): string {
  const d = ist(iso)
  const h = d.getUTCHours()
  const m = d.getUTCMinutes()
  const h12 = h % 12 || 12
  return `${h12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export function istDate(iso: string | Date): string {
  const d = ist(iso)
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`
}
function istDayTime(iso: string, now: Date): string {
  return ist(iso).toISOString().slice(0, 10) === ist(now).toISOString().slice(0, 10) ? istTime(iso) : istDate(iso)
}
