import * as jose from 'jsr:@panva/jose@6'

export const DOT_SCOPE = 'insurance_recon:ingest'
export const DOT_AUDIENCE = 'techwheels-insurance-recon-dot'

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

export function oauthIssuerBase(): string {
  const base = Deno.env.get('SUPABASE_URL')?.replace(/\/$/, '') ?? ''
  const issuer = base
    ? `${base}/functions/v1/insurance-recon-dot-oauth`
    : 'https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/insurance-recon-dot-oauth'
  if (issuer.startsWith('http://')) {
    return issuer.replace(/^http:\/\//, 'https://')
  }
  return issuer
}

/** Canonical action URLs — do not use req.url (edge proxy strips /functions/v1 and may use http). */
export function oauthActionUrl(action: string, params: Record<string, string>): string {
  const u = new URL(oauthIssuerBase())
  u.searchParams.set('action', action)
  for (const [key, value] of Object.entries(params)) {
    if (value) u.searchParams.set(key, value)
  }
  return u.toString()
}

export function mcpResourceUrl(): string {
  const base = Deno.env.get('SUPABASE_URL')?.replace(/\/$/, '') ?? ''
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
    grant_types_supported: ['authorization_code', 'client_credentials'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
    scopes_supported: [DOT_SCOPE],
    client_id_metadata_document_supported: false,
  }
}

export function oauthProtectedResourceMetadata() {
  return {
    resource: mcpResourceUrl(),
    authorization_servers: [oauthIssuerBase()],
    scopes_supported: [DOT_SCOPE],
    bearer_methods_supported: ['header'],
    resource_documentation:
      'https://github.com/Firstmobital/Techwheels-Service/blob/main/docs/Implementation_plans/webversion/categories/bodyshop/evidence/BODYSHOP-INS-RECON-001_DOT_PLUGIN_SETUP.md',
  }
}

function signingKey(): Uint8Array {
  const secret = Deno.env.get('DOT_OAUTH_JWT_SIGNING_SECRET') ?? ''
  return new TextEncoder().encode(secret)
}

async function pkceChallengeS256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  const bytes = new Uint8Array(digest)
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export async function issueDotAccessToken(): Promise<{ access_token: string; expires_in: number } | null> {
  const secret = Deno.env.get('DOT_OAUTH_JWT_SIGNING_SECRET') ?? ''
  if (!secret) return null

  const expiresIn = 3600
  const issuer = oauthIssuerBase()
  const access_token = await new jose.SignJWT({ scope: DOT_SCOPE, grant: 'access' })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuer(issuer)
    .setAudience(DOT_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${expiresIn}s`)
    .sign(signingKey())

  return { access_token, expires_in: expiresIn }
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

export async function issueAuthorizationCode(params: {
  clientId: string
  redirectUri: string
  state: string
  codeChallenge?: string
  codeChallengeMethod?: string
}): Promise<string | null> {
  const secret = Deno.env.get('DOT_OAUTH_JWT_SIGNING_SECRET') ?? ''
  if (!secret) return null
  if (!isAllowedOAuthRedirectUri(params.redirectUri)) return null
  const expectedId = Deno.env.get('DOT_OAUTH_CLIENT_ID') ?? ''
  if (params.clientId !== expectedId) return null

  const issuer = oauthIssuerBase()
  return await new jose.SignJWT({
    grant: 'code',
    scope: DOT_SCOPE,
    redirect_uri: params.redirectUri,
    state: params.state,
    client_id: params.clientId,
    code_challenge: params.codeChallenge ?? undefined,
    code_challenge_method: params.codeChallengeMethod ?? undefined,
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuer(issuer)
    .setAudience(DOT_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime('600s')
    .sign(signingKey())
}

export async function exchangeAuthorizationCode(
  code: string,
  redirectUri: string,
  clientId: string,
  codeVerifier?: string,
): Promise<{ access_token: string; expires_in: number } | null> {
  const secret = Deno.env.get('DOT_OAUTH_JWT_SIGNING_SECRET') ?? ''
  if (!secret) return null
  const issuer = oauthIssuerBase()
  try {
    const { payload } = await jose.jwtVerify(code, signingKey(), {
      issuer,
      audience: DOT_AUDIENCE,
    })
    if (payload.grant !== 'code') return null
    if (payload.client_id !== clientId) return null
    if (payload.redirect_uri !== redirectUri) return null
    if (!isAllowedOAuthRedirectUri(redirectUri)) return null

    const challenge = typeof payload.code_challenge === 'string' ? payload.code_challenge : ''
    const method = typeof payload.code_challenge_method === 'string' ? payload.code_challenge_method : ''
    if (challenge) {
      if (!codeVerifier) return null
      if (method && method !== 'S256') return null
      const computed = await pkceChallengeS256(codeVerifier)
      if (computed !== challenge) return null
    }

    return await issueDotAccessToken()
  } catch {
    return null
  }
}

export function parseAuthorizationCodeParams(params: URLSearchParams): {
  grant: string
  code: string
  redirectUri: string
  clientId: string
  clientSecret: string
  codeVerifier?: string
} | null {
  if (params.get('grant_type') !== 'authorization_code') return null
  const code = params.get('code')?.trim() ?? ''
  const redirectUri = params.get('redirect_uri')?.trim() ?? ''
  const clientId = params.get('client_id')?.trim() ?? ''
  const clientSecret = params.get('client_secret')?.trim() ?? ''
  const codeVerifier = params.get('code_verifier')?.trim() ?? ''
  if (!code || !redirectUri || !clientId || !clientSecret) return null
  return {
    grant: 'authorization_code',
    code,
    redirectUri,
    clientId,
    clientSecret,
    codeVerifier: codeVerifier || undefined,
  }
}

export async function verifyDotBearer(req: Request): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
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
    if (scope && !scope.split(/\s+/).includes(DOT_SCOPE)) {
      return { ok: false, status: 403, error: 'Insufficient scope' }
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