/**
 * Floor job screen (one car, one job for one worker): what the worker can do next.
 * Pure functions only (tested in floorJobApp.test.ts). The database still checks every action.
 */
import type { MyFloorJob } from './appSteps'

export type FloorRole = MyFloorJob['floor_role']

const ROLES: FloorRole[] = ['DENTOR', 'DENTOR_HELPER', 'PAINTER', 'PAINTER_HELPER', 'TECHNICIAN', 'RUBBING']

export function isFloorRole(v: string | null | undefined): v is FloorRole {
  return ROLES.includes(String(v ?? '').toUpperCase() as FloorRole)
}

/** Roles that do the same job together (denter + helper, painter + helper); their photos belong to one job. */
export function sameJobRoles(role: FloorRole): FloorRole[] {
  if (role === 'DENTOR' || role === 'DENTOR_HELPER') return ['DENTOR', 'DENTOR_HELPER']
  if (role === 'PAINTER' || role === 'PAINTER_HELPER') return ['PAINTER', 'PAINTER_HELPER']
  return [role]
}

/** Least photos before "Done" (same rule as the Floor Work screen: at least one work photo). */
export const MIN_DONE_PHOTOS = 1

export type JobAction =
  | { kind: 'start' }
  | { kind: 'waiting'; text: string }
  | { kind: 'hold'; text: string }
  | { kind: 'finish'; ready: boolean; text: string }
  | { kind: 'done' }

/** The one main action at the bottom of the job screen. */
export function jobAction(
  j: Pick<MyFloorJob, 'state' | 'hold_reason_code'>,
  myPhotoCount: number,
  min = MIN_DONE_PHOTOS,
): JobAction {
  if (j.state === 'done') return { kind: 'done' }
  if (j.hold_reason_code) return { kind: 'hold', text: 'The car is on hold. Work starts again when the hold ends.' }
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
