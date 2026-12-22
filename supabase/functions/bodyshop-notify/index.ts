/**
 * bodyshop-notify — Repair Tracker sender (redesign phase 7, DBL-0208).
 *
 * Sends what is already queued in bodyshop_alert_log; takes no input, so calling it can never send
 * anything the database did not queue. Poked by pg_net when a row is queued and by the 10-minute cron
 * job 'bodyshop-automation-tick'. verify_jwt = false (like driver-trip-notify / send-chat-push).
 *
 *   Team alerts (overdue, moved back, hold, extra damage, morning summary; floor v2: waiting for a team,
 *   job overdue, QC fail, manager exception) and "Your turn" to one worker (recipients employee:<code>):
 *     app push → existing push outbox (bodyshop_alert_push → customer_push_outbox → send-chat-push),
 *                when Settings "app alerts" is on;
 *     WhatsApp → template bodyshop_team_alert_v1 / bodyshop_morning_summary_v1 to each team member
 *                with a phone, when wa_agent_config.bodyshop_notify_enabled and Settings "WhatsApp alerts" are on.
 *   Customer messages (DBL-0263: one at every step) → when that message is on in Settings:
 *     app push → the customer's phone (bodyshop_alert_customer_push → customer_push_outbox → send-chat-push), always;
 *     WhatsApp → one template per kind to the card's customer phone, when bodyshop_notify_enabled is on.
 *
 * Rows are claimed before sending (at most once unless a send clearly failed: Meta 5xx / network
 * errors are retried, max 3 tries). Templates not yet approved by Meta → row skipped with the reason.
 */
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'
import {
  ALL_TEMPLATES,
  buildCustomerParams,
  channelsFor,
  CUSTOMER_TEMPLATES,
  customerKindOf,
  customerPushText,
  firstName,
  metaParam,
  morningSummaryParams,
  morningSummaryPush,
  pushScreenFor,
  renderTemplateBody,
  SUMMARY_TEMPLATE,
  TEAM_TEMPLATE,
  teamAlertText,
  templateParamCount,
  toWhatsAppTo,
  type MorningCounts,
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

type AlertRow = {
  id: number
  repair_card_id: number | null
  step: number | null
  alert_type: string
  recipients: string
  payload: Record<string, unknown> | null
  attempts: number
  push_count?: number | null
}
type Tpl = { id: number; name: string; language: string | null; status: string; body_text: string; meta_template_id: string | null }
type Card = {
  id: number
  reg_number: string | null
  job_card_no: string | null
  customer_name: string | null
  customer_phone: string | null
  sa_employee_code: string | null
  sa_name: string | null
  promised_delivery_at: string | null
}
type SendResult = { ok: true; messageId: string | null } | { ok: false; retry: boolean; error: string }

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: corsHeaders })
}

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
      ...(body.rejected_reason && body.rejected_reason !== 'NONE' ? { rejection_reason: body.rejected_reason } : {}),
    }).eq('id', tpl.id)
    return next
  } catch {
    return current
  }
}

async function sendTemplate(phoneNumberId: string, token: string, to: string, tpl: Tpl, params: string[]): Promise<SendResult> {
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
    const payload = (await res.json().catch(() => ({}))) as { error?: { message?: string; code?: number }; messages?: Array<{ id?: string }> }
    if (!res.ok) {
      return { ok: false, retry: res.status >= 500 || res.status === 429, error: `meta_${res.status}:${payload.error?.code ?? ''}:${payload.error?.message ?? 'send failed'}` }
    }
    return { ok: true, messageId: payload.messages?.[0]?.id ?? null }
  } catch (e) {
    return { ok: false, retry: true, error: `network:${e instanceof Error ? e.message : String(e)}` }
  }
}

/** Record a customer message in the WhatsApp inbox, only when the customer already has a conversation. */
async function logToInbox(sb: SupabaseClient, to: string, body: string, messageId: string | null) {
  try {
    const local10 = to.slice(2)
    const { data } = await sb.from('wa_conversations').select('id').or(`phone.eq.${local10},phone.eq.${to},phone.eq.+${to}`).limit(1)
    const convId = (data?.[0] as { id?: number } | undefined)?.id
    if (!convId) return
    await sb.from('wa_messages').insert([{
      conversation_id: convId, direction: 'outbound', sender: 'bodyshop_repair', body, wa_message_id: messageId, ai_generated: false, status: 'sent',
    }])
    await sb.from('wa_conversations').update({ last_message_at: new Date().toISOString() }).eq('id', convId)
  } catch {
    // best effort
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  const summary = { sent: 0, skipped: 0, failed: 0, retry: 0, reasons: {} as Record<string, number> }
  const note = (k: 'sent' | 'skipped' | 'failed' | 'retry', reason?: string) => {
    summary[k]++
    if (reason) summary.reasons[reason] = (summary.reasons[reason] ?? 0) + 1
  }

  try {
    const sb = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } })
    const finish = (id: number, status: 'sent' | 'skipped' | 'failed' | 'retry', error: string | null, messageId: string | null = null, waCount: number | null = null) =>
      sb.rpc('bodyshop_alert_finish', { p_alert_id: id, p_status: status, p_error: error, p_message_id: messageId, p_whatsapp_count: waCount })

    const [{ data: waCfg }, { data: stepCfg }] = await Promise.all([
      sb.from('wa_agent_config').select('bodyshop_notify_enabled, meta_phone_number_id, meta_access_token, sa_whatsapp_number, escalation_phone').eq('id', 1).maybeSingle(),
      sb.from('bodyshop_step_config').select('alerts_app, alerts_whatsapp, customer_messages').eq('id', 1).maybeSingle(),
    ])
    const phoneNumberId = String(waCfg?.meta_phone_number_id ?? '').trim()
    const token = String(waCfg?.meta_access_token ?? '').trim()
    const switches = {
      whatsappEnabled: waCfg?.bodyshop_notify_enabled === true && !!phoneNumberId && !!token,
      alertsApp: stepCfg?.alerts_app !== false,
      alertsWhatsapp: stepCfg?.alerts_whatsapp !== false,
      customerMessages: (stepCfg?.customer_messages ?? {}) as Record<string, unknown>,
    }
    const fallbackPhone = (waCfg?.sa_whatsapp_number || waCfg?.escalation_phone || null) as string | null

    const templates = new Map<string, Tpl & { approved: boolean }>()
    if (switches.whatsappEnabled) {
      const { data: tplRows } = await sb.from('wa_templates').select('id, name, language, status, body_text, meta_template_id').in('name', ALL_TEMPLATES as string[])
      for (const t of (tplRows ?? []) as Tpl[]) {
        const status = await refreshTemplateStatus(sb, t, token)
        templates.set(t.name, { ...t, status, approved: status === 'approved' })
      }
    }
    const tplFor = (name: string) => {
      const t = templates.get(name)
      return t?.approved ? t : { missing: `template_not_approved:${t?.status ?? 'missing'}` }
    }

    const cardCache = new Map<number, Card | null>()
    const loadCard = async (id: number | null): Promise<Card | null> => {
      if (!id) return null
      if (!cardCache.has(id)) {
        const { data } = await sb.from('bodyshop_repair_cards')
          .select('id, reg_number, job_card_no, customer_name, customer_phone, sa_employee_code, sa_name, promised_delivery_at')
          .eq('id', id).maybeSingle()
        cardCache.set(id, (data as Card | null) ?? null)
      }
      return cardCache.get(id) ?? null
    }
    let team: Array<{ user_id: string; name: string; phone: string | null }> | null = null
    const teamFor = async (recipients: string) => {
      if (recipients === 'bodyshop_team' && team) return team
      const { data } = await sb.rpc('bodyshop_alert_recipients', { p_recipients: recipients })
      const rows = (data ?? []) as Array<{ user_id: string; name: string; phone: string | null }>
      if (recipients === 'bodyshop_team') team = rows
      return rows
    }

    for (let batch = 0; batch < MAX_BATCHES; batch++) {
      const { data: claimed, error: claimErr } = await sb.rpc('bodyshop_alert_claim', { p_limit: BATCH_SIZE })
      if (claimErr) return json({ ok: false, error: claimErr.message, ...summary }, 500)
      const rows = (claimed ?? []) as AlertRow[]
      if (rows.length === 0) break

      for (const row of rows) {
        const payload = row.payload ?? {}
        const ch = channelsFor(row, switches)
        if (ch.reason) { await finish(row.id, 'skipped', ch.reason); note('skipped', ch.reason); continue }
        const card = await loadCard(row.repair_card_id)

        // ── customer message ──
        const kind = customerKindOf(row.alert_type, row.recipients)
        if (kind) {
          if (!card) { await finish(row.id, 'skipped', 'card_not_found'); note('skipped', 'card_not_found'); continue }
          let advisorPhone: string | null = null
          if (card.sa_employee_code) {
            const { data: emp } = await sb.from('employee_master').select('mobile_no').ilike('employee_code', String(card.sa_employee_code).trim()).maybeSingle()
            advisorPhone = (emp?.mobile_no as string | null) ?? null
          }
          const msgCtx = {
            customerName: card.customer_name,
            regNumber: card.reg_number,
            jobCardNo: card.job_card_no,
            advisorName: card.sa_name,
            advisorPhone,
            fallbackPhone,
            promisedAt: card.promised_delivery_at,
            payload,
          }
          const errors: string[] = []
          // an app notification sent on an earlier attempt (WhatsApp retry) still counts
          let pushed = Number(row.push_count ?? 0)
          // cash estimate: the estimate upload already sends "Estimate approval needed" to the app
          if (ch.push && kind !== 'estimate' && pushed === 0) {
            const t = customerPushText(kind, msgCtx)
            const { data: n, error } = await sb.rpc('bodyshop_alert_customer_push', {
              p_alert_id: row.id, p_title: t.title, p_body: t.body, p_data: { route: t.route, kind },
            })
            if (error) errors.push(`push:${error.message}`)
            pushed = Number(n ?? 0)
            if (!error && pushed === 0) errors.push('push:customer_no_app')
          }
          let waSent = 0
          let waRetry = false
          let messageId: string | null = null
          if (!ch.whatsapp) {
            errors.push('whatsapp_off')
          } else {
            const tpl = tplFor(CUSTOMER_TEMPLATES[kind])
            let to: string | null = null
            if (!('missing' in tpl)) {
              to = toWhatsAppTo(card.customer_phone)
              if (!to) {
                const { data: resolved } = await sb.rpc('customer_push_resolve_phone_10', { p_reg_number: card.reg_number, p_customer_phone: card.customer_phone })
                to = toWhatsAppTo(typeof resolved === 'string' ? resolved : null)
              }
            }
            const params = buildCustomerParams(kind, msgCtx)
            if ('missing' in tpl) errors.push(tpl.missing)
            else if (!to) errors.push('no_valid_customer_phone')
            else if (!params) errors.push('missing_value')
            else if (templateParamCount(tpl.body_text) !== params.length) errors.push(`param_count_mismatch:${templateParamCount(tpl.body_text)}/${params.length}`)
            else {
              const r = await sendTemplate(phoneNumberId, token, to, tpl, params)
              if (r.ok) {
                waSent = 1
                messageId = r.messageId
                await logToInbox(sb, to, renderTemplateBody(tpl.body_text, params), r.messageId)
              } else {
                errors.push(r.error)
                if (r.retry) waRetry = true
              }
            }
          }
          const err = errors.length ? errors.join('; ').slice(0, 500) : null
          // a retry never pushes twice: the push is keyed by the alert id
          if (waRetry) { await finish(row.id, 'retry', err); note('retry') }
          else if (pushed > 0 || waSent > 0) { await finish(row.id, 'sent', err, messageId, waSent); note('sent') }
          else { await finish(row.id, 'skipped', err ?? 'no_recipients'); note('skipped', (err ?? 'no_recipients').split(';')[0].split(':')[0]) }
          continue
        }

        // ── team alert / morning summary ──
        const isSummary = row.alert_type === 'morning_summary'
        const text = isSummary ? morningSummaryPush(payload as MorningCounts) : teamAlertText(row.alert_type, row.step, payload)
        const reg = metaParam((card?.reg_number ?? payload.reg_number) as string | null, 'car')
        const jc = metaParam((card?.job_card_no ?? payload.job_card_no) as string | null)
        const errors: string[] = []
        let pushed = 0
        if (ch.push) {
          const { data: n, error } = await sb.rpc('bodyshop_alert_push', {
            p_alert_id: row.id,
            p_title: isSummary ? text.title : `${reg} · ${text.title}`,
            p_body: text.detail,
            p_data: { screen: pushScreenFor(row.alert_type), alert_type: row.alert_type },
          })
          if (error) errors.push(`push:${error.message}`)
          pushed = Number(n ?? 0)
          if (!error && pushed === 0) errors.push('push:no_app_tokens')
        }
        let waSent = 0
        let waRetry = false
        let lastMessageId: string | null = null
        if (ch.whatsapp) {
          const tpl = tplFor(isSummary ? SUMMARY_TEMPLATE : TEAM_TEMPLATE)
          if ('missing' in tpl) {
            errors.push(`whatsapp:${tpl.missing}`)
          } else {
            const people = (await teamFor(row.recipients)).map((p) => ({ ...p, to: toWhatsAppTo(p.phone) })).filter((p) => p.to)
            if (people.length === 0) errors.push('whatsapp:no_team_phones')
            for (const person of people) {
              const params = isSummary
                ? [firstName(person.name), ...morningSummaryParams(payload as MorningCounts)]
                : [firstName(person.name), metaParam(text.title), reg, jc, metaParam(text.detail)]
              if (templateParamCount(tpl.body_text) !== params.length) { errors.push('whatsapp:param_count_mismatch'); break }
              const r = await sendTemplate(phoneNumberId, token, person.to!, tpl, params)
              if (r.ok) { waSent++; lastMessageId = r.messageId } else { errors.push(r.error); if (r.retry) waRetry = true }
            }
          }
        }
        const err = errors.length ? errors.join('; ').slice(0, 500) : null
        if (pushed > 0 || waSent > 0) { await finish(row.id, 'sent', err, lastMessageId, waSent); note('sent') }
        else if (waRetry) { await finish(row.id, 'retry', err); note('retry') }
        else { await finish(row.id, 'skipped', err ?? 'no_recipients'); note('skipped', 'no_recipients') }
      }
    }
    return json({ ok: true, ...summary })
  } catch (err) {
    return json({ ok: false, error: err instanceof Error ? err.message : 'bodyshop-notify failed', ...summary }, 500)
  }
})
