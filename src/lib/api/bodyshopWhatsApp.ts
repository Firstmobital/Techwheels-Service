/**
 * bodyshopWhatsApp.ts — WhatsApp sending for the Repair Tracker (redesign phase 7, DBL-0208).
 * Sending happens server-side in edge function bodyshop-notify (queue: bodyshop_alert_log).
 * Template names must match the DBL-0208 seed and supabase/functions/bodyshop-notify/messages.ts
 * (checked by scripts/bodyshop-notify.harness.ts). Same pattern as driverTripWhatsApp.ts.
 */
import { supabase } from '../supabase'
import { callWaTemplateSubmit } from './waTemplateSubmit'

export const BODYSHOP_WA_TEMPLATES = [
  { name: 'bodyshop_car_received_v1', label: 'Car received', audience: 'Customer' },
  { name: 'bodyshop_estimate_ready_v1', label: 'Estimate ready (cash)', audience: 'Customer' },
  { name: 'bodyshop_insurance_approved_v1', label: 'Insurance approved', audience: 'Customer' },
  { name: 'bodyshop_work_started_v1', label: 'Repair started', audience: 'Customer' },
  { name: 'bodyshop_promised_changed_v1', label: 'Delivery date changed', audience: 'Customer' },
  { name: 'bodyshop_car_ready_v1', label: 'Car ready (cash / FOC)', audience: 'Customer' },
  // DBL-0263: a message at every step
  { name: 'bodyshop_estimate_started_v1', label: 'Estimate being made', audience: 'Customer' },
  { name: 'bodyshop_insurer_informed_v1', label: 'Insurance company informed', audience: 'Customer' },
  { name: 'bodyshop_survey_v1', label: 'Survey and approval', audience: 'Customer' },
  // DBL-0269: step 6 re-inspection (insurance), before the invoice
  { name: 'bodyshop_reinspection_v1', label: 'Repair done, re-inspection', audience: 'Customer' },
  { name: 'bodyshop_repair_done_v1', label: 'Repair done, invoice being made', audience: 'Customer' },
  { name: 'bodyshop_invoice_done_v1', label: 'Invoice done, waiting for DO', audience: 'Customer' },
  { name: 'bodyshop_do_received_v1', label: 'DO received, collect your car', audience: 'Customer' },
  { name: 'bodyshop_car_delivered_v1', label: 'Car delivered', audience: 'Customer' },
  { name: 'bodyshop_team_alert_v1', label: 'Team alert', audience: 'Team' },
  { name: 'bodyshop_morning_summary_v1', label: 'Morning summary', audience: 'Team' },
] as const

export type BodyshopWaTemplate = {
  id: number
  name: string
  status: string
  meta_template_id: string | null
  rejection_reason: string | null
}

export type BodyshopWaSettings = {
  installed: boolean
  enabled: boolean
  metaConfigured: boolean
  templates: BodyshopWaTemplate[]
  stats24h: { sent: number; skipped: number; failed: number; waiting: number; pushes: number }
  recentIssues: { reason: string; count: number }[]
}

export function bodyshopWaReadiness(s: BodyshopWaSettings): string[] {
  const reasons: string[] = []
  if (!s.metaConfigured) reasons.push('The WhatsApp number is not set up (WA AI Agent → Settings).')
  const byName = new Map(s.templates.map((t) => [t.name, t]))
  for (const t of BODYSHOP_WA_TEMPLATES) {
    const st = byName.get(t.name)?.status?.toLowerCase()
    if (!st) reasons.push(`${t.label}: template missing (install the phase 7 database update).`)
    else if (st === 'draft') reasons.push(`${t.label}: send to Meta for approval.`)
    else if (st === 'pending') reasons.push(`${t.label}: waiting for Meta approval.`)
    else if (st === 'rejected') reasons.push(`${t.label}: rejected by Meta.`)
    else if (st !== 'approved') reasons.push(`${t.label}: ${st}.`)
  }
  return reasons
}

export async function loadBodyshopWhatsApp(): Promise<BodyshopWaSettings> {
  const since = new Date(Date.now() - 24 * 3600_000).toISOString()
  const [cfgRes, tplRes, logRes] = await Promise.all([
    // only the phone number id: the access token never leaves the server
    supabase.from('wa_agent_config').select('bodyshop_notify_enabled, meta_phone_number_id').eq('id', 1).maybeSingle(),
    supabase.from('wa_templates').select('id, name, status, meta_template_id, rejection_reason').in('name', BODYSHOP_WA_TEMPLATES.map((t) => t.name)),
    supabase.from('bodyshop_alert_log').select('status, error, push_count, whatsapp_count').gte('created_at', since).limit(2000),
  ])
  const missingColumn = /bodyshop_notify_enabled/.test(cfgRes.error?.message ?? '')
  if (cfgRes.error && !missingColumn) throw new Error(cfgRes.error.message)
  if (tplRes.error) throw new Error(tplRes.error.message)
  const cfg = cfgRes.data as { bodyshop_notify_enabled?: boolean; meta_phone_number_id?: string | null } | null

  const stats = { sent: 0, skipped: 0, failed: 0, waiting: 0, pushes: 0 }
  const issues = new Map<string, number>()
  for (const r of (logRes.data ?? []) as { status: string; error: string | null; push_count: number | null }[]) {
    if (r.status === 'sent') stats.sent++
    else if (r.status === 'skipped') stats.skipped++
    else if (r.status === 'failed') stats.failed++
    else stats.waiting++
    stats.pushes += r.push_count ?? 0
    if ((r.status === 'skipped' || r.status === 'failed') && r.error) {
      for (const part of r.error.split('; ')) {
        const key = part.split(':').slice(0, 2).join(':')
        issues.set(key, (issues.get(key) ?? 0) + 1)
      }
    }
  }
  return {
    installed: !missingColumn,
    enabled: cfg?.bodyshop_notify_enabled === true,
    metaConfigured: Boolean(String(cfg?.meta_phone_number_id ?? '').trim()),
    templates: (tplRes.data ?? []) as BodyshopWaTemplate[],
    stats24h: stats,
    recentIssues: Array.from(issues, ([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count).slice(0, 6),
  }
}

export async function saveBodyshopWhatsAppEnabled(enabled: boolean): Promise<void> {
  const { error } = await supabase
    .from('wa_agent_config')
    .update({ bodyshop_notify_enabled: enabled, updated_at: new Date().toISOString() })
    .eq('id', 1)
  if (error) throw new Error(error.message)
}

export async function submitBodyshopTemplate(templateId: number, action: 'submit' | 'sync_status'): Promise<string> {
  const { ok, body } = await callWaTemplateSubmit({ action, template_id: templateId })
  if (!ok) throw new Error(String(body.error ?? (action === 'submit' ? 'Could not send to Meta.' : 'Could not check.')))
  return action === 'submit' ? String(body.message ?? 'Sent to Meta.') : `Status: ${String(body.status ?? 'unknown')}`
}

/** Plain words for a stored skip / failure reason. */
export function sendReasonLabel(reason: string | null | undefined): string {
  const r = String(reason ?? '')
  if (!r) return ''
  if (r === 'stale') return 'too old to send'
  if (r === 'switched_off') return 'message switched off in Settings'
  if (r === 'whatsapp_off') return 'WhatsApp sending is off'
  if (r === 'alerts_off') return 'app and WhatsApp alerts are off'
  if (r === 'no_valid_customer_phone') return 'no valid customer mobile'
  if (r === 'no_recipients') return 'nobody to send to'
  if (r === 'missing_value') return 'amount or date missing'
  if (r === 'card_not_found') return 'card not found'
  if (r.includes('customer_no_app')) return 'customer does not have the app'
  if (r === 'superseded') return 'a newer message went instead'
  if (r.includes('no_team_phones')) return 'no team member has a mobile number saved'
  if (r.includes('no_app_tokens')) return 'nobody in the team has the app with notifications on'
  if (r.includes('template_not_approved')) return 'template not approved by Meta yet'
  if (r.includes('param_count_mismatch')) return 'template text changed — values do not match'
  if (r.includes('meta_')) return 'WhatsApp (Meta) error'
  if (r.includes('network')) return 'network error'
  return r.replace(/_/g, ' ')
}
