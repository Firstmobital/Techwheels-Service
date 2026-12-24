/**
 * payment-inbox-mail — shows one insurer mail, and its attachments, inside Accounts › Payment Inbox (DBL-0262).
 *
 * Input: { event_id, attachment? }. The caller's own login is used for payment_inbox_mail(), so only people with
 * Accounts access get an answer, and only for mails the DO reader has already listed. The mail is read from Gmail
 * at that moment and is not stored. Secrets (Supabase → Edge Functions → Secrets), Google app passwords:
 *   GMAIL_APP_PASSWORD_BODYSHOP, GMAIL_APP_PASSWORD_GMSERVICE
 */
import { createClient } from 'npm:@supabase/supabase-js@2'
import PostalMime from 'npm:postal-mime@2.4.4'
import { encodeBase64 } from 'jsr:@std/encoding@1/base64'
import { fetchGmailMessage, ImapError } from '../_shared/gmailImap.ts'

const MAX_BYTES = 30 * 1024 * 1024
const MAX_INLINE_IMAGE = 2 * 1024 * 1024
const TIMEOUT_MS = 45_000
const IMAP_HOST = Deno.env.get('GMAIL_IMAP_HOST') ?? 'imap.gmail.com'
const IMAP_PORT = Number(Deno.env.get('GMAIL_IMAP_PORT') ?? 993)

const MAILBOXES: Record<string, string> = {
  'bodyshop.techwheels@gmail.com': 'GMAIL_APP_PASSWORD_BODYSHOP',
  'gmservice@techwheels.in': 'GMAIL_APP_PASSWORD_GMSERVICE',
}

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { ...corsHeaders, 'Cache-Control': 'no-store' } })
const refuse = (reason: string, message: string) => json({ ok: false, reason, message })

const password = (mailbox: string) => (Deno.env.get(MAILBOXES[mailbox] ?? '') ?? '').replace(/\s+/g, '')

async function readMail(mailbox: string, id: string): Promise<Uint8Array | null> {
  const conn = await Deno.connectTls({ hostname: IMAP_HOST, port: IMAP_PORT })
  // Closing the connection ends a read that hangs.
  const timer = setTimeout(() => conn.close(), TIMEOUT_MS)
  try {
    return await fetchGmailMessage(conn, mailbox, password(mailbox), id, MAX_BYTES)
  } finally {
    clearTimeout(timer)
    try {
      conn.close()
    } catch {
      // already closed
    }
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ ok: false, message: 'POST only' }, 405)
  try {
    const body = await req.json().catch(() => null)
    const eventId = Number(body?.event_id)
    if (!Number.isInteger(eventId)) return json({ ok: false, message: 'event_id is required' }, 400)

    const sb = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_ANON_KEY') ?? '', {
      auth: { persistSession: false },
      global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
    })
    const { data: mail, error } = await sb.rpc('payment_inbox_mail', { p_event_id: eventId })
    if (error) return json({ ok: false, message: error.message }, error.code === 'P0002' ? 404 : 403)

    const id = String(mail?.message_id ?? '')
    if (!id) return refuse('no_id', 'This old entry does not say which mail it came from.')
    // Old entries do not name the mailbox: look in both.
    const boxes = mail.mailbox ? [String(mail.mailbox)] : Object.keys(MAILBOXES)
    const ready = boxes.filter((b) => password(b))
    if (ready.length === 0) return refuse('not_connected', `The mailbox ${boxes[0]} is not connected yet.`)

    let raw: Uint8Array | null = null
    for (const box of ready) {
      raw = await readMail(box, id)
      if (raw) break
    }
    if (!raw) return refuse('not_found', 'This mail is no longer in the mailbox.')

    const parsed = await PostalMime.parse(raw)
    const files = parsed.attachments.map((a) => ({
      name: a.filename || 'attachment',
      type: (a.mimeType || 'application/octet-stream').toLowerCase(),
      cid: (a.contentId ?? '').replace(/^<|>$/g, ''),
      bytes: typeof a.content === 'string' ? new TextEncoder().encode(a.content) : new Uint8Array(a.content),
    }))

    if (body.attachment !== undefined && body.attachment !== null) {
      const f = files[Number(body.attachment)]
      if (!f) return json({ ok: false, message: 'Attachment not found' }, 404)
      return new Response(f.bytes, {
        headers: { ...corsHeaders, 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
      })
    }

    let html = parsed.html ?? ''
    const inline = new Set<number>()
    files.forEach((f, i) => {
      if (!f.cid || !html.includes(`cid:${f.cid}`) || !/^image\/(png|jpe?g|gif|webp|bmp)$/.test(f.type)) return
      inline.add(i)
      html = html.replaceAll(`cid:${f.cid}`, f.bytes.length <= MAX_INLINE_IMAGE ? `data:${f.type};base64,${encodeBase64(f.bytes)}` : '')
    })
    return json({
      ok: true,
      html: html || null,
      text: parsed.text ?? null,
      to: (parsed.to ?? []).map((t) => t.address).filter(Boolean),
      attachments: files.map((f, index) => ({ index, name: f.name, type: f.type, size: f.bytes.length })).filter((f) => !inline.has(f.index)),
    })
  } catch (e) {
    if (e instanceof ImapError) return refuse(e.code, e.message)
    console.error('payment-inbox-mail', e instanceof Error ? e.message : e)
    return refuse('failed', 'Gmail could not be read just now. Try again.')
  }
})
