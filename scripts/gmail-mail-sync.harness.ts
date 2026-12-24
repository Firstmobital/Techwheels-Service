/**
 * gmail-mail-sync harness (no DB, no network): a small fake Gmail IMAP server and an in-memory store.
 * Run: npx tsx scripts/gmail-mail-sync.harness.ts
 */
import assert from 'node:assert/strict'
import { fetchGmailMessage, ImapError, openAllMail, type Conn } from '../supabase/functions/_shared/gmailImap.ts'
import { imapDate, internalDate, LIMITS, parseMeta, syncMailbox, type Known, type Parsed, type State, type Store } from '../supabase/functions/gmail-mail-sync/sync.ts'
import { clean, toParsed } from '../supabase/functions/gmail-mail-sync/mail.ts'

type Mail = { uid: number; id: string; raw: string; size?: number; labels?: string }
const enc = new TextEncoder()
const dec = new TextDecoder()

class FakeGmail implements Conn {
  commands: string[] = []
  private out: Uint8Array[] = [enc.encode('* OK ready\r\n')]
  constructor(private mails: Mail[], private password = 'secret', private chunk = 7, private dieOnBodyOf = 0) {}
  close() {}
  async read(p: Uint8Array) {
    const next = this.out[0]
    if (!next) return null
    const n = Math.min(p.length, this.chunk, next.length)
    p.set(next.subarray(0, n))
    if (n === next.length) this.out.shift()
    else this.out[0] = next.subarray(n)
    return n
  }
  async write(data: Uint8Array) {
    const line = dec.decode(data).trimEnd()
    const [, tag, cmd] = line.match(/^(\S+) (.*)$/)!
    this.commands.push(cmd)
    const say = (s: string) => this.out.push(enc.encode(s))
    let m
    if (cmd.startsWith('LOGIN')) return say(cmd.endsWith(`"${this.password}"`) ? `${tag} OK\r\n` : `${tag} NO bad\r\n`), data.length
    if (cmd.startsWith('LIST')) say('* LIST (\\HasNoChildren) "/" "INBOX"\r\n* LIST (\\All \\HasNoChildren) "/" "[Gmail]/All Mail"\r\n')
    else if (cmd.startsWith('EXAMINE')) say('* OK [UIDVALIDITY 11] ok\r\n')
    else if ((m = cmd.match(/^UID SEARCH X-GM-MSGID (\d+)/))) {
      say(`* SEARCH${this.mails.filter((x) => BigInt(`0x${x.id}`) === BigInt(m![1])).map((x) => ` ${x.uid}`).join('')}\r\n`)
    } else if ((m = cmd.match(/^UID SEARCH UID (\d+):\*/))) {
      const last = this.mails[this.mails.length - 1]
      say(`* SEARCH${this.mails.filter((x) => x.uid >= Number(m![1]) || x === last).map((x) => ` ${x.uid}`).join('')}\r\n`)
    } else if ((m = cmd.match(/^UID FETCH (\S+) \((.*)\)$/))) {
      for (const uid of m[1].split(',').map(Number)) {
        const x = this.mails.find((y) => y.uid === uid)
        if (!x) continue
        if (m[2] === 'BODY.PEEK[]') {
          if (uid === this.dieOnBodyOf) { this.out.length = 0; return data.length }
          say(`* 1 FETCH (UID ${uid} BODY[] {${enc.encode(x.raw).length}}\r\n${x.raw})\r\n`)
        } else if (m[2] === 'RFC822.SIZE') say(`* 1 FETCH (RFC822.SIZE ${x.size ?? x.raw.length} UID ${uid})\r\n`)
        else {
          const h = x.raw.split('\r\n\r\n')[0] + '\r\n\r\n'
          say(`* 1 FETCH (X-GM-THRID ${BigInt(`0x${x.id}`)} X-GM-MSGID ${BigInt(`0x${x.id}`)} X-GM-LABELS (${x.labels ?? '"\\\\Inbox"'}) UID ${uid} RFC822.SIZE ${x.size ?? x.raw.length} INTERNALDATE "24-Dec-2026 12:48:57 +0530" BODY[HEADER.FIELDS (FROM)] {${enc.encode(h).length}}\r\n${h})\r\n`)
        }
      }
    }
    say(`${tag} OK done\r\n`)
    return data.length
  }
}

type Row = Known & { subject?: string | null; mail?: Parsed; error?: string }
class Memory implements Store {
  rows: Row[] = []
  breakSaveOf = ''
  async known(ids: string[]) { return this.rows.filter((r) => ids.includes(r.gmail_message_id)).map((r) => ({ ...r })) }
  async failed(max: number, limit: number) { return this.rows.filter((r) => r.status === 'failed' && r.attempts < max).slice(0, limit).map((r) => ({ ...r })) }
  async begin(meta: { gmail_message_id: string }, head: { subject: string | null }, attempts: number) {
    let r = this.rows.find((x) => x.gmail_message_id === meta.gmail_message_id)
    if (!r) this.rows.push((r = { id: this.rows.length + 1, gmail_message_id: meta.gmail_message_id, status: 'pending', attempts }))
    Object.assign(r, { status: 'pending', attempts, subject: head.subject })
    return r.id
  }
  async save(id: number, mail: Parsed) {
    const r = this.rows[id - 1]
    if (r.gmail_message_id === this.breakSaveOf) throw new Error('storage is down')
    Object.assign(r, { status: 'stored', mail })
  }
  async mark(id: number, status: string, error: string) { Object.assign(this.rows[id - 1], { status, error }) }
}
/** Only what these tests need; the real reader is postal-mime. */
const parse = async (raw: Uint8Array) => {
  const s = dec.decode(raw)
  return toParsed({ subject: s.match(/^Subject: (.*)$/m)?.[1].trim(), text: s.split('\r\n\r\n')[1], attachments: [] })
}
const idOf = (n: number) => (0x1900000000000000n + BigInt(n)).toString(16)
const mail = (uid: number, extra: Partial<Mail> = {}): Mail => ({ uid, id: idOf(uid), raw: `Subject: Mail ${uid}\r\n\r\nनमस्ते ${uid}`, ...extra })
const start = (): State => ({ last_uid: 0, uid_validity: null, fetch_from: '2026-12-01' })
async function sync(server: FakeGmail, state: State, store: Memory) {
  const { imap, uidValidity } = await openAllMail(server, 'a@gmail.com', 'secret')
  return await syncMailbox(imap, uidValidity, state, store, parse)
}

let n = 0
async function check(name: string, fn: () => void | Promise<void>) {
  await fn()
  n++
  console.log(`ok  ${name}`)
}

async function main() {
  await check('dates', () => {
    assert.equal(imapDate('2026-12-01'), '1-Dec-2026')
    assert.equal(internalDate(' 4-Dec-2026 12:48:57 +0530'), '2026-12-04T07:18:57.000Z')
    assert.equal(internalDate(''), null)
  })
  await check('labels, also with brackets and words that look like numbers', () => {
    const m = parseMeta('* 1 FETCH (X-GM-LABELS ("\\\\Inbox" "\\\\Sent" "A (b) UID 9" Work) X-GM-THRID 16 X-GM-MSGID 17 UID 5 RFC822.SIZE 20)', [])!
    assert.deepEqual(m.labels, ['Inbox', 'Sent', 'A (b) UID 9', 'Work'])
    assert.equal(m.uid, 5)
    assert.equal(m.gmail_message_id, '0000000000000011')
  })
  await check('values Postgres refuses are cleaned', () => {
    assert.equal(clean('a\u0000b\uD83D c 😀'), 'ab\uFFFD c 😀')
    assert.equal(toParsed({ date: 'rubbish', attachments: [] }).sent_at, null)
    assert.deepEqual(toParsed({ to: [{ name: 'g', group: [{ name: '', address: 'X@Y.in' }] }], attachments: [] }).to_addresses, [{ name: '', address: 'x@y.in' }])
  })
  await check('copies new mails once, and nothing on the next run', async () => {
    const store = new Memory()
    const server = new FakeGmail([mail(3), mail(8)])
    const r = await sync(server, start(), store)
    assert.deepEqual([r.last_uid, r.saved, r.uid_validity], [8, 2, 11])
    assert.equal(store.rows[0].mail?.text, 'नमस्ते 3')
    const again = await sync(new FakeGmail([mail(3), mail(8)]), { ...start(), last_uid: 8, uid_validity: 11 }, store)
    assert.deepEqual([again.last_uid, again.saved, store.rows.length], [8, 0, 2])
  })
  await check('only reads: no command that changes the mailbox', async () => {
    const server = new FakeGmail([mail(1)])
    await sync(server, start(), new Memory())
    assert.ok(server.commands.some((c) => c.startsWith('EXAMINE "[Gmail]/All Mail"')))
    for (const c of server.commands) assert.match(c, /^(LOGIN|LIST|EXAMINE|UID SEARCH|UID FETCH)/)
    for (const c of server.commands) assert.doesNotMatch(c, /[ (]BODY\[/)
  })
  await check('Gmail renumbers the mailbox: read again, no duplicates', async () => {
    const store = new Memory()
    await sync(new FakeGmail([mail(3)]), start(), store)
    const r = await sync(new FakeGmail([{ ...mail(3), uid: 1 }, mail(9)]), { ...start(), last_uid: 500, uid_validity: 10 }, store)
    assert.deepEqual([r.last_uid, r.saved, store.rows.length], [9, 1, 2])
  })
  await check('a mail that cannot be saved does not block the others, and is tried 3 times', async () => {
    const store = new Memory()
    store.breakSaveOf = idOf(1)
    const box = [mail(1), mail(2)]
    let s = start()
    for (let i = 0; i < 5; i++) {
      const r = await sync(new FakeGmail(box), s, store)
      s = { ...s, last_uid: r.last_uid, uid_validity: r.uid_validity }
    }
    assert.equal(s.last_uid, 2)
    assert.deepEqual(store.rows.map((r) => [r.status, r.attempts]), [['failed', 3], ['stored', 1]])
    assert.equal(store.rows[0].subject, 'Mail 1')
  })
  await check('a failed mail is saved on a later try', async () => {
    const store = new Memory()
    store.breakSaveOf = idOf(1)
    const r = await sync(new FakeGmail([mail(1)]), start(), store)
    store.breakSaveOf = ''
    await sync(new FakeGmail([mail(1)]), { ...start(), last_uid: r.last_uid, uid_validity: 11 }, store)
    assert.equal(store.rows[0].status, 'stored')
  })
  await check('a mail that kills every run is given up after 3 tries, then the rest continues', async () => {
    const store = new Memory()
    for (let i = 0; i < 3; i++) await assert.rejects(sync(new FakeGmail([mail(1), mail(2)], 'secret', 7, 1), start(), store))
    const r = await sync(new FakeGmail([mail(1), mail(2)], 'secret', 7, 1), start(), store)
    assert.equal(r.last_uid, 2)
    assert.deepEqual(store.rows.map((x) => x.status), ['failed', 'stored'])
  })
  await check('too large: who / subject kept, mail not downloaded', async () => {
    const store = new Memory()
    const server = new FakeGmail([mail(1, { size: LIMITS.maxMailBytes + 1 })])
    const r = await sync(server, start(), store)
    assert.deepEqual([r.last_uid, store.rows[0].status, store.rows[0].subject], [1, 'skipped', 'Mail 1'])
    assert.ok(!server.commands.some((c) => c.includes('BODY.PEEK[])')))
  })
  await check('stops at the per-run limits and goes on from there', async () => {
    const store = new Memory()
    const box = Array.from({ length: 60 }, (_, i) => mail(i + 1))
    const a = await sync(new FakeGmail(box, 'secret', 4096), start(), store)
    assert.deepEqual([a.saved, a.last_uid, a.more], [25, 25, true])
    const b = await sync(new FakeGmail(box, 'secret', 4096), { ...start(), last_uid: 25, uid_validity: 11 }, store)
    const c = await sync(new FakeGmail(box, 'secret', 4096), { ...start(), last_uid: b.last_uid, uid_validity: 11 }, store)
    assert.deepEqual([c.last_uid, c.more, store.rows.filter((r) => r.status === 'stored').length], [60, false, 60])
    const big = [mail(1, { size: 6e6 }), mail(2, { size: 6e6 })]
    assert.equal((await sync(new FakeGmail(big), start(), new Memory())).saved, 1)
  })
  await check('wrong app password', async () => {
    await assert.rejects(openAllMail(new FakeGmail([], 'other'), 'a@gmail.com', 'secret'), (e) => e instanceof ImapError && e.code === 'login_failed')
  })
  await check('payment-inbox-mail still reads one mail by its Gmail id', async () => {
    const raw = await fetchGmailMessage(new FakeGmail([mail(4)]), 'a@gmail.com', 'secret', idOf(4), 1e6)
    assert.equal(dec.decode(raw!), mail(4).raw)
    assert.equal(await fetchGmailMessage(new FakeGmail([mail(4)]), 'a@gmail.com', 'secret', idOf(5), 1e6), null)
    await assert.rejects(fetchGmailMessage(new FakeGmail([mail(4, { size: 2e6 })]), 'a@gmail.com', 'secret', idOf(4), 1e6), (e) => e instanceof ImapError && e.code === 'too_large')
  })
  console.log(`\n${n} checks passed`)
}
main()
