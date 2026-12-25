/**
 * bodyshop-claim-reply: reads the insurer's answers to claim intimation mails and puts claim no. and surveyor on the car
 * (DBL-0306). Poked every 5 minutes by bodyshop_claim_reply_tick when an answer has arrived in the workshop's mailbox.
 *
 * Takes no input: the database decides which mails belong to which car and what may be written on it, so calling this can
 * never change anything else. verify_jwt = false (like bodyshop-invoice-mail). A trial needs a one-time key set in the database.
 */
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { encodeBase64 } from 'jsr:@std/encoding@1/base64'
import { contentPartFor } from '../bodyshop-doc-read/extract.ts'
import { cleanReply, filesToRead, mailForReader, REPLY_SYSTEM, type ReplyFound, type ReplyJob } from './reply.ts'

const why = (e: unknown) => (e instanceof Error ? e.message : String(e))

async function read(sb: SupabaseClient, j: ReplyJob): Promise<ReplyFound> {
  const { data: cfg } = await sb.from('wa_agent_config').select('openai_api_key').eq('id', 1).maybeSingle()
  const key = String((cfg as { openai_api_key?: string } | null)?.openai_api_key ?? '').trim()
  if (!key) throw new Error('AI key is not set (Settings → WA Agent).')
  const parts = (await Promise.all(filesToRead(j).map(async (f) => {
    const { data } = await sb.storage.from(f.bucket).download(f.path)
    return data ? contentPartFor(f.type, encodeBase64(new Uint8Array(await data.arrayBuffer())), f.name || 'document.pdf') : null
  }))).filter(Boolean)
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(60_000),
    body: JSON.stringify({
      model: 'gpt-5.4', max_completion_tokens: 4000, response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: REPLY_SYSTEM }, { role: 'user', content: [{ type: 'text', text: mailForReader(j) }, ...parts] }],
    }),
  })
  if (!res.ok) {
    console.error('OpenAI', res.status, (await res.text()).slice(0, 300))
    throw new Error(`AI service error ${res.status}`)
  }
  return cleanReply(JSON.parse((await res.json())?.choices?.[0]?.message?.content || '{}'), j, parts.length > 0)
}

Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { persistSession: false } })
  const body = await req.json().catch(() => ({})) as { key?: unknown }
  try {
    if (typeof body.key === 'string') {
      const { data } = await sb.rpc('bodyshop_claim_reply_take_test', { p_key: body.key })
      return Response.json(data ? { ok: true, found: await read(sb, data as ReplyJob) } : { ok: false })
    }
    const { data, error } = await sb.rpc('bodyshop_claim_reply_take')
    if (error) throw new Error(error.message)
    // one after the other: two mails about one car must be written in the order they came
    for (const j of (data ?? []) as (ReplyJob & { id: number })[]) {
      let found: ReplyFound = {}
      let problem: string | null = null
      try { found = await read(sb, j) } catch (e) { problem = why(e) }
      const done = await sb.rpc('bodyshop_claim_reply_finish', { p_id: j.id, p_found: found, p_error: problem })
      if (problem || done.error) console.error('reply', j.id, problem ?? done.error?.message)
    }
    return Response.json({ ok: true, read: (data ?? []).length })
  } catch (e) {
    console.error('bodyshop-claim-reply', why(e))
    return Response.json({ ok: false }, { status: 500 })
  }
})
