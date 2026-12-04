/**
 * BODYSHOP-INS-RECON-001 W3c — OAuth for Dot MCP (authorization_code + PKCE + refresh_token).
 */
import {
  dotCorsJson,
  dotOptions,
  exchangeAuthorizationCode,
  issueAuthorizationCode,
  issueDotAccessToken,
  mcpResourceUrl,
  normalizeResourceParam,
  oauthAuthorizationServerMetadata,
  parseAuthorizationCodeParams,
  parseClientCredentials,
  parseRefreshTokenParams,
  parseScopeList,
  refreshAccessToken,
  validateDotClient,
  isAllowedOAuthRedirectUri,
} from '../_shared/dotReconOAuth.ts'
import { oauthAuditLog } from '../_shared/dotReconOAuthDb.ts'

async function parseBody(req: Request): Promise<URLSearchParams> {
  const ct = req.headers.get('content-type') ?? ''
  if (ct.includes('application/json')) {
    const json = (await req.json()) as Record<string, unknown>
    const params = new URLSearchParams()
    for (const [k, v] of Object.entries(json)) {
      if (v != null) params.set(k, String(v))
    }
    return params
  }
  const text = await req.text()
  return new URLSearchParams(text)
}

function isOAuthAuthorizeRequest(url: URL): boolean {
  return (
    url.searchParams.get('response_type') === 'code' &&
    Boolean(url.searchParams.get('client_id')?.trim()) &&
    Boolean(url.searchParams.get('redirect_uri')?.trim()) &&
    Boolean(url.searchParams.get('state')?.trim()) &&
    Boolean(url.searchParams.get('code_challenge')?.trim())
  )
}

function approveParamsFromUrl(url: URL): Record<string, string> | null {
  const clientId = url.searchParams.get('client_id')?.trim() ?? ''
  const redirectUri = url.searchParams.get('redirect_uri')?.trim() ?? ''
  const state = url.searchParams.get('state')?.trim() ?? ''
  const responseType = url.searchParams.get('response_type')?.trim() ?? 'code'
  const codeChallenge = url.searchParams.get('code_challenge')?.trim() ?? ''
  if (responseType !== 'code' || !clientId || !redirectUri || !state || !codeChallenge) return null
  if (!isAllowedOAuthRedirectUri(redirectUri)) return null
  const params: Record<string, string> = {
    client_id: clientId,
    redirect_uri: redirectUri,
    state,
    code_challenge: codeChallenge,
  }
  const ccm = url.searchParams.get('code_challenge_method')?.trim()
  params.code_challenge_method = ccm && ccm === 'S256' ? 'S256' : 'S256'
  const scope = url.searchParams.get('scope')?.trim()
  if (scope) params.scope = scope
  const resource = url.searchParams.get('resource')?.trim()
  if (resource) params.resource = resource
  return params
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return dotOptions()

  const url = new URL(req.url)

  if (req.method === 'GET' && url.searchParams.get('well_known') === 'oauth-authorization-server') {
    return dotCorsJson(oauthAuthorizationServerMetadata())
  }

  if (req.method === 'GET' && url.searchParams.get('action') === 'approve') {
    return await handleApprove(url.searchParams)
  }

  const authorizeViaAction = req.method === 'GET' && url.searchParams.get('action') === 'authorize'
  const authorizeViaOAuth = req.method === 'GET' && isOAuthAuthorizeRequest(url)
  if (authorizeViaAction || authorizeViaOAuth) {
    const approveParams = approveParamsFromUrl(url)
    if (!approveParams) {
      await oauthAuditLog('authorize_failed', { errorCode: 'invalid_request', meta: { reason: 'pkce_or_params' } })
      return dotCorsJson({ error: 'invalid_request', error_description: 'PKCE S256 required' }, 400)
    }
    const qp = new URLSearchParams(approveParams)
    return await handleApprove(qp)
  }

  if (req.method === 'GET' && !url.searchParams.get('action')) {
    return dotCorsJson(oauthAuthorizationServerMetadata())
  }

  if (req.method !== 'POST') {
    return dotCorsJson({ error: 'method_not_allowed' }, 405)
  }

  let params: URLSearchParams
  try {
    params = await parseBody(req)
  } catch {
    return dotCorsJson({ error: 'invalid_request' }, 400)
  }

  const authCode = parseAuthorizationCodeParams(params)
  if (authCode) {
    if (!validateDotClient(authCode.clientId, authCode.clientSecret)) {
      return dotCorsJson({ error: 'invalid_client' }, 401)
    }
    const issued = await exchangeAuthorizationCode(
      authCode.code,
      authCode.redirectUri,
      authCode.clientId,
      authCode.codeVerifier,
      authCode.scope,
      authCode.resource ?? mcpResourceUrl(),
    )
    if (!issued) {
      return dotCorsJson({ error: 'invalid_grant' }, 400)
    }
    return dotCorsJson(issued)
  }

  const refresh = parseRefreshTokenParams(params)
  if (refresh) {
    const issued = await refreshAccessToken({
      refreshToken: refresh.refreshToken,
      clientId: refresh.clientId,
      clientSecret: refresh.clientSecret,
      resource: refresh.resource ?? mcpResourceUrl(),
    })
    if (!issued) {
      return dotCorsJson({ error: 'invalid_grant' }, 400)
    }
    return dotCorsJson(issued)
  }

  const creds = parseClientCredentials(params)
  if (!creds) {
    return dotCorsJson({ error: 'unsupported_grant_type' }, 400)
  }

  if (!validateDotClient(creds.clientId, creds.clientSecret)) {
    return dotCorsJson({ error: 'invalid_client' }, 401)
  }

  const issued = await issueDotAccessToken({ grant: 'client_credentials' })
  if (!issued) {
    return dotCorsJson({ error: 'server_misconfigured' }, 500)
  }

  await oauthAuditLog('token_issued', {
    clientId: creds.clientId,
    grantType: 'client_credentials',
    meta: { refresh: false },
  })

  return dotCorsJson(issued)
})

async function handleApprove(q: URLSearchParams): Promise<Response> {
  const clientId = q.get('client_id')?.trim() ?? ''
  const redirectUri = q.get('redirect_uri')?.trim() ?? ''
  const state = q.get('state')?.trim() ?? ''
  const codeChallenge = q.get('code_challenge')?.trim() ?? ''
  const codeChallengeMethod = q.get('code_challenge_method')?.trim() || 'S256'
  const scope = parseScopeList(q.get('scope'))
  const resource = normalizeResourceParam(q.get('resource')) ?? mcpResourceUrl()

  const code = await issueAuthorizationCode({
    clientId,
    redirectUri,
    state,
    codeChallenge,
    codeChallengeMethod,
    scope,
    resource,
  })
  if (!code) {
    await oauthAuditLog('authorize_failed', { clientId, errorCode: 'invalid_request' })
    return dotCorsJson({ error: 'invalid_request' }, 400)
  }
  await oauthAuditLog('authorize_approved', { clientId, meta: { resource } })
  const dest = new URL(redirectUri)
  dest.searchParams.set('code', code)
  dest.searchParams.set('state', state)
  return Response.redirect(dest.toString(), 302)
}