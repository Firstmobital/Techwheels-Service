// Bodyshop 360 AI coach: reads a counts-only dashboard snapshot and returns where to focus,
// immediate actions with owners, and an answer to an optional question.
// Uses the OpenAI key saved in wa_agent_config (Settings → WA Agent). No customer details are sent.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { corsHeaders } from '../_shared/cors.ts'

const MODEL = 'gpt-4o-mini'
const MAX_SNAPSHOT_CHARS = 60_000

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders })
}

const SYSTEM = `You are the operations coach for a car dealership bodyshop (accident repair) in India.
You get a JSON snapshot of the live dashboard: stage TAT for cars in work (Live WIP), floor-wise report
(2nd floor, 3rd floor, floor not assigned) with floor manager, staff, cars by floor stage, output,
rework and labour billed, service advisor load, exceptions, holds, and rule-based tasks already found.

Your job: help the bodyshop manager move fast today.
- Be specific and use the numbers from the snapshot. Never invent numbers, names or vehicles.
- Name an owner for every action (a person from the snapshot such as a floor manager or advisor, or a role
  such as "Insurance desk", "Parts incharge", "Billing desk", "Bodyshop manager").
- Prefer actions that unblock the most cars or the most money first.
- Plain, short English a workshop manager understands. No jargon, no markdown.
- If data looks missing (e.g. bays not set, attendance not marked), say what to fill in.

Reply ONLY with JSON of this shape:
{
  "summary": "2-3 sentence situation summary",
  "focus": [{"area": "short area name", "why": "one line with numbers", "target": "what good looks like by end of day/week"}],
  "actions": [{"title": "imperative action", "owner": "who", "priority": "now|today|week", "why": "one line with numbers", "impact": "cars or money it unblocks"}],
  "floor_manager_notes": [{"floor": "2nd floor|3rd floor", "manager": "name or null", "note": "one line review of their floor"}],
  "answer": "answer to the user's question, or empty string"
}
Give 3 focus areas, 5-8 actions, one note per floor.`

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)

  const auth = req.headers.get('Authorization') ?? ''
  if (!auth.startsWith('Bearer ')) return json({ error: 'Please sign in again.' }, 401)
  const url = Deno.env.get('SUPABASE_URL')!
  const anon = Deno.env.get('SUPABASE_ANON_KEY')!
  const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

  // The user's own token: proves who they are and that they may view the bodyshop dashboard.
  const userClient = createClient(url, anon, { global: { headers: { Authorization: auth } } })
  const { data: userData, error: userErr } = await userClient.auth.getUser(auth.slice(7))
  if (userErr || !userData.user) return json({ error: 'Please sign in again.' }, 401)
  const { data: canView, error: permErr } = await userClient.rpc('bodyshop_dashboard_can_view')
  if (permErr || canView !== true) return json({ error: 'You do not have access to the bodyshop dashboard.' }, 403)

  let body: { snapshot?: unknown; question?: string; branch?: string; period_from?: string; period_to?: string }
  try { body = await req.json() } catch { return json({ error: 'Bad request' }, 400) }
  const snapshotText = JSON.stringify(body.snapshot ?? {})
  if (snapshotText.length > MAX_SNAPSHOT_CHARS) return json({ error: 'Snapshot too large' }, 413)
  const question = String(body.question ?? '').trim().slice(0, 600)

  const admin = createClient(url, service)
  const { data: cfg } = await admin.from('wa_agent_config').select('openai_api_key').eq('id', 1).maybeSingle()
  const key = String(cfg?.openai_api_key ?? '').trim()
  if (!key) return json({ error: 'AI key is not set. Add the OpenAI key in Settings → WA Agent.' }, 400)

  const userMsg = `Dashboard snapshot:\n${snapshotText}\n\nQuestion from the manager: ${question || '(none — give today\'s focus and actions)'}`
  let result: unknown
  try {
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: MODEL,
        temperature: 0.2,
        max_tokens: 1800,
        response_format: { type: 'json_object' },
        messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: userMsg }],
      }),
    })
    if (!res.ok) {
      const t = await res.text()
      console.error('[bodyshop-ai-coach] OpenAI error', res.status, t.slice(0, 300))
      return json({ error: `AI service error (${res.status}). Try again in a minute.` }, 502)
    }
    const data = await res.json()
    result = JSON.parse(data?.choices?.[0]?.message?.content ?? '{}')
  } catch (e) {
    console.error('[bodyshop-ai-coach] failed', e)
    return json({ error: 'AI did not answer. Try again.' }, 502)
  }

  const { data: prof } = await admin.from('users').select('full_name').eq('id', userData.user.id).maybeSingle()
  const name = (prof?.full_name as string) || userData.user.email || null
  const { data: saved } = await admin.from('bodyshop_ai_briefs').insert({
    branch: body.branch || 'all',
    period_from: body.period_from || null,
    period_to: body.period_to || null,
    question: question || null,
    result,
    model: MODEL,
    created_by: userData.user.id,
    created_by_name: name,
  }).select('id,created_at,created_by_name').single()

  return json({ result, model: MODEL, brief: saved ?? null })
})
