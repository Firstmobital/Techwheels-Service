import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  store: new Map<string, string>(),
  files: new Set<string>(),
  photo: vi.fn(),
  voice: vi.fn(),
  step: vi.fn(),
}))

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (k: string) => h.store.get(k) ?? null,
    setItem: async (k: string, v: string) => void h.store.set(k, v),
  },
}))
vi.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///docs/',
  makeDirectoryAsync: async () => undefined,
  copyAsync: async ({ to }: { to: string }) => void h.files.add(to),
  deleteAsync: async (u: string) => void h.files.delete(u),
  getInfoAsync: async (u: string) => ({ exists: h.files.has(u) }),
}))
vi.mock('expo-location', () => ({}))
vi.mock('./supabase', () => ({ supabase: { auth: { getSession: async () => ({ data: { session: null } }) } } }))
vi.mock('./api/driverTrips', () => ({
  uploadDriverTripPhoto: h.photo,
  uploadDriverTripVoiceNote: h.voice,
  transitionMyDriverTrip: h.step,
}))

const KEY = 'driver_trip_outbox_v1'
const stored = () => JSON.parse(h.store.get(KEY) ?? '[]') as { id: string; kind: string; lastError?: string }[]
const shot = { tripId: 1, tripType: 'pickup' as const, photoType: 'front' as const, uri: 'file:///cache/a.jpg', mimeType: 'image/jpeg', gps: null }
const offline = { data: null, error: 'Network request failed' }

/** A fresh module is a restarted app; `h` is what stays on the phone. */
async function startApp(user: string | null = 'u1') {
  vi.resetModules()
  const m = await import('./driverTripOutbox')
  m.setOutboxUser(user)
  return m
}

beforeEach(() => {
  h.store.clear()
  h.files.clear()
  for (const f of [h.photo, h.voice, h.step]) f.mockReset().mockResolvedValue({ data: { id: 1 }, error: null })
})

describe('driver outbox on a weak signal', () => {
  it('keeps photo, voice and step through an app restart, then sends them in order', async () => {
    let app = await startApp()
    h.photo.mockResolvedValue(offline)
    await app.enqueuePhoto(shot)
    await app.enqueueVoiceNote({ tripId: 1, tripType: 'pickup', uri: 'file:///cache/v.m4a', mimeType: 'audio/mp4', durationSeconds: 5 })
    await app.enqueueTransition({ tripId: 1, tripType: 'pickup', toStatus: 'inspected', gps: null, metadata: {} })
    expect((await app.flushOutbox()).stoppedOffline).toBe(true)
    expect(stored()).toHaveLength(3)
    expect(h.files.size).toBe(2)

    app = await startApp()
    const order: string[] = []
    h.photo.mockImplementation(async () => (order.push('photo'), { data: { id: 1 }, error: null }))
    h.voice.mockImplementation(async () => (order.push('voice'), { data: { id: 1 }, error: null }))
    h.step.mockImplementation(async () => (order.push('step'), { data: { id: 1 }, error: null }))
    await app.flushOutbox()
    expect(order).toEqual(['photo', 'voice', 'step'])
    expect(stored()).toEqual([])
    expect(h.files.size).toBe(0)
  })

  it('sends a photo taken while another is uploading, without a second call', async () => {
    const app = await startApp()
    let release = () => {}
    h.photo.mockImplementationOnce(() => new Promise((r) => (release = () => r({ data: { id: 1 }, error: null }))))
    await app.enqueuePhoto(shot)
    const run = app.flushOutbox()
    await vi.waitFor(() => expect(h.photo).toHaveBeenCalledTimes(1))
    await app.enqueuePhoto({ ...shot, photoType: 'rear' })
    release()
    expect((await run).sent).toHaveLength(2)
    expect(stored()).toEqual([])
  })

  it('never deletes a photo because the login expired', async () => {
    const app = await startApp()
    h.photo.mockResolvedValue({ data: null, error: 'JWT expired | code: PGRST301' })
    await app.enqueuePhoto(shot)
    await app.flushOutbox()
    expect(stored()[0]?.lastError).toContain('JWT expired')
    expect(h.files.size).toBe(1)
  })

  it('does not send or show another login’s items', async () => {
    let app = await startApp('u1')
    await app.enqueuePhoto(shot)
    app = await startApp('u2')
    await app.flushOutbox()
    expect(h.photo).not.toHaveBeenCalled()
    expect(await app.getOutbox()).toEqual([])
    expect(stored()).toHaveLength(1)
  })

  it('a refusal while the app is closed waits until the driver can be told', async () => {
    const app = await startApp()
    h.photo.mockResolvedValue({ data: null, error: 'Cannot add photos to a cancelled trip | code: 22023' })
    await app.enqueuePhoto(shot)
    await app.flushOutbox()
    expect(stored()).toHaveLength(1)
    const seen: string[] = []
    app.subscribeOutboxEvents((e) => void seen.push(e.type))
    await app.flushOutbox()
    expect(seen).toEqual(['rejected'])
    expect(stored()).toEqual([])
  })

  it('finds the file after an app update moved the app folder', async () => {
    const app = await startApp()
    expect(app.outboxFileUri('file:///old-container/docs/driver-outbox/x.jpg')).toBe('file:///docs/driver-outbox/x.jpg')
  })
})
