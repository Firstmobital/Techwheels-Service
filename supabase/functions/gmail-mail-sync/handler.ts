/**
 * What the Apps Script may ask, without Supabase wired in, so scripts/gmail-mail-sync.harness.ts can test it.
 *   POST ?do=missing  { mailbox, ids }  → { enabled, fetch_from, missing }   which mails still have to be sent
 *   POST ?do=mail     the raw mail, facts in the x-gmail-meta header         → { status }
 */
import type { Head, Parsed } from './mail.ts'

export const MAX_ATTEMPTS = 3
const MAX_MAIL_BYTES = 30 * 1024 * 1024
const ID = /^[0-9a-f]{16}$/

export type Meta = {
  mailbox: string
  gmail_message_id: string
  gmail_thread_id: string
  received_at: string
  labels: string[]
  is_sent: boolean
  size_bytes: number
  /** Only the headers were sent: the mail is too large to copy. */
  too_large: boolean
}
export type Known = { id: number; gmail_message_id: string; status: string; attempts: number }
export type Store = {
  /** Notes that the script called; null when the mailbox is unknown. */
  mailbox(mailbox: string): Promise<{ enabled: boolean; fetch_from: string } | null>
  known(mailbox: string, ids: string[]): Promise<Known[]>
  /** Saves who / when / subject and counts the try, before the mail itself is opened. */
  begin(meta: Meta, head: Head, attempts: number): Promise<number>
  save(id: number, mail: Parsed): Promise<void>
  mark(id: number, status: 'failed' | 'skipped', error: string): Promise<void>
}

const answer = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

async function sameKey(given: string, expected: string): Promise<boolean> {
  const hash = async (s: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))
  const [a, b] = await Promise.all([hash(given), hash(expected)])
  return a.reduce((diff, x, i) => diff | (x ^ b[i]), 0) === 0
}

function readMeta(req: Request): Meta | null {
  try {
    const m = JSON.parse(decodeURIComponent(req.headers.get('x-gmail-meta') ?? ''))
    const received = new Date(Number(m.received_ms))
    if (!ID.test(m.id) || !ID.test(m.thread) || typeof m.mailbox !== 'string' || !Array.isArray(m.labels) || isNaN(received.getTime())) return null
    return {
      mailbox: m.mailbox,
      gmail_message_id: m.id,
      gmail_thread_id: m.thread,
      received_at: received.toISOString(),
      labels: m.labels.map(String),
      is_sent: m.sent === true,
      size_bytes: Number(m.size) || 0,
      too_large: m.too_large === true,
    }
  } catch {
    return null
  }
}

/** The part before the first empty line. */
export function headerOf(raw: Uint8Array): Uint8Array {
  for (let i = 0; i < raw.length - 1; i++) {
    if (raw[i] === 10 && (raw[i + 1] === 10 || (raw[i + 1] === 13 && raw[i + 2] === 10))) return raw.subarray(0, i + 1)
  }
  return raw
}

export async function handle(req: Request, key: string, store: Store, parse: (raw: Uint8Array) => Promise<Parsed>): Promise<Response> {
  if (req.method !== 'POST') return answer({ error: 'POST only' }, 405)
  if (key.length < 32) return answer({ error: 'The secret GMAIL_INGEST_KEY is not saved in Supabase yet' }, 503)
  if (!(await sameKey(req.headers.get('x-gmail-key') ?? '', key))) return answer({ error: 'Wrong key' }, 401)
  const action = new URL(req.url).searchParams.get('do')

  if (action === 'missing') {
    const body = await req.json().catch(() => null)
    const ids: unknown = body?.ids
    if (typeof body?.mailbox !== 'string' || !Array.isArray(ids) || ids.length > 100 || !ids.every((x) => ID.test(String(x)))) {
      return answer({ error: 'Bad request' }, 400)
    }
    const box = await store.mailbox(body.mailbox)
    if (!box) return answer({ error: 'Unknown mailbox' }, 404)
    const known = new Map((box.enabled && ids.length ? await store.known(body.mailbox, ids) : []).map((k) => [k.gmail_message_id, k]))
    const missing: string[] = []
    for (const id of box.enabled ? (ids as string[]) : []) {
      const k = known.get(id)
      if (!k || ((k.status === 'pending' || k.status === 'failed') && k.attempts < MAX_ATTEMPTS)) missing.push(id)
      // Still "pending" with no tries left: the function was stopped on this mail each time.
      else if (k.status === 'pending') await store.mark(k.id, 'failed', 'Could not be read; open it in Gmail')
    }
    return answer({ enabled: box.enabled, fetch_from: box.fetch_from, missing })
  }

  if (action === 'mail') {
    const meta = readMeta(req)
    if (!meta) return answer({ error: 'Bad request' }, 400)
    const box = await store.mailbox(meta.mailbox)
    if (!box?.enabled) return answer({ error: 'Unknown or paused mailbox' }, 409)
    const [k] = await store.known(meta.mailbox, [meta.gmail_message_id])
    if (k && (k.status === 'stored' || k.status === 'skipped')) return answer({ status: k.status })
    const raw = new Uint8Array(await req.arrayBuffer())
    const { text: _t, html: _h, files: _f, ...head } = await parse(headerOf(raw))
    const id = await store.begin(meta, head, (k?.attempts ?? 0) + 1)
    if (meta.too_large || raw.length > MAX_MAIL_BYTES) {
      await store.mark(id, 'skipped', `Mail is about ${Math.round(Math.max(meta.size_bytes, raw.length) / 1048576)} MB; open it in Gmail`)
      return answer({ status: 'skipped' })
    }
    try {
      await store.save(id, await parse(raw))
      return answer({ status: 'stored' })
    } catch (e) {
      await store.mark(id, 'failed', e instanceof Error ? e.message : String(e))
      return answer({ status: 'failed' }, 500)
    }
  }
  return answer({ error: 'Bad request' }, 400)
}
