/**
 * BODYSHOP-INS-RECON-001 W3b/E2 — MCP plugin for Dot.
 * ingest: dotIngestHealth, dotIngestEvent
 * read (insurance_recon:read or ingest): dotGetClaimReconState, dotCompareMatcherShadow, dotVerifyEventReadback
 * correct (insurance_recon:correct only): dotApplyCorrection
 */
import {
  DOT_SCOPE,
  DOT_SCOPE_CORRECT,
  DOT_SCOPE_READ,
  oauthProtectedResourceMetadata,
  oauthProtectedResourceMetadataUrl,
  verifyDotBearer,
} from '../_shared/dotReconOAuth.ts'
import { rpcInsuranceRecon } from '../_shared/insuranceReconMcpDb.ts'

const MCP_VERSION = '2024-11-05'
const SERVER_NAME = 'techwheels-insurance-recon'
const INSTRUCTIONS =
  'Techwheels bodyshop insurance recon. dotIngestHealth before batch sync. dotIngestEvent per mailbox row (stable source_event_id). After ingest, dotVerifyEventReadback or dotGetClaimReconState for closed-loop verification. dotApplyCorrection requires correct scope and defaults to dry_run unless dry_run=false.'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, mcp-session-id',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
}

const INGEST_FIELD_PROPS = {
  source_event_id: { type: 'string' },
  event_type: {
    type: 'string',
    enum: ['payment_advisory', 'insurance_do', 'exception', 'mailbox_evidence'],
  },
  /** Engine-owned financial interpretation; Dot supplies best-effort extraction only. */
  extracted_payment: {
    type: 'object',
    properties: {
      main_inr: { type: 'number' },
      tds_inr: { type: 'number' },
      gst_payment_inr: { type: 'number' },
      gst_payment_confirmed: { type: 'boolean' },
      gst_payment_status: {
        type: 'string',
        enum: ['unknown', 'confirmed_zero', 'paid', 'deferred_liability_only', 'not_applicable'],
      },
      deferred_gst_liability_inr: { type: 'number' },
      utr: { type: 'string' },
      payment_date: { type: 'string' },
      parse_status: { type: 'string' },
      attachment_refs: { type: 'array', items: { type: 'string' } },
    },
    additionalProperties: true,
  },
  insurer: { type: 'string' },
  claim_raw: { type: 'string' },
  claim_norm: { type: 'string' },
  vehicle: { type: 'string' },
  net_inr: { type: 'number' },
  gross_inr: { type: 'number' },
  gst_inr: { type: 'number' },
  tds_inr: { type: 'number' },
  utr: { type: 'string' },
  evidence_type: { type: 'string' },
  excluded_from_post: { type: 'boolean' },
  payment_date: { type: 'string' },
  email_date_ist: { type: 'string' },
  source_email_date: { type: 'string' },
  /** Gmail/message received instant (ISO 8601 with offset). Preferred over date-only fields. */
  source_email_received_at: { type: 'string' },
  email_received_at: { type: 'string' },
  source_email_time_ist: { type: 'string' },
  gmail_internal_date_ms: { type: 'number' },
  gmail_references: { type: 'string' },
  email_subject: { type: 'string' },
  payment_component: {
    type: 'string',
    enum: ['MAIN', 'GST_ONLY', 'TDS_ONLY', 'LIABILITY', 'OTHER'],
  },
  liability_amount_inr: { type: 'number' },
  gross_advised_inr: { type: 'number' },
  net_advised_inr: { type: 'number' },
  do_amount_inr: { type: 'number' },
  supersedes_event_id: { type: 'integer' },
  idempotency_key: { type: 'string' },
  email_received_correction_verified: { type: 'boolean' },
  email_received_correction_evidence_ref: { type: 'string' },
}

const TOOLS = [
  {
    name: 'dotIngestHealth',
    description: 'Read-only connectivity check before batch ingest.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'dotIngestEvent',
    description:
      'Insert one staging event per Gmail message or logical row. Use event_type mailbox_evidence for capture when financial meaning is unclear; put best-effort amounts in extracted_payment (engine interprets). Duplicates enrich email_received, UTR, and extracted_payment without creating a second row. Never skip ingest because amounts are ambiguous.',
    inputSchema: {
      type: 'object',
      required: ['source_event_id', 'event_type', 'insurer', 'evidence_type'],
      properties: INGEST_FIELD_PROPS,
      additionalProperties: true,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'dotGetEmailReceivedProgress',
    description: 'Historical Gmail received timestamp enrichment counts since 2026-03-01 (read-only monitoring).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'dotGetClaimReconState',
    description: 'Read effective totals, events, matcher v2 vs v3 shadow for a match_key.',
    inputSchema: {
      type: 'object',
      required: ['match_key'],
      properties: { match_key: { type: 'string' } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'dotCompareMatcherShadow',
    description: 'Matcher v2 claim_status vs v3 effective component sums.',
    inputSchema: {
      type: 'object',
      required: ['match_key'],
      properties: { match_key: { type: 'string' } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'dotLookupSourceEvent',
    description: 'Detect prior ingest by stable source_event_id (duplicate/idempotency check before insert).',
    inputSchema: {
      type: 'object',
      required: ['source_event_id'],
      properties: { source_event_id: { type: 'string' } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'dotListUnresolvedExceptions',
    description: 'List excluded exception rows for a claim (optional match_key).',
    inputSchema: {
      type: 'object',
      properties: { match_key: { type: 'string' } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'dotVerifyEventReadback',
    description: 'Closed-loop verify after ingest: event row + claim state.',
    inputSchema: {
      type: 'object',
      required: ['event_id'],
      properties: { event_id: { type: 'integer' } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'dotApplyCorrection',
    description:
      'Submit classification/financial/supersede correction. Requires insurance_recon:correct. Defaults dry_run=true. Live apply requires accounts_approved, approval_reference, expected_record_version; never reuse a dry_run idempotency_key.',
    inputSchema: {
      type: 'object',
      required: ['idempotency_key', 'target_event_id', 'correction_kind', 'reason', 'payload_after', 'evidence_ref'],
      properties: {
        idempotency_key: { type: 'string' },
        target_event_id: { type: 'integer' },
        correction_kind: {
          type: 'string',
          enum: ['classification', 'financial_field', 'supersede_liability', 'exclude_from_post', 'duplicate_evidence'],
        },
        supersedes_event_id: { type: 'integer' },
        payload_before: { type: 'object' },
        payload_after: { type: 'object' },
        reason: { type: 'string' },
        evidence_ref: { type: 'string' },
        dry_run: { type: 'boolean' },
        expected_record_version: { type: 'integer' },
        accounts_approved: { type: 'boolean' },
        approval_reference: { type: 'string' },
        promote_from_correction_id: { type: 'integer' },
      },
      additionalProperties: true,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  },
]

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

function authChallenge(id: unknown, scope: string, message: string): Response {
  const metaUrl = oauthProtectedResourceMetadataUrl()
  return new Response(
    JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32001, message } }),
    {
      status: 401,
      headers: {
        ...cors,
        'Content-Type': 'application/json',
        'WWW-Authenticate': `Bearer resource_metadata="${metaUrl}", scope="${scope}"`,
      },
    },
  )
}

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
      serverInfo: { name: SERVER_NAME, version: '1.1.0' },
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
      let emailProgress: unknown = null
      try {
        const { data } = await rpcInsuranceRecon<unknown>('get_insurance_recon_ingest_health')
        if (data && typeof data === 'object') {
          const h = data as Record<string, unknown>
          emailProgress = h.email_received_progress ?? h.email_received_monitoring ?? null
        }
      } catch {
        /* health RPC optional when DB not migrated yet */
      }
      const text = JSON.stringify({
        status: 'ok',
        service: 'techwheels-insurance-recon-mcp',
        production_ingest_configured: Boolean(Deno.env.get('DOT_INGEST_SECRET')),
        operations: TOOLS.map((t) => t.name),
        email_received_progress: emailProgress,
      })
      return jsonRpcResult(id, { content: [{ type: 'text', text }], isError: false })
    }

    if (toolName === 'dotGetEmailReceivedProgress') {
      const auth = await verifyDotBearer(req, { anyOfScopes: [DOT_SCOPE, DOT_SCOPE_READ] })
      if (!auth.ok) return authChallenge(id, `${DOT_SCOPE_READ} ${DOT_SCOPE}`, auth.error)
      const { data, error } = await rpcInsuranceRecon<unknown>('get_insurance_recon_email_received_progress')
      const text = error ? JSON.stringify({ error }) : JSON.stringify(data)
      return jsonRpcResult(id, { content: [{ type: 'text', text }], isError: Boolean(error) })
    }

    if (toolName === 'dotIngestEvent') {
      const auth = await verifyDotBearer(req, { anyOfScopes: [DOT_SCOPE] })
      if (!auth.ok) return authChallenge(id, DOT_SCOPE, auth.error)
      const { status, body } = await ingestEvent(args)
      return jsonRpcResult(id, { content: [{ type: 'text', text: body }], isError: status >= 400 })
    }

    if (
      toolName === 'dotGetClaimReconState' ||
      toolName === 'dotCompareMatcherShadow' ||
      toolName === 'dotVerifyEventReadback' ||
      toolName === 'dotLookupSourceEvent' ||
      toolName === 'dotListUnresolvedExceptions'
    ) {
      const auth = await verifyDotBearer(req, { anyOfScopes: [DOT_SCOPE, DOT_SCOPE_READ] })
      if (!auth.ok) return authChallenge(id, `${DOT_SCOPE_READ} ${DOT_SCOPE}`, auth.error)

      if (toolName === 'dotGetClaimReconState') {
        const matchKey = String(args.match_key ?? '')
        const { data, error } = await rpcInsuranceRecon<unknown>('get_insurance_recon_claim_state', {
          p_match_key: matchKey,
        })
        const text = error ? JSON.stringify({ error }) : JSON.stringify(data)
        return jsonRpcResult(id, { content: [{ type: 'text', text }], isError: Boolean(error) })
      }

      if (toolName === 'dotCompareMatcherShadow') {
        const matchKey = String(args.match_key ?? '')
        const { data, error } = await rpcInsuranceRecon<unknown>('compare_insurance_recon_matcher_v2_v3', {
          p_match_key: matchKey,
        })
        const text = error ? JSON.stringify({ error }) : JSON.stringify(data)
        return jsonRpcResult(id, { content: [{ type: 'text', text }], isError: Boolean(error) })
      }

      if (toolName === 'dotLookupSourceEvent') {
        const { data, error } = await rpcInsuranceRecon<unknown>('lookup_insurance_recon_source_event', {
          p_source_event_id: String(args.source_event_id ?? ''),
        })
        const text = error ? JSON.stringify({ error }) : JSON.stringify(data)
        return jsonRpcResult(id, { content: [{ type: 'text', text }], isError: Boolean(error) })
      }

      if (toolName === 'dotListUnresolvedExceptions') {
        const { data, error } = await rpcInsuranceRecon<unknown>('list_insurance_recon_unresolved_exceptions', {
          p_match_key: args.match_key ? String(args.match_key) : null,
        })
        const text = error ? JSON.stringify({ error }) : JSON.stringify(data)
        return jsonRpcResult(id, { content: [{ type: 'text', text }], isError: Boolean(error) })
      }

      const eventId = Number(args.event_id)
      const { data, error } = await rpcInsuranceRecon<unknown>('verify_insurance_recon_ingest_readback', {
        p_event_id: eventId,
      })
      const text = error ? JSON.stringify({ error }) : JSON.stringify(data)
      return jsonRpcResult(id, { content: [{ type: 'text', text }], isError: Boolean(error) })
    }

    if (toolName === 'dotApplyCorrection') {
      const auth = await verifyDotBearer(req, { anyOfScopes: [DOT_SCOPE_CORRECT] })
      if (!auth.ok) return authChallenge(id, DOT_SCOPE_CORRECT, auth.error)
      const dryRun = args.dry_run !== false
      const payload = { ...args, dry_run: dryRun }
      const { data, error } = await rpcInsuranceRecon<unknown>('submit_insurance_recon_correction', {
        p: payload,
      })
      const text = error ? JSON.stringify({ error }) : JSON.stringify(data)
      return jsonRpcResult(id, { content: [{ type: 'text', text }], isError: Boolean(error) })
    }

    return jsonRpcError(id, -32601, `Unknown tool: ${toolName}`)
  }

  return jsonRpcError(id, -32601, `Method not found: ${method}`)
})