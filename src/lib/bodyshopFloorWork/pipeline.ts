import type { BodyshopFloorWorkLogRole, BodyshopFloorWorkTask } from './roles'
import {
  BODYSHOP_FLOOR_WORK_LOG_ROLES,
  isActiveAssignmentCode,
  NOT_REQUIRED_ASSIGNMENT_CODE,
  workTaskEmployeeCode,
} from './roles'
import {
  isWorkerSelfQcRole,
  type WorkerRoleQcMap,
  workerRoleQcStatus,
} from './workerRoleQc'

type AssignmentRow = Record<string, unknown>

/** Sequential floor work: helper finishes, then primary, per lane (denting → painting → tech → rubbing). */
export const BODYSHOP_FLOOR_WORK_PIPELINE_STEPS: BodyshopFloorWorkLogRole[][] = [
  ['DENTOR_HELPER'],
  ['DENTOR'],
  ['PAINTER_HELPER'],
  ['PAINTER'],
  ['TECHNICIAN'],
  ['RUBBING'],
]

/** Primary lane must be assigned (or Not Required) before that lane’s pipeline starts. */
const REQUIRED_PRIMARY_BY_STEP: BodyshopFloorWorkLogRole[] = [
  'DENTOR',
  'DENTOR',
  'PAINTER',
  'PAINTER',
  'TECHNICIAN',
  'RUBBING',
]

function pipelineSlotConfigured(row: AssignmentRow, role: BodyshopFloorWorkLogRole): boolean {
  return normCode(row[ROLE_COLUMNS[role].code]) !== ''
}

const ROLE_COLUMNS: Record<
  BodyshopFloorWorkLogRole,
  { code: string; workStatus: string }
> = {
  DENTOR: { code: 'dentor_employee_code', workStatus: 'dentor_work_status' },
  DENTOR_HELPER: { code: 'dentor_helper_employee_code', workStatus: 'dentor_helper_work_status' },
  PAINTER: { code: 'painter_employee_code', workStatus: 'painter_work_status' },
  PAINTER_HELPER: { code: 'painter_helper_employee_code', workStatus: 'painter_helper_work_status' },
  TECHNICIAN: { code: 'technician_employee_code', workStatus: 'technician_work_status' },
  RUBBING: { code: 'rubbing_employee_code', workStatus: 'rubbing_work_status' },
}

function normCode(raw: unknown): string {
  return String(raw ?? '').trim().toUpperCase()
}

function normStatus(raw: unknown): string {
  return String(raw ?? '').trim().toLowerCase()
}

export function isBodyshopFloorRoleWorkFinished(status: unknown): boolean {
  const s = normStatus(status)
  return s === 'completed' || s === 'not_required'
}

/** Whether this worker slot on the assignment is marked complete (pipeline Done). */
export function isFloorWorkTaskStepCompleted(
  task: Pick<BodyshopFloorWorkTask, 'floorRole'>,
  row: AssignmentRow | undefined,
): boolean {
  if (!row) return false
  const cols = ROLE_COLUMNS[task.floorRole]
  return isBodyshopFloorRoleWorkFinished(row[cols.workStatus])
}

export function isRoleSlotActiveOnAssignment(row: AssignmentRow | undefined, role: BodyshopFloorWorkLogRole): boolean {
  if (!row) return false
  const cols = ROLE_COLUMNS[role]
  const code = normCode(row[cols.code])
  return isActiveAssignmentCode(code)
}

export function roleWorkStatusOnAssignment(
  row: AssignmentRow | undefined,
  role: BodyshopFloorWorkLogRole,
): string {
  if (!row) return ''
  return normStatus(row[ROLE_COLUMNS[role].workStatus])
}

/** First pipeline step that still has incomplete assigned roles. */
export function resolveActivePipelineStepIndex(row: AssignmentRow | undefined): number | null {
  if (!row) return null
  if (String(row.bs_floor_completed_at ?? '').trim()) return null

  for (let i = 0; i < BODYSHOP_FLOOR_WORK_PIPELINE_STEPS.length; i += 1) {
    const primary = REQUIRED_PRIMARY_BY_STEP[i]
    if (!pipelineSlotConfigured(row, primary)) return i

    const step = BODYSHOP_FLOOR_WORK_PIPELINE_STEPS[i]
    for (const role of step) {
      if (!isRoleSlotActiveOnAssignment(row, role)) continue
      if (!isBodyshopFloorRoleWorkFinished(row[ROLE_COLUMNS[role].workStatus])) {
        return i
      }
    }
  }
  return null
}

export function resolveActivePipelineRoles(row: AssignmentRow | undefined): BodyshopFloorWorkLogRole[] {
  const idx = resolveActivePipelineStepIndex(row)
  if (idx === null) return []
  return BODYSHOP_FLOOR_WORK_PIPELINE_STEPS[idx]
}

/** Worker may work this task only when it is their slot on the active pipeline step. */
export function isFloorWorkTaskAtActivePipelineStep(
  task: BodyshopFloorWorkTask,
  row: AssignmentRow | undefined,
): boolean {
  if (task.isSupport) {
    const active = resolveActivePipelineRoles(row)
    return active.includes(task.floorRole)
  }
  const active = resolveActivePipelineRoles(row)
  if (!active.includes(task.floorRole)) return false
  if (!isRoleSlotActiveOnAssignment(row, task.floorRole)) return false
  return !isBodyshopFloorRoleWorkFinished(row?.[ROLE_COLUMNS[task.floorRole].workStatus])
}

/** Prefer highest id (ties: latest updated_at) — matches complete_bodyshop_floor_work_role. */
export function bodyshopAssignmentRowBeats(
  existing: AssignmentRow | undefined,
  candidate: AssignmentRow,
): boolean {
  if (!existing) return true
  const eId = Number(existing.id)
  const cId = Number(candidate.id)
  if (Number.isFinite(cId) && Number.isFinite(eId) && cId !== eId) return cId > eId
  return String(candidate.updated_at ?? '') >= String(existing.updated_at ?? '')
}

function roleSlotConfiguredForPick(row: AssignmentRow, role: BodyshopFloorWorkLogRole): boolean {
  return isRoleSlotActiveOnAssignment(row, role)
}

export function resolveCanonicalAssignmentRowForJobCard(
  rows: AssignmentRow[],
  preferRole?: BodyshopFloorWorkLogRole,
): AssignmentRow | undefined {
  let best: AssignmentRow | undefined
  for (const row of rows) {
    if (!normCode(row.job_card_number)) continue
    if (!best) {
      best = row
      continue
    }
    const rowPref = preferRole ? roleSlotConfiguredForPick(row, preferRole) : false
    const bestPref = preferRole ? roleSlotConfiguredForPick(best, preferRole) : false
    if (rowPref && !bestPref) {
      best = row
      continue
    }
    if (rowPref === bestPref && bodyshopAssignmentRowBeats(best, row)) best = row
  }
  return best
}

export function buildAssignmentRowByJobCard(rows: AssignmentRow[]): Record<string, AssignmentRow> {
  const map: Record<string, AssignmentRow> = {}
  for (const row of rows) {
    const jc = normCode(row.job_card_number)
    if (!jc) continue
    const prev = map[jc]
    if (!prev || bodyshopAssignmentRowBeats(prev, row)) map[jc] = row
  }
  return map
}

export function pipelineStepLabel(stepIndex: number): string {
  const step = BODYSHOP_FLOOR_WORK_PIPELINE_STEPS[stepIndex]
  if (!step?.length) return 'Floor work'
  return step.join(' / ')
}

/** Roles used when validating server-side complete RPC. */
export function allPipelineLogRoles(): BodyshopFloorWorkLogRole[] {
  return [...BODYSHOP_FLOOR_WORK_LOG_ROLES]
}

export function isNotRequiredAssignmentCode(code: unknown): boolean {
  return normCode(code) === NOT_REQUIRED_ASSIGNMENT_CODE
}

export function arePipelineWorkStepsFinished(row: AssignmentRow | undefined): boolean {
  if (!row) return false
  if (String(row.bs_floor_completed_at ?? '').trim()) return true
  for (const role of REQUIRED_PRIMARY_BY_STEP) {
    if (!pipelineSlotConfigured(row, role)) return false
  }
  for (const role of BODYSHOP_FLOOR_WORK_LOG_ROLES) {
    if (!isRoleSlotActiveOnAssignment(row, role)) continue
    if (!isBodyshopFloorRoleWorkFinished(row[ROLE_COLUMNS[role].workStatus])) return false
  }
  return true
}

export function normalizeQcStatus(raw: unknown): string {
  return String(raw ?? 'pending').trim().toLowerCase() || 'pending'
}

/** Dentor / Painter / Technician Pass-Fail after their step is Done (photos + pipeline complete for that role). */
export function isWorkerQcTurn(
  task: Pick<BodyshopFloorWorkTask, 'jobCardNumber' | 'floorRole' | 'assignedEmployeeCode' | 'isSupport'>,
  row: AssignmentRow | undefined,
  roleQcByRole: WorkerRoleQcMap = {},
  repairCardQcStatus?: unknown,
): boolean {
  if (!row || String(row.bs_floor_completed_at ?? '').trim()) return false
  if (normalizeQcStatus(repairCardQcStatus) === 'pass') return false
  if (task.isSupport || !isWorkerSelfQcRole(task.floorRole)) return false
  if (!isRoleSlotActiveOnAssignment(row, task.floorRole)) return false
  if (!isFloorWorkTaskStepCompleted(task, row)) return false
  if (roleWorkStatusOnAssignment(row, task.floorRole) !== 'completed') return false
  if (workerRoleQcStatus(roleQcByRole, task.floorRole) === 'pass') return false
  const assignee = normCode(row[ROLE_COLUMNS[task.floorRole].code])
  const worker = normCode(task.assignedEmployeeCode)
  if (!assignee || assignee !== worker) return false
  return true
}

export function isFloorWorkTaskVisible(
  task: BodyshopFloorWorkTask,
  row: AssignmentRow | undefined,
  roleQcByRole: WorkerRoleQcMap = {},
  repairCardQcStatus?: unknown,
): boolean {
  if (normalizeQcStatus(repairCardQcStatus) === 'pass') return false
  return (
    isFloorWorkTaskAtActivePipelineStep(task, row)
    || isWorkerQcTurn(task, row, roleQcByRole, repairCardQcStatus)
  )
}

/** Vehicle detail: QC turn first, else active pipeline slot (admin / worker). */
export function pickFloorWorkDetailTask(
  tasksOnVehicle: BodyshopFloorWorkTask[],
  assignRow: AssignmentRow | undefined,
  roleQcByRole: WorkerRoleQcMap = {},
  loginEmployeeCode?: string | null,
  repairCardQcStatus?: unknown,
): BodyshopFloorWorkTask | null {
  if (tasksOnVehicle.length === 0) return null
  const qcTask = tasksOnVehicle.find((t) => isWorkerQcTurn(t, assignRow, roleQcByRole, repairCardQcStatus))
  if (qcTask) return qcTask
  const active = tasksOnVehicle.filter((t) => isFloorWorkTaskAtActivePipelineStep(t, assignRow))
  if (active.length > 0) {
    const me = String(loginEmployeeCode ?? '').trim().toUpperCase()
    if (me) {
      const mine = active.find((t) => workTaskEmployeeCode(t, loginEmployeeCode ?? '') === me)
      if (mine) return mine
    }
    return active[0]
  }
  const me = String(loginEmployeeCode ?? '').trim().toUpperCase()
  if (me) {
    const mine = tasksOnVehicle.find((t) => workTaskEmployeeCode(t, loginEmployeeCode ?? '') === me)
    if (mine) return mine
  }
  return tasksOnVehicle[0] ?? null
}

/** Whether this user may submit photos / Done for the task (active pipeline lane or QC turn). */
export function canSubmitFloorWorkTask(
  task: BodyshopFloorWorkTask,
  assignRow: AssignmentRow | undefined,
  roleQcByRole: WorkerRoleQcMap = {},
  options?: { isAdminOverview?: boolean; repairCardQcStatus?: unknown },
): boolean {
  void options?.isAdminOverview
  return (
    isFloorWorkTaskAtActivePipelineStep(task, assignRow)
    || isWorkerQcTurn(task, assignRow, roleQcByRole, options?.repairCardQcStatus)
  )
}

/** Denter / painter / rubbing: upload photos only on their active pipeline step (not during QC pass/fail UI). */
export function canUploadFloorWorkPhotos(
  task: BodyshopFloorWorkTask,
  assignRow: AssignmentRow | undefined,
  roleQcByRole: WorkerRoleQcMap = {},
  repairCardQcStatus?: unknown,
): boolean {
  if (isWorkerQcTurn(task, assignRow, roleQcByRole, repairCardQcStatus)) return false
  return isFloorWorkTaskAtActivePipelineStep(task, assignRow)
}
