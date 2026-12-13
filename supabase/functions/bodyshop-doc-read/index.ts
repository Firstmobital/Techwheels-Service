/**
 * bodyshop-doc-read — reads queued insurer documents (approval copy) with OpenAI (redesign phase 7, DBL-0208).
 *
 * Takes no input: it only reads rows already queued in bodyshop_doc_reads (an approval copy upload, or
 * "Read again" on the car screen). verify_jwt = false. Uses the OpenAI key saved in wa_agent_config
 * (Settings → WA Agent), like bodyshop-ai-coach. The document image is sent to OpenAI; nothing is
 * written to the repair card here — a person checks the reading and presses "Use" on the car screen.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { encodeBase64 } from 'jsr:@std/encoding@1/base64'
import { cleanReadResult, contentPartFor, READ_SYSTEM, sameRef } from './extract.ts'

const MODEL = 'gpt-4o'
const MAX_BYTES = 15 * 1024 * 1024
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
type Claimed = {
  id: number
  repair_card_id: number
  doc_key: string
  storage_bucket: string | null
  storage_path: string | null
  content_type: string | null
  file_size_bytes: number | null
}

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: corsHeaders })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  const url = Deno.env.get('SUPABASE_URL') ?? ''
  const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  const sb = createClient(url, service, { auth: { persistSession: false } })
  const out = { done: 0, failed: 0, retry: 0 }
  const finish = (id: number, status: 'done' | 'failed' | 'retry', result: unknown = null, error: string | null = null) =>
    sb.rpc('bodyshop_doc_read_finish', { p_id: id, p_status: status, p_result: result, p_error: error, p_model: MODEL })

  try {
    const { data: cfg } = await sb.from('wa_agent_config').select('openai_api_key').eq('id', 1).maybeSingle()
    const key = String(cfg?.openai_api_key ?? '').trim()

    const { data: claimed, error: claimErr } = await sb.rpc('bodyshop_doc_read_claim', { p_limit: 5 })
    if (claimErr) return json({ ok: false, error: claimErr.message }, 500)

    for (const row of (claimed ?? []) as Claimed[]) {
      if (!key) { await finish(row.id, 'failed', null, 'AI key is not set (Settings → WA Agent).'); out.failed++; continue }
      if (!row.storage_bucket || !row.storage_path) { await finish(row.id, 'failed', null, 'Document file not found.'); out.failed++; continue }
      if ((row.file_size_bytes ?? 0) > MAX_BYTES) { await finish(row.id, 'failed', null, 'File is larger than 15 MB.'); out.failed++; continue }

      const { data: blob, error: dlErr } = await sb.storage.from(row.storage_bucket).download(row.storage_path)
      if (dlErr || !blob) { await finish(row.id, 'retry', null, `download:${dlErr?.message ?? 'no file'}`); out.retry++; continue }
      const bytes = new Uint8Array(await blob.arrayBuffer())
      if (bytes.byteLength > MAX_BYTES) { await finish(row.id, 'failed', null, 'File is larger than 15 MB.'); out.failed++; continue }
      const part = contentPartFor(row.content_type || blob.type, encodeBase64(bytes), row.storage_path.split('/').pop() || 'document.pdf')
      if (!part) { await finish(row.id, 'failed', null, `Cannot read files of type ${row.content_type || blob.type || 'unknown'}.`); out.failed++; continue }

      let raw: unknown
      try {
        const res = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
          body: JSON.stringify({
            model: MODEL,
            temperature: 0,
            max_tokens: 3000,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: READ_SYSTEM },
              { role: 'user', content: [{ type: 'text', text: 'Read this document.' }, part] },
            ],
          }),
        })
        if (!res.ok) {
          const t = await res.text()
          console.error('[bodyshop-doc-read] OpenAI error', res.status, t.slice(0, 300))
          await finish(row.id, res.status >= 500 || res.status === 429 ? 'retry' : 'failed', null, `AI service error (${res.status}).`)
          if (res.status >= 500 || res.status === 429) out.retry++; else out.failed++
          continue
        }
        const data = await res.json()
        raw = JSON.parse(data?.choices?.[0]?.message?.content ?? '{}')
      } catch (e) {
        await finish(row.id, 'retry', null, `AI did not answer: ${e instanceof Error ? e.message : String(e)}`)
        out.retry++
        continue
      }

      const result = cleanReadResult(raw)
      // cross-check against the card so the screen can warn about a wrong document
      const { data: card } = await sb.from('bodyshop_repair_cards').select('claim_intimation_no, reg_number').eq('id', row.repair_card_id).maybeSingle()
      const checks = {
        claim_matches: sameRef(result.claim_no, card?.claim_intimation_no as string | null),
        reg_matches: sameRef(result.reg_number, card?.reg_number as string | null),
      }
      await finish(row.id, 'done', { ...result, checks })
      out.done++
    }
    return json({ ok: true, ...out })
  } catch (err) {
    return json({ ok: false, error: err instanceof Error ? err.message : 'bodyshop-doc-read failed', ...out }, 500)
  }
})
