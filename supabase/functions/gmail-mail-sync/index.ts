/**
 * gmail-mail-sync — copies new mails of our Gmail mailboxes into gmail_messages / gmail_attachments (DBL-0278).
 *
 * No AI. Takes no input and answers nothing about the mails, so verify_jwt = false: the database calls it every
 * 5 minutes and gmail_sync_claim() lets only one run at a time through. Read-only on Gmail (see gmailImap.ts).
 * Secret (Supabase → Edge Functions → Secrets), a Google app password: GMAIL_APP_PASSWORD_BODYSHOP
 */
import { createClient } from 'npm:@supabase/supabase-js@2'
import PostalMime from 'npm:postal-mime@2.4.4'
import { ImapError, openAllMail } from '../_shared/gmailImap.ts'
import { type Result, type State, type Store, syncMailbox } from './sync.ts'
import { clean, toParsed } from './mail.ts'

const BUCKET = 'gmail-attachments'
const WORK_MS = 80_000
const TIMEOUT_MS = 110_000
const SECRETS: Record<string, string> = { 'bodyshop.techwheels@gmail.com': 'GMAIL_APP_PASSWORD_BODYSHOP' }

const sb = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', {
  auth: { persistSession: false },
})

/** The same logo or PDF arrives many times: a file is stored once, under the hash of its content. */
async function storeFile(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', bytes as BufferSource)
  const path = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('')
  const { error } = await sb.storage.from(BUCKET).upload(path, bytes as unknown as Blob, { contentType: 'application/octet-stream', upsert: false })
  if (error && !/exists|duplicate/i.test(error.message)) throw new Error(`attachment: ${error.message}`)
  return path
}

function storeFor(mailbox: string): Store {
  const check = (error: { message: string } | null) => {
    if (error) throw new Error(`database: ${error.message}`)
  }
  const cols = 'id, gmail_message_id, status, attempts'
  return {
    async known(ids) {
      const { data, error } = await sb.from('gmail_messages').select(cols).eq('mailbox', mailbox).in('gmail_message_id', ids)
      check(error)
      return data ?? []
    },
    async failed(maxAttempts, limit) {
      const { data, error } = await sb.from('gmail_messages').select(cols)
        .eq('mailbox', mailbox).eq('status', 'failed').lt('attempts', maxAttempts).order('id').limit(limit)
      check(error)
      return data ?? []
    },
    async begin(meta, head, attempts) {
      const { header: _header, ...facts } = meta
      const { data, error } = await sb.from('gmail_messages').upsert({
        mailbox, ...facts, ...head, labels: facts.labels.map(clean), is_sent: facts.labels.includes('Sent'), status: 'pending', attempts,
      }, { onConflict: 'mailbox,gmail_message_id' }).select('id').single()
      check(error)
      return data!.id
    },
    async save(id, mail) {
      const { files, text, html, ...head } = mail
      const rows = []
      for (const [position, f] of files.entries()) {
        rows.push({
          message_id: id, position, file_name: f.name, content_type: f.type, content_id: f.cid, size_bytes: f.bytes.length,
          storage_bucket: BUCKET, storage_path: await storeFile(f.bytes),
        })
      }
      if (rows.length) check((await sb.from('gmail_attachments').upsert(rows, { onConflict: 'message_id,position' })).error)
      check((await sb.from('gmail_messages').update({
        ...head, body_text: text, body_html: html, attachment_count: rows.length, status: 'stored', error: null, stored_at: new Date().toISOString(),
      }).eq('id', id)).error)
    },
    async mark(id, status, message) {
      check((await sb.from('gmail_messages').update({ status, error: message.slice(0, 500) }).eq('id', id)).error)
    },
  }
}

async function run(mailbox: string): Promise<void> {
  const { data: claimed, error } = await sb.rpc('gmail_sync_claim', { p_mailbox: mailbox })
  if (error) throw new Error(error.message)
  const state = (claimed as State[] | null)?.[0]
  if (!state) return // switched off, waiting, or another run is busy

  const started = Date.now()
  let progress: Result | null = null
  let failure: string | null = null
  let waitMinutes = 0
  const password = (Deno.env.get(SECRETS[mailbox]) ?? '').replace(/\s+/g, '')
  if (!password) {
    failure = `The secret ${SECRETS[mailbox]} is not set`
  } else {
    let conn: Deno.TlsConn | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const c = conn = await Deno.connectTls({ hostname: 'imap.gmail.com', port: 993 })
      // Closing the connection ends a read that hangs.
      timer = setTimeout(() => { try { c.close() } catch { /* already closed */ } }, TIMEOUT_MS)
      const { imap, uidValidity } = await openAllMail(c, mailbox, password)
      await syncMailbox(imap, uidValidity, state, storeFor(mailbox), async (raw) => toParsed(await PostalMime.parse(raw)),
        (r) => { progress = { ...r } }, () => Date.now() - started > WORK_MS)
      await imap.command('LOGOUT').catch(() => undefined)
    } catch (e) {
      failure = e instanceof Error ? e.message : String(e)
      // Asking Google again and again with a wrong password can lock the account.
      if (e instanceof ImapError && e.code === 'login_failed') waitMinutes = 60
    } finally {
      clearTimeout(timer)
      try { conn?.close() } catch { /* already closed */ }
    }
  }
  if (failure) console.error('gmail-mail-sync', failure)

  const now = new Date().toISOString()
  const p = progress as Result | null
  const { error: e } = await sb.from('gmail_sync_state').update({
    locked_until: null,
    not_before: waitMinutes ? new Date(Date.now() + waitMinutes * 60_000).toISOString() : null,
    ...(p ? { last_uid: p.last_uid, uid_validity: p.uid_validity } : {}),
    ...(failure ? { last_error: failure.slice(0, 500), last_error_at: now } : { last_ok_at: now, last_error: null }),
  }).eq('mailbox', mailbox)
  if (e) throw new Error(e.message)
}

Deno.serve(async () => {
  try {
    for (const mailbox of Object.keys(SECRETS)) await run(mailbox)
    return Response.json({ ok: true })
  } catch (e) {
    console.error('gmail-mail-sync', e instanceof Error ? e.message : e)
    return Response.json({ ok: false }, { status: 500 })
  }
})
