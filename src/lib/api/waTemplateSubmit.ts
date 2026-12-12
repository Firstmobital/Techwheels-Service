import { supabaseUrl } from '../supabase'
import { getCachedSession } from '../session'

export type WaTemplateSubmitResult = {
  ok: boolean
  status: number
  body: Record<string, unknown>
}

export async function callWaTemplateSubmit(
  payload: Record<string, unknown>
): Promise<WaTemplateSubmitResult> {
  const { data } = await getCachedSession()
  const token = data.session?.access_token
  if (!token) {
    return { ok: false, status: 401, body: { error: 'Not signed in' } }
  }
  const res = await fetch(`${supabaseUrl}/functions/v1/wa-template-submit`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  })
  let body: Record<string, unknown> = {}
  try {
    body = (await res.json()) as Record<string, unknown>
  } catch {
    body = { error: `Request failed (${res.status})` }
  }
  return { ok: res.ok, status: res.status, body }
}