import { describe, expect, it } from 'vitest'
import {
  isAlreadyDone,
  isNetworkError,
  isServerRefusal,
  LOCAL_FILE_MISSING,
  optimisticStatus,
  queuedPhotoTypes,
  runOutbox,
  tripHasQueuedItems,
  type OutboxItem,
} from './driverTripOutboxCore'

const photo = (id: string, tripId = 1, photoType: 'front' | 'rear' | 'signature' = 'front'): OutboxItem => ({
  id,
  kind: 'photo',
  tripId,
  tripType: 'pickup',
  createdAt: '2026-12-11T10:00:00Z',
  photoType,
  uri: `file:///x/${id}.jpg`,
  mimeType: 'image/jpeg',
  gps: null,
})

const step = (id: string, toStatus: 'reached' | 'inspected' | 'in_transit', tripId = 1): OutboxItem => ({
  id,
  kind: 'transition',
  tripId,
  tripType: 'pickup',
  createdAt: '2026-12-11T10:00:00Z',
  toStatus,
  gps: null,
  metadata: {},
})

describe('isNetworkError', () => {
  it('treats connectivity failures as retryable', () => {
    for (const m of ['TypeError: Network request failed', 'Failed to fetch', 'drive_upload_timeout', 'The operation was aborted', 'fetch failed', 'status 503']) {
      expect(isNetworkError(m)).toBe(true)
    }
  })
  it('treats server refusals as final', () => {
    for (const m of ['Missing inspection photos: front, rear', 'Cannot move pickup trip from assigned to reached', 'Only the assigned driver can update this trip | code: 42501', '', null]) {
      expect(isNetworkError(m as string)).toBe(false)
    }
  })
})

describe('runOutbox', () => {
  it('sends everything in order when online', async () => {
    const order: string[] = []
    const res = await runOutbox([photo('a'), photo('b'), step('c', 'inspected')], async (i) => {
      order.push(i.id)
      return { ok: true }
    })
    expect(order).toEqual(['a', 'b', 'c'])
    expect(res.remaining).toEqual([])
    expect(res.sent.map((i) => i.id)).toEqual(['a', 'b', 'c'])
    expect(res.stoppedOffline).toBe(false)
  })

  it('stops at the first network failure and keeps the rest in order', async () => {
    const items = [photo('a'), photo('b'), step('c', 'inspected')]
    const res = await runOutbox(items, async (i) => (i.id === 'b' ? { ok: false, error: 'Network request failed' } : { ok: true }))
    expect(res.sent.map((i) => i.id)).toEqual(['a'])
    expect(res.remaining.map((i) => i.id)).toEqual(['b', 'c'])
    expect(res.stoppedOffline).toBe(true)
  })

  it('drops server-refused items, reports them, and continues', async () => {
    const res = await runOutbox([step('a', 'inspected'), photo('b', 2)], async (i) =>
      i.id === 'a' ? { ok: false, error: 'Missing inspection photos: front' } : { ok: true },
    )
    expect(res.rejected).toEqual([{ item: expect.objectContaining({ id: 'a' }), error: 'Missing inspection photos: front' }])
    expect(res.sent.map((i) => i.id)).toEqual(['b'])
    expect(res.remaining).toEqual([])
  })

  it('treats thrown errors like returned errors', async () => {
    const res = await runOutbox([photo('a')], async () => {
      throw new Error('Failed to fetch')
    })
    expect(res.stoppedOffline).toBe(true)
    expect(res.remaining.map((i) => i.id)).toEqual(['a'])
  })
})

describe('trip helpers', () => {
  const items = [photo('a', 1, 'front'), photo('b', 1, 'rear'), step('c', 'inspected', 1), photo('d', 2, 'signature')]
  it('knows which trips have queued work', () => {
    expect(tripHasQueuedItems(items, 1)).toBe(true)
    expect(tripHasQueuedItems(items, 3)).toBe(false)
  })
  it('lists queued photo types per trip', () => {
    expect(queuedPhotoTypes(items, 1)).toEqual(['front', 'rear'])
    expect(queuedPhotoTypes(items, 2)).toEqual(['signature'])
  })
  it('computes the optimistic status from queued steps', () => {
    expect(optimisticStatus(items, 1, 'reached')).toBe('inspected')
    expect(optimisticStatus(items, 2, 'reached')).toBe('reached')
  })
})

describe('what may leave the queue', () => {
  it('drops an item only for a refusal by our own rules', () => {
    for (const m of [
      'Missing inspection photos: front | code: 22023',
      'Cannot add photos to a cancelled trip',
      'Only the assigned driver can add voice notes | code: 42501',
      'Photo limit (20) reached for this trip',
      LOCAL_FILE_MISSING,
    ]) expect(isServerRefusal(m)).toBe(true)
  })
  it('keeps the photo for login, permission and server trouble', () => {
    for (const m of [
      'JWT expired | code: PGRST301',
      'permission denied for function driver_trip_add_photo | code: 42501',
      'new row violates row-level security policy',
      'Could not find the function public.driver_trip_add_photo | code: PGRST202',
      'Internal Server Error',
      '',
    ]) expect(isServerRefusal(m)).toBe(false)
  })
  it('a step whose reply was lost counts as sent', async () => {
    const msg = 'Cannot move pickup trip from reached to reached | code: 22023'
    expect(isAlreadyDone(step('a', 'reached'), msg)).toBe(true)
    expect(isAlreadyDone(step('a', 'inspected'), 'Cannot move pickup trip from accepted to inspected')).toBe(false)
    const res = await runOutbox([step('a', 'reached')], async () => ({ ok: false, error: msg }))
    expect(res.sent).toHaveLength(1)
    expect(res.rejected).toEqual([])
  })
  it('an unknown error holds that trip in order, other trips go on', async () => {
    const tried: string[] = []
    const res = await runOutbox([photo('a', 1), step('b', 'inspected', 1), photo('c', 2)], async (i) => {
      tried.push(i.id)
      return i.id === 'a' ? { ok: false, error: 'JWT expired' } : { ok: true }
    })
    expect(tried).toEqual(['a', 'c'])
    expect(res.remaining.map((i) => i.id)).toEqual(['a', 'b'])
  })
})
