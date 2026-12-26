/**
 * bodyshop-tmi-intimation — reads the claim form of TMI cars in step 3 for the AI employee (DBL-0311).
 *
 * Called by pg_cron (bodyshop_tmi_intimation_tick) without any input: which car to read comes from the database
 * (bodyshop_tmi_intimation_take), once per car, and the answer goes only into the database. Calling it from outside does
 * nothing more than the next tick would. It files nothing: that is done by the AI employee's tool file_tmi_claim.
 * OpenAI key: wa_agent_config, like bodyshop-claim-intimation.
 */
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { encodeBase64 } from 'jsr:@std/encoding@1/base64'
import type { IntimationFacts, IntimationFile } from '../_shared/bodyshopMail/claimIntimation.ts'
import { contentPartFor } from '../bodyshop-doc-read/extract.ts'
import { driveJpeg, fileBytes } from '../bodyshop-claim-intimation/files.ts'
import { CHECK_SYSTEM, combine, DAMAGE_SYSTEM, READ_SYSTEM, receivedLine, statements } from './read.ts'

const MODEL = 'gpt-5.4'
const why = (e: unknown) => (e instanceof Error ? e.message : String(e))
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

async function ask(key: string, system: string, content: unknown[]): Promise<Record<string, unknown>> {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(110_000),
    body: JSON.stringify({ model: MODEL, reasoning_effort: 'medium', max_completion_tokens: 16000, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: system }, { role: 'user', content }] }),
  })
  if (!res.ok) throw new Error(`AI service error ${res.status}`)
  return JSON.parse((await res.json())?.choices?.[0]?.message?.content || '{}')
}

const jpeg = (bytes: Uint8Array, detail: 'high' | 'original') => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${encodeBase64(bytes)}`, detail } })

/** A document as the AI takes it; HEIC photos of phones as Google Drive's JPEG. */
async function part(sb: SupabaseClient, file: IntimationFile): Promise<unknown | null> {
  if (!contentPartFor(file.content_type, '')) {
    const bytes = await driveJpeg(file, 3000)
    return bytes && jpeg(bytes, 'original')
  }
  const p = contentPartFor(file.content_type, encodeBase64(await fileBytes(sb, file)), file.file_name || 'document.pdf')
  const image = (p as { image_url?: { detail?: string } }).image_url
  if (image) image.detail = 'original'
  return p
}

/** Damaged sides: three independent readings of the car photos and the estimate. */
async function damage(sb: SupabaseClient, key: string, f: IntimationFacts, photos: IntimationFile[]) {
  const parts: unknown[] = []
  const got = await Promise.all(photos.map(async (p) => (await driveJpeg(p, 1280).catch(() => null)) ?? (p.content_type === 'image/jpeg' ? await fileBytes(sb, p).catch(() => null) : null)))
  for (const bytes of got) if (bytes) parts.push(jpeg(bytes, 'high'))
  const estimate = f.documents.doc_estimate && await part(sb, f.documents.doc_estimate).catch(() => null)
  if (estimate) parts.push({ type: 'text', text: 'Estimate:' }, estimate)
  if (!parts.length) return []
  return await Promise.all([1, 2, 3].map(() => ask(key, DAMAGE_SYSTEM, [{ type: 'text', text: 'Car photos:' }, ...parts])))
}

async function read(sb: SupabaseClient, f: IntimationFacts) {
  const [cfg, card, pics] = await Promise.all([
    sb.from('wa_agent_config').select('openai_api_key').eq('id', 1).maybeSingle(),
    sb.from('bodyshop_repair_cards').select('received_at, created_at').eq('id', f.card.id).maybeSingle(),
    sb.from('bodyshop_intake_vehicle_photos').select('file_name, content_type, storage_bucket, storage_path, drive_file_id, drive_url')
      .eq('repair_card_id', f.card.id).in('content_type', ['image/jpeg', 'image/heic']).order('id').limit(9),
  ])
  const key = String(cfg.data?.openai_api_key ?? '').trim()
  if (!key) throw new Error('AI key is not set')
  const at = card.data?.received_at ?? card.data?.created_at
  const received = at ? new Date(new Date(at).getTime() + 5.5 * 3600_000).toISOString().slice(0, 10) : ''
  const notes: string[] = []
  const form = f.documents.doc_claim_form && await part(sb, f.documents.doc_claim_form)
  if (!form) return { details: {}, doubts: [`The claim form file (${f.documents.doc_claim_form?.content_type || 'unknown type'}) cannot be read. Upload it as a photo (JPG) or PDF.`], notes }
  const parts: unknown[] = [{ type: 'text', text: 'Claim form:' }, form]
  if (f.documents.doc_dl) {
    const dl = await part(sb, f.documents.doc_dl).catch(() => null)
    if (dl) parts.push({ type: 'text', text: 'Driving licence:' }, dl)
    else notes.push('Driving licence could not be read.')
  }
  const question = received ? [{ type: 'text', text: receivedLine(received) }, ...parts] : parts
  const [reads, photos] = await Promise.all([
    Promise.all([ask(key, READ_SYSTEM, question), ask(key, READ_SYSTEM, question)]).then(async ([a, b]) => {
      const said = statements(a)
      return { a, b, check: said ? await ask(key, CHECK_SYSTEM, [...parts.slice(0, 2), { type: 'text', text: said }]) : null }
    }),
    damage(sb, key, f, (pics.data ?? []).map((p) => ({ ...p, bytes: null }))),
  ])
  const r = combine(reads.a, reads.b, reads.check, f.card, photos, received)
  return { ...r, notes: [...notes, ...r.notes] }
}

async function run() {
  try {
    const sb = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { persistSession: false } })
    const { data: job, error } = await sb.rpc('bodyshop_tmi_intimation_take')
    if (error) throw new Error(error.message)
    if (!job) return
    // an error (AI service, storage) leaves the car as it is: the tick tries it again, three times at most
    const r = await read(sb, job.facts as IntimationFacts)
    const saved = await sb.rpc('bodyshop_tmi_intimation_save_read', { p_card_id: job.card_id, p_doc_id: job.doc_id, p_details: r.details, p_doubts: r.doubts, p_notes: r.notes })
    if (saved.error) throw new Error(saved.error.message)
  } catch (e) {
    console.error('bodyshop-tmi-intimation', why(e))
  }
}

// the reading takes longer than a caller waits: answer at once and go on
Deno.serve((req) => {
  if (req.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405)
  ;(globalThis as unknown as { EdgeRuntime: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime.waitUntil(run())
  return json({ ok: true }, 202)
})
