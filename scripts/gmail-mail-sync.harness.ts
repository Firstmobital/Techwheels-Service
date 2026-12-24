/**
 * gmail-mail-sync harness (no DB, no network): the real Apps Script (Code.gs) with a fake Gmail, talking to the
 * real request handler with an in-memory store.
 * Run: npx tsx scripts/gmail-mail-sync.harness.ts
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { handle, headerOf, type Known, type Meta, type Store } from '../supabase/functions/gmail-mail-sync/handler.ts'
import { clean, toParsed, type Head, type Parsed } from '../supabase/functions/gmail-mail-sync/mail.ts'

const BOX = 'bodyshop.techwheels@gmail.com'
const CODE = readFileSync(new URL('./gmail-apps-script/Code.gs', import.meta.url), 'utf8')
const enc = new TextEncoder()
const dec = new TextDecoder()

type Mail = { id: string; at: number; raw: string; labelIds?: string[]; unreadable?: boolean }
type Row = Known & { meta: Meta; head: Head; mail?: Parsed; error?: string }

class Memory implements Store {
  rows: Row[] = []
  enabled = true
  fetch_from = '2026-12-01'
  breakSaveOf = ''
  dieOn = ''
  async mailbox(m: string) { return m === BOX ? { enabled: this.enabled, fetch_from: this.fetch_from } : null }
  async known(_m: string, ids: string[]) { return this.rows.filter((r) => ids.includes(r.gmail_message_id)).map((r) => ({ ...r })) }
  async begin(meta: Meta, head: Head, attempts: number) {
    let r = this.rows.find((x) => x.gmail_message_id === meta.gmail_message_id)
    if (!r) this.rows.push((r = { id: this.rows.length + 1, gmail_message_id: meta.gmail_message_id, status: 'pending', attempts, meta, head }))
    Object.assign(r, { status: 'pending', attempts })
    return r.id
  }
  async save(id: number, mail: Parsed) {
    const r = this.rows[id - 1]
    if (r.gmail_message_id === this.breakSaveOf) throw new Error('storage is down')
    Object.assign(r, { status: 'stored', mail })
  }
  async mark(id: number, status: string, error: string) { Object.assign(this.rows[id - 1], { status, error }) }
  count(status: string) { return this.rows.filter((r) => r.status === status).length }
}
/** Only what these tests need; the real reader is postal-mime. */
const parse = async (raw: Uint8Array) => {
  const s = dec.decode(raw)
  return toParsed({ subject: s.match(/^Subject: (.*)$/m)?.[1].trim(), text: s.split('\r\n\r\n')[1], attachments: [] })
}

/** 11 pm: most tests run at night, when everything is copied. */
const NOW = Date.parse('2026-12-24T23:00:00+05:30')
const NOON = Date.parse('2026-12-25T12:00:00+05:30')
const idOf = (n: number) => (0x1900000000000000n + BigInt(n)).toString(16)
/** Mail n is n minutes old. */
const mail = (n: number, extra: Partial<Mail> = {}): Mail => ({ id: idOf(n), at: NOW - n * 60000, raw: `Subject: Mail ${n}\r\n\r\nनमस्ते ${n}`, ...extra })

/** One Google account with the script in it. fetch() is synchronous there, so requests are answered in rounds. */
class Google {
  props: Record<string, string> = {}
  triggers: string[] = []
  logs: string[] = []
  calls: string[] = []
  account = BOX
  now = NOW
  perSend = 0
  constructor(public mails: Mail[], public store: Memory, public secret?: string) {}

  /** The script cannot wait for a promise: run it again from the start with the answers known so far. */
  async run(fn: string) {
    const answers: { code: number; text: string }[] = []
    for (;;) {
      const before = { props: { ...this.props }, triggers: [...this.triggers], now: this.now }
      this.logs = []
      this.calls = []
      let pending: Request | null = null
      let next = 0
      const ctx = this.context((url, o) => {
        const a = answers[next++]
        if (a) return { getResponseCode: () => a.code, getContentText: () => a.text }
        const body = typeof o.payload === 'string' ? o.payload : Uint8Array.from(o.payload)
        pending = new Request(url, { method: 'POST', body, headers: { ...o.headers, 'content-type': o.contentType } })
        throw new Error('__wait__')
      })
      let error: unknown = null
      try { vm.runInContext(`${fn}()`, ctx) } catch (e) { error = e }
      if (!pending) {
        if (error) throw error
        return
      }
      Object.assign(this, before)
      const req: Request = pending
      const meta = req.headers.get('x-gmail-meta')
      if (meta && this.store.dieOn && meta.includes(this.store.dieOn)) {
        // Killed by the platform after begin().
        const k = (await this.store.known(BOX, [this.store.dieOn]))[0]
        await this.store.begin({ gmail_message_id: this.store.dieOn } as Meta, {} as Head, (k?.attempts ?? 0) + 1)
        answers.push({ code: 546, text: 'cpu' })
        continue
      }
      const res = await handle(req, this.secret ?? this.props.KEY ?? '', this.store, parse)
      answers.push({ code: res.status, text: await res.text() })
    }
  }

  private context(fetch: (url: string, o: { payload: string | number[]; headers: Record<string, string>; contentType: string }) => unknown) {
    const g = this
    let waiting = false
    class Clock extends Date { static now() { return g.now } }
    const get = (_me: string, id: string, o: { format: string }) => {
      g.calls.push(`get ${o.format}`)
      const m = g.mails.find((x) => x.id === id)
      if (!m) throw new Error('Requested entity was not found.')
      const base = { id, threadId: id, internalDate: String(m.at), labelIds: m.labelIds ?? ['INBOX', 'Label_1'], sizeEstimate: m.raw.length }
      if (o.format === 'raw') {
        if (m.unreadable) throw new Error('Response too large')
        return { ...base, raw: [...new Int8Array(enc.encode(m.raw).buffer)] }
      }
      return o.format === 'metadata' ? { ...base, payload: { headers: [{ name: 'Subject', value: 'Big one' }] } } : base
    }
    return vm.createContext({
      Date: Clock,
      Logger: { log: (s: string) => { if (!waiting) g.logs.push(s) } },
      LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
      PropertiesService: { getScriptProperties: () => ({ getProperty: (k: string) => g.props[k] ?? null, setProperty: (k: string, v: string) => { if (!waiting) g.props[k] = v } }) },
      ScriptApp: {
        getProjectTriggers: () => g.triggers.map((t) => ({ getHandlerFunction: () => t })),
        deleteTrigger: () => { g.triggers.pop() },
        newTrigger: (f: string) => ({ timeBased: () => ({ everyMinutes: () => ({ create: () => g.triggers.push(f) }) }) }),
      },
      Utilities: {
        sleep: (ms: number) => { g.now += ms },
        formatDate: (d: Date, _tz: string, f: string) => f === 'H' ? String(new Date(d.getTime() + 330 * 60000).getUTCHours()) : d.toISOString(),
        getUuid: () => '01234567-89ab-cdef-0123-456789abcdef',
        newBlob: (s: string) => ({ getBytes: () => [...enc.encode(s)] }),
        base64DecodeWebSafe: (s: string) => [...Buffer.from(s, 'base64url')],
      },
      UrlFetchApp: {
        fetch: (url: string, o: never) => {
          if (waiting) throw new Error('__wait__')
          if (url.endsWith('do=mail')) g.now += g.perSend
          try { return fetch(url, o) } catch (e) { waiting = true; throw e }
        },
      },
      Gmail: { Users: {
        getProfile: () => ({ emailAddress: g.account }),
        Labels: { list: () => ({ labels: [{ id: 'INBOX', name: 'INBOX' }, { id: 'Label_1', name: 'बीमा, "DO"' }] }) },
        Messages: {
          get,
          list: (_me: string, o: { q: string; maxResults: number }) => {
            const after = Number(o.q.match(/after:(\d+)/)?.[1] ?? 0) * 1000
            const before = Number(o.q.match(/before:(\d+)/)?.[1] ?? 9e12) * 1000
            assert.match(o.q, /-in:drafts/)
            const found = g.mails.filter((m) => m.at >= after && m.at < before).sort((a, b) => b.at - a.at).slice(0, o.maxResults)
            return found.length ? { messages: found.map((m) => ({ id: m.id })) } : {}
          },
        },
      } },
    }, undefined) as vm.Context & { __loaded?: boolean }
  }
}
// Load Code.gs into every context.
const original = vm.runInContext
const load = (code: string, ctx: vm.Context) => { original(CODE, ctx); return original(code, ctx) }
;(vm as { runInContext: unknown }).runInContext = load

let n = 0
async function check(name: string, fn: () => void | Promise<void>) {
  await fn()
  n++
  console.log(`ok  ${name}`)
}
/** Every 5 minutes until the older mails are done. */
const nights = async (g: Google, max = 90) => {
  for (let i = 1; i <= max; i++) {
    await g.run('copyMails').catch(() => undefined)
    if (JSON.parse(g.props.SWEEP ?? '{}').done) return i
    g.now += 5 * 60000
  }
  throw new Error('never done')
}
const ready = async (mails: Mail[], store = new Memory()) => {
  const g = new Google(mails, store)
  await g.run('setup')
  return g
}

async function main() {
  await check('values Postgres refuses are cleaned', () => {
    assert.equal(clean('a\u0000b\uD83D c 😀'), 'ab\uFFFD c 😀')
    assert.equal(toParsed({ date: 'rubbish', attachments: [] }).sent_at, null)
    assert.equal(dec.decode(headerOf(enc.encode('A: 1\r\nB: 2\r\n\r\nbody'))), 'A: 1\r\nB: 2\r\n')
  })
  await check('setup: right account only, one key, one timer', async () => {
    const g = await ready([])
    const key = g.props.KEY
    assert.ok(key.length >= 32 && g.logs[0].includes(key))
    await g.run('setup')
    assert.deepEqual([g.props.KEY, g.triggers], [key, ['copyMails']])
    g.account = 'someone@gmail.com'
    await assert.rejects(g.run('setup'), /belongs in/)
    await g.run('stop')
    assert.deepEqual(g.triggers, [])
  })
  await check('no or wrong key: nothing is saved, and the script says what to do', async () => {
    const g = await ready([mail(1)])
    g.secret = ''
    await assert.rejects(g.run('copyMails'), /Save the key in Supabase first/)
    g.secret = 'x'.repeat(64)
    await assert.rejects(g.run('copyMails'), /not the one/)
    assert.equal(g.store.rows.length, 0)
  })
  await check('copies a mail whole, with its labels', async () => {
    const g = await ready([mail(1), mail(2, { labelIds: ['SENT'] })])
    await g.run('copyMails')
    const r = g.store.rows.find((x) => x.gmail_message_id === idOf(1))!
    assert.deepEqual([r.status, r.mail?.text, r.head.subject], ['stored', 'नमस्ते 1', 'Mail 1'])
    assert.deepEqual([r.meta.labels, r.meta.is_sent, r.meta.received_at], [['INBOX', 'बीमा, "DO"'], false, new Date(NOW - 60000).toISOString()])
    assert.equal(g.store.rows.find((x) => x.gmail_message_id === idOf(2))!.meta.is_sent, true)
  })
  await check('the next run opens no mail again', async () => {
    const g = await ready([mail(1), mail(2)])
    await g.run('copyMails')
    await g.run('copyMails')
    assert.deepEqual([g.calls, g.store.rows.length], [[], 2])
  })
  await check('night: goes back to fetch_from in several short runs, and not further', async () => {
    const mails = Array.from({ length: 330 }, (_, i) => mail(i * 90 + 1)) // 20 days back
    mails.push(mail(30 * 24 * 60))
    const g = await ready(mails)
    g.perSend = 1000
    const before = g.now
    await g.run('copyMails')
    assert.ok(g.now - before < 35000 && g.store.count('stored') < 15)
    assert.ok(await nights(g) > 10)
    assert.equal(g.store.count('stored'), 330)
    g.store.fetch_from = '2026-11-01'
    await g.run('copyMails')
    await nights(g)
    assert.equal(g.store.count('stored'), 331)
  })
  await check('day: only 2 new mails per run, newest first, older ones wait', async () => {
    const g = await ready([mail(3000), ...[1, 2, 3, 4, 5].map((n) => mail(n, { at: NOON - n * 60000 }))])
    g.now = NOON
    await g.run('copyMails')
    assert.deepEqual(g.store.rows.map((r) => r.gmail_message_id), [idOf(1), idOf(2)])
    for (let i = 0; i < 4; i++) await g.run('copyMails')
    assert.deepEqual([g.store.count('stored'), g.props.SWEEP], [5, undefined])
    g.now = NOON + 11 * 3600 * 1000
    await nights(g)
    assert.equal(g.store.count('stored'), 6)
  })
  await check('a slow database ends the run after that mail', async () => {
    const g = await ready([mail(1), mail(2), mail(3)])
    g.perSend = 11000
    await g.run('copyMails')
    assert.equal(g.store.count('stored'), 1)
    assert.match(g.logs.join(), /slow just now/)
  })
  await check('a new mail during the catch-up is copied in the next run', async () => {
    const g = await ready(Array.from({ length: 250 }, (_, i) => mail(i + 10)))
    g.perSend = 1000
    await g.run('copyMails')
    g.mails.push(mail(1))
    await g.run('copyMails')
    assert.ok(g.store.rows.some((r) => r.gmail_message_id === idOf(1)))
  })
  await check('many mails in the same second are all copied', async () => {
    const g = await ready(Array.from({ length: 150 }, (_, i) => mail(i, { at: NOW - 5000 - (i < 60 ? 0 : i * 100) })))
    await nights(g)
    assert.equal(g.store.count('stored'), 150)
  })
  await check('after a stop of 10 days everything missed is copied', async () => {
    const g = await ready([mail(5000)])
    await nights(g)
    g.now += 240 * 3600 * 1000
    g.mails.push(...Array.from({ length: 240 }, (_, i) => mail(1000 + i, { at: NOW + (i + 1) * 3500000 })))
    await g.run('copyMails')
    await nights(g)
    assert.equal(g.store.count('stored'), 241)
  })
  await check('a mail taken out of Spam days later is copied by the nightly look back', async () => {
    const g = await ready(Array.from({ length: 120 }, (_, i) => mail(i + 1)))
    await nights(g)
    g.mails.push(mail(2000))
    g.now += 24 * 3600 * 1000
    await g.run('copyMails')
    await nights(g)
    assert.equal(g.store.count('stored'), 121)
  })
  await check('a mail that cannot be saved is tried 3 times and does not block the others', async () => {
    const g = await ready([mail(1), mail(2), mail(3)])
    g.store.breakSaveOf = idOf(2)
    for (let i = 0; i < 6; i++) await g.run('copyMails').catch(() => undefined)
    const r = g.store.rows.find((x) => x.gmail_message_id === idOf(2))!
    assert.deepEqual([r.status, r.attempts, r.error], ['failed', 3, 'storage is down'])
    assert.deepEqual([g.store.count('stored'), JSON.parse(g.props.SWEEP).done], [2, true])
  })
  await check('a mail that kills the function each time is given up', async () => {
    const g = await ready([mail(1), mail(2)])
    g.store.dieOn = idOf(1)
    for (let i = 0; i < 6; i++) await g.run('copyMails').catch(() => undefined)
    assert.deepEqual([g.store.count('failed'), g.store.count('stored')], [1, 1])
  })
  await check('too large: who / subject kept', async () => {
    const g = await ready([mail(1, { unreadable: true })])
    await g.run('copyMails')
    assert.deepEqual([g.store.rows[0].status, g.store.rows[0].head.subject], ['skipped', 'Big one'])
  })
  await check('paused in Supabase: nothing is sent', async () => {
    const g = await ready([mail(1)])
    g.store.enabled = false
    await g.run('copyMails')
    assert.equal(g.store.rows.length, 0)
  })
  await check('only read access is asked for, and no key is in the files', () => {
    const m = JSON.parse(readFileSync(new URL('./gmail-apps-script/appsscript.json', import.meta.url), 'utf8'))
    assert.deepEqual(m.oauthScopes.filter((s: string) => /mail/.test(s)), ['https://www.googleapis.com/auth/gmail.readonly'])
    assert.doesNotMatch(CODE, /[0-9a-f]{32}|GmailApp/)
  })
  console.log(`\n${n} checks passed`)
}
main().catch((e) => { console.error(e); process.exit(1) })
