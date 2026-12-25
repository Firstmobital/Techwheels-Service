/**
 * gmail-mail-sync — saves the mails that our Gmail account's own Apps Script sends (DBL-0279). No AI.
 *
 * The script is scripts/gmail-apps-script/Code.gs; it runs inside the Gmail account and can only read mail.
 * verify_jwt = false because the caller is a script, not a signed-in user: handler.ts checks its key first.
 * Secret (Supabase → Edge Functions → Secrets): GMAIL_INGEST_KEY, the key the script's setup() shows.
 */
import { createClient } from 'npm:@supabase/supabase-js@2'
import PostalMime from 'npm:postal-mime@2.4.4'
import { handle, type Store } from './handler.ts'
import { clean, toParsed } from './mail.ts'
import { readNewMails } from './reader.ts'

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined

const BUCKET = 'gmail-attachments'

const sb = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', {
  auth: { persistSession: false },
})

const check = (error: { message: string } | null) => {
  if (error) throw new Error(`database: ${error.message}`)
}

/** The same logo or PDF arrives many times: a file is stored once, under the hash of its content. */
async function storeFile(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', bytes as BufferSource)
  const path = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('')
  const { error } = await sb.storage.from(BUCKET).upload(path, bytes as unknown as Blob, { contentType: 'application/octet-stream', upsert: false })
  if (error && !/exists|duplicate/i.test(error.message)) throw new Error(`attachment: ${error.message}`)
  return path
}

const store: Store = {
  async mailbox(mailbox) {
    const { data, error } = await sb.from('gmail_sync_state').update({ last_run_at: new Date().toISOString() })
      .eq('mailbox', mailbox).select('enabled, fetch_from').maybeSingle()
    check(error)
    return data
  },
  async known(mailbox, ids) {
    const { data, error } = await sb.from('gmail_messages').select('id, gmail_message_id, status, attempts')
      .eq('mailbox', mailbox).in('gmail_message_id', ids)
    check(error)
    return data ?? []
  },
  async begin(meta, head, attempts) {
    const { too_large: _tooLarge, ...facts } = meta
    const { data, error } = await sb.from('gmail_messages').upsert(
      { ...facts, ...head, labels: facts.labels.map(clean), status: 'pending', attempts },
      { onConflict: 'mailbox,gmail_message_id' },
    ).select('id').single()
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

Deno.serve(async (req) => {
  try {
    const res = await handle(req, (Deno.env.get('GMAIL_INGEST_KEY') ?? '').trim(), store, async (raw) => toParsed(await PostalMime.parse(raw)))
    // The script asks this every 5 minutes: after answering, read a few of the insurer mails already copied.
    if (res.ok && new URL(req.url).searchParams.get('do') === 'missing') {
      const reading = readNewMails(sb).catch((e) => console.error('insurer mails', e instanceof Error ? e.message : e))
      if (typeof EdgeRuntime === 'undefined') await reading
      else EdgeRuntime.waitUntil(reading)
    }
    return res
  } catch (e) {
    console.error('gmail-mail-sync', e instanceof Error ? e.message : e)
    return Response.json({ error: 'Could not save just now' }, { status: 500 })
  }
})
