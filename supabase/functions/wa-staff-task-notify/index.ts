/**
 * wa-staff-task-notify
 *
 * Sends the staff_task_assigned_v1 Meta template to the task assignee's
 * employee_master.mobile_no. Never blocks task save — caller treats skip/fail as toast.
 *
 * Body: { task_id: number }
 */
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? ''
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
const TEMPLATE_NAME = 'staff_task_assigned_v1'

type JsonResult = {
  ok: boolean
  skipped?: string
  error?: string
}

function json(body: JsonResult, status = 200) {
  return Response.json(body, { status, headers: corsHeaders })
}

function metaParam(value: string | null | undefined, fallback = '-'): string {
  const cleaned = String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1024)
  return cleaned || fallback
}

function toWhatsAppTo(mobile: string | null | undefined): string | null {
  if (!mobile) return null
  const digits = mobile.replace(/\D/g, '')
  const local10 = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits.slice(-10)
  if (local10.length !== 10) return null
  return `91${local10}`
}

async function refreshTemplateStatusFromMeta(
  sb: SupabaseClient,
  tpl: { id: number; meta_template_id: string | null; status: string },
  accessToken: string
): Promise<string> {
  const current = String(tpl.status ?? '').toLowerCase()
  if (current === 'approved' || !tpl.meta_template_id) return current

  try {
    // Meta's field is `rejected_reason` ('NONE' when not rejected); `rejection_reason` is refused (#100).
    const metaRes = await fetch(
      `https://graph.facebook.com/v19.0/${tpl.meta_template_id}?fields=name,status,rejected_reason`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    )
    const metaBody = await metaRes.json() as { status?: string; rejected_reason?: string }
    if (!metaRes.ok) return current

    const newStatus = String(metaBody.status ?? '').toLowerCase()
    if (!newStatus) return current

    const rejected = String(metaBody.rejected_reason ?? '').trim()
    const updateData = {
      status: newStatus,
      ...(newStatus === 'approved' ? { approved_at: new Date().toISOString() } : {}),
      ...(rejected && rejected.toUpperCase() !== 'NONE' ? { rejection_reason: rejected } : {}),
    }

    await sb.from('wa_templates').update(updateData).eq('id', tpl.id)
    return newStatus
  } catch {
    // Status refresh is best effort; keep the stored status.
    return current
  }
}

function formatDue(dueAt: string | null | undefined): string {
  if (!dueAt) return 'No due date'
  const d = new Date(dueAt)
  if (Number.isNaN(d.getTime())) return 'No due date'
  return d.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  })
}

const PRIORITY_LABEL: Record<string, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  urgent: 'Urgent',
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return json({ ok: false, error: 'Method not allowed' }, 405)

  try {
    const sb = createClient(SUPABASE_URL, SERVICE_KEY)
    const body = await req.json().catch(() => ({})) as { task_id?: unknown }
    const taskId = Number(body.task_id)
    if (!Number.isFinite(taskId) || taskId <= 0) {
      return json({ ok: false, error: 'task_id required' }, 400)
    }

    const { data: cfgRow } = await sb
      .from('wa_agent_config')
      .select('staff_task_notify_enabled, staff_task_template_id, meta_phone_number_id, meta_access_token')
      .eq('id', 1)
      .maybeSingle()

    const cfg = cfgRow as {
      staff_task_notify_enabled?: boolean
      staff_task_template_id?: number | null
      meta_phone_number_id?: string | null
      meta_access_token?: string | null
    } | null

    if (!cfg || cfg.staff_task_notify_enabled === false) {
      return json({ ok: false, skipped: 'disabled' })
    }
    if (!cfg.meta_phone_number_id || !cfg.meta_access_token) {
      return json({ ok: false, skipped: 'meta_not_configured' })
    }

    let tplQuery = sb
      .from('wa_templates')
      .select('id, name, language, status, body_text, meta_template_id')
    if (cfg.staff_task_template_id) {
      tplQuery = tplQuery.eq('id', cfg.staff_task_template_id)
    } else {
      tplQuery = tplQuery.eq('name', TEMPLATE_NAME)
    }
    const { data: tplRow } = await tplQuery.maybeSingle()
    if (!tplRow) {
      return json({ ok: false, skipped: 'template_not_approved' })
    }

    let tplStatus = String(tplRow.status).toLowerCase()
    if (tplStatus !== 'approved') {
      tplStatus = await refreshTemplateStatusFromMeta(
        sb,
        {
          id: tplRow.id,
          meta_template_id: tplRow.meta_template_id ? String(tplRow.meta_template_id) : null,
          status: tplStatus,
        },
        cfg.meta_access_token
      )
    }

    if (tplStatus !== 'approved') {
      return json({ ok: false, skipped: 'template_not_approved' })
    }

    const tpl = tplRow

    if (!cfg.staff_task_template_id && tpl.id) {
      await sb.from('wa_agent_config').update({ staff_task_template_id: tpl.id }).eq('id', 1)
    }

    const { data: task, error: taskErr } = await sb
      .from('staff_tasks')
      .select('id, task_no, title, priority, due_at, assigned_to_employee_code, assigned_to_name, assigned_by_name')
      .eq('id', taskId)
      .maybeSingle()
    if (taskErr || !task) {
      return json({ ok: false, error: taskErr?.message ?? 'Task not found' }, 404)
    }

    const empCode = String(task.assigned_to_employee_code ?? '').trim().toUpperCase()
    const { data: emp } = await sb
      .from('employee_master')
      .select('mobile_no, employee_name')
      .ilike('employee_code', empCode)
      .maybeSingle()

    const to = toWhatsAppTo(emp?.mobile_no ? String(emp.mobile_no) : null)
    if (!to) {
      return json({ ok: false, skipped: 'no_mobile' })
    }

    const params = [
      metaParam(emp?.employee_name || task.assigned_to_name),
      metaParam(task.title),
      metaParam(task.task_no),
      metaParam(PRIORITY_LABEL[String(task.priority)] || String(task.priority)),
      metaParam(formatDue(task.due_at)),
      metaParam(task.assigned_by_name, 'Manager'),
    ].map((text) => ({ type: 'text' as const, text }))

    const res = await fetch(`https://graph.facebook.com/v19.0/${cfg.meta_phone_number_id}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.meta_access_token}`,
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to,
        type: 'template',
        template: {
          name: String(tpl.name),
          language: { code: String(tpl.language || 'en') },
          components: [{ type: 'body', parameters: params }],
        },
      }),
    })
    const payload = await res.json() as { error?: { message?: string }; messages?: Array<{ id?: string }> }
    if (!res.ok) {
      return json({
        ok: false,
        error: payload.error?.message || 'Meta WhatsApp send failed',
      })
    }
    return json({ ok: true })
  } catch (err) {
    return json({ ok: false, error: err instanceof Error ? err.message : 'WhatsApp notify failed' }, 500)
  }
})
