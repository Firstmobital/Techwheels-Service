/**
 * driver-trip-notify — DRIVER-001 Phase 5.
 *
 * Sends customer WhatsApp updates for pickup/drop trips. Takes no input: it only
 * processes driver_trip_events rows already queued by the DBL-0199 triggers
 * (notify_status = 'pending'), so calling it can never send anything that was not
 * queued by a real trip step. Poked by pg_net on each queued event and by the
 * 5-minute cron job 'driver-trip-notify-sweep'. verify_jwt = false (like send-chat-push).
 *
 * Each event is claimed ('sending') before the Meta call, so it is sent at most once;
 * Meta errors are marked 'failed' and retried (max 3 attempts within 2 hours).
 * While wa_agent_config.driver_trip_notify_enabled is false, queued events are skipped.
 */
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'
import {
  buildTemplateParams,
  DRIVER_TRIP_TEMPLATES,
  isDriverTripNotifyKind,
  renderTemplateBody,
  templateParamCount,
  toWhatsAppTo,
  type DriverTripNotifyKind,
} from './messages.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const GRAPH = 'https://graph.facebook.com/v19.0'
const MAX_BATCHES = 5
const BATCH_SIZE = 20

type Cfg = {
  driver_trip_notify_enabled: boolean | null
  meta_phone_number_id: string | null
  meta_access_token: string | null
  escalation_phone: string | null
  sa_whatsapp_number: string | null
}

type Tpl = {
  id: number
  name: string
  language: string | null
  status: string
  body_text: string
  meta_template_id: string | null
}

type EventRow = {
  id: number
  trip_id: number
  notify_kind: string | null
}

type TripRow = {
  id: number
  trip_type: string
  reg_number: string | null
  customer_name: string | null
  customer_phone: string | null
  driver_employee_code: string | null
  driver_name: string | null
  scheduled_at: string | null
  customer_signed_name: string | null
}

type Summary = { sent: number; skipped: number; failed: number; reasons: Record<string, number> }

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: corsHeaders })
}

async function finish(sb: SupabaseClient, eventId: number, status: 'sent' | 'skipped' | 'failed', error: string | null, messageId: string | null = null) {
  await sb.rpc('driver_trip_notify_finish', {
    p_event_id: eventId,
    p_status: status,
    p_error: error,
    p_message_id: messageId,
  })
}

/** Re-check a not-yet-approved template with Meta (same as wa-staff-task-notify). */
async function refreshTemplateStatus(sb: SupabaseClient, tpl: Tpl, token: string): Promise<string> {
  const current = String(tpl.status ?? '').toLowerCase()
  if (current === 'approved' || !tpl.meta_template_id) return current
  try {
    const res = await fetch(`${GRAPH}/${tpl.meta_template_id}?fields=name,status,rejected_reason`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    const body = (await res.json()) as { status?: string; rejected_reason?: string }
    if (!res.ok) return current
    const next = String(body.status ?? '').toLowerCase()
    if (!next) return current
    await sb.from('wa_templates').update({
      status: next,
      ...(next === 'approved' ? { approved_at: new Date().toISOString() } : {}),
      // Meta's field is `rejected_reason` (`rejection_reason` is refused); 'NONE' when not rejected.
      ...(body.rejected_reason && body.rejected_reason !== 'NONE' ? { rejection_reason: body.rejected_reason } : {}),
    }).eq('id', tpl.id)
    return next
  } catch {
    return current
  }
}

/** Record the message in the WhatsApp inbox only if the customer already has a conversation. */
async function logToInbox(sb: SupabaseClient, to: string, body: string, messageId: string | null) {
  try {
    const local10 = to.slice(2)
    const { data } = await sb
      .from('wa_conversations')
      .select('id')
      .or(`phone.eq.${local10},phone.eq.${to},phone.eq.+${to}`)
      .limit(1)
    const convId = (data?.[0] as { id?: number } | undefined)?.id
    if (!convId) return
    await sb.from('wa_messages').insert([{
      conversation_id: convId,
      direction: 'outbound',
      sender: 'driver_trip',
      body,
      wa_message_id: messageId,
      ai_generated: false,
      status: 'sent',
    }])
    await sb.from('wa_conversations').update({ last_message_at: new Date().toISOString() }).eq('id', convId)
  } catch {
    // Inbox logging is best effort.
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  const summary: Summary = { sent: 0, skipped: 0, failed: 0, reasons: {} }
  const note = (status: 'sent' | 'skipped' | 'failed', reason?: string) => {
    summary[status]++
    if (reason) summary.reasons[reason] = (summary.reasons[reason] ?? 0) + 1
  }

  try {
    const sb = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } })

    const { data: cfgRow } = await sb
      .from('wa_agent_config')
      .select('driver_trip_notify_enabled, meta_phone_number_id, meta_access_token, escalation_phone, sa_whatsapp_number')
      .eq('id', 1)
      .maybeSingle()
    const cfg = cfgRow as Cfg | null

    if (!cfg?.driver_trip_notify_enabled) {
      const { data: n } = await sb.rpc('driver_trip_notify_skip_all', { p_reason: 'disabled' })
      return json({ ok: true, disabled: true, skipped: Number(n ?? 0) })
    }
    const phoneNumberId = String(cfg.meta_phone_number_id ?? '').trim()
    const token = String(cfg.meta_access_token ?? '').trim()
    if (!phoneNumberId || !token) {
      const { data: n } = await sb.rpc('driver_trip_notify_skip_all', { p_reason: 'meta_not_configured' })
      return json({ ok: false, skipped: Number(n ?? 0), error: 'meta_not_configured' })
    }
    const fallbackPhone = cfg.escalation_phone || cfg.sa_whatsapp_number || null

    // Templates (refresh status from Meta once per run when not yet approved).
    const { data: tplRows } = await sb
      .from('wa_templates')
      .select('id, name, language, status, body_text, meta_template_id')
      .in('name', DRIVER_TRIP_TEMPLATES.map((t) => t.name))
    const templates = new Map<string, Tpl & { approved: boolean }>()
    for (const t of (tplRows ?? []) as Tpl[]) {
      const status = await refreshTemplateStatus(sb, t, token)
      templates.set(t.name, { ...t, status, approved: status === 'approved' })
    }

    const tripCache = new Map<number, TripRow | null>()
    const driverCache = new Map<string, { name: string | null; mobile: string | null }>()

    for (let batch = 0; batch < MAX_BATCHES; batch++) {
      const { data: claimed, error: claimErr } = await sb.rpc('driver_trip_notify_claim', { p_limit: BATCH_SIZE })
      if (claimErr) return json({ ok: false, error: claimErr.message, ...summary }, 500)
      const events = (claimed ?? []) as EventRow[]
      if (events.length === 0) break

      for (const ev of events) {
        const kind = ev.notify_kind
        if (!isDriverTripNotifyKind(kind)) {
          await finish(sb, ev.id, 'skipped', 'unknown_kind'); note('skipped', 'unknown_kind'); continue
        }
        const tpl = templates.get(kind)
        if (!tpl || !tpl.approved) {
          const reason = `template_not_approved:${tpl?.status ?? 'missing'}`
          await finish(sb, ev.id, 'skipped', reason); note('skipped', 'template_not_approved'); continue
        }

        if (!tripCache.has(ev.trip_id)) {
          const { data } = await sb
            .from('driver_trips')
            .select('id, trip_type, reg_number, customer_name, customer_phone, driver_employee_code, driver_name, scheduled_at, customer_signed_name')
            .eq('id', ev.trip_id)
            .maybeSingle()
          tripCache.set(ev.trip_id, (data as TripRow | null) ?? null)
        }
        const trip = tripCache.get(ev.trip_id)
        if (!trip) {
          await finish(sb, ev.id, 'skipped', 'trip_not_found'); note('skipped', 'trip_not_found'); continue
        }

        const to = toWhatsAppTo(trip.customer_phone)
        if (!to) {
          await finish(sb, ev.id, 'skipped', 'no_valid_customer_phone'); note('skipped', 'no_phone'); continue
        }

        let driver = { name: trip.driver_name, mobile: null as string | null }
        const code = String(trip.driver_employee_code ?? '').trim()
        if (code) {
          if (!driverCache.has(code)) {
            const { data } = await sb
              .from('employee_master')
              .select('employee_name, mobile_no')
              .eq('employee_code', code)
              .maybeSingle()
            const row = data as { employee_name?: string | null; mobile_no?: string | null } | null
            driverCache.set(code, { name: row?.employee_name?.trim() || trip.driver_name, mobile: row?.mobile_no ?? null })
          }
          driver = driverCache.get(code)!
        }

        const params = buildTemplateParams(kind as DriverTripNotifyKind, {
          customerName: trip.customer_name,
          regNumber: trip.reg_number,
          driverName: driver.name,
          driverMobile: driver.mobile,
          fallbackPhone,
          scheduledAt: trip.scheduled_at,
          signedName: trip.customer_signed_name,
        })
        const expected = templateParamCount(tpl.body_text)
        if (expected !== params.length) {
          await finish(sb, ev.id, 'skipped', `param_count_mismatch:${expected}/${params.length}`)
          note('skipped', 'param_count_mismatch'); continue
        }

        try {
          const res = await fetch(`${GRAPH}/${phoneNumberId}/messages`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({
              messaging_product: 'whatsapp',
              to,
              type: 'template',
              template: {
                name: tpl.name,
                language: { code: String(tpl.language || 'en') },
                components: [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) }],
              },
            }),
          })
          const payload = (await res.json().catch(() => ({}))) as {
            error?: { message?: string; code?: number }
            messages?: Array<{ id?: string }>
          }
          if (!res.ok) {
            const msg = `meta_${res.status}:${payload.error?.code ?? ''}:${payload.error?.message ?? 'send failed'}`
            await finish(sb, ev.id, 'failed', msg); note('failed', `meta_${res.status}`); continue
          }
          const messageId = payload.messages?.[0]?.id ?? null
          await finish(sb, ev.id, 'sent', null, messageId); note('sent')
          await logToInbox(sb, to, renderTemplateBody(tpl.body_text, params), messageId)
        } catch (e) {
          await finish(sb, ev.id, 'failed', `network:${e instanceof Error ? e.message : String(e)}`)
          note('failed', 'network')
        }
      }
    }

    return json({ ok: true, ...summary })
  } catch (err) {
    return json({ ok: false, error: err instanceof Error ? err.message : 'driver-trip-notify failed', ...summary }, 500)
  }
})
