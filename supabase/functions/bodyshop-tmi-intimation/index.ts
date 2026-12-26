/**
 * bodyshop-tmi-intimation — prepares and compares the AI employee's readings of TMI claim forms (DBL-0311, DBL-0312).
 *
 * Called by pg_cron (bodyshop_tmi_intimation_tick) without any input: what to do comes from the database
 * (bodyshop_tmi_intimation_take), and the answer goes only into the database. Calling it from outside does nothing more than
 * the next tick would. Phase "papers": claim form, licence, estimate and car photos as JPEG into private storage. Then the AI
 * employee reads them in two tasks. Phase "compare": what both readings agree on is saved, and the pictures are removed.
 * It files nothing: that is done by the AI employee's tool file_tmi_claim.
 */
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'
import type { IntimationFacts, IntimationFile } from '../_shared/bodyshopMail/claimIntimation.ts'
import { driveJpeg, fileBytes } from '../bodyshop-claim-intimation/files.ts'
import { combine, PINCODE_SYSTEM, pincodeWritten, SAME_SYSTEM, setPincode } from './read.ts'

const MODEL = 'gpt-5.4'
const BUCKET = 'ai-os-agent-files'
type Paper = { path: string; label: string; part: 'form' | 'car' }
type Job = { phase: 'papers' | 'compare'; card_id: number; doc_id: string; papers: Paper[]; readings: Record<string, unknown>[]; facts: IntimationFacts; received: string | null }
const why = (e: unknown) => (e instanceof Error ? e.message : String(e))
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

/** A picture of the document: Google Drive's JPEG (also of HEIC and of the first page of a PDF), else the JPEG itself. */
async function picture(sb: SupabaseClient, f: IntimationFile, size: number): Promise<Uint8Array | null> {
  const small = await driveJpeg(f, size).catch(() => null)
  if (small) return small
  return /^image\/jpe?g$/i.test(f.content_type ?? '') ? await fileBytes(sb, f).catch(() => null) : null
}

async function papers(sb: SupabaseClient, job: Job) {
  const f = job.facts
  const pics = await sb.from('bodyshop_intake_vehicle_photos').select('file_name, content_type, storage_bucket, storage_path, drive_file_id, drive_url')
    .eq('repair_card_id', job.card_id).order('id').limit(8)
  if (pics.error) throw new Error(pics.error.message)
  const want: { file: IntimationFile | undefined; label: string; part: Paper['part']; size: number }[] = [
    { file: f.documents.doc_claim_form, label: 'Claim form', part: 'form', size: 3000 },
    { file: f.documents.doc_dl, label: 'Driving licence', part: 'form', size: 1400 },
    { file: f.documents.doc_estimate, label: 'Repair estimate (first page)', part: 'car', size: 1600 },
    ...(pics.data ?? []).map((p, i) => ({ file: { ...p, bytes: null }, label: `Car photo ${i + 1}`, part: 'car' as const, size: 1100 })),
  ]
  const got = await Promise.all(want.map(async (w) => (w.file ? await picture(sb, w.file, w.size) : null)))
  if (!got[0]) {
    const doubt = `The claim form file (${f.documents.doc_claim_form?.content_type || 'unknown type'}) cannot be read. Upload it again as a photo (JPG).`
    return await save(sb, job, { details: {}, doubts: [doubt], notes: [] })
  }
  const saved: Paper[] = []
  for (const [i, bytes] of got.entries()) {
    if (!bytes) continue
    const path = `tmi/${job.card_id}/${i}.jpg`
    const { error } = await sb.storage.from(BUCKET).upload(path, bytes, { contentType: 'image/jpeg', upsert: true })
    if (error) throw new Error(error.message)
    saved.push({ path, label: want[i].label, part: want[i].part })
  }
  const { error } = await sb.rpc('bodyshop_tmi_intimation_save_papers', { p_card_id: job.card_id, p_doc_id: job.doc_id, p_papers: saved })
  if (error) throw new Error(error.message)
}

async function save(sb: SupabaseClient, job: Job, r: { details: unknown; doubts: string[]; notes: string[] }) {
  const { error } = await sb.rpc('bodyshop_tmi_intimation_save_read', { p_card_id: job.card_id, p_doc_id: job.doc_id, p_details: r.details, p_doubts: r.doubts, p_notes: r.notes })
  if (error) throw new Error(error.message)
}

async function aiKey(sb: SupabaseClient): Promise<string> {
  const { data } = await sb.from('wa_agent_config').select('openai_api_key').eq('id', 1).maybeSingle()
  const key = String(data?.openai_api_key ?? '').trim()
  if (!key) throw new Error('AI key is not set')
  return key
}

/** The pincode of the accident place from a web search; only the place is sent, nothing of the car or the customer. */
async function lookUpPincode(key: string, place: string): Promise<unknown> {
  const res = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(90_000),
    body: JSON.stringify({ model: MODEL, reasoning: { effort: 'medium' }, tools: [{ type: 'web_search' }], tool_choice: 'required', max_output_tokens: 6000,
      instructions: PINCODE_SYSTEM, input: `Place: ${place}` }),
  })
  if (!res.ok) throw new Error(`Pincode look-up error ${res.status}`)
  const out = ((await res.json())?.output ?? []).filter((o: { type: string }) => o.type === 'message')
    .flatMap((o: { content?: { text?: string }[] }) => o.content ?? []).map((c: { text?: string }) => c.text ?? '').join('')
  return /"pincode"\s*:\s*"(\d{6})"/.exec(out)?.[1] ?? null
}

/** Do both descriptions tell the same accident? */
async function sameStory(sb: SupabaseClient, a: unknown, b: unknown): Promise<Record<string, unknown> | null> {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return null
  const key = await aiKey(sb)
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(60_000),
    body: JSON.stringify({ model: MODEL, reasoning_effort: 'medium', max_completion_tokens: 4000, response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: SAME_SYSTEM }, { role: 'user', content: `First: ${a}\nSecond: ${b}` }] }),
  })
  if (!res.ok) throw new Error(`AI service error ${res.status}`)
  return JSON.parse((await res.json())?.choices?.[0]?.message?.content || '{}')
}

async function compare(sb: SupabaseClient, job: Job) {
  const [a, b] = job.readings
  const r = combine(a, b, await sameStory(sb, a.cause, b.cause), job.facts.card, job.received ?? '')
  const { place, city, state } = r.details
  if (!pincodeWritten(a, b) && place && city && state) {
    const key = await aiKey(sb)
    setPincode(r, a, b, await Promise.all([1, 2].map(() => lookUpPincode(key, `${place}, ${city}, ${state}`))))
  }
  await save(sb, job, r)
  const paths = job.papers.map((p) => p.path)
  if (paths.length) await sb.storage.from(BUCKET).remove(paths)
}

async function run() {
  try {
    const sb = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { persistSession: false } })
    const { data, error } = await sb.rpc('bodyshop_tmi_intimation_take')
    if (error) throw new Error(error.message)
    // an error (AI service, storage) leaves the car as it is: the tick tries it again, three times at most
    if (data) await (data.phase === 'compare' ? compare : papers)(sb, data as Job)
  } catch (e) {
    console.error('bodyshop-tmi-intimation', why(e))
  }
}

// this can take longer than a caller waits: answer at once and go on
Deno.serve((req) => {
  if (req.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405)
  ;(globalThis as unknown as { EdgeRuntime: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime.waitUntil(run())
  return json({ ok: true }, 202)
})
