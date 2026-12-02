/**
 * BODYSHOP-INS-RECON-001 Wave W2 — Dot realtime ingest.
 * Auth: Authorization Bearer {DOT_INGEST_SECRET} (not Supabase JWT).
 *
 * Routes (?route=): event | period-close | batch
 * Default: event (single JSON body per Dot contract).
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json',
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders })
}

function authorize(req: Request): boolean {
  const expected = Deno.env.get('DOT_INGEST_SECRET') ?? ''
  if (!expected) return false
  const auth = req.headers.get('authorization') ?? ''
  const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : ''
  return bearer === expected
}

function inferRoute(url: URL, body: Record<string, unknown>): string {
  const explicit = url.searchParams.get('route') ?? body._route
  if (typeof explicit === 'string' && explicit.trim()) {
    return explicit.trim().toLowerCase()
  }
  if (Array.isArray(body.events)) return 'batch'
  if (body.counts != null && body.period_start != null) return 'period-close'
  return 'event'
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405)
  }

  if (!authorize(req)) {
    return jsonResponse({ error: 'Unauthorized' }, 401)
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? ''
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  if (!supabaseUrl || !serviceKey) {
    return jsonResponse({ error: 'Server misconfigured' }, 500)
  }

  const sb = createClient(supabaseUrl, serviceKey)

  let body: Record<string, unknown>
  try {
    body = (await req.json()) as Record<string, unknown>
  } catch {
    return jsonResponse({ error: 'Invalid JSON body' }, 400)
  }

  const route = inferRoute(new URL(req.url), body)

  try {
    if (route === 'event') {
      const { data, error } = await sb.rpc('ingest_insurance_recon_event', { p_payload: body })
      if (error) {
        return jsonResponse({ error: error.message, code: error.code }, 400)
      }
      const status = (data as { status?: string })?.status
      if (status === 'duplicate') {
        return jsonResponse(data, 409)
      }
      return jsonResponse(data, 201)
    }

    if (route === 'batch') {
      const { data, error } = await sb.rpc('ingest_insurance_recon_batch', { p_batch: body })
      if (error) {
        return jsonResponse({ error: error.message, code: error.code }, 400)
      }
      return jsonResponse(data, 201)
    }

    if (route === 'period-close') {
      const counts = body.counts as Record<string, unknown> | undefined
      const notes =
        typeof body.notes === 'string' && body.notes.trim()
          ? body.notes
          : counts
            ? JSON.stringify({ counts, timezone: body.timezone ?? 'Asia/Kolkata' })
            : null

      const { data, error } = await sb
        .from('insurance_recon_batches')
        .insert({
          period_start: body.period_start ?? null,
          period_end: body.period_end ?? null,
          source_system: 'chatgpt_dot',
          closing_status: body.closing_status ?? null,
          notes,
        })
        .select('id')
        .single()

      if (error) {
        return jsonResponse({ error: error.message, code: error.code }, 400)
      }

      return jsonResponse({ status: 'created', batch_id: data?.id, closing_status: body.closing_status }, 201)
    }

    return jsonResponse({ error: `Unknown route: ${route}` }, 400)
  } catch (err) {
    return jsonResponse({ error: err instanceof Error ? err.message : String(err) }, 500)
  }
})