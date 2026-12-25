/**
 * bodyshop-claim-intimation — claim intimation mail to the insurance company for Non-TMI cars (DBL-0302).
 *
 * { action: 'read', card_id }  reads the driving licence and claim form with OpenAI and keeps the result next to the
 *                              typed details; a person checks it on the car screen.
 * { action: 'send', card_id, preview_text, seen_sent_at, confirm }  builds the mail from the SAVED details and sends it
 *                              from the workshop's own Gmail. Addresses, text and files come from the database, never
 *                              from the request; it stops when the text is not the one the person saw.
 * { action: 'test' }           only does something when a trial is queued on the database
 *                              (bodyshop_claim_intimation_take_test); mails the workshop's own mailbox, logs nothing.
 *
 * read / send run the permission check of the database as the signed-in caller.
 * Secrets: GMAIL_APP_PASSWORD_BODYSHOP (same as payment-inbox-mail). OpenAI key: wa_agent_config, like bodyshop-doc-read.
 */
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { encodeBase64 } from 'jsr:@std/encoding@1/base64'
import {
  buildIntimationEmail, filesSignature, initialDetails, intimationAttachments, intimationProblems, INTIMATION_KEYS, INTIMATION_MAX_BYTES,
  type IntimationDetails, type IntimationFacts, type IntimationReading,
} from '../_shared/bodyshopMail/claimIntimation.ts'
import { contentPartFor } from '../bodyshop-doc-read/extract.ts'
import { fileBytes } from './files.ts'
import { cleanReading, READ_SYSTEM } from './read.ts'
import { mailer } from './smtp.ts'

/** Best of three on real handwritten forms; it leaves a box empty when unsure. "original" = the photo is not scaled down. */
const MODEL = 'gpt-5.4'
const DETAIL = 'original'
const URL_ = Deno.env.get('SUPABASE_URL') ?? ''
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const MAILBOX_SECRETS: Record<string, string> = { 'bodyshop.techwheels@gmail.com': 'GMAIL_APP_PASSWORD_BODYSHOP' }

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' }
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { ...cors, 'Cache-Control': 'no-store' } })
const refuse = (error: string, more: Record<string, unknown> = {}) => json({ ok: false, error, ...more })
const why = (e: unknown) => (e instanceof Error ? e.message : String(e))

const LABEL = { doc_dl: 'Driving licence (front)', doc_dl_back: 'Driving licence (back)', doc_claim_form: 'Claim form' } as const

/** Only a trial changes these: to compare models on real documents (set in the database, see trial). */
type ReadOptions = { model?: string; detail?: string }

async function readDocuments(sb: SupabaseClient, f: IntimationFacts, o: ReadOptions = {}): Promise<IntimationReading & { raw: unknown }> {
  const { data: cfg } = await sb.from('wa_agent_config').select('openai_api_key').eq('id', 1).maybeSingle()
  const key = String(cfg?.openai_api_key ?? '').trim()
  if (!key) throw new Error('AI key is not set (Settings → WA Agent).')
  const parts: unknown[] = []
  const notes: string[] = []
  await Promise.all((['doc_dl', 'doc_dl_back', 'doc_claim_form'] as const).map(async (k) => {
    const file = f.documents[k]
    if (!file) return
    try {
      const bytes = await fileBytes(sb, file)
      const part = contentPartFor(file.content_type, encodeBase64(bytes), file.file_name || 'document.pdf')
      const image = (part as { image_url?: { detail?: string } } | null)?.image_url
      if (image) image.detail = o.detail ?? DETAIL
      if (part) parts.push({ type: 'text', text: `${LABEL[k]}:` }, part)
      else notes.push(`${LABEL[k]} could not be read (file type ${file.content_type || 'unknown'}).`)
    } catch (e) {
      console.error('read', k, why(e))
      notes.push(`${LABEL[k]} could not be opened.`)
    }
  }))
  if (!parts.length) throw new Error(notes.join(' ') || 'Upload the driving licence or the claim form first.')
  const model = o.model ?? MODEL
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(90_000),
    body: JSON.stringify({
      model, ...(/^gpt-4/.test(model) ? { temperature: 0, max_tokens: 2000 } : { max_completion_tokens: 8000 }), response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: READ_SYSTEM }, { role: 'user', content: parts }],
    }),
  })
  if (!res.ok) {
    console.error('OpenAI', res.status, (await res.text()).slice(0, 300))
    throw new Error(`The documents could not be read just now (AI service error ${res.status}).`)
  }
  const raw = JSON.parse((await res.json())?.choices?.[0]?.message?.content || '{}')
  const got = cleanReading(raw, f.card)
  return { raw, fields: got.fields, notes: [...notes, ...got.notes], files: filesSignature(f.documents), read_at: new Date().toISOString() }
}

/** Mailbox of the workshop and its password, or the reason why it cannot send. */
function sender(f: IntimationFacts): { from: string; password: string } | string {
  const from = (f.workshop?.email ?? '').trim().toLowerCase()
  const password = (Deno.env.get(MAILBOX_SECRETS[from] ?? '') ?? '').replace(/\s+/g, '')
  return password ? { from, password } : `The mailbox ${from || '(not set)'} is not connected for sending.`
}

async function loadFiles(sb: SupabaseClient, f: IntimationFacts) {
  const files = await Promise.all(intimationAttachments(f).map(async (a) => {
    try {
      return { ...a, content: await fileBytes(sb, a.file) }
    } catch (e) {
      throw new Error(`${a.kind === 'claim_form' ? 'The claim form' : 'The estimate file'} could not be opened (${why(e)}). Upload it again.`)
    }
  }))
  if (files.reduce((n, a) => n + a.content.length, 0) > INTIMATION_MAX_BYTES) throw new Error('The claim form and the estimate are together larger than 18 MB. Upload smaller files.')
  return files
}
const toMail = (files: Awaited<ReturnType<typeof loadFiles>>) =>
  files.map((a) => ({ filename: a.filename, content: a.content, contentType: a.file.content_type || undefined }))

const strict = (d: Partial<IntimationDetails>) => Object.fromEntries(INTIMATION_KEYS.map((k) => [k, String(d[k] ?? '')])) as IntimationDetails

async function send(sb: SupabaseClient, user: SupabaseClient, userId: string, f: IntimationFacts, body: Record<string, unknown>) {
  if (!f.saved) return refuse('Save the details first.')
  const details = strict(f.saved.details)
  const to = (f.insurer?.email ?? '').split(',').map((x) => x.trim()).filter(Boolean)
  const cc = (f.saved.cc ?? f.workshop?.intimation_cc ?? []).filter((x) => !to.includes(x))
  const problems = intimationProblems(f, details, to, cc)
  if (problems.length) return refuse(problems.join(' '))
  const mail = buildIntimationEmail(f, details)
  if (body.preview_text !== mail.text) return refuse('The details changed since you opened this window. Close it, open it again and check them.')
  const s = sender(f)
  if (typeof s === 'string') return refuse(s)

  // everything that can go wrong before sending goes wrong here, with nothing sent
  const files = await loadFiles(sb, f)
  const gmail = mailer(s.from, s.password)
  const login = await gmail.check()
  if (login) return refuse(login)

  const { data: start, error } = await user.rpc('bodyshop_claim_intimation_start', {
    p_card_id: f.card.id, p_version: f.saved.version, p_seen_sent: body.seen_sent_at ?? null, p_confirm: body.confirm === true,
  })
  if (error) return refuse(error.message)
  if (!start?.ok) return refuse(start?.error ?? 'The mail could not be prepared.', { needs_confirm: start?.needs_confirm === true })

  const r = await gmail.send({ to, cc, ...mail, attachments: toMail(files) })
  const { error: logError } = await sb.rpc('bodyshop_claim_intimation_finish', {
    p_card_id: f.card.id, p_user: userId, p_status: r.status, p_to: to, p_cc: cc, p_subject: mail.subject, p_body_text: mail.text,
    p_attachments: files.map((a) => ({
      kind: a.kind, filename: a.filename, bucket: a.file.storage_bucket, storage_path: a.file.storage_path, drive_file_id: a.file.drive_file_id, bytes: a.content.length,
    })),
    p_error: r.status === 'sent' ? null : r.error, p_message_id: r.status === 'sent' ? r.messageId : null,
  })
  if (logError) console.error('finish failed', f.card.id, r.status, logError.message)
  if (r.status !== 'sent') return refuse(r.error)
  return json({ ok: true, ...(logError ? { warning: 'The mail was sent, but saving it on the car failed. Do not send it again.' } : {}) })
}

async function trial(sb: SupabaseClient, key: unknown) {
  const { data, error } = await sb.rpc('bodyshop_claim_intimation_take_test')
  if (error) return refuse(error.message)
  if (!data?.facts) return json({ ok: true, test: null })
  const f = data.facts as IntimationFacts
  const out: Record<string, unknown> = { ok: true, test: true }
  // A trial with a one-time key (32+ characters, set in the database) only reads and shows the result to whoever has the key.
  if (data.test.key) {
    if (String(data.test.key).length < 32 || key !== data.test.key) return refuse('Wrong key')
    return json({ ok: true, ...(await readDocuments(sb, f, data.test)) })
  }
  if (data.test.read) {
    const reading = await readDocuments(sb, f)
    f.saved = { ...(f.saved ?? { details: {}, cc: null, status: 'draft', error: null, sent_at: null, sent_count: 0, version: 1 }), reading }
    // names of the boxes only: this answer is not protected by a login
    out.read = Object.keys(reading.fields)
    out.notes = reading.notes.length
  }
  const details = { ...initialDetails(f), ...(data.test.details ?? {}) } as IntimationDetails
  const s = sender(f)
  if (typeof s === 'string') return refuse(s)
  out.problems = intimationProblems(f, details, [s.from], []).length
  const mail = buildIntimationEmail(f, details)
  const files = await loadFiles(sb, f)
  const gmail = mailer(s.from, s.password)
  const login = await gmail.check()
  if (login) return refuse(login)
  const r = await gmail.send({ ...mail, subject: `[TEST] ${mail.subject}`, to: [s.from], cc: [], attachments: toMail(files) })
  return json({ ...out, ok: r.status === 'sent', files: files.length, result: r })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405)
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
    const sb = createClient(URL_, SERVICE, { auth: { persistSession: false } })
    if (body.action === 'test') return await trial(sb, body.key)

    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer /, '')
    const { data: who } = await sb.auth.getUser(token)
    if (!who.user) return json({ ok: false, error: 'Session expired. Please log in again.' }, 401)
    const user = createClient(URL_, Deno.env.get('SUPABASE_ANON_KEY') ?? '', {
      auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${token}` } },
    })
    const cardId = Number(body.card_id)
    if (!Number.isInteger(cardId) || cardId <= 0) return json({ ok: false, error: 'card_id is required' }, 400)
    const { data: facts, error } = await user.rpc('bodyshop_claim_intimation_get', { p_card_id: cardId })
    if (error) return refuse(error.message)
    if (!facts?.ok) return refuse(facts?.error ?? 'Not allowed.')

    if (body.action === 'read') {
      const { raw: _raw, ...reading } = await readDocuments(sb, facts as IntimationFacts)
      const saved = await sb.rpc('bodyshop_claim_intimation_save_reading', { p_card_id: cardId, p_reading: reading })
      if (saved.error) return refuse(saved.error.message)
      return json({ ok: true, reading })
    }
    if (body.action === 'send') return await send(sb, user, who.user.id, facts as IntimationFacts, body)
    return json({ ok: false, error: 'Unknown action' }, 400)
  } catch (e) {
    console.error('bodyshop-claim-intimation', why(e))
    return refuse(why(e))
  }
})
