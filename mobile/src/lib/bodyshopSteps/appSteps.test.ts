import { describe, expect, it } from 'vitest'
import {
  floorJobChip,
  floorJobCounts,
  floorJobLine,
  waitingForJob,
  formatClockMinutes,
  formatWorkingMinutes,
  intakeFileName,
  intakeSlotOf,
  intakeSlotsDone,
  isJobCardNoOk,
  leftSummary,
  legacyCustomerType,
  maskPhone,
  nextStep,
  istTime,
  CORE_STEPS,
  INSURANCE_ONLY_STEPS,
  STEP_NAMES,
} from './appSteps'

describe('steps', () => {
  it('cash and FOC skip the insurance steps (3, 4, 6, 8)', () => {
    expect(nextStep(2, 'cash')).toBe(5)
    expect(nextStep(7, 'foc')).toBe(9)
    expect(nextStep(5, 'cash')).toBe(7)
    expect(nextStep(5, 'foc')).toBe(7)
    expect(nextStep(5, 'insurance')).toBe(6)
    expect(nextStep(6, 'insurance')).toBe(7)
    expect(nextStep(7, 'insurance')).toBe(8)
    expect(nextStep(5, null)).toBe(6)
    expect(nextStep(2, 'insurance')).toBe(3)
    expect(nextStep(9, 'insurance')).toBeNull()
  })
  it('re-inspection (6) comes before the invoice (7) (DBL-0269)', () => {
    expect(STEP_NAMES[6]).toBe('Re-inspection')
    expect(STEP_NAMES[7]).toBe('Make the invoice')
    expect([...INSURANCE_ONLY_STEPS]).toEqual([3, 4, 6, 8])
    expect([...CORE_STEPS]).toEqual([1, 2, 5, 7, 9])
  })
})

describe('receive photos', () => {
  it('reads the slot from the file name it wrote', () => {
    expect(intakeSlotOf(intakeFileName('odometer', 1))).toBe('odometer')
    expect(intakeSlotOf('JP1/service-advisor-bodyshop-intake/5/123_ab_intake_damage2_99.jpg')).toBe('damage2')
    expect(intakeSlotOf('IMG_2041.jpg')).toBeNull()
    expect(intakeSlotOf('intake_selfie_1.jpg')).toBeNull()
    expect([...intakeSlotsDone(['intake_front_1.jpg', 'intake_front_2.jpg', 'x.jpg', null])]).toEqual(['front'])
  })
})

describe('data checks', () => {
  it('job card format matches the web rule', () => {
    expect(isJobCardNoOk('JC-MBTPLT-JP1-2627-001234')).toBe(true)
    expect(isJobCardNoOk(' jc-mbtplt-jp2-2627-001234 ')).toBe(true)
    expect(isJobCardNoOk('JC011077')).toBe(false)
    expect(isJobCardNoOk(null)).toBe(false)
  })
  it('keeps the legacy customer type in step', () => {
    expect(legacyCustomerType('insurance', 'firm')).toBe('firm')
    expect(legacyCustomerType('cash', 'firm')).toBe('cash')
    expect(legacyCustomerType('insurance', null)).toBeNull()
  })
  it('masks phone numbers', () => {
    expect(maskPhone('+91 98290 12320')).toBe('98XXXXXX20')
    expect(maskPhone('')).toBe('')
  })
})

describe('left summary', () => {
  it('lists what is missing in short words', () => {
    expect(leftSummary([{ key: 'receive_photos', label: 'Car photos' }, { key: 'job_card_no', label: 'Job card no.' }], 2))
      .toBe('Left: 2 photos, job card no.')
    expect(leftSummary([{ key: 'custom_x', label: 'Wheel alignment report' }])).toBe('Left: wheel alignment report')
    expect(leftSummary([])).toBe('All done. You can move the car on.')
  })
})

describe('durations', () => {
  it('formats working and clock time', () => {
    expect(formatWorkingMinutes(100)).toBe('1h 40m')
    expect(formatWorkingMinutes(120)).toBe('2h')
    expect(formatWorkingMinutes(1800)).toBe('3d')
    expect(formatWorkingMinutes(660)).toBe('1d 1h')
    expect(formatClockMinutes(190)).toBe('3h 10m')
    expect(formatClockMinutes(45)).toBe('45m')
  })
  it('shows IST times', () => {
    expect(istTime('2026-12-12T08:30:00Z')).toBe('2:00 pm')
    expect(istTime('2026-12-12T18:30:00Z')).toBe('12:00 am')
  })
})

describe('floor jobs', () => {
  const base = { state: 'ready' as const, step_status: 'on_time' as const, hold_reason_code: null, waiting_for: null }
  it('picks the chip', () => {
    expect(floorJobChip({ ...base, step_status: 'due_soon' })).toEqual({ label: 'Due soon', tone: 'warn' })
    expect(floorJobChip({ ...base, state: 'waiting', waiting_for: 'Denter' }).label).toBe('Waiting for denting')
    expect(floorJobChip({ ...base, hold_reason_code: 'parts', step_status: 'overdue' }).label).toBe('On hold')
    expect(floorJobChip(base).label).toBe('Ready for you')
    expect(floorJobChip({ ...base, state: 'done', step_status: 'overdue' }).label).toBe('Done')
  })
  it('writes the second line', () => {
    const now = new Date('2026-12-12T11:40:00Z')
    expect(floorJobLine({ state: 'in_progress', started_at: '2026-12-12T08:30:00Z', assigned_at: null, waiting_for: null, waiting_for_name: null, done_at: null, payment_type: 'insurance' }, now))
      .toBe('Started 2:00 pm · 3h 10m')
    expect(floorJobLine({ state: 'waiting', started_at: null, assigned_at: null, waiting_for: 'Denter', waiting_for_name: 'Mahesh', done_at: null, payment_type: 'foc' }, now))
      .toBe('FOC job · Starts after denting (Mahesh)')
  })
  it('names the job a worker waits for', () => {
    expect(waitingForJob('Denter helper')).toBe('denting')
    expect(waitingForJob('Painter')).toBe('painting')
    expect(waitingForJob('Technician')).toBe('fitting & electrical')
    expect(waitingForJob('Fitting helper')).toBe('fitting & electrical')
    expect(waitingForJob('Rubbing')).toBe('rubbing & polish')
    expect(waitingForJob(null)).toBe('the job before')
  })
  it('counts open jobs', () => {
    expect(floorJobCounts([{ state: 'ready', step_status: 'due_soon' }, { state: 'done', step_status: 'due_soon' }, { state: 'waiting', step_status: null }]))
      .toEqual({ open: 2, dueSoon: 1, overdue: 0 })
  })
})
