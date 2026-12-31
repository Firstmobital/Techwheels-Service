/**
 * bodyshop-estimate-voice — writes down what staff say in the damage video of a car (DBL-0328).
 *
 * Takes no input: it only reads rows already queued in bodyshop_estimate_media. verify_jwt = false,
 * called by the database (new video, 5-minute retry). Uses the OpenAI key saved in wa_agent_config
 * (Settings → WA Agent), like driver-voice-transcribe. The video is sent to OpenAI; the text is stored
 * as spoken, next to the video, which stays the original.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const MODEL = 'gpt-4o-transcribe'
const MAX_BYTES = 20 * 1024 * 1024
type Claimed = { id: number; storage_bucket: string; storage_path: string; file_size_bytes: number | null }

const json = (body: unknown, status = 200) => Response.json(body, { status })

Deno.serve(async () => {
  const sb = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', {
    auth: { persistSession: false },
  })
  const out = { done: 0, failed: 0, retry: 0 }
  const finish = async (id: number, status: 'done' | 'failed' | 'retry', transcript: string | null, error: string | null) => {
    const { error: e } = await sb.rpc('bodyshop_estimate_voice_finish', {
      p_id: id, p_status: status, p_transcript: transcript, p_error: error, p_model: MODEL,
    })
    if (e) console.error('[bodyshop-estimate-voice] finish failed', id, e.message)
    out[status]++
  }

  try {
    const { data: cfg } = await sb.from('wa_agent_config').select('openai_api_key').eq('id', 1).maybeSingle()
    const key = String(cfg?.openai_api_key ?? '').trim()
    const { data: claimed, error: claimErr } = await sb.rpc('bodyshop_estimate_voice_claim', { p_limit: 3 })
    if (claimErr) return json({ ok: false, error: claimErr.message }, 500)

    await Promise.all(((claimed ?? []) as Claimed[]).map(async (row) => {
      try {
        if (!key) return await finish(row.id, 'failed', null, 'AI key is not set (Settings → WA Agent).')
        if ((row.file_size_bytes ?? 0) > MAX_BYTES) return await finish(row.id, 'failed', null, 'The video is too large.')
        const { data: blob, error: dlErr } = await sb.storage.from(row.storage_bucket).download(row.storage_path)
        if (dlErr || !blob) return await finish(row.id, 'retry', null, `download: ${dlErr?.message ?? 'no file'}`)

        const form = new FormData()
        form.append('file', new File([blob], 'video.mp4', { type: 'video/mp4' }))
        form.append('model', MODEL)
        // Staff speak Hindi mixed with English words; without this, Hindi can come back in Urdu script.
        form.append('language', 'hi')
        form.append('response_format', 'json')
        const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
          method: 'POST',
          headers: { Authorization: `Bearer ${key}` },
          body: form,
          signal: AbortSignal.timeout(50_000),
        })
        if (!res.ok) {
          console.error('[bodyshop-estimate-voice] OpenAI error', res.status, (await res.text()).slice(0, 300))
          return await finish(row.id, res.status >= 500 || res.status === 429 ? 'retry' : 'failed', null, `AI service error (${res.status}).`)
        }
        await finish(row.id, 'done', String((await res.json())?.text ?? ''), null)
      } catch (e) {
        await finish(row.id, 'retry', null, e instanceof Error ? e.message : String(e))
      }
    }))
    return json({ ok: true, ...out })
  } catch (err) {
    return json({ ok: false, error: err instanceof Error ? err.message : 'bodyshop-estimate-voice failed', ...out }, 500)
  }
})
