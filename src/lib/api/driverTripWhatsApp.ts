/**
 * driverTripWhatsApp.ts — settings for customer WhatsApp trip updates (DRIVER-001 Phase 5).
 * Sending happens server-side in edge function driver-trip-notify (DBL-0199 queue).
 * Template names must match the DBL-0199 seed and
 * supabase/functions/driver-trip-notify/messages.ts (checked by the harness).
 */
import { supabase } from '../supabase'
import { callWaTemplateSubmit } from './waTemplateSubmit'

export const DRIVER_TRIP_WA_TEMPLATES = [
  { name: 'driver_pickup_assigned_v1', label: 'Pickup driver assigned', when: 'Coordinator assigns the pickup driver' },
  { name: 'driver_pickup_on_the_way_v1', label: 'Driver on the way', when: 'Driver taps Start on the pickup' },
  { name: 'driver_pickup_at_workshop_v1', label: 'Reached workshop', when: 'Pickup handed over at the workshop' },
  { name: 'driver_drop_out_for_delivery_v1', label: 'Out for delivery', when: 'Driver leaves the workshop with the vehicle' },
  { name: 'driver_drop_delivered_v1', label: 'Delivered', when: 'Drop completed with customer signature' },
] as const

export type DriverTripWaTemplate = {
  id: number
  name: string
  display_name: string | null
  status: string
  meta_template_id: string | null
  rejection_reason: string | null
  body_text: string
}

export type DriverTripWaStats = { sent: number; skipped: number; failed: number; queued: number }

export type DriverTripWaSettings = {
  enabled: boolean
  metaConfigured: boolean
  templates: DriverTripWaTemplate[]
  stats24h: DriverTripWaStats
  /** Latest skip / failure reasons in the last 24 h (most recent first). */
  recentIssues: { reason: string; count: number }[]
}

export function driverTripWaReadiness(s: DriverTripWaSettings): { ready: boolean; reasons: string[] } {
  const reasons: string[] = []
  if (!s.metaConfigured) reasons.push('Meta WhatsApp API is not configured (WA AI Agent → Settings)')
  const byName = new Map(s.templates.map((t) => [t.name, t]))
  for (const t of DRIVER_TRIP_WA_TEMPLATES) {
    const row = byName.get(t.name)
    const st = row?.status?.toLowerCase()
    if (!row) reasons.push(`${t.label}: template missing in DB (apply DBL-0199)`)
    else if (st === 'draft') reasons.push(`${t.label}: submit to Meta for approval`)
    else if (st === 'pending') reasons.push(`${t.label}: waiting for Meta approval`)
    else if (st === 'rejected') reasons.push(`${t.label}: rejected by Meta — edit and resubmit`)
    else if (st !== 'approved') reasons.push(`${t.label}: status ${row.status}`)
  }
  if (!s.enabled) reasons.push('Customer updates are switched off')
  return { ready: reasons.length === 0, reasons }
}

export async function loadDriverTripWhatsAppSettings(): Promise<{ data: DriverTripWaSettings | null; error: string | null }> {
  try {
    const since = new Date(Date.now() - 24 * 3600_000).toISOString()
    const [cfgRes, tplRes, evRes] = await Promise.all([
      // Only the phone number id: the access token never leaves the server.
      supabase.from('wa_agent_config').select('driver_trip_notify_enabled, meta_phone_number_id').eq('id', 1).maybeSingle(),
      supabase
        .from('wa_templates')
        .select('id, name, display_name, status, meta_template_id, rejection_reason, body_text')
        .in('name', DRIVER_TRIP_WA_TEMPLATES.map((t) => t.name)),
      supabase
        .from('driver_trip_events')
        .select('notify_status, notify_error, created_at')
        .not('notify_kind', 'is', null)
        .gte('created_at', since)
        .order('created_at', { ascending: false })
        .limit(1000),
    ])
    if (cfgRes.error) return { data: null, error: cfgRes.error.message }
    if (tplRes.error) return { data: null, error: tplRes.error.message }
    const cfg = cfgRes.data as { driver_trip_notify_enabled?: boolean; meta_phone_number_id?: string | null } | null

    const stats: DriverTripWaStats = { sent: 0, skipped: 0, failed: 0, queued: 0 }
    const issues = new Map<string, number>()
    for (const r of (evRes.data ?? []) as { notify_status: string | null; notify_error: string | null }[]) {
      if (r.notify_status === 'sent') stats.sent++
      else if (r.notify_status === 'skipped') stats.skipped++
      else if (r.notify_status === 'failed') stats.failed++
      else stats.queued++
      if ((r.notify_status === 'skipped' || r.notify_status === 'failed') && r.notify_error) {
        const key = r.notify_error.split(':').slice(0, 2).join(':')
        issues.set(key, (issues.get(key) ?? 0) + 1)
      }
    }
    return {
      data: {
        enabled: cfg?.driver_trip_notify_enabled === true,
        metaConfigured: Boolean(String(cfg?.meta_phone_number_id ?? '').trim()),
        templates: (tplRes.data ?? []) as DriverTripWaTemplate[],
        stats24h: stats,
        recentIssues: Array.from(issues, ([reason, count]) => ({ reason, count })).slice(0, 6),
      },
      error: null,
    }
  } catch (e) {
    return { data: null, error: e instanceof Error ? e.message : 'Failed to load WhatsApp settings' }
  }
}

export async function saveDriverTripNotifyEnabled(enabled: boolean): Promise<string | null> {
  const { error } = await supabase
    .from('wa_agent_config')
    .update({ driver_trip_notify_enabled: enabled, updated_at: new Date().toISOString() })
    .eq('id', 1)
  return error?.message ?? null
}

export async function submitDriverTripTemplate(templateId: number): Promise<{ ok: boolean; message: string }> {
  const { ok, body } = await callWaTemplateSubmit({ action: 'submit', template_id: templateId })
  return ok
    ? { ok: true, message: String(body.message ?? 'Submitted to Meta') }
    : { ok: false, message: String(body.error ?? 'Submit failed') }
}

/**
 * Refresh this template's status from Meta. Uses `sync_all` (list endpoint): the per-template
 * `sync_status` action asks Meta for `rejection_reason`, a field Meta no longer accepts.
 */
export async function syncDriverTripTemplate(templateId: number): Promise<{ ok: boolean; message: string }> {
  const { ok, body } = await callWaTemplateSubmit({ action: 'sync_all' })
  if (!ok) return { ok: false, message: String(body.error ?? 'Sync failed') }
  const { data, error } = await supabase.from('wa_templates').select('status').eq('id', templateId).maybeSingle()
  if (error) return { ok: false, message: error.message }
  return { ok: true, message: `Status: ${String((data as { status?: string } | null)?.status ?? 'unknown')}` }
}

/** Human text for a stored skip / failure reason. */
export function notifyReasonLabel(reason: string | null | undefined): string {
  const r = String(reason ?? '')
  if (!r) return ''
  if (r === 'disabled') return 'customer updates switched off'
  if (r === 'stale') return 'too old to send'
  if (r === 'no_valid_customer_phone') return 'no valid customer mobile'
  if (r === 'meta_not_configured') return 'Meta API not configured'
  if (r.startsWith('template_not_approved')) return 'template not approved yet'
  if (r.startsWith('param_count_mismatch')) return 'template text changed — variables do not match'
  if (r.startsWith('meta_')) return `Meta error (${r.split(':').slice(2).join(':') || r})`
  if (r.startsWith('network')) return 'network error'
  return r.replace(/_/g, ' ')
}
