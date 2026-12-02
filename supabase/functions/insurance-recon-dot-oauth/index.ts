/**
 * BODYSHOP-INS-RECON-001 — OAuth for Dot MCP plugin (authorization_code + client_credentials for smoke).
 */
import {
  dotCorsJson,
  dotOptions,
  exchangeAuthorizationCode,
  issueAuthorizationCode,
  issueDotAccessToken,
  isAllowedOAuthRedirectUri,
  oauthAuthorizationServerMetadata,
  parseAuthorizationCodeParams,
  parseClientCredentials,
  validateDotClient,
} from '../_shared/dotReconOAuth.ts'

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
    Boolean(url.searchParams.get('state')?.trim())
  )
}

function approveParamsFromUrl(url: URL): Record<string, string> | null {
  const clientId = url.searchParams.get('client_id')?.trim() ?? ''
  const redirectUri = url.searchParams.get('redirect_uri')?.trim() ?? ''
  const state = url.searchParams.get('state')?.trim() ?? ''
  const responseType = url.searchParams.get('response_type')?.trim() ?? 'code'
  if (responseType !== 'code' || !clientId || !redirectUri || !state) return null
  if (!isAllowedOAuthRedirectUri(redirectUri)) return null
  const params: Record<string, string> = { client_id: clientId, redirect_uri: redirectUri, state }
  const cc = url.searchParams.get('code_challenge')?.trim()
  const ccm = url.searchParams.get('code_challenge_method')?.trim()
  if (cc) params.code_challenge = cc
  if (ccm) params.code_challenge_method = ccm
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
      return dotCorsJson({ error: 'invalid_request' }, 400)
    }
  const qp = new URLSearchParams(approveParams)
    // ChatGPT connector opens authorize without ?action=authorize — auto-approve (no HTML click).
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
    )
    if (!issued) {
      return dotCorsJson({ error: 'invalid_grant' }, 400)
    }
    return dotCorsJson({
      access_token: issued.access_token,
      token_type: 'Bearer',
      expires_in: issued.expires_in,
      scope: 'insurance_recon:ingest',
    })
  }

  const creds = parseClientCredentials(params)
  if (!creds) {
    return dotCorsJson({ error: 'unsupported_grant_type' }, 400)
  }

  if (!validateDotClient(creds.clientId, creds.clientSecret)) {
    return dotCorsJson({ error: 'invalid_client' }, 401)
  }

  const issued = await issueDotAccessToken()
  if (!issued) {
    return dotCorsJson({ error: 'server_misconfigured' }, 500)
  }

  return dotCorsJson({
    access_token: issued.access_token,
    token_type: 'Bearer',
    expires_in: issued.expires_in,
    scope: 'insurance_recon:ingest',
  })
})

async function handleApprove(q: URLSearchParams): Promise<Response> {
  const clientId = q.get('client_id')?.trim() ?? ''
  const redirectUri = q.get('redirect_uri')?.trim() ?? ''
  const state = q.get('state')?.trim() ?? ''
  const codeChallenge = q.get('code_challenge')?.trim() || undefined
  const codeChallengeMethod = q.get('code_challenge_method')?.trim() || undefined
  const code = await issueAuthorizationCode({
    clientId,
    redirectUri,
    state,
    codeChallenge,
    codeChallengeMethod,
  })
  if (!code) {
    return dotCorsJson({ error: 'invalid_request' }, 400)
  }
  const dest = new URL(redirectUri)
  dest.searchParams.set('code', code)
  dest.searchParams.set('state', state)
  return Response.redirect(dest.toString(), 302)
}