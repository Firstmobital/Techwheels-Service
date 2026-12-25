/**
 * Bodyshop Floor v2 — car-on-floor helpers (one car's jobs table, QC, hold, history wording).
 * Pure module. Visual source: mockup-reference/floor/FloorCar.dc.html.
 */
import { DEFAULT_CALENDAR, formatStepTime, formatWorkingDuration, type WorkCalendar } from '../bodyshopSteps/clock'
import {
  currentJob,
  JOB_WORD,
  jobOf,
  jobPeople,
  personName,
  shortDateTime,
  type FloorJob,
  type FloorJobKey,
  type FloorStatus,
} from './board'

export type FloorWorkKey = 'denting' | 'painting' | 'rubbing' | 'fitting'
// job order since DBL-0238: fitting & electrical before rubbing & polish
export const WORK_KEYS: readonly FloorWorkKey[] = ['denting', 'painting', 'fitting', 'rubbing']

/** Jobs whose helper slot offers "+ Add another helper". Fitting has one helper only. */
export const EXTRA_HELPER_JOBS: readonly FloorWorkKey[] = ['denting', 'painting']

/**
 * Does this job have a helper slot? Fitting's helper slot needs the newer database; an older one
 * sends has_helper false for fitting, and the slot then stays hidden.
 */
export function jobHasHelper(key: FloorWorkKey, j: Pick<FloorJob, 'has_helper'> | undefined): boolean {
  if (!JOB_ROLES[key]?.helper) return false
  return key === 'fitting' ? j?.has_helper === true : true
}

/**
 * Floor role of each job's worker and helper slot (the role name the database uses for the slot).
 * Fitting's helper is FITTING_HELPER: a denter helper picked for fitting & electrical, kept apart from
 * the denting helper (own columns fitting_helper_*). The picker lists come from SLOT_PROFILES.
 */
export const JOB_ROLES: Record<FloorWorkKey | 'edp' | 'assign', { worker: string; helper?: string }> = {
  assign: { worker: 'FLOOR_INCHARGE' },
  denting: { worker: 'DENTOR', helper: 'DENTOR_HELPER' },
  painting: { worker: 'PAINTER', helper: 'PAINTER_HELPER' },
  rubbing: { worker: 'RUBBING' },
  fitting: { worker: 'TECHNICIAN', helper: 'FITTING_HELPER' },
  edp: { worker: 'EDP' },
}

/** Hold reasons the floor can pick (bodyshop_floor_set_hold). Extra damage has its own box. */
export const FLOOR_HOLD_OPTIONS: readonly { value: string; label: string }[] = [
  { value: 'parts', label: 'Waiting for parts' },
  { value: 'paint_booth', label: 'Paint booth not free' },
  { value: 'colour_mismatch', label: 'Colour not matching' },
  { value: 'insurance_approval', label: 'Waiting for insurance approval' },
  { value: 'customer_approval', label: 'Customer asked to stop / approve' },
  { value: 'surveyor', label: 'Waiting for surveyor' },
  { value: 'other', label: 'Other (write what)' },
]

export const QC_DEFECTS: readonly { value: string; label: string }[] = [
  { value: 'colour_mismatch', label: 'Colour mismatch' },
  { value: 'dust', label: 'Dust' },
  { value: 'orange_peel', label: 'Orange peel' },
  { value: 'runs_sags', label: 'Runs / sags' },
  { value: 'denting_finish', label: 'Denting finish' },
  { value: 'fitting_gap', label: 'Fitting gap' },
  { value: 'other', label: 'Other (write what)' },
]

/** Same default as bodyshop_floor_qc: denting finish → denting, fitting gap → fitting, else painting. */
export function defaultBackTo(defect: string | null | undefined): FloorWorkKey {
  if (defect === 'denting_finish') return 'denting'
  if (defect === 'fitting_gap') return 'fitting'
  return 'painting'
}

/** Jobs a failed QC can send the car back to: the ones that were done. */
export function backToOptions(st: FloorStatus): FloorWorkKey[] {
  return WORK_KEYS.filter((k) => jobOf(st, k)?.status === 'done')
}

/** The open job before this one ("waiting for denting"). */
function previousOpen(st: FloorStatus, j: FloorJob): FloorJob | undefined {
  return st.jobs
    .filter((x) => x.n < j.n && x.key !== 'assign')
    .reverse()
    .find((x) => x.status !== 'done' && x.status !== 'not_needed')
}

export type JobRowText = { status: string; tone: 'info' | 'muted' | 'warn' | 'ok' | 'late'; sub: string | null; time: string; timeSub: string | null }

export function jobRowText(st: FloorStatus, j: FloorJob, cal: WorkCalendar = DEFAULT_CALENDAR, dueSoonPct = 75): JobRowText {
  const limit = j.limit_minutes != null ? `Limit ${formatWorkingDuration(j.limit_minutes, cal)}` : '—'
  switch (j.status) {
    case 'not_needed':
      return {
        status: 'Skipped', tone: 'muted',
        sub: `"${j.not_needed_reason?.trim() || 'no reason given'}"${j.not_needed_by ? ` · ${j.not_needed_by}` : ''}`,
        time: '—', timeSub: null,
      }
    case 'done':
      return {
        status: 'Done', tone: 'ok', sub: j.done_at ? shortDateTime(j.done_at) : null,
        time: j.used_minutes ? `Took ${formatWorkingDuration(j.used_minutes, cal)}` : '—', timeSub: null,
      }
    case 'in_progress':
    case 'on_hold': {
      const timed = j.used_minutes != null && j.limit_minutes != null && j.timing
      const soonAt = j.limit_minutes != null ? Math.round((j.limit_minutes * dueSoonPct) / 100) : null
      return {
        status: j.status === 'on_hold' ? 'On hold' : 'In progress',
        tone: j.status === 'on_hold' ? 'warn' : 'info',
        sub: j.started_at ? `Since ${shortDateTime(j.started_at)}` : null,
        time: timed ? formatStepTime({ usedMinutes: j.used_minutes!, limitMinutes: j.limit_minutes!, status: j.timing! }, cal) : limit,
        timeSub: j.timing === 'on_time' && soonAt != null ? `Due soon at ${formatWorkingDuration(soonAt, cal)}`
          : j.timing === 'due_soon' ? 'Due soon' : j.timing === 'overdue' ? 'Overdue' : null,
      }
    }
    case 'waiting': {
      const prev = previousOpen(st, j)
      const word = prev ? JOB_WORD[prev.key] : 'the job before'
      return { status: j.key === 'qc' ? `After ${word}` : `Waiting for ${word}`, tone: 'muted', sub: null, time: limit, timeSub: null }
    }
    default:
      return { status: 'Not assigned', tone: 'warn', sub: null, time: limit, timeSub: null }
  }
}

/** Header line: "Now: Denting by Ravi Nayak, 5h of 8h. Next: Painting by Bharat Mali." */
export function nowNext(st: FloorStatus, cal: WorkCalendar = DEFAULT_CALENDAR, paymentType?: string | null): { now: string; next: string | null } {
  if (st.floor_done) {
    const noRi = paymentType === 'cash' || paymentType === 'foc'
    return { now: 'Floor work done, passed quality check.', next: noRi ? 'Invoice (Step 7).' : 'Surveyor re-inspection (Step 6), then invoice (Step 7).' }
  }
  const cur = currentJob(st)
  if (!cur || st.current_job === 'assign') {
    return { now: st.incharge ? `Waiting for the team to be picked by ${personName(st.incharge.name)}.` : 'Waiting for a floor incharge.', next: null }
  }
  const who = cur.key === 'qc' ? personName(st.incharge?.name) : jobPeople(cur)
  const time = cur.used_minutes != null && cur.limit_minutes != null && cur.timing
    ? `, ${formatStepTime({ usedMinutes: cur.used_minutes, limitMinutes: cur.limit_minutes, status: cur.timing }, cal)}` : ''
  const now = `${cur.label}${who ? ` by ${who}` : ''}${time}.`
  const after = st.jobs.find((x) => x.n > cur.n && x.key !== 'assign' && x.status !== 'done' && x.status !== 'not_needed')
  if (!after) return { now, next: null }
  const afterWho = after.key === 'qc' ? personName(st.incharge?.name) : jobPeople(after)
  return { now, next: `${after.label}${afterWho ? ` by ${afterWho}` : ''}.` }
}

/** Crew line for the jobs table: "3 workers · 2 jobs not needed · 1 job to assign". */
export function crewSummary(st: FloorStatus): string {
  const { workers, not_needed: nn, to_assign: ta } = st.crew
  const parts = [`${workers} worker${workers === 1 ? '' : 's'}`]
  if (nn) parts.push(`${nn} job${nn === 1 ? '' : 's'} not needed`)
  if (ta) parts.push(`${ta} job${ta === 1 ? '' : 's'} to assign`)
  return parts.join(' · ')
}

export function qcOpen(st: FloorStatus): boolean {
  const qc = jobOf(st, 'qc')
  return !st.floor_done && st.current_job === 'qc' && qc?.status === 'in_progress'
}

/**
 * DBL-0304: QC Pass needs a person's name in "5. EDP (estimate update)". "Not needed" does not count.
 * The database refuses the pass too (bodyshop_repair_cards_qc_pass_needs_edp_trg).
 */
export function edpNamed(st: Pick<FloorStatus, 'edp'>): boolean {
  const s = st.edp?.status
  return (s === 'in_progress' || s === 'done') && Boolean(String(st.edp?.code ?? '').trim())
}

export const QC_NEEDS_EDP_TEXT = 'Enter the name in "5. EDP (estimate update)" first. Pass stays off until then.'

/** Short reason the QC buttons are off. */
export function qcClosedText(st: FloorStatus): string {
  if (st.floor_done) return 'Passed. Floor work is done.'
  const qc = jobOf(st, 'qc')
  if (qc?.status === 'on_hold' || st.on_hold) return 'The car is on hold.'
  const open = st.jobs.filter((x) => x.n >= 1 && x.n <= 4 && x.status !== 'done' && x.status !== 'not_needed')
  const last = open[open.length - 1]
  return last ? `Opens after ${JOB_WORD[last.key]} is done.` : 'Opens when every job is done.'
}

export const HISTORY_SOURCE_LABEL: Record<string, string> = { app: 'In the app', edited: 'Edited', system: 'System' }

/** Floor closed by a manager exception: finished, but step 5 still waits for a quality check pass (DBL-0267). */
export function qcPassMissing(st: FloorStatus, qcStatus: string | null | undefined): boolean {
  return st.floor_done && String(qcStatus ?? '').trim().toLowerCase() !== 'pass'
}

/**
 * Can the people on this job still be changed from the web? Not once it is done or the floor is finished,
 * except by an admin, who can correct it at any time (DBL-0267; the database checks again).
 */
export function canChangeJob(st: FloorStatus, j: FloorJob | undefined, isAdmin = false): boolean {
  if (!j) return false
  if (isAdmin) return true
  if (st.floor_done) return false
  return j.status !== 'done'
}

/** Column prefix in bodyshop_assignments for each floor role. */
const ROLE_PREFIX: Record<string, string> = {
  DENTOR: 'dentor',
  DENTOR_HELPER: 'dentor_helper',
  PAINTER: 'painter',
  PAINTER_HELPER: 'painter_helper',
  RUBBING: 'rubbing',
  TECHNICIAN: 'technician',
  FITTING_HELPER: 'fitting_helper',
}

/**
 * Incharge "Mark done": only the job being worked on now (in progress, not on hold), with someone on it.
 * Earlier jobs must already be done; the database job-order rule checks that again.
 */
export function canMarkJobDone(st: FloorStatus, j: FloorJob | undefined): boolean {
  if (!j || st.floor_done || st.assignment_id == null) return false
  if (!(WORK_KEYS as readonly string[]).includes(j.key)) return false
  return j.status === 'in_progress' && Boolean(j.worker || j.helper)
}

/**
 * The bodyshop_assignments update that marks a job done: the worker and the helper, each only if not
 * already done. Same columns the classic floor page and the app write (status, out time, done by).
 */
export function markJobDoneUpdate(j: FloorJob, doneBy: string | null, nowIso: string): Record<string, string | null> {
  const update: Record<string, string | null> = {}
  for (const p of [j.worker, j.helper]) {
    const prefix = p?.role ? ROLE_PREFIX[p.role] : undefined
    if (!p || !prefix || String(p.status ?? '').toLowerCase() === 'completed') continue
    update[`${prefix}_work_status`] = 'completed'
    update[`${prefix}_out_ts`] = nowIso
    update[`${prefix}_completed_by`] = doneBy
  }
  return update
}

export function isExtraDamageNote(note: string | null | undefined): boolean {
  return /^found extra damage/i.test(String(note ?? '').trim())
}

export type JobKeyForAssign = FloorJobKey | 'edp'
