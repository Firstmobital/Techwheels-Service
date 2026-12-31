/**
 * bodyshop-paper-read — reads the driving licence or PAN card saved on a repair card ("Receive the car") with OpenAI.
 *
 * POST { repair_card_id, doc_key } with the staff member's login. Only for staff who may work on step 1 of that car; the paper
 * is found and downloaded with their own access. Nothing is saved here: the form fills the answers and the advisor checks them.
 * verify_jwt = false: the login is checked here. Uses the OpenAI key saved in wa_agent_config, like bodyshop-doc-read.
 */
import { createClient } from 'npm:@supabase/supabase-js@2'
import { encodeBase64 } from 'jsr:@std/encoding@1/base64'
import { cleanPaper, PAPER_KIND, PAPER_SYSTEM, paperPart } from './paper.ts'

const MAX_BYTES = 15 * 1024 * 1024
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
}
const fail = (error: string, status: number) => Response.json({ ok: false, error }, { status, headers: corsHeaders })

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return fail('POST only', 405)
  try {
    const url = Deno.env.get('SUPABASE_URL') ?? ''
    const anon = Deno.env.get('SUPABASE_ANON_KEY') ?? ''
    const sb = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { persistSession: false } })
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
    if (!jwt || jwt === anon) return fail('Sign in required.', 401)
    const { data: who, error: authErr } = await sb.auth.getUser(jwt)
    if (authErr || !who?.user) return fail('Session expired. Please log in again.', 401)

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
    const cardId = Number(body.repair_card_id)
    const docKey = String(body.doc_key ?? '')
    const kind = Object.hasOwn(PAPER_KIND, docKey) ? PAPER_KIND[docKey] : null
    if (!Number.isInteger(cardId) || cardId <= 0 || !kind) return fail('This paper cannot be read.', 400)

    const user = createClient(url, anon, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${jwt}` } } })
    const { data: allowed } = await user.rpc('bodyshop_step_can_act', { p_card_id: cardId, p_step: 1 })
    if (allowed !== true) return fail('You do not have permission to change this car.', 403)

    // the back of a licence is read together with its front
    const { data: rows, error } = await user
      .from('bodyshop_repair_card_documents')
      .select('doc_key, storage_bucket, storage_path, content_type')
      .eq('repair_card_id', cardId)
      .in('doc_key', kind === 'licence' ? ['doc_dl', 'doc_dl_back'] : [docKey])
      .order('doc_key')
    if (error) return fail(error.message, 500)
    if (!rows?.some((r) => r.doc_key === docKey && r.storage_path)) return fail('The photo is not saved on this car.', 404)

    const parts: unknown[] = []
    for (const row of rows) {
      if (!row.storage_bucket || !row.storage_path) continue
      const { data: blob } = await user.storage.from(row.storage_bucket).download(row.storage_path)
      const part = blob && blob.size <= MAX_BYTES ? paperPart(row.content_type || blob.type, encodeBase64(new Uint8Array(await blob.arrayBuffer()))) : null
      if (part) parts.push(part)
      else if (row.doc_key === docKey) return fail('This file cannot be read. Take a photo (JPG or PNG) or upload a PDF, up to 15 MB.', 422)
    }

    const { data: cfg } = await sb.from('wa_agent_config').select('openai_api_key').eq('id', 1).maybeSingle()
    const key = String(cfg?.openai_api_key ?? '').trim()
    if (!key) return fail('AI reading is not set up (Settings -> WA Agent).', 500)
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(45_000),
      body: JSON.stringify({
        model: 'gpt-4o',
        temperature: 0,
        max_tokens: 500,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: PAPER_SYSTEM[kind] },
          { role: 'user', content: [{ type: 'text', text: 'Copy the details of this document.' }, ...parts] },
        ],
      }),
    })
    if (!res.ok) {
      console.error('[bodyshop-paper-read] OpenAI error', res.status, (await res.text()).slice(0, 300))
      return fail(`The photo could not be read right now (AI ${res.status}). Try again.`, 502)
    }
    const answer = await res.json().catch(() => ({}))
    let raw: unknown
    try {
      raw = JSON.parse(answer?.choices?.[0]?.message?.content ?? '')
    } catch {
      return fail('The photo could not be read. Try again.', 502)
    }
    const found = cleanPaper(kind, raw, new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10))
    if (!found) return fail(`This does not look like a ${kind === 'pan' ? 'PAN card' : 'driving licence'}. Check the photo.`, 422)
    return Response.json({ ok: true, found }, { headers: corsHeaders })
  } catch (err) {
    console.error('[bodyshop-paper-read]', err)
    return fail('The photo could not be read. Try again.', 500)
  }
})
