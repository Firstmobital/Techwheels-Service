/**
 * driver-route-distance — road KM between the customer and the workshop (DRIVER-001, DBL-0255).
 *
 * Takes no input: it only works off trips already queued in driver_trips. verify_jwt = false, called by
 * the database (pickup done / delivered, 5-minute retry). The Google key is kept in Supabase Vault
 * (Driver Management → Rate & workshops). Only two map points are sent to Google, nothing about the customer.
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { readRoute, type RouteResult } from './route.ts'

type Claimed = { trip_id: number; attempt: number; from_lat: number; from_lng: number; to_lat: number; to_lng: number }

const json = (body: unknown, status = 200) => Response.json(body, { status })
const point = (lat: number, lng: number) => ({ location: { latLng: { latitude: Number(lat), longitude: Number(lng) } } })

async function askGoogle(key: string, t: Claimed): Promise<RouteResult> {
  try {
    const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'routes.distanceMeters' },
      // Without live traffic: the cheapest call, and the same trip always gives the same KM.
      body: JSON.stringify({
        origin: point(t.from_lat, t.from_lng),
        destination: point(t.to_lat, t.to_lng),
        travelMode: 'DRIVE',
        routingPreference: 'TRAFFIC_UNAWARE',
      }),
      signal: AbortSignal.timeout(15_000),
    })
    return readRoute(res.status, await res.json().catch(() => null))
  } catch (e) {
    return { status: 'retry', error: e instanceof Error ? e.message : String(e) }
  }
}

Deno.serve(async () => {
  const sb = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', {
    auth: { persistSession: false },
  })
  const out = { done: 0, failed: 0, retry: 0 }
  const { data: key, error: keyErr } = await sb.rpc('driver_maps_key')
  if (keyErr) return json({ ok: false, error: keyErr.message }, 500)
  // Nothing is claimed without a key, so waiting trips keep all their tries.
  if (!key) return json({ ok: true, skipped: 'no key' })

  const { data: claimed, error } = await sb.rpc('driver_route_claim', { p_limit: 10 })
  if (error) return json({ ok: false, error: error.message }, 500)
  await Promise.all(((claimed ?? []) as Claimed[]).map(async (t) => {
    const r = await askGoogle(String(key), t)
    const { error: e } = await sb.rpc('driver_route_finish', {
      p_trip_id: t.trip_id, p_attempt: t.attempt, p_status: r.status,
      p_metres: r.status === 'done' ? r.metres : null, p_error: r.status === 'done' ? null : r.error,
    })
    if (e) console.error('[driver-route-distance] finish failed', t.trip_id, e.message)
    out[r.status]++
  }))
  return json({ ok: true, ...out })
})
