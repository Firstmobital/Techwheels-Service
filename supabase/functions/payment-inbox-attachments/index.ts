/**
 * payment-inbox-attachments — reads the payment statements that insurers and banks attach to their mails (DBL-0342).
 *
 * Takes no input. payment_inbox_attachment_tick() asks for a run in the database first; a call without that does
 * nothing, so verify_jwt = false is safe. Gmail is opened read-only and which mails to read is a Gmail search kept in
 * payment_inbox_attachment_state. Uses the same app passwords as payment-inbox-mail.
 */
import { createClient } from 'npm:@supabase/supabase-js@2'
import PostalMime from 'npm:postal-mime@2.4.4'
import { GmailBox, ImapError } from '../payment-inbox-mail/imap.ts'
import { readFile, type ReadFile } from './files.ts'

const MAX_BYTES = 12 * 1024 * 1024
const RUN_MS = 100_000
const PER_RUN = 40

const MAILBOXES: Record<string, string> = {
  'bodyshop.techwheels@gmail.com': 'GMAIL_APP_PASSWORD_BODYSHOP',
  'gmservice@techwheels.in': 'GMAIL_APP_PASSWORD_GMSERVICE',
}

const sb = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { persistSession: false } })

async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await sb.rpc(name, args)
  if (error) throw new Error(`${name}: ${error.message}`)
  return data as T
}

async function readMailbox(mailbox: string, password: string, query: string, until: number): Promise<string> {
  const conn = await Deno.connectTls({ hostname: 'imap.gmail.com', port: 993 })
  // Closing the connection ends a read that hangs.
  const timer = setTimeout(() => conn.close(), Math.max(until - Date.now(), 1000))
  try {
    const box = await GmailBox.open(conn, mailbox, password)
    const found = await box.search(query)
    const todo = await rpc<string[]>('payment_inbox_attachment_claim', { p_mailbox: mailbox, p_ids: found.map((f) => f.id), p_limit: PER_RUN })
    let done = 0
    for (const id of todo) {
      if (Date.now() > until - 15_000) break
      let files: ReadFile[] = []
      let head: Record<string, unknown> = {}
      let problem: string | null = null
      try {
        const raw = await box.message(id, MAX_BYTES)
        if (!raw) throw new Error('This mail is no longer in the mailbox.')
        const mail = await PostalMime.parse(raw)
        head = { sender: mail.from?.address ?? null, subject: mail.subject ?? null, mail_at: mail.date ?? null }
        for (const a of mail.attachments) {
          if (/^image\//i.test(a.mimeType)) continue
          files.push(...await readFile(a.filename || 'attachment', typeof a.content === 'string' ? new TextEncoder().encode(a.content) : new Uint8Array(a.content)))
        }
      } catch (e) {
        if (e instanceof ImapError && e.code === 'protocol') throw e
        problem = e instanceof Error ? e.message : String(e)
        files = []
      }
      await rpc('payment_inbox_attachment_save', { p_message_id: id, p_head: head, p_files: files, p_error: problem })
      done++
    }
    await box.close()
    return `${found.length} found, ${done} read`
  } finally {
    clearTimeout(timer)
    try {
      conn.close()
    } catch {
      // already closed
    }
  }
}

Deno.serve(async () => {
  try {
    const query = await rpc<string | null>('payment_inbox_attachment_begin', {})
    if (!query) return Response.json({ ok: true, ran: false })
    const until = Date.now() + RUN_MS
    const result = Object.fromEntries(await Promise.all(Object.entries(MAILBOXES).map(async ([mailbox, secret]) => {
      const password = (Deno.env.get(secret) ?? '').replace(/\s+/g, '')
      if (!password) return [mailbox, 'not connected']
      return [mailbox, await readMailbox(mailbox, password, query, until).catch((e) => `failed: ${e instanceof Error ? e.message : e}`.slice(0, 200))]
    })))
    await rpc('payment_inbox_attachment_end', { p_result: result })
    return Response.json({ ok: true, ran: true })
  } catch (e) {
    console.error('payment-inbox-attachments', e instanceof Error ? e.message : e)
    return Response.json({ ok: false }, { status: 500 })
  }
})
