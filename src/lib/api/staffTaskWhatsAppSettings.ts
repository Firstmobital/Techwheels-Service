import { supabase } from '../supabase'
import { callWaTemplateSubmit } from './waTemplateSubmit'

export const STAFF_TASK_WA_TEMPLATE_NAME = 'staff_task_assigned_v1'

export type StaffTaskWaTemplate = {
  id: number
  name: string
  display_name: string
  status: string
  meta_template_id: string | null
  rejection_reason: string | null
  body_text: string
  language: string
}

export type StaffTaskWaSettings = {
  notifyEnabled: boolean
  templateId: number | null
  metaConfigured: boolean
  template: StaffTaskWaTemplate | null
}

export type StaffTaskWaReadiness = {
  ready: boolean
  reasons: string[]
}

export function staffTaskWaReadiness(settings: StaffTaskWaSettings): StaffTaskWaReadiness {
  const reasons: string[] = []
  if (!settings.notifyEnabled) reasons.push('Alerts are turned off')
  if (!settings.metaConfigured) reasons.push('Meta WhatsApp API not configured (WA AI Agent → Settings)')
  const st = settings.template?.status?.toLowerCase()
  if (!settings.template) reasons.push(`Template ${STAFF_TASK_WA_TEMPLATE_NAME} missing in DB`)
  else if (st !== 'approved') {
    if (st === 'draft') reasons.push('Submit template to Meta for approval')
    else if (st === 'pending') reasons.push('Waiting for Meta approval — use Sync status')
    else if (st === 'rejected') reasons.push('Template rejected — edit and resubmit')
    else reasons.push(`Template status: ${settings.template.status}`)
  }
  return { ready: reasons.length === 0, reasons }
}

export async function loadStaffTaskWhatsAppSettings(): Promise<StaffTaskWaSettings> {
  const [cfgRes, tplRes] = await Promise.all([
    supabase
      .from('wa_agent_config')
      .select(
        'staff_task_notify_enabled, staff_task_template_id, meta_phone_number_id, meta_access_token'
      )
      .eq('id', 1)
      .maybeSingle(),
    supabase
      .from('wa_templates')
      .select(
        'id, name, display_name, status, meta_template_id, rejection_reason, body_text, language'
      )
      .eq('name', STAFF_TASK_WA_TEMPLATE_NAME)
      .maybeSingle(),
  ])
  const cfg = cfgRes.data
  const metaConfigured = Boolean(
    String(cfg?.meta_phone_number_id ?? '').trim() && String(cfg?.meta_access_token ?? '').trim()
  )
  return {
    notifyEnabled: cfg?.staff_task_notify_enabled !== false,
    templateId: cfg?.staff_task_template_id ?? null,
    metaConfigured,
    template: tplRes.data as StaffTaskWaTemplate | null,
  }
}

export async function saveStaffTaskNotifyEnabled(enabled: boolean): Promise<string | null> {
  const { error } = await supabase
    .from('wa_agent_config')
    .update({ staff_task_notify_enabled: enabled, updated_at: new Date().toISOString() })
    .eq('id', 1)
  return error?.message ?? null
}

export async function linkStaffTaskTemplateId(templateId: number): Promise<string | null> {
  const { error } = await supabase
    .from('wa_agent_config')
    .update({ staff_task_template_id: templateId, updated_at: new Date().toISOString() })
    .eq('id', 1)
  return error?.message ?? null
}

export async function syncStaffTaskTemplateStatus(templateId: number): Promise<{
  ok: boolean
  status?: string
  error?: string
}> {
  const { ok, body } = await callWaTemplateSubmit({ action: 'sync_status', template_id: templateId })
  if (!ok) {
    return { ok: false, error: String(body.error ?? 'Sync failed') }
  }
  const status = String(body.status ?? '').toLowerCase()
  if (status === 'approved') {
    await linkStaffTaskTemplateId(templateId)
  }
  return { ok: true, status }
}

export async function submitStaffTaskTemplate(templateId: number): Promise<{
  ok: boolean
  message?: string
  error?: string
}> {
  const { ok, body } = await callWaTemplateSubmit({ action: 'submit', template_id: templateId })
  if (!ok) return { ok: false, error: String(body.error ?? 'Submit failed') }
  return { ok: true, message: String(body.message ?? 'Submitted to Meta') }
}