import { describe, expect, it } from 'vitest'
import { approveBlock, approveText, draftToLine, draftTotal, estimateView, lineToDraft, lineTotal, mediaLeft, PHOTO_SLOTS, waitText, type AiEstimate, type EstimatePhoto } from './aiEstimate'

const photo = (slot: string | null, source = 'estimate'): EstimatePhoto => ({ slot, source, media_id: 1, storage_bucket: 'autodoc', storage_path: 'x', taken_at: null })
const video = { id: 1, storage_bucket: 'autodoc', storage_path: 'v', seconds: 40, taken_at: null, transcript: null, transcript_status: 'queued' as const }
const ai = (p: Partial<AiEstimate> = {}): AiEstimate => ({
  enabled: true, min_photos: 10, status: null, vehicle_kind: null, wait_reason: null, staff_reason: null, ai_note: null, rev: 0, version: 0, lines: [], totals: {},
  approved_by_name: null, approved_at: null, photos: [], video: null, can_edit: true, can_approve: false, manager_limit: 50000, ...p,
})
const view = (a: AiEstimate | null, p: Partial<Parameters<typeof estimateView>[0]> = {}) => estimateView({ ai: a, atStep2: true, hasAmount: false, picked: null, ...p })

describe('which screen', () => {
  it('not installed or switched off: the screen stays as it was', () => {
    expect(view(null)).toBe('form')
    expect(view(ai({ enabled: false, status: 'collecting' }))).toBe('form')
  })
  it('a new car: choose; receive photos alone do not choose for you', () => {
    expect(view(ai({ photos: [photo('front', 'receive')] }))).toBe('choose')
    expect(view(ai(), { picked: 'ai' })).toBe('collect')
    expect(view(ai(), { picked: 'own' })).toBe('form')
    expect(view(ai({ status: 'collecting', photos: [photo('front')] }))).toBe('collect')
  })
  it('an estimate already there, another step, or no right to edit: the usual form', () => {
    expect(view(ai(), { hasAmount: true })).toBe('form')
    expect(view(ai(), { atStep2: false })).toBe('form')
    expect(view(ai({ can_edit: false }))).toBe('form')
  })
  it('follows the status', () => {
    expect(view(ai({ status: 'queued' }))).toBe('working')
    expect(view(ai({ status: 'needs_staff' }))).toBe('staff')
    expect(view(ai({ status: 'draft' }), { atStep2: false })).toBe('draft')
    expect(view(ai({ status: 'done' }), { hasAmount: true, atStep2: false })).toBe('done')
    expect(view(ai({ status: 'own' }))).toBe('form')
  })
})

describe('photos and video', () => {
  it('ten places; photos without a place do not count', () => {
    expect(PHOTO_SLOTS).toHaveLength(10)
    expect(mediaLeft(ai({ photos: [photo('front'), photo(null)] }))).toEqual(['9 photos', 'the video'])
    expect(mediaLeft(ai({ photos: PHOTO_SLOTS.map((s) => photo(s.id)), video }))).toEqual([])
  })
  it('says what it waits for', () => {
    expect(waitText(ai({ video }))).toMatch(/Writing down/)
    expect(waitText(ai({ wait_reason: 'The model is missing.' }))).toBe('The model is missing.')
    expect(waitText(ai({ status: 'working', vehicle_kind: 'EV' }))).toMatch(/^The EV/)
  })
})

describe('lines', () => {
  it('same rounding as the database', () => {
    expect(lineTotal(1, 9272.88, 18)).toBe(10942)
    expect(lineTotal(2, 500, 18)).toBe(1180)
    expect(lineTotal(1, null, 18)).toBeNull()
  })
  it('edits and keeps the rest of the line', () => {
    const old = { id: 'a', section: 'visible' as const, kind: 'part' as const, action: 'replace' as const, part_no: 'P1', labour_code: null, description: 'Bumper', hsn: '8708', qty: 1, hours: null, rate: null, gst_pct: 18, evidence: 'photo 5' }
    const r = draftToLine({ ...lineToDraft(old), rate: '1,250.50', code: 'p2' }, old)
    expect(r).toEqual({ line: { ...old, rate: 1250.5, part_no: 'P2' } })
  })
  it('a labour code goes to the labour code', () => {
    const r = draftToLine({ ...lineToDraft(), kind: 'labour', description: 'Bumper replace', code: '980016', rate: '500' })
    expect(r).toMatchObject({ line: { labour_code: '980016', part_no: null, rate: 500 } })
  })
  it('refuses what is not a number; an empty rate is allowed', () => {
    const d = { ...lineToDraft(), description: 'Clip' }
    expect(draftToLine({ ...d, rate: 'abc' })).toHaveProperty('error')
    expect(draftToLine({ ...d, rate: '0' })).toHaveProperty('error')
    expect(draftToLine({ ...d, qty: '0' })).toHaveProperty('error')
    expect(draftToLine({ ...d, description: ' ' })).toHaveProperty('error')
    expect(draftToLine(d)).toMatchObject({ line: { rate: null } })
    expect(draftTotal({ ...d, rate: '100' })).toBe(118)
  })
})

describe('approval', () => {
  it('says why it is not possible', () => {
    expect(approveBlock(ai({ totals: { missing_rates: 1, total: 5 }, can_approve: true }))).toMatch(/1 line has no rate/)
    expect(approveBlock(ai({ totals: { missing_rates: 0, total: 0 }, can_approve: true }))).toMatch(/at least one/)
    expect(approveBlock(ai({ totals: { total: 10 } }))).toMatch(/Only this car's advisor/)
    expect(approveBlock(ai({ totals: { total: 10 }, can_approve: true }))).toBeNull()
  })
  it('says what happens next', () => {
    expect(approveText('insurance', '₹10', 'step 3', true)).toMatch(/moves to step 3 by itself/)
    expect(approveText('cash', '₹10', 'step 5', true)).toMatch(/after the customer's OK/)
    expect(approveText('insurance', '₹10', 'step 3', false)).not.toMatch(/moves/)
  })
})
