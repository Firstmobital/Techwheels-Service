/**
 * gate-plate-read — reads the car number from one gate photo with OpenAI (Gate In, DBL-0314).
 *
 * POST { image: base64, mime } with the staff member's own token. Only people who may use Gate In.
 * The photo is sent to OpenAI and not stored. Uses the OpenAI key saved in wa_agent_config
 * (Settings → WA Agent), like bodyshop-doc-read. Nothing is saved here: the guard checks the number first.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { corsHeaders } from '../_shared/cors.ts'
import { cleanPlate, READ_SYSTEM } from './plate.ts'

const MODEL = 'gpt-4o'
const MAX_BASE64 = 11_000_000 // about 8 MB of photo
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: corsHeaders })

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)
  const auth = req.headers.get('Authorization') ?? ''
  const url = Deno.env.get('SUPABASE_URL')!
  const user = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: auth } } })
  const { data: allowed, error: permErr } = await user.rpc('gate_in_can_use')
  if (permErr || allowed !== true) return json({ error: 'You do not have access to Gate In. Sign in again or ask the admin.' }, 403)

  let body: { image?: unknown; mime?: unknown }
  try { body = await req.json() } catch { return json({ error: 'Bad request' }, 400) }
  const image = typeof body?.image === 'string' ? body.image : ''
  const mime = String(body?.mime ?? 'image/jpeg')
  if (!image || !/^[A-Za-z0-9+/=\s]+$/.test(image)) return json({ error: 'No photo received.' }, 400)
  if (image.length > MAX_BASE64) return json({ error: 'The photo is too large.' }, 413)
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime)) return json({ error: 'Use a JPG or PNG photo.' }, 415)

  const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } })
  const { data: cfg } = await admin.from('wa_agent_config').select('openai_api_key').eq('id', 1).maybeSingle()
  const key = String(cfg?.openai_api_key ?? '').trim()
  if (!key) return json({ error: 'AI key is not set (Settings → WA Agent).' }, 503)

  try {
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: MODEL,
        temperature: 0,
        max_tokens: 100,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: READ_SYSTEM },
          { role: 'user', content: [
            { type: 'text', text: 'Read the number plate.' },
            { type: 'image_url', image_url: { url: `data:${mime};base64,${image.replace(/\s/g, '')}`, detail: 'high' } },
          ] },
        ],
      }),
      signal: AbortSignal.timeout(25_000),
    })
    if (!res.ok) {
      console.error('[gate-plate-read] OpenAI error', res.status, (await res.text()).slice(0, 300))
      return json({ error: `The photo could not be read (AI service ${res.status}).` }, 502)
    }
    const data = await res.json()
    return json({ ok: true, ...cleanPlate(JSON.parse(data?.choices?.[0]?.message?.content ?? '{}')) })
  } catch (e) {
    console.error('[gate-plate-read]', e instanceof Error ? e.message : String(e))
    return json({ error: 'The photo could not be read. Try again or type the number.' }, 502)
  }
})
