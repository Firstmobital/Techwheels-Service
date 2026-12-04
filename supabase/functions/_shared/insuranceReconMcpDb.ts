import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

export function insuranceReconServiceClient() {
  const url = Deno.env.get('SUPABASE_URL') ?? ''
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  if (!url || !key) return null
  return createClient(url, key, { auth: { persistSession: false } })
}

export async function rpcInsuranceRecon<T>(
  fn: string,
  args: Record<string, unknown>,
): Promise<{ data: T | null; error: string | null }> {
  const sb = insuranceReconServiceClient()
  if (!sb) return { data: null, error: 'Server misconfigured' }
  const { data, error } = await sb.rpc(fn, args)
  if (error) return { data: null, error: error.message }
  return { data: data as T, error: null }
}