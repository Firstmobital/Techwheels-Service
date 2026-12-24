import * as jose from 'jsr:@panva/jose@6'
import {
  dotOAuthServiceClient,
  oauthAuditLog,
  randomRefreshToken,
  sha256Hex,
} from './dotReconOAuthDb.ts'

export const DOT_SCOPE = 'insurance_recon:ingest'
export const DOT_SCOPE_READ = 'insurance_recon:read'
export const DOT_SCOPE_CORRECT = 'insurance_recon:correct'
export const DOT_OFFLINE_SCOPE = 'offline_access'
/** Production Dot default until re-consent adds read/correct. */
export const DOT_DEFAULT_SCOPES = `${DOT_SCOPE} ${DOT_OFFLINE_SCOPE}`
export const DOT_AUDIENCE = 'techwheels-insurance-recon-dot'

/** Access token TTL (seconds). ChatGPT should refresh via refresh_token before expiry. */
export const DOT_ACCESS_TOKEN_TTL_SEC = 900
export const DOT_REFRESH_TOKEN_TTL_DAYS = 90

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Content-Type': 'application/json',
}

export function dotCorsJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders })
}

export function dotOptions(): Response {
  return new Response('ok', { headers: corsHeaders })
}

function functionsOriginBase(): string {
  const explicit = Deno.env.get('DOT_RECON_FUNCTIONS_BASE_URL')?.replace(/\/$/, '') ?? ''
  if (explicit) return explicit
  return Deno.env.get('SUPABASE_URL')?.replace(/\/$/, '') ?? ''
}

export function oauthIssuerBase(): string {
  const base = functionsOriginBase()
  const issuer = base
    ? `${base}/functions/v1/insurance-recon-dot-oauth`
    : 'https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/insurance-recon-dot-oauth'
  if (issuer.startsWith('http://')) {
    return issuer.replace(/^http:\/\//, 'https://')
  }
  return issuer
}

export function oauthActionUrl(action: string, params: Record<string, string>): string {
  const u = new URL(oauthIssuerBase())
  u.searchParams.set('action', action)
  for (const [key, value] of Object.entries(params)) {
    if (value) u.searchParams.set(key, value)
  }
  return u.toString()
}

export function mcpResourceUrl(): string {
  const base = functionsOriginBase()
  if (base) return `${base}/functions/v1/insurance-recon-mcp`
  return 'https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/insurance-recon-mcp'
}

export function oauthProtectedResourceMetadataUrl(): string {
  return `${mcpResourceUrl()}?well_known=oauth-protected-resource`
}

export function oauthAuthorizationServerMetadata() {
  const issuer = oauthIssuerBase()
  return {
    issuer,
    authorization_endpoint: issuer,
    token_endpoint: issuer,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'client_credentials', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
    scopes_supported: [DOT_SCOPE, DOT_SCOPE_READ, DOT_SCOPE_CORRECT, DOT_OFFLINE_SCOPE],
    client_id_metadata_document_supported: false,
  }
}

export function oauthProtectedResourceMetadata() {
  return {
    resource: mcpResourceUrl(),
    authorization_servers: [oauthIssuerBase()],
    scopes_supported: [DOT_SCOPE, DOT_SCOPE_READ, DOT_SCOPE_CORRECT, DOT_OFFLINE_SCOPE],
    bearer_methods_supported: ['header'],
    resource_documentation:
      'https://github.com/Firstmobital/Techwheels-Service/blob/main/docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_DOT_PLUGIN_SETUP.md',
  }
}

function signingKey(): Uint8Array {
  const secret = Deno.env.get('DOT_OAUTH_JWT_SIGNING_SECRET') ?? ''
  return new TextEncoder().encode(secret)
}

export function parseScopeList(scopeParam: string | null | undefined): string {
  const raw = String(scopeParam ?? '').trim()
  if (!raw) return DOT_DEFAULT_SCOPES
  const parts = new Set(raw.split(/\s+/).filter(Boolean))
  parts.add(DOT_SCOPE)
  // ChatGPT sometimes reconnects with only insurance_recon:ingest; without offline_access
  // the connector may not run background refresh → disconnect until manual reconnect.
  parts.add(DOT_OFFLINE_SCOPE)
  return [...parts].join(' ')
}

export function scopeIncludesOffline(scope: string): boolean {
  return scope.split(/\s+/).includes(DOT_OFFLINE_SCOPE)
}

async function pkceChallengeS256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  const bytes = new Uint8Array(digest)
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function refreshExpiresAt(): string {
  const d = new Date()
  d.setUTCDate(d.getUTCDate() + DOT_REFRESH_TOKEN_TTL_DAYS)
  return d.toISOString()
}

export type TokenResponse = {
  access_token: string
  token_type: 'Bearer'
  expires_in: number
  scope: string
  refresh_token?: string
}

export async function issueDotAccessToken(opts?: {
  scope?: string
  resource?: string
  grant?: string
}): Promise<TokenResponse | null> {
  const secret = Deno.env.get('DOT_OAUTH_JWT_SIGNING_SECRET') ?? ''
  if (!secret) return null

  const scope = opts?.scope ?? DOT_DEFAULT_SCOPES
  const issuer = oauthIssuerBase()
  const resource = opts?.resource ?? mcpResourceUrl()
  const access_token = await new jose.SignJWT({
    scope,
    grant: opts?.grant ?? 'access',
    resource,
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuer(issuer)
    .setAudience(DOT_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${DOT_ACCESS_TOKEN_TTL_SEC}s`)
    .sign(signingKey())

  return {
    access_token,
    token_type: 'Bearer',
    expires_in: DOT_ACCESS_TOKEN_TTL_SEC,
    scope,
  }
}

const CHATGPT_CALLBACK =
  /^https:\/\/(chatgpt|chat\.openai)\.com\/(aip\/[^/]+\/oauth\/callback|connector\/oauth\/[^/?#]+)$/i

export function isAllowedOAuthRedirectUri(redirectUri: string): boolean {
  try {
    const u = new URL(redirectUri)
    if (u.protocol !== 'https:') return false
    return CHATGPT_CALLBACK.test(redirectUri)
  } catch {
    return false
  }
}

export function normalizeResourceParam(resource: string | null | undefined): string | null {
  const r = String(resource ?? '').trim()
  if (!r) return null
  const expected = mcpResourceUrl()
  if (r === expected) return expected
  try {
    if (decodeURIComponent(r) === expected) return expected
  } catch {
    /* ignore */
  }
  return null
}

export async function issueAuthorizationCode(params: {
  clientId: string
  redirectUri: string
  state: string
  codeChallenge: string
  codeChallengeMethod?: string
  scope?: string
  resource?: string | null
}): Promise<string | null> {
  const secret = Deno.env.get('DOT_OAUTH_JWT_SIGNING_SECRET') ?? ''
  if (!secret) return null
  if (!isAllowedOAuthRedirectUri(params.redirectUri)) return null
  const expectedId = Deno.env.get('DOT_OAUTH_CLIENT_ID') ?? ''
  if (params.clientId !== expectedId) return null

  const challenge = params.codeChallenge?.trim() ?? ''
  if (!challenge) return null
  const method = (params.codeChallengeMethod ?? 'S256').trim()
  if (method !== 'S256') return null

  const issuer = oauthIssuerBase()
  const jti = crypto.randomUUID()
  const scope = parseScopeList(params.scope)
  const resource = params.resource ?? mcpResourceUrl()

  return await new jose.SignJWT({
    grant: 'code',
    scope,
    redirect_uri: params.redirectUri,
    state: params.state,
    client_id: params.clientId,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    resource,
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setJti(jti)
    .setIssuer(issuer)
    .setAudience(DOT_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime('600s')
    .sign(signingKey())
}

async function persistRefreshToken(
  refreshTokenPlain: string,
  clientId: string,
  redirectUri: string,
  scope: string,
  resource: string | null,
): Promise<boolean> {
  const sb = dotOAuthServiceClient()
  if (!sb) return false
  const hash = await sha256Hex(refreshTokenPlain)
  const { error } = await sb.rpc('insurance_recon_oauth_insert_refresh_token', {
    p_token_hash: hash,
    p_client_id: clientId,
    p_redirect_uri: redirectUri,
    p_scope: scope,
    p_resource: resource,
    p_expires_at: refreshExpiresAt(),
  })
  return !error
}

export async function exchangeAuthorizationCode(
  code: string,
  redirectUri: string,
  clientId: string,
  codeVerifier: string | undefined,
  scopeRequested: string | null | undefined,
  resourceParam: string | null | undefined,
): Promise<TokenResponse | null> {
  const secret = Deno.env.get('DOT_OAUTH_JWT_SIGNING_SECRET') ?? ''
  if (!secret) return null
  const issuer = oauthIssuerBase()
  const expectedResource = normalizeResourceParam(resourceParam) ?? mcpResourceUrl()

  try {
    const { payload } = await jose.jwtVerify(code, signingKey(), {
      issuer,
      audience: DOT_AUDIENCE,
    })
    if (payload.grant !== 'code') {
      await oauthAuditLog('token_exchange_failed', {
        clientId,
        grantType: 'authorization_code',
        errorCode: 'invalid_grant',
        meta: { reason: 'not_auth_code' },
      })
      return null
    }
    if (payload.client_id !== clientId) return null
    if (payload.redirect_uri !== redirectUri) return null
    if (!isAllowedOAuthRedirectUri(redirectUri)) return null

    const codeResource =
      typeof payload.resource === 'string' && payload.resource.trim()
        ? payload.resource.trim()
        : mcpResourceUrl()
    if (codeResource !== expectedResource && expectedResource !== mcpResourceUrl()) {
      await oauthAuditLog('token_exchange_failed', {
        clientId,
        grantType: 'authorization_code',
        errorCode: 'invalid_target',
        meta: { reason: 'resource_mismatch' },
      })
      return null
    }

    const jti = typeof payload.jti === 'string' ? payload.jti : ''
    const sb = dotOAuthServiceClient()
    if (!sb || !jti) return null
    const { data: consumed, error: consumeErr } = await sb.rpc('insurance_recon_oauth_consume_code_jti', {
      p_jti: jti,
    })
    if (consumeErr || consumed !== true) {
      await oauthAuditLog('token_exchange_failed', {
        clientId,
        grantType: 'authorization_code',
        errorCode: 'invalid_grant',
        meta: { reason: 'code_reused' },
      })
      return null
    }

    const challenge = typeof payload.code_challenge === 'string' ? payload.code_challenge : ''
    if (!challenge || !codeVerifier) {
      await oauthAuditLog('token_exchange_failed', {
        clientId,
        grantType: 'authorization_code',
        errorCode: 'invalid_grant',
        meta: { reason: 'pkce_required' },
      })
      return null
    }
    const computed = await pkceChallengeS256(codeVerifier)
    if (computed !== challenge) {
      await oauthAuditLog('token_exchange_failed', {
        clientId,
        grantType: 'authorization_code',
        errorCode: 'invalid_grant',
        meta: { reason: 'pkce_mismatch' },
      })
      return null
    }

    const scope =
      typeof payload.scope === 'string' ? parseScopeList(payload.scope) : parseScopeList(scopeRequested)
    const access = await issueDotAccessToken({ scope, resource: codeResource, grant: 'access' })
    if (!access) return null

    const refreshPlain = randomRefreshToken()
    const stored = await persistRefreshToken(refreshPlain, clientId, redirectUri, scope, codeResource)
    if (!stored) {
      await oauthAuditLog('token_exchange_failed', {
        clientId,
        grantType: 'authorization_code',
        errorCode: 'server_error',
        meta: { reason: 'refresh_persist_failed' },
      })
      return null
    }

    await oauthAuditLog('token_issued', {
      clientId,
      grantType: 'authorization_code',
      meta: { refresh: true, offline: scopeIncludesOffline(scope) },
    })

    return { ...access, refresh_token: refreshPlain }
  } catch {
    await oauthAuditLog('token_exchange_failed', {
      clientId,
      grantType: 'authorization_code',
      errorCode: 'invalid_grant',
    })
    return null
  }
}

export async function refreshAccessToken(grant: {
  refreshToken: string
  clientId: string
  clientSecret: string
  resource?: string | null
}): Promise<TokenResponse | null> {
  if (!validateDotClient(grant.clientId, grant.clientSecret)) {
    await oauthAuditLog('refresh_failed', {
      clientId: grant.clientId,
      grantType: 'refresh_token',
      errorCode: 'invalid_client',
    })
    return null
  }

  const sb = dotOAuthServiceClient()
  if (!sb) return null

  const oldHash = await sha256Hex(grant.refreshToken)
  const newPlain = randomRefreshToken()
  const newHash = await sha256Hex(newPlain)
  const resource = normalizeResourceParam(grant.resource)

  const { data: rotateRaw, error } = await sb.rpc('insurance_recon_oauth_rotate_refresh_token', {
    p_old_token_hash: oldHash,
    p_new_token_hash: newHash,
    p_client_id: grant.clientId,
    p_scope: DOT_DEFAULT_SCOPES,
    p_resource: resource,
    p_new_expires_at: refreshExpiresAt(),
    p_new_token_plaintext: newPlain,
  })

  if (error || !rotateRaw || typeof rotateRaw !== 'object') {
    await oauthAuditLog('refresh_failed', {
      clientId: grant.clientId,
      grantType: 'refresh_token',
      errorCode: 'server_error',
      meta: {
        reason: 'rotate_rpc_failed',
        message: error?.message ? String(error.message).slice(0, 240) : null,
      },
    })
    return null
  }

  const rotate = rotateRaw as {
    ok?: boolean
    error?: string
    reason?: string
    scope?: string
    resource?: string
    grace_reuse?: boolean
    refresh_token_plaintext?: string
  }
  if (!rotate.ok) {
    const meta: Record<string, unknown> = {}
    const reason = typeof rotate.reason === 'string' ? rotate.reason.trim() : ''
    if (reason) meta.reason = reason
    await oauthAuditLog('refresh_failed', {
      clientId: grant.clientId,
      grantType: 'refresh_token',
      errorCode: rotate.error ?? 'invalid_grant',
      meta,
    })
    return null
  }

  let refreshPlainOut = newPlain
  const graceReuse = rotate.grace_reuse === true
  if (graceReuse && typeof rotate.refresh_token_plaintext === 'string' && rotate.refresh_token_plaintext.trim()) {
    refreshPlainOut = rotate.refresh_token_plaintext.trim()
  }

  const scope = typeof rotate.scope === 'string' ? rotate.scope : DOT_DEFAULT_SCOPES
  const tokenResource =
    typeof rotate.resource === 'string' && rotate.resource ? rotate.resource : mcpResourceUrl()
  const access = await issueDotAccessToken({ scope, resource: tokenResource, grant: 'refresh' })
  if (!access) return null

  await oauthAuditLog('token_refreshed', {
    clientId: grant.clientId,
    grantType: 'refresh_token',
    meta: { rotated: !graceReuse, grace_reuse: graceReuse },
  })

  return { ...access, refresh_token: refreshPlainOut }
}

export function parseAuthorizationCodeParams(params: URLSearchParams): {
  grant: string
  code: string
  redirectUri: string
  clientId: string
  clientSecret: string
  codeVerifier?: string
  scope?: string
  resource?: string
} | null {
  if (params.get('grant_type') !== 'authorization_code') return null
  const code = params.get('code')?.trim() ?? ''
  const redirectUri = params.get('redirect_uri')?.trim() ?? ''
  const clientId = params.get('client_id')?.trim() ?? ''
  const clientSecret = params.get('client_secret')?.trim() ?? ''
  const codeVerifier = params.get('code_verifier')?.trim() ?? ''
  if (!code || !redirectUri || !clientId || !clientSecret || !codeVerifier) return null
  return {
    grant: 'authorization_code',
    code,
    redirectUri,
    clientId,
    clientSecret,
    codeVerifier,
    scope: params.get('scope')?.trim() ?? undefined,
    resource: params.get('resource')?.trim() ?? undefined,
  }
}

export function parseRefreshTokenParams(params: URLSearchParams): {
  refreshToken: string
  clientId: string
  clientSecret: string
  resource?: string
} | null {
  if (params.get('grant_type') !== 'refresh_token') return null
  const refreshToken = params.get('refresh_token')?.trim() ?? ''
  const clientId = params.get('client_id')?.trim() ?? ''
  const clientSecret = params.get('client_secret')?.trim() ?? ''
  if (!refreshToken || !clientId || !clientSecret) return null
  return {
    refreshToken,
    clientId,
    clientSecret,
    resource: params.get('resource')?.trim() ?? undefined,
  }
}

function dotMcpResourceMatches(tokenResource: string, expected: string): boolean {
  if (tokenResource === expected) return true
  try {
    const t = new URL(tokenResource)
    const e = new URL(expected)
    if (t.pathname !== e.pathname) return false
    const localHost = (h: string) => h === '127.0.0.1' || h === 'localhost' || h === 'kong'
    if (localHost(t.hostname) || localHost(e.hostname)) return true
    return t.host === e.host
  } catch {
    return false
  }
}

export type DotBearerRequirements = {
  /** Token must include at least one of these scopes (default: ingest only). */
  anyOfScopes?: string[]
}

export async function verifyDotBearer(
  req: Request,
  requirements?: DotBearerRequirements,
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const secret = Deno.env.get('DOT_OAUTH_JWT_SIGNING_SECRET') ?? ''
  if (!secret) {
    return { ok: false, status: 500, error: 'OAuth signing secret not configured' }
  }

  const auth = req.headers.get('authorization') ?? ''
  const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : ''
  if (!bearer) {
    return { ok: false, status: 401, error: 'Missing Bearer access token' }
  }

  try {
    const { payload } = await jose.jwtVerify(bearer, signingKey(), {
      issuer: oauthIssuerBase(),
      audience: DOT_AUDIENCE,
    })
    const scope = typeof payload.scope === 'string' ? payload.scope : ''
    const anyOf = requirements?.anyOfScopes ?? [DOT_SCOPE]
    if (scope) {
      const parts = scope.split(/\s+/).filter(Boolean)
      if (!anyOf.some((s) => parts.includes(s))) {
        return { ok: false, status: 403, error: 'Insufficient scope' }
      }
    }
    const resource = typeof payload.resource === 'string' ? payload.resource : ''
    if (resource && !dotMcpResourceMatches(resource, mcpResourceUrl())) {
      return { ok: false, status: 403, error: 'Invalid resource' }
    }
    return { ok: true }
  } catch {
    return { ok: false, status: 401, error: 'Invalid or expired access token' }
  }
}

export function parseClientCredentials(body: URLSearchParams): { clientId: string; clientSecret: string } | null {
  const grant = body.get('grant_type')
  if (grant !== 'client_credentials') return null
  const clientId = body.get('client_id')?.trim() ?? ''
  const clientSecret = body.get('client_secret')?.trim() ?? ''
  if (!clientId || !clientSecret) return null
  return { clientId, clientSecret }
}

export function validateDotClient(clientId: string, clientSecret: string): boolean {
  const expectedId = Deno.env.get('DOT_OAUTH_CLIENT_ID') ?? ''
  const expectedSecret = Deno.env.get('DOT_OAUTH_CLIENT_SECRET') ?? ''
  if (!expectedId || !expectedSecret) return false
  const enc = new TextEncoder()
  const a = enc.encode(clientId)
  const b = enc.encode(expectedId)
  const c = enc.encode(clientSecret)
  const d = enc.encode(expectedSecret)
  if (a.length !== b.length || c.length !== d.length) return false
  let eqId = 0
  let eqSec = 0
  for (let i = 0; i < a.length; i++) eqId |= a[i]! ^ b[i]!
  for (let i = 0; i < c.length; i++) eqSec |= c[i]! ^ d[i]!
  return eqId === 0 && eqSec === 0
}