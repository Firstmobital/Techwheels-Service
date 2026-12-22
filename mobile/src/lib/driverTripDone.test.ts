import { describe, expect, it } from 'vitest'
import { doneTripView } from './driverTripDone'

const trip = (id: number, completed_at: string | null, status: 'completed' | 'cancelled' | 'in_transit' = 'completed') => ({
  id, status, completed_at, cancelled_at: status === 'cancelled' ? '2026-12-20T06:00:00Z' : null, updated_at: '2026-12-20T06:00:00Z',
})
const today = '2026-12-22'

describe('doneTripView', () => {
  it('counts on the IST day the trip was finished, newest first', () => {
    // 19:00 UTC on the 21st is already the 22nd in India.
    const recent = [trip(1, '2026-11-30T10:00:00Z'), trip(2, '2026-12-21T19:00:00Z'), trip(3, '2026-12-22T08:00:00Z'), trip(4, null, 'cancelled')]
    const v = doneTripView({ recent, justFinished: [], counts: null, today })
    expect(v.counts).toEqual({ today: 2, month: 2, total: 3, cancelled: 1 })
    expect(v.lists.total.map((t) => t.id)).toEqual([3, 2, 1])
  })

  it('adds a trip finished without signal once, also after the server has it', () => {
    const counts = { month: 5, total: 40, cancelled: 0 }
    const waiting = trip(9, null, 'in_transit')
    expect(doneTripView({ recent: [], justFinished: [waiting], counts, today }).counts).toMatchObject({ today: 1, month: 6, total: 41 })
    const saved = trip(9, '2026-12-22T08:00:00Z')
    expect(doneTripView({ recent: [saved], justFinished: [waiting], counts, today }).counts).toMatchObject({ today: 1, month: 5, total: 40 })
  })
})
