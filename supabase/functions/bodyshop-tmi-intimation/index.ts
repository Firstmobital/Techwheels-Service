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
import type { IntimationFacts } from '../_shared/bodyshopMail/claimIntimation.ts'
import { contentPartFor } from '../bodyshop-doc-read/extract.ts'
import { fileBytes } from '../bodyshop-claim-intimation/files.ts'
import { CHECK_SYSTEM, combine, READ_SYSTEM, statements } from './read.ts'

const MODEL = 'gpt-5.4'
const why = (e: unknown) => (e instanceof Error ? e.message : String(e))
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

async function ask(key: string, system: string, content: unknown[]): Promise<Record<string, unknown>> {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(60_000),
    body: JSON.stringify({ model: MODEL, max_completion_tokens: 8000, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: system }, { role: 'user', content }] }),
  })
  if (!res.ok) throw new Error(`AI service error ${res.status}`)
  return JSON.parse((await res.json())?.choices?.[0]?.message?.content || '{}')
}

async function read(sb: SupabaseClient, f: IntimationFacts) {
  const { data: cfg } = await sb.from('wa_agent_config').select('openai_api_key').eq('id', 1).maybeSingle()
  const key = String(cfg?.openai_api_key ?? '').trim()
  if (!key) throw new Error('AI key is not set')
  const parts: unknown[] = []
  const notes: string[] = []
  for (const [k, label] of [['doc_claim_form', 'Claim form'], ['doc_dl', 'Driving licence']] as const) {
    const file = f.documents[k]
    if (!file) continue
    const part = contentPartFor(file.content_type, encodeBase64(await fileBytes(sb, file)), file.file_name || 'document.pdf')
    if (!part) {
      if (k === 'doc_claim_form') return { details: {}, doubts: [`The claim form file (${file.content_type || 'unknown type'}) cannot be read. Upload it as a photo (JPG) or PDF.`], notes }
      notes.push(`${label} could not be read (file type ${file.content_type || 'unknown'}).`)
      continue
    }
    const image = (part as { image_url?: { detail?: string } }).image_url
    if (image) image.detail = 'original'
    parts.push({ type: 'text', text: `${label}:` }, part)
  }
  const [a, b] = await Promise.all([ask(key, READ_SYSTEM, parts), ask(key, READ_SYSTEM, parts)])
  const said = statements(a)
  const check = said ? await ask(key, CHECK_SYSTEM, [...parts.slice(0, 2), { type: 'text', text: said }]) : null
  const r = combine(a, b, check, f.card)
  return { ...r, notes: [...notes, ...r.notes] }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405)
  try {
    const sb = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { persistSession: false } })
    const { data: job, error } = await sb.rpc('bodyshop_tmi_intimation_take')
    if (error) throw new Error(error.message)
    if (!job) return json({ ok: true, read: 0 })
    // an error (AI service, storage) leaves the car as it is: the tick tries it again, three times at most
    const r = await read(sb, job.facts as IntimationFacts)
    const saved = await sb.rpc('bodyshop_tmi_intimation_save_read', { p_card_id: job.card_id, p_doc_id: job.doc_id, p_details: r.details, p_doubts: r.doubts, p_notes: r.notes })
    if (saved.error) throw new Error(saved.error.message)
    return json({ ok: true, read: 1 })
  } catch (e) {
    console.error('bodyshop-tmi-intimation', why(e))
    return json({ ok: false })
  }
})
