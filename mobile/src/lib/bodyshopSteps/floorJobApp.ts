/**
 * Floor job screen (one car, one job for one worker): what the worker can do next.
 * Pure functions only (tested in floorJobApp.test.ts). The database still checks every action.
 */
import type { MyFloorJob } from './appSteps'
import type { FloorBoardRow, FloorJob, FloorJobKey } from '../bodyshopFloor/floorBoardApp'

export type FloorRole = MyFloorJob['floor_role']

const ROLES: FloorRole[] = ['DENTOR', 'DENTOR_HELPER', 'PAINTER', 'PAINTER_HELPER', 'TECHNICIAN', 'FITTING_HELPER', 'RUBBING']

export function isFloorRole(v: string | null | undefined): v is FloorRole {
  return ROLES.includes(String(v ?? '').toUpperCase() as FloorRole)
}

/** Roles that do the same job together (denter + helper, painter + helper, technician + fitting helper); their photos belong to one job. */
export function sameJobRoles(role: FloorRole): FloorRole[] {
  if (role === 'DENTOR' || role === 'DENTOR_HELPER') return ['DENTOR', 'DENTOR_HELPER']
  if (role === 'PAINTER' || role === 'PAINTER_HELPER') return ['PAINTER', 'PAINTER_HELPER']
  if (role === 'TECHNICIAN' || role === 'FITTING_HELPER') return ['TECHNICIAN', 'FITTING_HELPER']
  return [role]
}

/** Least photos before "Done" (same rule as the Floor Work screen: at least one work photo). */
export const MIN_DONE_PHOTOS = 1

export type JobAction =
  | { kind: 'start' }
  | { kind: 'waiting'; text: string }
  | { kind: 'hold'; text: string }
  | { kind: 'finish'; ready: boolean; text: string }
  | { kind: 'extra'; text: string }
  | { kind: 'done' }

/** The one main action at the bottom of the job screen. */
export function jobAction(
  j: Pick<MyFloorJob, 'state' | 'hold_reason_code' | 'is_extra'>,
  myPhotoCount: number,
  min = MIN_DONE_PHOTOS,
): JobAction {
  if (j.state === 'done') return { kind: 'done' }
  if (j.hold_reason_code) return { kind: 'hold', text: 'The car is on hold. Work starts again when the hold ends.' }
  if (j.is_extra) {
    // Extra worker (DBL-0230): only the main worker starts the job and marks it Done.
    return j.state === 'in_progress'
      ? { kind: 'extra', text: 'You are an extra worker on this job. Add your work photos; the main worker marks it Done.' }
      : { kind: 'waiting', text: 'You are an extra worker. You can add photos once the main worker starts this job.' }
  }
  if (j.state === 'waiting') return { kind: 'waiting', text: 'Not your turn yet.' }
  if (j.state === 'ready') return { kind: 'start' }
  const left = Math.max(0, min - myPhotoCount)
  return left > 0
    ? { kind: 'finish', ready: false, text: `Add ${left} work photo${left === 1 ? '' : 's'} to finish` }
    : { kind: 'finish', ready: true, text: 'Photos added. You can finish the job.' }
}

/** Who goes after this job (DBL-0238 order: painting → fitting → rubbing → QC), for the Done button ("Done · send to painting"). Helpers finish their own part only. */
const NEXT_JOB: Record<FloorRole, string | null> = {
  DENTOR: 'painting',
  DENTOR_HELPER: null,
  PAINTER: 'fitting',
  PAINTER_HELPER: null,
  TECHNICIAN: 'rubbing',
  FITTING_HELPER: null,
  RUBBING: 'quality check',
}

export function doneLabel(role: FloorRole): string {
  const next = NEXT_JOB[role]
  return next ? `Done · send to ${next}` : 'Done'
}

/** The note is saved with the day's work log; keep it short and plain. */
export function cleanNote(note: string): string {
  return note.replace(/\s+/g, ' ').trim().slice(0, 500)
}

const EXTRA_DEFAULT_ROLE: Partial<Record<FloorJobKey, FloorRole>> = { denting: 'DENTOR', painting: 'PAINTER', fitting: 'TECHNICIAN', rubbing: 'RUBBING' }
const ROLE_LABEL: Record<FloorRole, string> = {
  DENTOR: 'Denter', DENTOR_HELPER: 'Denter helper', PAINTER: 'Painter', PAINTER_HELPER: 'Painter helper', TECHNICIAN: 'Technician', FITTING_HELPER: 'Fitting helper', RUBBING: 'Rubbing',
}

function extraState(job: FloorJob): MyFloorJob['state'] {
  if (job.status === 'done' || job.status === 'not_needed') return 'done'
  return job.status === 'in_progress' ? 'in_progress' : 'waiting'
}

/**
 * Jobs where I am an extra worker (bodyshop_floor_support_assignments, DBL-0230), from the floor board.
 * bodyshop_my_floor_jobs lists only the main worker / helper, so the app builds these itself.
 */
export function extraFloorJobs(rows: FloorBoardRow[], myCode: string | null | undefined): MyFloorJob[] {
  const code = String(myCode ?? '').trim().toUpperCase()
  if (!code) return []
  const out: MyFloorJob[] = []
  for (const row of rows) {
    if (!row.job_card_no) continue
    const st = row.status
    for (const job of st.jobs) {
      const mine = (job.extra ?? []).find((x) => String(x.code ?? '').trim().toUpperCase() === code)
      if (!mine) continue
      const raw = String(mine.role ?? '').trim().toUpperCase()
      const role = isFloorRole(raw) ? raw : EXTRA_DEFAULT_ROLE[job.key]
      if (!role) continue
      const state = extraState(job)
      const main = job.worker ?? job.helper
      out.push({
        assignment_id: st.assignment_id ?? 0,
        repair_card_id: row.repair_card_id,
        job_card_number: row.job_card_no,
        floor_role: role,
        role_label: `${ROLE_LABEL[role]} (extra)`,
        state,
        waiting_for: state === 'waiting' ? ROLE_LABEL[EXTRA_DEFAULT_ROLE[job.key] ?? role] : null,
        waiting_for_name: state === 'waiting' ? main?.name ?? null : null,
        started_at: job.started_at,
        assigned_at: null,
        done_at: job.done_at,
        reg_number: row.reg_number,
        customer_name: row.customer_name ?? null,
        payment_type: null,
        bodyshop_floor: row.bodyshop_floor,
        step: null,
        step_status: null,
        hold_reason_code: st.on_hold ? st.hold_reason ?? 'other' : null,
        hold_note: st.on_hold ? st.hold_note : null,
        promised_delivery_at: null,
        is_extra: true,
      })
    }
  }
  return out
}
