import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

export function dotOAuthServiceClient() {
  const url = Deno.env.get('SUPABASE_URL') ?? ''
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  if (!url || !key) return null
  return createClient(url, key)
}

export async function oauthAuditLog(
  event: string,
  fields: {
    clientId?: string
    grantType?: string
    errorCode?: string
    meta?: Record<string, unknown>
  } = {},
): Promise<void> {
  const sb = dotOAuthServiceClient()
  if (!sb) return
  const { error } = await sb.rpc('insurance_recon_oauth_audit_log', {
    p_event: event,
    p_client_id: fields.clientId ?? null,
    p_grant_type: fields.grantType ?? null,
    p_error_code: fields.errorCode ?? null,
    p_meta: fields.meta ?? {},
  })
  if (error) {
    console.error(JSON.stringify({ oauth_audit_failed: true, message: error.message }))
  }
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function randomRefreshToken(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}