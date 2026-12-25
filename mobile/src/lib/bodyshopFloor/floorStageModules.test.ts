import { describe, expect, it } from 'vitest'
import { FLOOR_STAGE_MODULES, floorStageModule, myRoleOnStage, rowsAtStage } from './floorStageModules'
import type { FloorBoardRow, FloorJob, FloorStatus } from './floorBoardApp'

function job(key: FloorJob['key'], worker: string | null, helper: string | null = null): FloorJob {
  return {
    key, n: 1, label: key, status: 'in_progress', worker: worker ? { code: worker, name: worker } : null,
    helper: helper ? { code: helper, name: helper } : null, has_helper: !!helper, started_at: null, done_at: null,
    limit_minutes: null, used_minutes: null, timing: null,
  }
}
function row(id: number, column: FloorStatus['column'], jobs: FloorJob[] = []): FloorBoardRow {
  return {
    repair_card_id: id, reg_number: 'RJ14AB' + id, job_card_no: 'JC' + id, bodyshop_floor: 'Floor 2',
    status: { repair_card_id: id, assignment_id: 1, column, current_job: null, jobs, on_hold: false, hold_reason: null, hold_note: null, incharge: null, damage_size: null, crew: { workers: 0, not_needed: 0, to_assign: 0 } },
  }
}

describe('floor stage modules', () => {
  it('has the floor stages in order, ending with ready for re-inspection', () => {
    expect(FLOOR_STAGE_MODULES.map((m) => m.key)).toEqual(['waiting_team', 'denting', 'painting', 'fitting', 'rubbing', 'qc', 'ready_ri'])
    expect(floorStageModule('painting')?.title).toBe('Painting')
    expect(floorStageModule('ready_ri')?.title).toBe('Ready for re-inspection')
    expect(floorStageModule('done')).toBeNull()
  })
  it('lists only the cars at that stage', () => {
    const rows = [row(1, 'denting'), row(2, 'painting'), row(3, 'denting')]
    expect(rowsAtStage(rows, 'denting').map((r) => r.repair_card_id)).toEqual([1, 3])
    expect(rowsAtStage(rows, 'rubbing')).toEqual([])
  })
  it('knows when the car is my job', () => {
    const r = row(1, 'denting', [job('denting', 'E301', 'E302'), job('painting', 'E401')])
    expect(myRoleOnStage(r, 'denting', 'e301')).toBe('DENTOR')
    expect(myRoleOnStage(r, 'denting', 'E302')).toBe('DENTOR_HELPER')
    expect(myRoleOnStage(r, 'painting', 'E401')).toBe('PAINTER')
    expect(myRoleOnStage(r, 'denting', 'E999')).toBeNull()
    expect(myRoleOnStage(r, 'qc', 'E301')).toBeNull()
    expect(myRoleOnStage(r, 'denting', null)).toBeNull()
  })
  it('knows a denter helper on fitting & electrical', () => {
    const r = row(1, 'fitting', [job('denting', 'E301', 'E302'), job('fitting', 'E501', 'E302')])
    expect(myRoleOnStage(r, 'fitting', 'E501')).toBe('TECHNICIAN')
    expect(myRoleOnStage(r, 'fitting', 'e302')).toBe('FITTING_HELPER')
    expect(myRoleOnStage(r, 'denting', 'E302')).toBe('DENTOR_HELPER')
  })
})

describe('floor stage counts', () => {
  it('counts cars per stage, zero when none, and maps home tiles to stages', async () => {
    const { countByStage, floorStageOfTile } = await import('./floorStageModules')
    const c = countByStage([row(1, 'denting'), row(2, 'denting'), row(3, 'ready_ri')])
    expect(c.denting).toBe(2)
    expect(c.ready_ri).toBe(1)
    expect(c.painting).toBe(0)
    expect(floorStageOfTile('floor-stage-painting')).toBe('painting')
    expect(floorStageOfTile('bodyshop-floor-team')).toBe('waiting_team')
    expect(floorStageOfTile('bodyshop-floor-board')).toBeNull()
  })
})
