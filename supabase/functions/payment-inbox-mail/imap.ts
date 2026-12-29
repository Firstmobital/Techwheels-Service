/**
 * Just enough IMAP to read one Gmail message by its Gmail id. Read-only: EXAMINE and BODY.PEEK leave
 * the mailbox untouched (the mail stays unread, nothing is moved or deleted).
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

type Reply = { text: string; literals: Uint8Array[] }

const enc = new TextEncoder()
const dec = new TextDecoder()
const quote = (s: string) => {
  if (/[\r\n]/.test(s)) throw new ImapError('protocol', 'bad value')
  return `"${s.replace(/([\\"])/g, '\\$1')}"`
}

class Imap {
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

/** One signed-in, read-only look at a Gmail account's "All Mail". */
export class GmailBox {
  private constructor(private imap: Imap) {}

  static async open(conn: Conn, user: string, password: string): Promise<GmailBox> {
    const imap = new Imap(conn)
    await imap.greeting()
    if (!(await imap.command(`LOGIN ${quote(user)} ${quote(password)}`)).ok) {
      throw new ImapError('login_failed', 'Gmail did not accept the app password')
    }
    // "All Mail" has another name in other languages; \All marks it.
    const list = await imap.command('LIST "" "*"')
    const all = list.replies.find((r) => /^\* LIST \([^)]*\\All\b/i.test(r.text))
    const name = all?.text.match(/^\* LIST \([^)]*\) (?:"[^"]*"|NIL) (.+)$/i)?.[1] ?? 'INBOX'
    if (!(await imap.command(`EXAMINE ${name}`)).ok) throw new ImapError('protocol', 'Could not open the mailbox')
    return new GmailBox(imap)
  }

  private async uids(criteria: string): Promise<string[]> {
    const found = await this.imap.command(`UID SEARCH ${criteria}`)
    if (!found.ok) throw new ImapError('protocol', 'Gmail did not accept the search')
    return found.replies.flatMap((r) => r.text.match(/^\* SEARCH ([\d ]+)/i)?.[1].trim().split(' ') ?? [])
  }

  /** Gmail ids of the mails a normal Gmail search finds. */
  async search(query: string): Promise<{ id: string; uid: string }[]> {
    const uids = await this.uids(`X-GM-RAW ${quote(query)}`)
    const out: { id: string; uid: string }[] = []
    for (let i = 0; i < uids.length; i += 500) {
      const got = await this.imap.command(`UID FETCH ${uids.slice(i, i + 500).join(',')} (X-GM-MSGID)`)
      for (const r of got.replies) {
        const id = r.text.match(/X-GM-MSGID (\d+)/i)?.[1]
        const uid = r.text.match(/\bUID (\d+)/i)?.[1]
        if (id && uid) out.push({ id: BigInt(id).toString(16).padStart(16, '0'), uid })
      }
    }
    return out
  }

  /** The raw message, or null when this mailbox does not have it (deleted, or in Spam / Bin). */
  async message(gmailId: string, maxBytes: number): Promise<Uint8Array | null> {
    if (!/^[0-9a-f]{16}$/.test(gmailId)) throw new ImapError('protocol', 'bad message id')
    const [uid] = await this.uids(`X-GM-MSGID ${BigInt(`0x${gmailId}`)}`)
    if (!uid) return null
    const size = await this.imap.command(`UID FETCH ${uid} (RFC822.SIZE)`)
    const n = Number(size.replies.map((r) => r.text.match(/RFC822\.SIZE (\d+)/i)?.[1]).find(Boolean) ?? 0)
    if (n > maxBytes) throw new ImapError('too_large', 'This mail is too large to show here')
    const got = await this.imap.command(`UID FETCH ${uid} (BODY.PEEK[])`)
    const raw = got.replies.find((r) => r.literals.length > 0)?.literals[0]
    if (!raw) throw new ImapError('protocol', 'Gmail sent an empty message')
    return raw
  }

  async close(): Promise<void> {
    await this.imap.command('LOGOUT').catch(() => undefined)
  }
}

export async function fetchGmailMessage(conn: Conn, user: string, password: string, gmailId: string, maxBytes: number): Promise<Uint8Array | null> {
  if (!/^[0-9a-f]{16}$/.test(gmailId)) throw new ImapError('protocol', 'bad message id')
  const box = await GmailBox.open(conn, user, password)
  const raw = await box.message(gmailId, maxBytes)
  if (raw) await box.close()
  return raw
}
