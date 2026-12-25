import { describe, expect, it } from 'vitest'
import { cleanNote, doneLabel, isFloorRole, jobAction, sameJobRoles } from './floorJobApp'

describe('floor job screen', () => {
  it('main action follows the job state', () => {
    expect(jobAction({ state: 'done', hold_reason_code: null }, 0)).toEqual({ kind: 'done' })
    expect(jobAction({ state: 'in_progress', hold_reason_code: 'parts' }, 3).kind).toBe('hold')
    expect(jobAction({ state: 'waiting', hold_reason_code: null }, 0).kind).toBe('waiting')
    expect(jobAction({ state: 'ready', hold_reason_code: null }, 0)).toEqual({ kind: 'start' })
  })
  it('done needs a work photo since start', () => {
    expect(jobAction({ state: 'in_progress', hold_reason_code: null }, 0)).toEqual({ kind: 'finish', ready: false, text: 'Add 1 work photo to finish' })
    expect(jobAction({ state: 'in_progress', hold_reason_code: null }, 1, 3)).toMatchObject({ ready: false, text: 'Add 2 work photos to finish' })
    expect(jobAction({ state: 'in_progress', hold_reason_code: null }, 2)).toMatchObject({ kind: 'finish', ready: true })
  })
  it('roles', () => {
    expect(isFloorRole('painter')).toBe(true)
    expect(isFloorRole('SUPERVISOR')).toBe(false)
    expect(isFloorRole(undefined)).toBe(false)
    expect(sameJobRoles('DENTOR_HELPER')).toEqual(['DENTOR', 'DENTOR_HELPER'])
    expect(sameJobRoles('RUBBING')).toEqual(['RUBBING'])
    expect(isFloorRole('fitting_helper')).toBe(true)
    expect(sameJobRoles('FITTING_HELPER')).toEqual(['TECHNICIAN', 'FITTING_HELPER'])
    expect(sameJobRoles('TECHNICIAN')).toEqual(['TECHNICIAN', 'FITTING_HELPER'])
    expect(doneLabel('FITTING_HELPER')).toBe('Done')
  })
  it('done label names the next job; helpers finish their part', () => {
    expect(doneLabel('DENTOR')).toBe('Done · send to painting')
    expect(doneLabel('PAINTER')).toBe('Done · send to fitting')
    expect(doneLabel('TECHNICIAN')).toBe('Done · send to rubbing')
    expect(doneLabel('RUBBING')).toBe('Done · send to quality check')
    expect(doneLabel('PAINTER_HELPER')).toBe('Done')
  })
  it('note is trimmed and capped', () => {
    expect(cleanNote('  a \n b  ')).toBe('a b')
    expect(cleanNote('x'.repeat(600))).toHaveLength(500)
  })
})
