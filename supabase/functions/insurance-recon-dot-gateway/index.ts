/**
 * BODYSHOP-INS-RECON-001 W3 — Dot-facing ingest (OAuth Bearer only).
 * Proxies to insurance-recon-ingest with server-side DOT_INGEST_SECRET.
 */
import { dotCorsJson, dotOptions, verifyDotBearer } from '../_shared/dotReconOAuth.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Content-Type': 'application/json',
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return dotOptions()

  const url = new URL(req.url)
  const route = url.searchParams.get('route') ?? 'event'

  if (req.method === 'GET' && route === 'health') {
    return dotCorsJson({
      status: 'ok',
      service: 'insurance-recon-dot-gateway',
      auth: 'oauth2_client_credentials',
      ingest_routes: ['event', 'period-close', 'batch'],
    })
  }

  if (req.method !== 'POST') {
    return dotCorsJson({ error: 'Method not allowed' }, 405)
  }

  const auth = await verifyDotBearer(req)
  if (!auth.ok) {
    return dotCorsJson({ error: auth.error }, auth.status)
  }

  const ingestSecret = Deno.env.get('DOT_INGEST_SECRET') ?? ''
  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? ''
  if (!ingestSecret || !supabaseUrl) {
    return dotCorsJson({ error: 'Server misconfigured' }, 500)
  }

  const bodyText = await req.text()
  const target = `${supabaseUrl}/functions/v1/insurance-recon-ingest?route=${encodeURIComponent(route)}`

  const upstream = await fetch(target, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${ingestSecret}`,
      'Content-Type': 'application/json',
    },
    body: bodyText,
  })

  const payload = await upstream.text()
  return new Response(payload, {
    status: upstream.status,
    headers: corsHeaders,
  })
})