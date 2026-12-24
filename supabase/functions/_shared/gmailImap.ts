/**
 * Just enough IMAP to read Gmail. Read-only: EXAMINE and BODY.PEEK leave the mailbox untouched (the mail
 * stays unread, nothing is moved or deleted). Used by payment-inbox-mail and gmail-mail-sync.
 */
export type Conn = {
  read(p: Uint8Array): Promise<number | null>
  write(p: Uint8Array): Promise<number>
  close(): void
}

export class ImapError extends Error {
  constructor(public code: 'login_failed' | 'too_large' | 'protocol', message: string) {
    super(message)
  }
}

export type Reply = { text: string; literals: Uint8Array[] }

const enc = new TextEncoder()
const dec = new TextDecoder()
const quote = (s: string) => {
  if (/[\r\n]/.test(s)) throw new ImapError('protocol', 'bad value')
  return `"${s.replace(/([\\"])/g, '\\$1')}"`
}

export class Imap {
  private buf = new Uint8Array(0)
  private tag = 0
  constructor(private conn: Conn) {}

  private async fill(): Promise<void> {
    const p = new Uint8Array(64 * 1024)
    const n = await this.conn.read(p)
    if (n === null) throw new ImapError('protocol', 'Gmail closed the connection')
    const next = new Uint8Array(this.buf.length + n)
    next.set(this.buf)
    next.set(p.subarray(0, n), this.buf.length)
    this.buf = next
  }

  private async line(): Promise<string> {
    let from = 0
    for (;;) {
      const i = this.buf.indexOf(10, from)
      if (i >= 0) {
        const s = dec.decode(this.buf.subarray(0, i)).replace(/\r$/, '')
        this.buf = this.buf.slice(i + 1)
        return s
      }
      from = this.buf.length
      await this.fill()
    }
  }

  private async bytes(n: number): Promise<Uint8Array> {
    const out = new Uint8Array(n)
    let have = Math.min(n, this.buf.length)
    out.set(this.buf.subarray(0, have))
    this.buf = this.buf.slice(have)
    while (have < n) {
      const got = await this.conn.read(out.subarray(have))
      if (got === null) throw new ImapError('protocol', 'Gmail closed the connection')
      have += got
    }
    return out
  }

  /** One response, with the raw bytes of any {n} literals inside it. */
  private async reply(): Promise<Reply> {
    const literals: Uint8Array[] = []
    let text = ''
    for (;;) {
      const l = await this.line()
      text += l
      const m = l.match(/\{(\d+)\}$/)
      if (!m) return { text, literals }
      literals.push(await this.bytes(Number(m[1])))
    }
  }

  async greeting(): Promise<void> {
    await this.reply()
  }

  async command(cmd: string): Promise<{ ok: boolean; status: string; replies: Reply[] }> {
    const tag = `T${++this.tag}`
    const data = enc.encode(`${tag} ${cmd}\r\n`)
    for (let sent = 0; sent < data.length; ) sent += await this.conn.write(data.subarray(sent))
    const replies: Reply[] = []
    for (;;) {
      const r = await this.reply()
      if (r.text.startsWith(`${tag} `)) {
        const status = r.text.slice(tag.length + 1)
        return { ok: /^OK\b/i.test(status), status, replies }
      }
      replies.push(r)
    }
  }
}

/** Logs in and opens "All Mail" read-only (every mail except Spam and Bin). */
export async function openAllMail(conn: Conn, user: string, password: string): Promise<{ imap: Imap; uidValidity: number }> {
  const imap = new Imap(conn)
  await imap.greeting()
  if (!(await imap.command(`LOGIN ${quote(user)} ${quote(password)}`)).ok) {
    throw new ImapError('login_failed', 'Gmail did not accept the app password')
  }
  // "All Mail" has another name in other languages; \All marks it.
  const list = await imap.command('LIST "" "*"')
  const all = list.replies.find((r) => /^\* LIST \([^)]*\\All\b/i.test(r.text))
  const name = all?.text.match(/^\* LIST \([^)]*\) (?:"[^"]*"|NIL) (.+)$/i)?.[1] ?? 'INBOX'
  const opened = await imap.command(`EXAMINE ${name}`)
  if (!opened.ok) throw new ImapError('protocol', 'Could not open the mailbox')
  const uidValidity = Number(opened.replies.map((r) => r.text.match(/UIDVALIDITY (\d+)/i)?.[1]).find(Boolean) ?? 0)
  return { imap, uidValidity }
}

/** The mail's number in the open mailbox, or null when it is not there. */
export async function findUid(imap: Imap, gmailId: string): Promise<number | null> {
  if (!/^[0-9a-f]{16}$/.test(gmailId)) throw new ImapError('protocol', 'bad message id')
  const found = await imap.command(`UID SEARCH X-GM-MSGID ${BigInt(`0x${gmailId}`)}`)
  const uid = found.replies.map((r) => r.text.match(/^\* SEARCH (\d+)/i)?.[1]).find(Boolean)
  return uid ? Number(uid) : null
}

export async function fetchRaw(imap: Imap, uid: number): Promise<Uint8Array> {
  const got = await imap.command(`UID FETCH ${uid} (BODY.PEEK[])`)
  const raw = got.replies.find((r) => r.literals.length > 0)?.literals[0]
  if (!raw) throw new ImapError('protocol', 'Gmail sent an empty message')
  return raw
}

/** The raw message, or null when this mailbox does not have it (deleted, or in Spam / Bin). */
export async function fetchGmailMessage(conn: Conn, user: string, password: string, gmailId: string, maxBytes: number): Promise<Uint8Array | null> {
  if (!/^[0-9a-f]{16}$/.test(gmailId)) throw new ImapError('protocol', 'bad message id')
  const { imap } = await openAllMail(conn, user, password)
  const uid = await findUid(imap, gmailId)
  if (!uid) return null

  const size = await imap.command(`UID FETCH ${uid} (RFC822.SIZE)`)
  const n = Number(size.replies.map((r) => r.text.match(/RFC822\.SIZE (\d+)/i)?.[1]).find(Boolean) ?? 0)
  if (n > maxBytes) throw new ImapError('too_large', 'This mail is too large to show here')

  const raw = await fetchRaw(imap, uid)
  await imap.command('LOGOUT').catch(() => undefined)
  return raw
}
