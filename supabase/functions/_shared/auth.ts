import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

export type AuthPayload = {
  userId: string
  role: 'admin' | 'manager' | 'staff' | 'viewer'
  dealerCode: string | null
}

/**
 * Decode a JWT without verifying its signature (validateRequest verifies it with the auth server afterwards).
 * Returns the payload or throws if malformed.
 */
function decodeJwtPayload(token: string): Record<string, unknown> {
  const parts = token.split('.')
  if (parts.length !== 3) throw new Error('Malformed JWT')
  const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/')
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
  const decoded = atob(padded)
  return JSON.parse(decoded)
}

/**
 * Extract and validate JWT from Authorization header.
 * Returns the user id and role (public.users). public.users has no dealer code, so dealerCode is null.
 * Throws if the token is missing, expired or not accepted by the auth server.
 */
export async function validateRequest(req: Request): Promise<AuthPayload> {
  const authHeader = req.headers.get('Authorization')
  if (!authHeader?.startsWith('Bearer ')) {
    console.error('Missing Authorization header')
    throw new Error('Missing or invalid Authorization header')
  }

  const token = authHeader.slice(7)
  const supabaseUrl = Deno.env.get('SUPABASE_URL')
  const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY')
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')

  if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
    throw new Error('Missing required Supabase env vars')
  }

  // Step 1: Decode JWT to extract sub (userId) without network call
  let userId: string
  let tokenExp: number | undefined
  try {
    const payload = decodeJwtPayload(token)
    const sub = payload['sub']
    if (!sub || typeof sub !== 'string') throw new Error('No sub in JWT')
    userId = sub
    tokenExp = typeof payload['exp'] === 'number' ? payload['exp'] : undefined
  } catch (e) {
    console.error('JWT decode failed:', e)
    throw new Error('Invalid or malformed JWT')
  }

  // Step 2: Check token expiry
  if (tokenExp !== undefined) {
    const nowSec = Math.floor(Date.now() / 1000)
    if (nowSec > tokenExp) {
      throw new Error('Token has expired. Please log out and log in again.')
    }
  }

  // Step 3: Auth server must accept the token. The payload above is NOT signature-checked, so this must fail
  // closed: callers run with verify_jwt = false, and trusting the decoded id would let anyone forge a login.
  let verifiedUserId: string
  try {
    const anonClient = createClient(supabaseUrl, supabaseAnonKey)
    const { data, error } = await anonClient.auth.getUser(token)
    if (error || !data.user?.id || data.user.id !== userId) {
      console.error('[auth] getUser rejected the token:', error?.message ?? 'no matching user')
      throw new Error('rejected')
    }
    verifiedUserId = data.user.id
  } catch {
    throw new Error('Your login could not be verified. Please log out and log in again.')
  }

  // Step 4: Look up user role in public.users using service role
  const serviceClient = createClient(supabaseUrl, serviceRoleKey)
  const { data: publicUser, error: userError } = await serviceClient
    .from('users')
    .select('role')
    .eq('id', verifiedUserId)
    .single()

  if (userError || !publicUser) {
    console.error('Failed to read user role:', userError?.message)
    throw new Error('User not found or unable to read role.')
  }

  const allowedRoles = ['admin', 'manager', 'staff', 'viewer']
  if (!allowedRoles.includes(publicUser.role)) {
    console.error('User role not permitted:', publicUser.role)
    throw new Error('Your account role does not have permission to perform this operation')
  }

  return {
    userId: verifiedUserId,
    role: publicUser.role as 'admin' | 'manager' | 'staff' | 'viewer',
    dealerCode: null,
  }
}
