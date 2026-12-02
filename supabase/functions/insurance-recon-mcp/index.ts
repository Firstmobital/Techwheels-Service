/**
 * BODYSHOP-INS-RECON-001 W3b — MCP plugin for Dot (ChatGPT Plugins tab).
 * Tools: dotIngestHealth (read-only, no auth), dotIngestEvent (OAuth Bearer).
 */
import {
  DOT_SCOPE,
  oauthProtectedResourceMetadata,
  oauthProtectedResourceMetadataUrl,
  verifyDotBearer,
} from '../_shared/dotReconOAuth.ts'

const MCP_VERSION = '2024-11-05'
const SERVER_NAME = 'techwheels-insurance-recon'
const INSTRUCTIONS =
  'Techwheels bodyshop insurance recon ingest. Call dotIngestHealth before batch sync. Call dotIngestEvent once per parsed mailbox row; stable source_event_id required.'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, mcp-session-id',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
}

function jsonRpcResult(id: unknown, result: unknown): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), {
    headers: { ...cors, 'Content-Type': 'application/json' },
  })
}

function jsonRpcError(id: unknown, code: number, message: string): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }), {
    status: code >= -32099 && code <= -32000 ? 400 : 500,
    headers: { ...cors, 'Content-Type': 'application/json' },
  })
}

const TOOLS = [
  {
    name: 'dotIngestHealth',
    description:
      'Read-only connectivity check for Techwheels insurance recon ingest. Use before dotIngestEvent batch pushes.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'dotIngestEvent',
    description:
      'Push one insurance recon staging event (payment advisory, DO, or exception). Use stable source_event_id; duplicates return duplicate status.',
    inputSchema: {
      type: 'object',
      required: ['source_event_id', 'event_type', 'insurer', 'evidence_type'],
      properties: {
        source_event_id: { type: 'string' },
        event_type: { type: 'string', enum: ['payment_advisory', 'insurance_do', 'exception'] },
        insurer: { type: 'string' },
        claim_raw: { type: 'string' },
        claim_norm: { type: 'string' },
        vehicle: { type: 'string' },
        net_inr: { type: 'number' },
        gst_inr: { type: 'number' },
        tds_inr: { type: 'number' },
        utr: { type: 'string' },
        evidence_type: { type: 'string' },
        excluded_from_post: { type: 'boolean' },
        payment_date: { type: 'string' },
        gmail_references: { type: 'string' },
        email_subject: { type: 'string' },
      },
      additionalProperties: true,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
]

async function ingestEvent(payload: Record<string, unknown>): Promise<{ status: number; body: string }> {
  const ingestSecret = Deno.env.get('DOT_INGEST_SECRET') ?? ''
  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? ''
  if (!ingestSecret || !supabaseUrl) {
    return { status: 500, body: JSON.stringify({ error: 'Server misconfigured' }) }
  }
  const res = await fetch(`${supabaseUrl}/functions/v1/insurance-recon-ingest?route=event`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${ingestSecret}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  })
  return { status: res.status, body: await res.text() }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: cors })
  }

  if (req.method === 'GET') {
    const url = new URL(req.url)
    if (url.searchParams.get('well_known') === 'oauth-protected-resource') {
      return new Response(JSON.stringify(oauthProtectedResourceMetadata()), {
        headers: { ...cors, 'Content-Type': 'application/json' },
      })
    }
    return new Response(
      JSON.stringify({
        status: 'ok',
        transport: 'streamable-http',
        server: SERVER_NAME,
        plugin_display_name: 'Techwheels Insurance Recon',
        tools: TOOLS.map((t) => t.name),
        oauth_protected_resource_metadata: oauthProtectedResourceMetadataUrl(),
      }),
      { headers: { ...cors, 'Content-Type': 'application/json' } },
    )
  }

  if (req.method !== 'POST') {
    return new Response('Method not allowed', { status: 405, headers: cors })
  }

  let msg: { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> }
  try {
    msg = await req.json()
  } catch {
    return jsonRpcError(null, -32700, 'Parse error')
  }

  const id = msg.id ?? null
  const method = msg.method ?? ''

  if (method === 'initialize') {
    return jsonRpcResult(id, {
      protocolVersion: MCP_VERSION,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: SERVER_NAME, version: '1.0.0' },
      instructions: INSTRUCTIONS,
    })
  }

  if (method === 'notifications/initialized' || method === 'ping') {
    return jsonRpcResult(id, {})
  }

  if (method === 'tools/list') {
    return jsonRpcResult(id, { tools: TOOLS })
  }

  if (method === 'tools/call') {
    const toolName = msg.params?.name
    const args = (msg.params?.arguments ?? {}) as Record<string, unknown>

    if (toolName === 'dotIngestHealth') {
      const ingestOk = Boolean(Deno.env.get('DOT_INGEST_SECRET'))
      const text = JSON.stringify({
        status: 'ok',
        service: 'techwheels-insurance-recon-mcp',
        production_ingest_configured: ingestOk,
        operations: ['dotIngestHealth', 'dotIngestEvent'],
      })
      return jsonRpcResult(id, { content: [{ type: 'text', text }], isError: false })
    }

    if (toolName === 'dotIngestEvent') {
      const auth = await verifyDotBearer(req)
      if (!auth.ok) {
        const metaUrl = oauthProtectedResourceMetadataUrl()
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id,
            error: { code: -32001, message: auth.error },
          }),
          {
            status: 401,
            headers: {
              ...cors,
              'Content-Type': 'application/json',
              'WWW-Authenticate': `Bearer resource_metadata="${metaUrl}", scope="${DOT_SCOPE}"`,
            },
          },
        )
      }
      const { status, body } = await ingestEvent(args)
      return jsonRpcResult(id, {
        content: [{ type: 'text', text: body }],
        isError: status >= 400,
      })
    }

    return jsonRpcError(id, -32601, `Unknown tool: ${toolName}`)
  }

  return jsonRpcError(id, -32601, `Method not found: ${method}`)
})