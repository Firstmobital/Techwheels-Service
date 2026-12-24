/**
 * The copying itself, without Supabase or Gmail wired in, so scripts/gmail-mail-sync.harness.ts can test it.
 * No AI: the mail is stored as Gmail gives it.
 */
import { fetchRaw, findUid, Imap, ImapError } from '../_shared/gmailImap.ts'

export const LIMITS = {
  maxMails: 25,
  /** Edge functions get about 2 s of CPU per call; opening large mails uses most of it. */
  maxBytesPerRun: 8 * 1024 * 1024,
  maxMailBytes: 30 * 1024 * 1024,
  maxAttempts: 3,
  retries: 5,
}

export type Address = { name: string; address: string }
export type Meta = {
  uid: number
  gmail_message_id: string
  gmail_thread_id: string
  size_bytes: number
  received_at: string | null
  labels: string[]
  header: Uint8Array
}
export type Head = {
  rfc_message_id: string | null
  from_name: string | null
  from_address: string | null
  to_addresses: Address[]
  cc_addresses: Address[]
  subject: string | null
  sent_at: string | null
}
export type File = { name: string; type: string; cid: string | null; bytes: Uint8Array }
export type Parsed = Head & { text: string | null; html: string | null; files: File[] }
export type Known = { id: number; gmail_message_id: string; status: string; attempts: number }

export type Store = {
  known(ids: string[]): Promise<Known[]>
  /** Mails that failed before and have tries left. */
  failed(maxAttempts: number, limit: number): Promise<Known[]>
  /** Saves who / when / subject and counts the try, before the mail itself is read. */
  begin(meta: Meta, head: Head, attempts: number): Promise<number>
  save(id: number, mail: Parsed): Promise<void>
  mark(id: number, status: 'failed' | 'skipped', error: string): Promise<void>
}
export type State = { last_uid: number; uid_validity: number | null; fetch_from: string }
export type Result = { last_uid: number; uid_validity: number; saved: number; failed: number; more: boolean }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** 2026-12-01 → 1-Dec-2026 */
export function imapDate(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!m) throw new ImapError('protocol', 'bad date')
  return `${Number(m[3])}-${MONTHS[Number(m[2]) - 1]}-${m[1]}`
}

/** "24-Dec-2026 12:48:57 +0530" → ISO */
export function internalDate(s: string): string | null {
  const m = s.trim().match(/^(\d{1,2})-(\w{3})-(\d{4}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})$/)
  const month = m ? MONTHS.indexOf(m[2]) + 1 : 0
  if (!m || !month) return null
  return new Date(`${m[3]}-${String(month).padStart(2, '0')}-${m[1].padStart(2, '0')}T${m[4]}${m[5]}:${m[6]}`).toISOString()
}

const hexId = (dec: string) => BigInt(dec).toString(16).padStart(16, '0')

export function parseMeta(text: string, literals: Uint8Array[]): Meta | null {
  // Label names are free text: leave them out when looking for the numbers.
  const bare = text.replace(/"(?:\\.|[^"\\])*"/g, '""')
  const uid = bare.match(/\bUID (\d+)/)?.[1]
  const msg = bare.match(/X-GM-MSGID (\d+)/)?.[1]
  const thread = bare.match(/X-GM-THRID (\d+)/)?.[1]
  if (!uid || !msg || !thread) return null
  const labels = text.match(/X-GM-LABELS \(((?:"(?:\\.|[^"\\])*"|[^")])*)\)/)?.[1] ?? ''
  return {
    uid: Number(uid),
    gmail_message_id: hexId(msg),
    gmail_thread_id: hexId(thread),
    size_bytes: Number(bare.match(/RFC822\.SIZE (\d+)/)?.[1] ?? 0),
    received_at: internalDate(text.match(/INTERNALDATE "([^"]+)"/)?.[1] ?? ''),
    labels: [...labels.matchAll(/"((?:\\.|[^"\\])*)"|(\S+)/g)].map((l) => (l[1] ?? l[2]).replace(/\\(["\\])/g, '$1').replace(/^\\+/, '')),
    header: literals[literals.length - 1] ?? new Uint8Array(0),
  }
}

async function readMeta(imap: Imap, uids: number[]): Promise<Meta[]> {
  const r = await imap.command(
    `UID FETCH ${uids.join(',')} (UID X-GM-MSGID X-GM-THRID X-GM-LABELS INTERNALDATE RFC822.SIZE ` +
      `BODY.PEEK[HEADER.FIELDS (FROM TO CC SUBJECT DATE MESSAGE-ID MIME-VERSION)])`,
  )
  if (!r.ok) throw new ImapError('protocol', 'Gmail refused to list the mails')
  return r.replies
    .map((x) => parseMeta(x.text, x.literals))
    .filter((x): x is Meta => x !== null)
    .sort((a, b) => a.uid - b.uid)
}

/**
 * Copies the next mails, oldest first. `last_uid` moves past a mail only once it is saved, or its failure is
 * written down, so a crash part-way repeats that mail instead of losing it.
 */
export async function syncMailbox(
  imap: Imap,
  uidValidity: number,
  state: State,
  store: Store,
  parse: (raw: Uint8Array) => Promise<Parsed>,
  onProgress: (r: Result) => void = () => {},
  outOfTime: () => boolean = () => false,
): Promise<Result> {
  // Gmail renumbered the mailbox: go through it again; mails already saved are recognised by their Gmail id.
  const sameNumbers = state.uid_validity === null || Number(state.uid_validity) === uidValidity
  const out: Result = { last_uid: sameNumbers ? Number(state.last_uid) : 0, uid_validity: uidValidity, saved: 0, failed: 0, more: false }
  let mails = 0
  let bytes = 0
  const full = (next: number) =>
    outOfTime() || mails >= LIMITS.maxMails || (mails > 0 && bytes + next > LIMITS.maxBytesPerRun)

  async function copy(meta: Meta, attemptsBefore: number): Promise<void> {
    const head = await parse(meta.header).catch(() => null)
    const id = await store.begin(
      meta,
      head ?? { rfc_message_id: null, from_name: null, from_address: null, to_addresses: [], cc_addresses: [], subject: null, sent_at: null },
      attemptsBefore + 1,
    )
    if (meta.size_bytes > LIMITS.maxMailBytes) {
      await store.mark(id, 'skipped', `Mail is ${Math.round(meta.size_bytes / 1048576)} MB; open it in Gmail`)
      out.failed++
      return
    }
    mails++
    bytes += meta.size_bytes
    const raw = await fetchRaw(imap, meta.uid)
    try {
      await store.save(id, await parse(raw))
      out.saved++
    } catch (e) {
      await store.mark(id, 'failed', e instanceof Error ? e.message : String(e))
      out.failed++
    }
  }

  for (const row of await store.failed(LIMITS.maxAttempts, LIMITS.retries)) {
    if (full(0)) break
    const uid = await findUid(imap, row.gmail_message_id)
    const meta = uid ? (await readMeta(imap, [uid]))[0] : undefined
    if (!meta) await store.mark(row.id, 'skipped', 'The mail is no longer in the mailbox')
    else await copy(meta, row.attempts)
  }

  const found = await imap.command(`UID SEARCH UID ${out.last_uid + 1}:* SINCE ${imapDate(state.fetch_from)} X-GM-RAW "-in:drafts"`)
  if (!found.ok) throw new ImapError('protocol', 'Gmail refused the search')
  const uids = found.replies
    .flatMap((r) => (/^\* SEARCH/i.test(r.text) ? (r.text.match(/\d+/g) ?? []) : []))
    .map(Number)
    // "n:*" always includes the last mail, even an old one.
    .filter((u) => u > out.last_uid)
    .sort((a, b) => a - b)
  onProgress(out)

  for (let i = 0; i < uids.length; i += 50) {
    if (full(0)) {
      out.more = true
      return out
    }
    const metas = await readMeta(imap, uids.slice(i, i + 50))
    const known = new Map((await store.known(metas.map((m) => m.gmail_message_id))).map((k) => [k.gmail_message_id, k]))
    for (const meta of metas) {
      const k = known.get(meta.gmail_message_id)
      if (!k || k.status === 'pending' || k.status === 'failed') {
        if (k && k.attempts >= LIMITS.maxAttempts) {
          // "pending" with no tries left: the function died on this mail each time.
          if (k.status === 'pending') await store.mark(k.id, 'failed', 'Could not be read; open it in Gmail')
        } else {
          if (full(meta.size_bytes)) {
            out.more = true
            return out
          }
          await copy(meta, k?.attempts ?? 0)
        }
      }
      out.last_uid = meta.uid
      onProgress(out)
    }
  }
  return out
}
