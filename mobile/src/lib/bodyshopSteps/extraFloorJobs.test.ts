import { describe, expect, it } from 'vitest'
import { extraFloorJobs, jobAction } from './floorJobApp'
import { floorJobChip, floorJobLine } from './appSteps'
import { myExtraRoleOnStage } from '../bodyshopFloor/floorStageModules'
import type { FloorBoardRow, FloorJob, FloorStatus } from '../bodyshopFloor/floorBoardApp'

function job(key: FloorJob['key'], status: FloorJob['status'], extra: FloorJob['extra'] = []): FloorJob {
  return {
    key, n: 1, label: key, status, worker: { code: 'M1', name: 'Mahesh' }, helper: null, has_helper: false, extra,
    started_at: status === 'in_progress' ? '2026-12-18T05:00:00Z' : null, done_at: null, limit_minutes: null, used_minutes: null, timing: null,
  }
}
function row(jobs: FloorJob[], over: Partial<FloorStatus> = {}): FloorBoardRow {
  return {
    repair_card_id: 7, reg_number: 'RJ14AB1234', job_card_no: 'JC7', bodyshop_floor: 'Floor 2', customer_name: 'Ravi',
    status: { repair_card_id: 7, assignment_id: 70, column: 'denting', current_job: 'denting', jobs, on_hold: false, hold_reason: null, hold_note: null, incharge: null, damage_size: null, crew: { workers: 0, not_needed: 0, to_assign: 0 }, ...over },
  }
}

describe('extra workers (DBL-0230)', () => {
  it('lists only the jobs where I am an extra, with the extra role', () => {
    const rows = [row([
      job('denting', 'in_progress', [{ code: 'e9', name: 'Ekta', role: 'DENTOR' }]),
      job('painting', 'waiting', [{ code: 'E9', name: 'Ekta', role: 'PAINTER_HELPER' }]),
      job('fitting', 'waiting', [{ code: 'X1', name: 'Other', role: 'TECHNICIAN' }]),
    ])]
    const jobs = extraFloorJobs(rows, 'E9')
    expect(jobs.map((j) => `${j.floor_role}:${j.state}`)).toEqual(['DENTOR:in_progress', 'PAINTER_HELPER:waiting'])
    expect(jobs[0]).toMatchObject({ is_extra: true, job_card_number: 'JC7', assignment_id: 70, repair_card_id: 7, reg_number: 'RJ14AB1234' })
    expect(jobs[1].waiting_for_name).toBe('Mahesh')
    expect(extraFloorJobs(rows, null)).toEqual([])
    expect(extraFloorJobs(rows, 'Z0')).toEqual([])
  })
  it('falls back to the job worker role, and maps done / not needed / hold', () => {
    const rows = [row([
      job('rubbing', 'done', [{ code: 'E9', name: 'Ekta', role: null }]),
      job('fitting', 'not_needed', [{ code: 'E9', name: 'Ekta', role: '' }]),
    ], { on_hold: true, hold_reason: 'parts', hold_note: 'bumper' })]
    const jobs = extraFloorJobs(rows, 'E9')
    expect(jobs.map((j) => `${j.floor_role}:${j.state}`)).toEqual(['RUBBING:done', 'TECHNICIAN:done'])
    expect(jobs[0]).toMatchObject({ hold_reason_code: 'parts', hold_note: 'bumper' })
  })
  it('an extra never starts or finishes the job', () => {
    expect(jobAction({ state: 'in_progress', hold_reason_code: null, is_extra: true }, 5).kind).toBe('extra')
    expect(jobAction({ state: 'waiting', hold_reason_code: null, is_extra: true }, 0).kind).toBe('waiting')
    expect(jobAction({ state: 'ready', hold_reason_code: null, is_extra: true }, 0).kind).toBe('waiting')
    expect(jobAction({ state: 'done', hold_reason_code: null, is_extra: true }, 0)).toEqual({ kind: 'done' })
    expect(jobAction({ state: 'in_progress', hold_reason_code: 'parts', is_extra: true }, 0).kind).toBe('hold')
  })
  it('says the extra waits for the main worker', () => {
    const j = { state: 'waiting' as const, step_status: null, hold_reason_code: null, waiting_for: 'Denter', waiting_for_name: 'Mahesh', started_at: null, assigned_at: null, done_at: null, payment_type: null, is_extra: true }
    expect(floorJobChip(j).label).toBe('Waiting for main worker')
    expect(floorJobLine(j)).toBe('Extra worker · starts when Mahesh starts')
  })
  it('finds my extra role on a floor stage', () => {
    const r = row([job('denting', 'in_progress', [{ code: 'E9', name: 'Ekta', role: 'DENTOR_HELPER' }]), job('painting', 'waiting', [{ code: 'E9', name: 'Ekta', role: null }])])
    expect(myExtraRoleOnStage(r, 'denting', 'e9')).toBe('DENTOR_HELPER')
    expect(myExtraRoleOnStage(r, 'painting', 'E9')).toBe('PAINTER')
    expect(myExtraRoleOnStage(r, 'denting', 'M1')).toBeNull()
    expect(myExtraRoleOnStage(r, 'qc', 'E9')).toBeNull()
  })
})
