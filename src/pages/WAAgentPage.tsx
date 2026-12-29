import { istYmd } from '../lib/ist'
import { useEffect, useState, useMemo } from 'react'
import { supabase } from '../lib/supabase'
import { getCachedSession } from '../lib/session'

// ─── Types ────────────────────────────────────────────────────────────────────
interface AgentConfig {
  id: number
  business_name: string
  agent_name: string
  greeting_message: string
  closing_message: string
  system_prompt: string
  available_branches: string[]
  working_hours: string
  booking_confirm_msg: string
  meta_phone_number_id: string
  meta_token_saved?: boolean
  openai_key_saved?: boolean
  verify_token_saved?: boolean
  auto_reply_enabled: boolean
  max_ai_turns: number
  daily_slot_capacity: number
  escalation_email: string
  escalation_phone: string
  sa_whatsapp_number: string
  staff_notify_on_escalation: boolean
  staff_task_notify_enabled?: boolean
  staff_task_template_id?: number | null
  waba_id?: string
  meta_app_id?: string
  meta_booking_flow_id?: string
  meta_booking_flow_cta?: string
}


// The keys themselves are never read by the browser: only whether each is saved.
const CONFIG_COLUMNS = 'id, agent_name, business_name, greeting_message, closing_message, system_prompt, available_branches, working_hours, booking_confirm_msg, meta_phone_number_id, auto_reply_enabled, max_ai_turns, daily_slot_capacity, escalation_email, escalation_phone, sa_whatsapp_number, staff_notify_on_escalation, staff_task_notify_enabled, staff_task_template_id, waba_id, meta_app_id, meta_booking_flow_id, meta_booking_flow_cta, meta_token_saved, openai_key_saved, verify_token_saved'
type SecretName = 'meta_access_token' | 'openai_api_key' | 'wa_verify_token'
const NO_SECRETS: Record<SecretName, string> = { meta_access_token: '', openai_api_key: '', wa_verify_token: '' }
const savedHint = (saved: boolean | undefined, example: string) => saved ? 'Saved. Type a new one to replace it' : example

interface WATemplate {
  id: number
  name: string
  display_name: string
  category: string
  language: string
  status: string
  meta_template_id: string | null
  rejection_reason: string | null
  header_type: string | null
  header_text: string | null
  body_text: string
  footer_text: string | null
  buttons: Array<{type:string;text:string;url?:string;phone?:string}> | null
  variable_examples: Array<{name:string;example_value:string}> | null
  campaign_type: string
  submitted_at: string | null
  approved_at: string | null
  created_at: string
}

interface Campaign {
  id: number
  name: string
  description: string | null
  status: string
  target_segment: string
  template_message: string
  scheduled_at: string | null
  total_contacts: number
  sent_count: number
  delivered_count: number
  replied_count: number
  booked_count: number
  created_at: string
}

interface Conversation {
  id: number
  phone: string
  customer_name: string | null
  reg_number: string | null
  model: string | null
  status: string
  stage: string
  ai_turns: number
  last_message_at: string
  campaign_id: number | null
  booking_id: number | null
  preferred_date: string | null
  preferred_time: string | null
  preferred_branch: string | null
}

interface VehicleHistoryInfo {
  model: string | null
  vehicle_registration_number: string | null
  vehicle_sale_date: string | null
  last_service_date: string | null
  last_service_type: string | null
  scheduled_next_service_date: string | null
  scheduled_next_service_type: string | null
  extended_warranty_product: string | null
  extended_warranty_end_date: string | null
}

interface JobCardHistoryRow {
  job_card_number: string | null
  closed_date_time: string | null
  sr_type: string | null
  total_invoice_amount: number | null
  kms_run: number | null
  branch: string | null
}

interface WAMessage {
  id: number
  conversation_id: number
  direction: string
  sender: string
  body: string
  ai_generated: boolean
  status: string
  created_at: string
}

interface ServiceDataRow {
  id: number
  cust_first_name: string
  cust_last_name: string
  cust_mobile_no: string
  registration_no: string | null
  ppl: string | null
  pl: string | null
  vehicle_sale_date: string | null
  scheduled_next_service_date: string | null
  last_service_date: string | null
}

type Tab = 'dashboard' | 'campaigns' | 'conversations' | 'followups' | 'templates' | 'settings' | 'test'

const STATUS_COLOR: Record<string, { bg: string; color: string }> = {
  Open:       { bg: '#eff6ff', color: '#2563eb' },
  Booked:     { bg: '#dcfce7', color: '#15803d' },
  Closed:     { bg: '#f1f5f9', color: '#64748b' },
  'Opted-Out':{ bg: '#fef2f2', color: '#dc2626' },
  Escalated:  { bg: '#fffbeb', color: '#d97706' },
  Draft:      { bg: '#f1f5f9', color: '#64748b' },
  Scheduled:  { bg: '#eff6ff', color: '#2563eb' },
  Running:    { bg: '#fffbeb', color: '#d97706' },
  Completed:  { bg: '#dcfce7', color: '#15803d' },
  Paused:     { bg: '#fef2f2', color: '#dc2626' },
}

const SEGMENTS = ['All', 'DueForService', 'NoService6M', 'NoService12M', 'FreeService']
const SEGMENT_LABELS: Record<string, string> = {
  All: 'All Customers',
  DueForService: 'Due for Service (next 30 days)',
  NoService6M: 'No Service in 6+ Months',
  NoService12M: 'No Service in 12+ Months',
  FreeService: 'Free Service Pending',
}

const DEFAULT_TEMPLATE = `Hello {{name}}! 👋

I'm {{agent}} from *{{business}}*.

Your *{{model}}* ({{reg_no}}) is due for service.

🔧 Book your appointment now and we'll take care of everything!

📍 Branches: {{branch}}
⏰ Working Hours: Mon–Sat, 9AM–6PM

Reply *YES* to book your appointment, or let me know a convenient date! 😊`

export default function WAAgentPage() {
  const [tab, setTab] = useState<Tab>('dashboard')
  const [config, setConfig] = useState<AgentConfig | null>(null)
  const [newSecrets, setNewSecrets] = useState(NO_SECRETS)
  const [campaigns, setCampaigns] = useState<Campaign[]>([])
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [selectedConv, setSelectedConv] = useState<Conversation | null>(null)
  const [messages, setMessages] = useState<WAMessage[]>([])
  const [editingConvInfo, setEditingConvInfo] = useState(false)
  const [convNameDraft, setConvNameDraft] = useState('')
  const [convRegDraft, setConvRegDraft] = useState('')
  const [savingConvInfo, setSavingConvInfo] = useState(false)
  const [findingConvInfo, setFindingConvInfo] = useState(false)
  const [showHistory, setShowHistory] = useState(false)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyVehicle, setHistoryVehicle] = useState<VehicleHistoryInfo | null>(null)
  const [historyJobCards, setHistoryJobCards] = useState<JobCardHistoryRow[]>([])
  const [historyLoadedForConv, setHistoryLoadedForConv] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')

  // Campaign creation
  const [showCampaignForm, setShowCampaignForm] = useState(false)
  const [campaignForm, setCampaignForm] = useState({
    name: '', description: '', target_segment: 'DueForService', template_message: DEFAULT_TEMPLATE, scheduled_at: '',
    flow_type: 'blast', template_id: null as number | null,
  })
  const [previewContacts, setPreviewContacts] = useState<ServiceDataRow[]>([])
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [sendingCampaign, setSendingCampaign] = useState<number | null>(null)
  const [sendingTest, setSendingTest] = useState<number | null>(null)
  const [testModalCampaign, setTestModalCampaign] = useState<number | null>(null)  // campaign id for test modal
  const [testModalNumbers, setTestModalNumbers] = useState('')  // numbers entered in test modal
  const [manualMsg, setManualMsg] = useState('')
  const [sendingManual, setSendingManual] = useState(false)
  const [convFilter, setConvFilter] = useState('all')
  // Test simulator state
  const [testPhone, setTestPhone] = useState('9999999999')
  const [testMessage, setTestMessage] = useState('')
  const [testChat, setTestChat] = useState<Array<{role:'user'|'agent'; text:string; ts:string}>>([])
  const [testLoading, setTestLoading] = useState(false)
  const [testConvId, setTestConvId] = useState<number|null>(null)
  // Follow-up state
  const [followupSteps, setFollowupSteps] = useState<Array<{id:number;day_offset:number;message_template:string;sort_order:number;is_active:boolean}>>([])
  const [_followupQueue, setFollowupQueue] = useState<Array<{id:number;phone:string;customer_name:string;model:string;scheduled_at:string;status:string;skip_reason:string;wa_followup_steps:{message_template:string;day_offset:number}}>>([])
  const [enrollingCamp, setEnrollingCamp] = useState<number|null>(null)
  // followupFilter state reserved for future use
  const [editingStep, setEditingStep] = useState<number|null>(null)
  const [stepDraft, setStepDraft] = useState('')
  const [savingStep, setSavingStep] = useState(false)
  // Template state
  const [templates, setTemplates] = useState<WATemplate[]>([])
  const [showTemplateForm, setShowTemplateForm] = useState(false)
  const [editingTemplate, setEditingTemplate] = useState<WATemplate | null>(null)
  const [submittingTemplate, setSubmittingTemplate] = useState<number | null>(null)
  const [syncingTemplates, setSyncingTemplates] = useState(false)
  const [templateFilter, setTemplateFilter] = useState('all')
  const [templateForm, setTemplateForm] = useState({
    display_name: '', name: '', category: 'UTILITY', language: 'en',
    header_type: 'NONE', header_text: '',
    body_text: '', footer_text: '',
    buttons: '[{"type":"QUICK_REPLY","text":"Book Now"},{"type":"QUICK_REPLY","text":"Call Me"}]',
    variable_examples: '[{"name":"customer_name","example_value":"Rahul Sharma"},{"name":"model","example_value":"Nexon"}]',
    campaign_type: 'service_reminder',
  })

  // ── Load ────────────────────────────────────────────────────────────────────
  useEffect(() => { void loadAll() }, [])
  useEffect(() => {
    if (selectedConv) void loadMessages(selectedConv.id)
    setEditingConvInfo(false)
    setShowHistory(false)
    setHistoryVehicle(null)
    setHistoryJobCards([])
    setHistoryLoadedForConv(null)
  }, [selectedConv?.id])

  async function loadAll() {
    const [cfgRes, campRes, convRes, stepsRes, queueRes, tplRes] = await Promise.all([
      supabase.from('wa_agent_config').select(CONFIG_COLUMNS).eq('id', 1).single(),
      supabase.from('wa_campaigns').select('*').order('created_at', { ascending: false }),
      supabase.from('wa_conversations').select('*').order('last_message_at', { ascending: false }).limit(100),
      supabase.from('wa_followup_steps').select('*').eq('sequence_id', 1).order('sort_order'),
      supabase.from('wa_followup_queue').select('*, wa_followup_steps!step_id(message_template,day_offset)').order('scheduled_at', { ascending: false }).limit(200),
      supabase.from('wa_templates').select('*').order('created_at', { ascending: false }),
    ])
    if (cfgRes.data)  setConfig(cfgRes.data as AgentConfig)
    if (campRes.data) setCampaigns(campRes.data as Campaign[])
    if (convRes.data) setConversations(convRes.data as Conversation[])
    if (stepsRes.data) setFollowupSteps(stepsRes.data as typeof followupSteps)
    if (queueRes.data) setFollowupQueue(queueRes.data as typeof _followupQueue)
    if (tplRes.data) setTemplates(tplRes.data as WATemplate[])
  }

  async function loadMessages(convId: number) {
    const { data } = await supabase.from('wa_messages').select('*').eq('conversation_id', convId).order('created_at', { ascending: true })
    setMessages((data || []) as WAMessage[])
  }

  // ── Save config ─────────────────────────────────────────────────────────────
  async function saveConfig() {
    if (!config) return
    setSaving(true)
    setError('')
    const { id: _id, meta_token_saved: _m, openai_key_saved: _o, verify_token_saved: _v, ...settings } = config as AgentConfig & { id?: number }
    const { error: err } = await supabase.from('wa_agent_config').update({ ...settings, updated_at: new Date().toISOString() }).eq('id', 1)
    let problem = err?.message ?? ''
    // Only keys that were typed now are sent; an empty box keeps the saved key.
    for (const [name, value] of Object.entries(newSecrets) as Array<[SecretName, string]>) {
      if (problem || !value.trim()) continue
      const { error: keyErr } = await supabase.rpc('wa_agent_set_secret', { p_name: name, p_value: value.trim() })
      if (keyErr) problem = keyErr.message
    }
    if (problem) setError(problem)
    else {
      if (Object.values(newSecrets).some(v => v.trim())) { setNewSecrets(NO_SECRETS); await loadAll() }
      showToast('✅ Settings saved!')
    }
    setSaving(false)
  }

  function showToast(msg: string) {
    setToast(msg)
    setTimeout(() => setToast(''), 3000)
  }

  async function callTemplateSubmitApi(payload: Record<string, unknown>) {
    const { data } = await getCachedSession()
    const res = await fetch('https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/wa-template-submit', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${data.session?.access_token}`,
      },
      body: JSON.stringify(payload),
    })

    let responseBody: Record<string, unknown> = {}
    try {
      responseBody = await res.json()
    } catch {
      responseBody = { error: `Request failed (${res.status})` }
    }

    return { ok: res.ok, status: res.status, body: responseBody }
  }

  // ── Preview segment contacts ─────────────────────────────────────────────────
  async function loadPreview(segment: string) {
    setLoadingPreview(true)
    const today = new Date()
    let query = supabase.from('all_service_data').select('id, cust_first_name, cust_last_name, cust_mobile_no, registration_no, ppl, pl, vehicle_sale_date, scheduled_next_service_date, last_service_date').not('cust_mobile_no', 'is', null).neq('cust_mobile_no', '').limit(20)

    if (segment === 'DueForService') {
      const in30 = new Date(today); in30.setDate(in30.getDate() + 30)
      const f = istYmd(today).replace(/-/g, '/')
      const t = istYmd(in30).replace(/-/g, '/')
      query = query.gte('scheduled_next_service_date', f).lte('scheduled_next_service_date', t)
    } else if (segment === 'NoService6M') {
      const d = new Date(today); d.setMonth(d.getMonth() - 6)
      query = query.lt('last_service_date', istYmd(d).replace(/-/g, '/'))
    } else if (segment === 'NoService12M') {
      const d = new Date(today); d.setMonth(d.getMonth() - 12)
      query = query.lt('last_service_date', istYmd(d).replace(/-/g, '/'))
    } else if (segment === 'FreeService') {
      query = query.or('first_free_service_done_flag.eq.N,second_free_service_done_flag.eq.N,third_free_service_done_flag.eq.N')
    }

    const { data } = await query
    setPreviewContacts((data || []) as ServiceDataRow[])
    setLoadingPreview(false)
  }

  // ── Create campaign + populate contacts ─────────────────────────────────────
  async function createCampaign() {
    if (!campaignForm.name.trim()) { setError('Campaign name required'); return }
    if (!campaignForm.template_message.trim()) { setError('Message template required'); return }
    setSaving(true)
    setError('')
    const today = new Date()

    const { data: camp, error: campErr } = await supabase.from('wa_campaigns').insert([{
      name: campaignForm.name,
      description: campaignForm.description || null,
      target_segment: campaignForm.target_segment,
      template_message: campaignForm.template_message,
      scheduled_at: campaignForm.scheduled_at || null,
      status: 'Draft',
      campaign_flow_type: campaignForm.flow_type || 'blast',
      template_id: campaignForm.flow_type === 'flow' ? campaignForm.template_id : null,
    }]).select().single()
    if (campErr || !camp) { setError(campErr?.message || 'Failed to create campaign'); setSaving(false); return }

    let query = supabase.from('all_service_data')
      .select('id, cust_first_name, cust_last_name, cust_mobile_no, registration_no, ppl, pl, vehicle_sale_date, last_service_date, scheduled_next_service_date')
      .not('cust_mobile_no', 'is', null).neq('cust_mobile_no', '').limit(1000)

    if (campaignForm.target_segment === 'DueForService') {
      const in30 = new Date(today); in30.setDate(in30.getDate() + 30)
      query = query.gte('scheduled_next_service_date', istYmd(today).replace(/-/g, '/')).lte('scheduled_next_service_date', istYmd(in30).replace(/-/g, '/'))
    } else if (campaignForm.target_segment === 'NoService6M') {
      const d = new Date(today); d.setMonth(d.getMonth() - 6)
      query = query.lt('last_service_date', istYmd(d).replace(/-/g, '/'))
    } else if (campaignForm.target_segment === 'NoService12M') {
      const d = new Date(today); d.setMonth(d.getMonth() - 12)
      query = query.lt('last_service_date', istYmd(d).replace(/-/g, '/'))
    } else if (campaignForm.target_segment === 'FreeService') {
      query = query.or('first_free_service_done_flag.eq.N,second_free_service_done_flag.eq.N')
    }

    const { data: contacts } = await query
    const rows = (contacts || []).map((c: ServiceDataRow) => ({
      campaign_id: (camp as Campaign).id,
      phone: c.cust_mobile_no.replace(/\D/g, ''),
      customer_name: `${c.cust_first_name || ''} ${c.cust_last_name || ''}`.trim(),
      reg_number: c.registration_no,
      model: c.ppl,
      service_due_date: c.scheduled_next_service_date,
      status: 'Pending',
    }))

    if (rows.length > 0) {
      for (let i = 0; i < rows.length; i += 500) {
        await supabase.from('wa_campaign_contacts').insert(rows.slice(i, i + 500))
      }
    }

    await supabase.from('wa_campaigns').update({ total_contacts: rows.length }).eq('id', (camp as Campaign).id)

    showToast(`✅ Campaign created with ${rows.length} contacts!`)
    setShowCampaignForm(false)
    setCampaignForm({ name: '', description: '', target_segment: 'DueForService', template_message: DEFAULT_TEMPLATE, scheduled_at: '', flow_type: 'blast', template_id: null })
    await loadAll()
    setSaving(false)
  }

  // ── Send campaign as TEST to specific numbers ──────────────────────────────
  async function sendTestCampaign(campaignId: number, numbersRaw: string) {
    // Parse comma/newline separated numbers, clean them
    const numbers = numbersRaw
      .split(/[\n,]/)
      .map(n => n.replace(/\D/g, '').slice(-10))
      .filter(n => n.length === 10)

    if (numbers.length === 0) {
      setError('Enter at least one valid 10-digit number')
      return
    }

    setSendingTest(campaignId)
    setError('')
    try {
      const { data, error: fnErr } = await supabase.functions.invoke('wa-send-campaign', {
        body: { campaign_id: campaignId, batch_size: 50, delay_ms: 500, test_numbers: numbers },
      })
      if (fnErr) setError(fnErr.message || 'Test send failed')
      else if (data?.ok) {
        showToast(`🧪 Test sent to ${data.sent} number(s)${data.failed ? `, ${data.failed} failed` : ''}`)
        setTestModalCampaign(null)
        setTestModalNumbers('')
      }
      else setError(data?.error || 'Test send failed')
    } catch (_e) {
      setError('Network error. Check edge function deployment.')
    }
    await loadAll()
    setSendingTest(null)
  }

  // ── Send campaign batch ─────────────────────────────────────────────────────
  async function sendCampaignBatch(campaignId: number) {
    setSendingCampaign(campaignId)
    setError('')
    try {
      const { data, error: fnErr } = await supabase.functions.invoke('wa-send-campaign', {
        body: { campaign_id: campaignId, batch_size: 30, delay_ms: 800 },
      })
      if (fnErr) setError(fnErr.message || 'Send failed')
      else if (data?.ok) showToast(`✅ Sent: ${data.sent}, Failed: ${data.failed}`)
      else setError(data?.error || 'Send failed')
    } catch (_e) {
      setError('Network error. Check edge function deployment.')
    }
    await loadAll()
    setSendingCampaign(null)
  }

  // ── Send manual message from inbox ─────────────────────────────────────────
  async function sendManualMessage() {
    if (!selectedConv || !manualMsg.trim() || !config?.meta_phone_number_id || !config?.meta_token_saved) return
    setSendingManual(true)
    await supabase.from('wa_messages').insert([{
      conversation_id: selectedConv.id,
      direction: 'outbound',
      sender: 'staff',
      body: manualMsg.trim(),
      ai_generated: false,
      status: 'sent',
    }])
    try {
      // Message already saved to DB above
    } catch { /* still saved to DB */ }
    setManualMsg('')
    await loadMessages(selectedConv.id)
    setSendingManual(false)
  }

  // ── Look up customer name / reg number by phone across all_service_data ────
  // and job_card_closed_data (closed job cards not yet synced into all_service_data)
  async function findConvInfo() {
    if (!selectedConv) return
    setFindingConvInfo(true)
    const phone = selectedConv.phone
    let name = ''
    let reg = ''

    const { data: svc } = await supabase.from('all_service_data')
      .select('first_name, last_name, vehicle_registration_number, model, product_line')
      .ilike('contact_phones', `%${phone}%`)
      .order('last_service_date', { ascending: false })
      .limit(1)
    const svcRow = svc?.[0]

    if (svcRow) {
      name = `${svcRow.first_name || ''} ${svcRow.last_name || ''}`.trim()
      reg = svcRow.vehicle_registration_number || ''
    } else {
      const { data: jc } = await supabase.from('job_card_closed_data')
        .select('first_name, last_name, vehicle_registration_number, product_line')
        .ilike('account_phone_number', `%${phone}%`)
        .order('closed_date_time', { ascending: false })
        .limit(1)
      const jcRow = jc?.[0]
      if (jcRow) {
        name = `${jcRow.first_name || ''} ${jcRow.last_name || ''}`.trim()
        reg = jcRow.vehicle_registration_number || ''
      }
    }

    if (name || reg) {
      setConvNameDraft(name)
      setConvRegDraft(reg)
      setEditingConvInfo(true)
      showToast('🔎 Found a match — review and save')
    } else {
      showToast('❌ No match found in service data or job cards')
    }
    setFindingConvInfo(false)
  }

  // ── Load service history (vehicle summary + closed job cards) for a conv ───
  async function loadServiceHistory() {
    if (!selectedConv) return
    setHistoryLoading(true)
    const reg = selectedConv.reg_number
    const phone = selectedConv.phone

    let svcQuery = supabase.from('all_service_data')
      .select('model, vehicle_registration_number, vehicle_sale_date, last_service_date, last_service_type, scheduled_next_service_date, scheduled_next_service_type, extended_warranty_product, extended_warranty_end_date')
    svcQuery = reg ? svcQuery.ilike('vehicle_registration_number', reg) : svcQuery.ilike('contact_phones', `%${phone}%`)
    const { data: svc } = await svcQuery.order('last_service_date', { ascending: false }).limit(1)

    let jcQuery = supabase.from('job_card_closed_data')
      .select('job_card_number, closed_date_time, sr_type, total_invoice_amount, kms_run, branch')
    jcQuery = reg ? jcQuery.ilike('vehicle_registration_number', reg) : jcQuery.ilike('account_phone_number', `%${phone}%`)
    const { data: jc } = await jcQuery.order('closed_date_time', { ascending: false }).limit(10)

    setHistoryVehicle((svc?.[0] as VehicleHistoryInfo) || null)
    setHistoryJobCards((jc || []) as JobCardHistoryRow[])
    setHistoryLoadedForConv(selectedConv.id)
    setHistoryLoading(false)
  }

  // ── Save customer name / reg number from inbox header ──────────────────────
  async function saveConvInfo() {
    if (!selectedConv) return
    setSavingConvInfo(true)
    const name = convNameDraft.trim() || null
    const reg = convRegDraft.trim().toUpperCase() || null
    const { error: err } = await supabase.from('wa_conversations').update({ customer_name: name, reg_number: reg }).eq('id', selectedConv.id)
    if (err) {
      setError(err.message)
    } else {
      setSelectedConv(p => p ? { ...p, customer_name: name, reg_number: reg } : p)
      setConversations(prev => prev.map(c => c.id === selectedConv.id ? { ...c, customer_name: name, reg_number: reg } : c))
      setEditingConvInfo(false)
      showToast('✅ Customer details updated')
    }
    setSavingConvInfo(false)
  }

  // ── Test simulator ─────────────────────────────────────────────────────────
  async function sendTestMessage() {
    if (!testMessage.trim() || !config) return
    setTestLoading(true)
    const userMsg = testMessage.trim()
    const ts = new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })
    setTestChat(p => [...p, { role: 'user', text: userMsg, ts }])
    setTestMessage('')

    try {
      let convId = testConvId
      if (!convId) {
        const { data: existingConv } = await supabase.from('wa_conversations').select('id,stage,model,reg_number,customer_name,preferred_date,preferred_branch,ai_turns,status').eq('phone', testPhone).limit(1)
        if (existingConv?.[0]) {
          convId = existingConv[0].id as number
        } else {
          const { data: newConv } = await supabase.from('wa_conversations').insert([{
            phone: testPhone, customer_name: 'Test Customer', model: 'Nexon', reg_number: 'RJ14XX9999',
            status: 'Open', stage: 'intro', ai_turns: 0,
          }]).select('id')
          convId = newConv?.[0]?.id as number
        }
        setTestConvId(convId)
      }

      if (!convId) { setTestLoading(false); return }

      await supabase.from('wa_messages').insert([{
        conversation_id: convId, direction: 'inbound', sender: 'customer', body: userMsg, ai_generated: false, status: 'delivered',
      }])
      await supabase.from('wa_conversations').update({ last_message_at: new Date().toISOString() }).eq('id', convId)

      const { data: fnData } = await supabase.functions.invoke('wa-test-reply', {
        body: { conversation_id: convId, message: userMsg },
      })

      await new Promise(r => setTimeout(r, 1200))
      const { data: latestMsgs } = await supabase.from('wa_messages')
        .select('body,direction,created_at').eq('conversation_id', convId)
        .eq('direction', 'outbound').order('created_at', { ascending: false }).limit(1)

      const reply = latestMsgs?.[0]?.body || fnData?.reply || 'Processing...'
      const replyTs = new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })
      setTestChat(p => [...p, { role: 'agent', text: reply, ts: replyTs }])

      await loadAll()
    } catch (_e) {
      setTestChat(p => [...p, { role: 'agent', text: '⚠️ Error: ' + String(_e), ts: new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' }) }])
    }
    setTestLoading(false)
  }

  async function resetTestConv() {
    if (!testConvId) return
    await supabase.from('wa_messages').delete().eq('conversation_id', testConvId)
    await supabase.from('wa_conversations').update({ status: 'Open', stage: 'intro', ai_turns: 0, booking_id: null, preferred_date: null, preferred_branch: null, preferred_time: null }).eq('id', testConvId)
    setTestChat([])
    showToast('🔄 Test conversation reset')
  }

  // ── Stats ────────────────────────────────────────────────────────────────────
  const stats = useMemo(() => ({
    total: conversations.length,
    open: conversations.filter(c => c.status === 'Open').length,
    booked: conversations.filter(c => c.status === 'Booked').length,
    escalated: conversations.filter(c => c.status === 'Escalated').length,
    optedOut: conversations.filter(c => c.status === 'Opted-Out').length,
    totalCampaigns: campaigns.length,
    runningCampaigns: campaigns.filter(c => c.status === 'Running').length,
    totalSent: campaigns.reduce((s, c) => s + (c.sent_count || 0), 0),
    totalBooked: campaigns.reduce((s, c) => s + (c.booked_count || 0), 0),
  }), [conversations, campaigns])

  const filteredConvs = useMemo(() => {
    if (convFilter === 'all') return conversations
    return conversations.filter(c => c.status.toLowerCase() === convFilter.toLowerCase())
  }, [conversations, convFilter])

  // ─── Render ────────────────────────────────────────────────────────────────
  const TAB_STYLE = (t: Tab) => ({
    padding: '0.4rem 0.9rem', border: 'none', background: tab === t ? '#2563eb' : 'transparent',
    color: tab === t ? '#fff' : '#64748b', borderRadius: '6px', cursor: 'pointer',
    fontWeight: 700, fontSize: '0.8rem', transition: 'all 0.15s',
  })

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden', background: '#f8fafc' }}>

      {/* Toast */}
      {toast && (
        <div style={{ position: 'fixed', top: '1rem', right: '1rem', zIndex: 9999, background: '#1e293b', color: '#fff', padding: '0.6rem 1.1rem', borderRadius: '10px', fontSize: '0.85rem', fontWeight: 600, boxShadow: '0 4px 20px rgba(0,0,0,0.3)' }}>
          {toast}
        </div>
      )}

      {/* Top bar */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.55rem 1rem', background: '#fff', borderBottom: '1px solid #e2e8f0', flexShrink: 0 }}>
        <span style={{ fontSize: '1.2rem' }}>🤖</span>
        <span style={{ fontWeight: 800, fontSize: '0.95rem', color: '#1e293b' }}>WA AI Agent</span>
        <div style={{ display: 'flex', gap: '0.2rem', background: '#f1f5f9', borderRadius: '8px', padding: '0.25rem', marginLeft: '0.5rem' }}>
          {(['dashboard', 'campaigns', 'conversations', 'followups', 'templates', 'settings', 'test'] as Tab[]).map(t => (
            <button key={t} style={TAB_STYLE(t)} onClick={() => setTab(t)}>
              {t === 'dashboard' ? '📊 Dashboard' : t === 'campaigns' ? '📣 Campaigns' : t === 'conversations' ? '💬 Inbox' : t === 'followups' ? '🔁 Follow-ups' : t === 'templates' ? '📋 Templates' : t === 'test' ? '🧪 Test AI' : '⚙️ Settings'}
            </button>
          ))}
        </div>
        <div style={{ flex: 1 }} />
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.75rem' }}>
          <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: config?.auto_reply_enabled ? '#22c55e' : '#94a3b8', display: 'inline-block' }} />
          <span style={{ color: '#64748b' }}>AI {config?.auto_reply_enabled ? 'Active' : 'Paused'}</span>
        </div>
        <button className="btn btn--sm" style={{ background: config?.auto_reply_enabled ? '#fef2f2' : '#f0fdf4', color: config?.auto_reply_enabled ? '#dc2626' : '#16a34a', border: `1px solid ${config?.auto_reply_enabled ? '#fca5a5' : '#86efac'}`, fontWeight: 700 }}
          onClick={async () => {
            if (!config) return
            const updated = { ...config, auto_reply_enabled: !config.auto_reply_enabled }
            setConfig(updated)
            await supabase.from('wa_agent_config').update({ auto_reply_enabled: updated.auto_reply_enabled }).eq('id', 1)
            showToast(updated.auto_reply_enabled ? '✅ AI Agent activated' : '⏸ AI Agent paused')
          }}>
          {config?.auto_reply_enabled ? '⏸ Pause AI' : '▶ Activate AI'}
        </button>
      </div>

      {error && (
        <div style={{ background: '#fef2f2', color: '#dc2626', padding: '0.4rem 1rem', fontSize: '0.78rem', borderBottom: '1px solid #fca5a5', flexShrink: 0 }}>
          ⚠️ {error} <button onClick={() => setError('')} style={{ marginLeft: '0.5rem', background: 'none', border: 'none', color: '#dc2626', cursor: 'pointer' }}>✕</button>
        </div>
      )}

      <div style={{ flex: 1, overflow: 'auto', padding: '1rem' }}>

        {/* ══ DASHBOARD ══ */}
        {tab === 'dashboard' && (
          <div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.75rem', marginBottom: '1.25rem' }}>
              {[
                { label: 'Total Conversations', value: stats.total, color: '#2563eb', icon: '💬' },
                { label: 'Open / Chatting', value: stats.open, color: '#d97706', icon: '🔄' },
                { label: 'Booked via WA', value: stats.booked, color: '#16a34a', icon: '✅', bold: true },
                { label: 'Escalated', value: stats.escalated, color: '#7c3aed', icon: '🙋' },
                { label: 'Opted Out', value: stats.optedOut, color: '#dc2626', icon: '🚫' },
                { label: 'Campaigns', value: stats.totalCampaigns, color: '#0284c7', icon: '📣' },
                { label: 'Messages Sent', value: stats.totalSent.toLocaleString(), color: '#475569', icon: '📤' },
                { label: 'Bookings Created', value: stats.totalBooked, color: '#15803d', icon: '🎯', bold: true },
              ].map(({ label, value, color, icon, bold }) => (
                <div key={label} style={{ background: '#fff', border: `1px solid ${color}22`, borderRadius: '10px', padding: '0.85rem 1rem', boxShadow: '0 1px 3px rgba(0,0,0,0.06)' }}>
                  <div style={{ fontSize: '1.4rem', marginBottom: '0.3rem' }}>{icon}</div>
                  <div style={{ fontSize: bold ? '1.6rem' : '1.4rem', fontWeight: 800, color }}>{value}</div>
                  <div style={{ fontSize: '0.72rem', color: '#64748b', marginTop: '0.1rem' }}>{label}</div>
                </div>
              ))}
            </div>

            <div style={{ background: '#fff', borderRadius: '10px', border: '1px solid #e2e8f0', overflow: 'hidden' }}>
              <div style={{ padding: '0.75rem 1rem', borderBottom: '1px solid #f1f5f9', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <span style={{ fontWeight: 700, fontSize: '0.88rem' }}>🕐 Recent Conversations</span>
                <button className="btn btn--ghost btn--sm" style={{ marginLeft: 'auto' }} onClick={() => setTab('conversations')}>View All →</button>
              </div>
              {conversations.slice(0, 8).map(c => {
                const sc = STATUS_COLOR[c.status] ?? STATUS_COLOR.Closed
                return (
                  <div key={c.id} onClick={() => { setSelectedConv(c); setTab('conversations') }}
                    style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', padding: '0.65rem 1rem', borderBottom: '1px solid #f8fafc', cursor: 'pointer' }}
                    onMouseEnter={e => (e.currentTarget as HTMLElement).style.background = '#f8fafc'}
                    onMouseLeave={e => (e.currentTarget as HTMLElement).style.background = 'transparent'}>
                    <div style={{ width: '36px', height: '36px', borderRadius: '50%', background: sc.bg, color: sc.color, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: '0.85rem', flexShrink: 0 }}>
                      {(c.customer_name || c.phone).charAt(0).toUpperCase()}
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: '0.82rem', color: '#1e293b' }}>{c.customer_name || c.phone}</div>
                      <div style={{ fontSize: '0.7rem', color: '#94a3b8' }}>{c.model || ''} · {c.phone}</div>
                    </div>
                    <div style={{ textAlign: 'right', flexShrink: 0 }}>
                      <span style={{ background: sc.bg, color: sc.color, padding: '0.15rem 0.5rem', borderRadius: '20px', fontSize: '0.68rem', fontWeight: 700 }}>{c.status}</span>
                      <div style={{ fontSize: '0.65rem', color: '#94a3b8', marginTop: '0.2rem' }}>{new Date(c.last_message_at).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' })}</div>
                    </div>
                  </div>
                )
              })}
              {conversations.length === 0 && <div style={{ padding: '2rem', textAlign: 'center', color: '#94a3b8', fontSize: '0.82rem' }}>No conversations yet. Launch a campaign to get started!</div>}
            </div>
          </div>
        )}

        {/* ══ CAMPAIGNS ══ */}
        {tab === 'campaigns' && (
          <div>
            <div style={{ display: 'flex', alignItems: 'center', marginBottom: '1rem' }}>
              <span style={{ fontWeight: 800, fontSize: '1rem' }}>📣 Campaigns</span>
              <button className="btn btn--primary btn--sm" style={{ marginLeft: 'auto' }} onClick={() => setShowCampaignForm(true)}>+ New Campaign</button>
            </div>

            {showCampaignForm && (
              <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '1.2rem', marginBottom: '1.25rem', boxShadow: '0 4px 16px rgba(0,0,0,0.08)' }}>
                <div style={{ display: 'flex', alignItems: 'center', marginBottom: '1rem' }}>
                  <span style={{ fontWeight: 800, fontSize: '0.95rem' }}>📣 New Campaign</span>
                  <button style={{ marginLeft: 'auto', background: 'none', border: 'none', cursor: 'pointer', color: '#94a3b8', fontSize: '1rem' }} onClick={() => setShowCampaignForm(false)}>✕</button>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                  <label className="field">
                    <span className="label">Campaign Name *</span>
                    <input className="inp" placeholder="e.g. June Service Reminder" value={campaignForm.name} onChange={e => setCampaignForm(p => ({ ...p, name: e.target.value }))} />
                  </label>
                  <label className="field">
                    <span className="label">Target Segment *</span>
                    <select className="inp" value={campaignForm.target_segment} onChange={e => { setCampaignForm(p => ({ ...p, target_segment: e.target.value })); void loadPreview(e.target.value) }}>
                      {SEGMENTS.map(s => <option key={s} value={s}>{SEGMENT_LABELS[s]}</option>)}
                    </select>
                  </label>
                  <label className="field" style={{ gridColumn: 'span 2' }}>
                    <span className="label">Description</span>
                    <input className="inp" placeholder="Optional description" value={campaignForm.description} onChange={e => setCampaignForm(p => ({ ...p, description: e.target.value }))} />
                  </label>
                </div>

                <div style={{ marginTop: '0.75rem', padding: '0.85rem 1rem', background: '#f0f9ff', borderRadius: '10px', border: '1px solid #bae6fd' }}>
                  <div style={{ fontWeight: 700, fontSize: '0.82rem', color: '#0369a1', marginBottom: '0.6rem' }}>📲 Campaign Type</div>
                  <div style={{ display: 'flex', gap: '0.5rem' }}>
                    {[
                      { val: 'blast', icon: '📢', label: 'Text Blast', desc: 'Send a plain message to all contacts' },
                      { val: 'flow',  icon: '🔄', label: 'Button Flow Booking', desc: 'Interactive step-by-step booking via buttons' },
                    ].map(({ val, icon, label, desc }) => (
                      <div key={val} onClick={() => setCampaignForm(p => ({ ...p, flow_type: val }))}
                        style={{ flex: 1, padding: '0.65rem 0.75rem', borderRadius: '8px', border: `2px solid ${campaignForm.flow_type === val ? '#0284c7' : '#e2e8f0'}`,
                          background: campaignForm.flow_type === val ? '#e0f2fe' : '#fff', cursor: 'pointer' }}>
                        <div style={{ fontWeight: 700, fontSize: '0.82rem', color: campaignForm.flow_type === val ? '#0369a1' : '#374151' }}>{icon} {label}</div>
                        <div style={{ fontSize: '0.68rem', color: '#64748b', marginTop: '0.2rem' }}>{desc}</div>
                      </div>
                    ))}
                  </div>
                  {campaignForm.flow_type === 'flow' && (
                    <div style={{ marginTop: '0.65rem', padding: '0.6rem 0.75rem', background: '#fff', borderRadius: '7px', border: '1px solid #bae6fd', fontSize: '0.75rem', color: '#0369a1' }}>
                      <strong>Flow:</strong> Blast → Customer taps "Book My Service" → Date picker buttons → Time slot → Branch (Sitapura / Ajmer Road) → Visit or Pickup → Address (if pickup) → ✅ Booking confirmed automatically
                      <div style={{ marginTop: '0.4rem', color: '#64748b' }}>⚠️ Requires a Meta-approved template with a "Book My Service" button. Make sure the template is approved in the <strong>Templates tab</strong> first.</div>
                    </div>
                  )}
                </div>

                {campaignForm.flow_type === 'flow' && (
                  <div style={{ marginTop:'0.75rem' }}>
                    <label className="field">
                      <span className="label">✅ Select Approved Meta Template *</span>
                      <select className="inp" value={campaignForm.template_id ?? ''} onChange={e => setCampaignForm(p => ({ ...p, template_id: parseInt(e.target.value) || null }))}>
                        <option value="">-- Select an approved template --</option>
                        {templates.filter(t => t.status === 'approved').map(t => (
                          <option key={t.id} value={t.id}>{t.display_name} ({t.name})</option>
                        ))}
                      </select>
                      {templates.filter(t => t.status === 'approved').length === 0 && (
                        <div style={{ fontSize:'0.72rem', color:'#dc2626', marginTop:'0.3rem' }}>
                          ⚠️ No approved templates yet. Go to <strong>📋 Templates</strong> tab to create and submit one for Meta approval.
                        </div>
                      )}
                    </label>
                  </div>
                )}
                <div style={{ marginTop: '0.75rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', marginBottom: '0.3rem' }}>
                    <span className="label">📝 {campaignForm.flow_type === 'flow' ? 'Initial Blast Message (Meta template name)' : 'Message Template'}</span>
                    <span style={{ marginLeft: 'auto', fontSize: '0.68rem', color: '#94a3b8' }}>Variables: {'{{name}} {{model}} {{reg_no}} {{service_due}} {{agent}} {{business}} {{branch}}'}</span>
                  </div>
                  <textarea className="inp" rows={8} value={campaignForm.template_message}
                    onChange={e => setCampaignForm(p => ({ ...p, template_message: e.target.value }))}
                    style={{ fontFamily: 'monospace', fontSize: '0.82rem', resize: 'vertical', width: '100%', boxSizing: 'border-box' }} />
                </div>

                <div style={{ marginTop: '0.75rem', background: '#f8fafc', borderRadius: '8px', padding: '0.75rem', border: '1px solid #e2e8f0' }}>
                  <div style={{ display: 'flex', alignItems: 'center', marginBottom: '0.5rem', gap: '0.5rem' }}>
                    <span style={{ fontWeight: 700, fontSize: '0.78rem', color: '#475569' }}>👥 Contact Preview ({previewContacts.length} shown)</span>
                    <button className="btn btn--ghost btn--sm" onClick={() => void loadPreview(campaignForm.target_segment)} disabled={loadingPreview}>
                      {loadingPreview ? 'Loading…' : '🔍 Preview'}
                    </button>
                  </div>
                  {previewContacts.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', maxHeight: '140px', overflow: 'auto' }}>
                      {previewContacts.slice(0, 8).map(c => (
                        <div key={c.id} style={{ display: 'flex', gap: '1rem', fontSize: '0.73rem', color: '#475569' }}>
                          <span style={{ fontWeight: 600 }}>{c.cust_first_name} {c.cust_last_name}</span>
                          <span>{c.cust_mobile_no}</span>
                          <span style={{ color: '#94a3b8' }}>{c.ppl} · {c.scheduled_next_service_date || 'No date'}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '1rem' }}>
                  <button className="btn btn--ghost btn--sm" onClick={() => setShowCampaignForm(false)}>Cancel</button>
                  <button className="btn btn--primary" onClick={createCampaign} disabled={saving}>{saving ? 'Creating…' : '✅ Create Campaign'}</button>
                </div>
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              {campaigns.length === 0 && <div style={{ textAlign: 'center', color: '#94a3b8', padding: '3rem', background: '#fff', borderRadius: '10px', border: '1px solid #e2e8f0' }}>No campaigns yet. Create your first outreach campaign!</div>}
              {campaigns.map(camp => {
                const sc = STATUS_COLOR[camp.status] ?? STATUS_COLOR.Draft
                const rate = camp.total_contacts > 0 ? Math.round((camp.booked_count / camp.total_contacts) * 100) : 0
                return (
                  <div key={camp.id} style={{ background: '#fff', borderRadius: '10px', border: '1px solid #e2e8f0', padding: '1rem', boxShadow: '0 1px 4px rgba(0,0,0,0.05)' }}>
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.75rem' }}>
                      <div style={{ flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.25rem' }}>
                          <span style={{ fontWeight: 800, fontSize: '0.9rem', color: '#1e293b' }}>{camp.name}</span>
                          <span style={{ background: sc.bg, color: sc.color, padding: '0.12rem 0.45rem', borderRadius: '20px', fontSize: '0.68rem', fontWeight: 700 }}>{camp.status}</span>
                          <span style={{ fontSize: '0.7rem', color: '#94a3b8', marginLeft: '0.3rem' }}>{SEGMENT_LABELS[camp.target_segment] || camp.target_segment}</span>
                        </div>
                        {camp.description && <div style={{ fontSize: '0.75rem', color: '#64748b', marginBottom: '0.5rem' }}>{camp.description}</div>}
                        <div style={{ display: 'flex', gap: '1.2rem', fontSize: '0.75rem', flexWrap: 'wrap' }}>
                          {[
                            { label: 'Contacts', value: camp.total_contacts, color: '#475569' },
                            { label: 'Sent', value: camp.sent_count, color: '#2563eb' },
                            { label: 'Delivered', value: camp.delivered_count, color: '#0284c7' },
                            { label: 'Replied', value: camp.replied_count, color: '#7c3aed' },
                            { label: 'Booked ✅', value: camp.booked_count, color: '#15803d' },
                            { label: 'Conv. Rate', value: `${rate}%`, color: rate > 5 ? '#15803d' : '#d97706' },
                          ].map(({ label, value, color }) => (
                            <div key={label}>
                              <span style={{ fontWeight: 800, color }}>{value}</span>
                              <span style={{ color: '#94a3b8', marginLeft: '0.25rem' }}>{label}</span>
                            </div>
                          ))}
                        </div>
                        {camp.total_contacts > 0 && (
                          <div style={{ marginTop: '0.5rem', background: '#f1f5f9', borderRadius: '4px', height: '4px', overflow: 'hidden' }}>
                            <div style={{ height: '100%', background: '#2563eb', width: `${Math.min(100, Math.round((camp.sent_count / camp.total_contacts) * 100))}%`, transition: 'width 0.3s' }} />
                          </div>
                        )}
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', flexShrink: 0 }}>
                        {(camp.status === 'Draft' || camp.status === 'Paused') && (
                          <>
                            <button className="btn btn--sm" style={{ background: '#25D366', color: '#fff', border: 'none', fontWeight: 700, whiteSpace: 'nowrap' }}
                              onClick={() => sendCampaignBatch(camp.id)} disabled={sendingCampaign === camp.id}>
                              {sendingCampaign === camp.id ? '⏳ Sending…' : '▶ Send Batch'}
                            </button>
                            <button className="btn btn--sm" style={{ background: '#f0f9ff', color: '#0284c7', border: '1px solid #bae6fd', fontWeight: 700, whiteSpace: 'nowrap' }}
                              onClick={() => { setTestModalCampaign(camp.id); setTestModalNumbers('') }}>
                              🧪 Test Send
                            </button>
                          </>
                        )}
                        {camp.status === 'Running' && (
                          <button className="btn btn--sm" style={{ background: '#fffbeb', color: '#d97706', border: '1px solid #fde68a', fontWeight: 700 }}
                            onClick={() => sendCampaignBatch(camp.id)} disabled={sendingCampaign === camp.id}>
                            {sendingCampaign === camp.id ? '⏳ Sending…' : '▶ Next Batch'}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>

            {/* ══ TEST SEND MODAL ══ */}
            {testModalCampaign && (
              <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}
                onClick={() => setTestModalCampaign(null)}>
                <div style={{ background: '#fff', borderRadius: '12px', padding: '1.5rem', width: '420px', maxWidth: '90vw', boxShadow: '0 20px 60px rgba(0,0,0,0.2)' }}
                  onClick={e => e.stopPropagation()}>
                  <div style={{ display: 'flex', alignItems: 'center', marginBottom: '1rem' }}>
                    <span style={{ fontWeight: 800, fontSize: '1rem' }}>🧪 Test Campaign Send</span>
                    <button style={{ marginLeft: 'auto', background: 'none', border: 'none', cursor: 'pointer', color: '#94a3b8', fontSize: '1.2rem' }} onClick={() => setTestModalCampaign(null)}>✕</button>
                  </div>
                  <div style={{ fontSize: '0.78rem', color: '#64748b', marginBottom: '0.75rem', background: '#f0f9ff', padding: '0.6rem 0.75rem', borderRadius: '8px', border: '1px solid #bae6fd' }}>
                    Send this campaign's message to specific test numbers instead of all contacts.
                    Enter one or more 10-digit numbers (comma or newline separated).
                  </div>
                  <textarea className="inp" rows={4} placeholder="e.g. 9876543210, 9123456780" value={testModalNumbers}
                    onChange={e => setTestModalNumbers(e.target.value)}
                    style={{ fontFamily: 'monospace', fontSize: '0.85rem', width: '100%', boxSizing: 'border-box' }} />
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '1rem' }}>
                    <button className="btn btn--ghost btn--sm" onClick={() => setTestModalCampaign(null)}>Cancel</button>
                    <button className="btn btn--primary btn--sm" disabled={sendingTest === testModalCampaign || !testModalNumbers.trim()}
                      onClick={() => sendTestCampaign(testModalCampaign, testModalNumbers)}>
                      {sendingTest === testModalCampaign ? '⏳ Sending…' : '🧪 Send Test'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ══ CONVERSATIONS INBOX ══ */}
        {tab === 'conversations' && (
          <div style={{ display: 'flex', gap: '0.75rem', height: 'calc(100vh - 130px)', overflow: 'hidden' }}>
            <div style={{ width: '320px', flexShrink: 0, display: 'flex', flexDirection: 'column', background: '#fff', borderRadius: '10px', border: '1px solid #e2e8f0', overflow: 'hidden' }}>
              <div style={{ padding: '0.65rem 0.85rem', borderBottom: '1px solid #f1f5f9', flexShrink: 0 }}>
                <div style={{ fontWeight: 700, fontSize: '0.85rem', marginBottom: '0.4rem' }}>💬 Inbox</div>
                <div style={{ display: 'flex', gap: '0.25rem', flexWrap: 'wrap' }}>
                  {['all', 'Open', 'Booked', 'Escalated', 'Opted-Out'].map(f => (
                    <button key={f} onClick={() => setConvFilter(f)}
                      style={{ padding: '0.15rem 0.45rem', borderRadius: '12px', border: '1px solid', fontSize: '0.67rem', fontWeight: 700, cursor: 'pointer', background: convFilter === f ? '#2563eb' : '#f8fafc', color: convFilter === f ? '#fff' : '#64748b', borderColor: convFilter === f ? '#2563eb' : '#e2e8f0' }}>
                      {f === 'all' ? 'All' : f}
                    </button>
                  ))}
                </div>
              </div>
              <div style={{ flex: 1, overflow: 'auto' }}>
                {filteredConvs.map(c => {
                  const sc = STATUS_COLOR[c.status] ?? STATUS_COLOR.Closed
                  const isSelected = selectedConv?.id === c.id
                  return (
                    <div key={c.id} onClick={() => setSelectedConv(c)}
                      style={{ padding: '0.7rem 0.85rem', borderBottom: '1px solid #f8fafc', cursor: 'pointer', background: isSelected ? '#eff6ff' : 'white', transition: 'background 0.1s' }}
                      onMouseEnter={e => { if (!isSelected) (e.currentTarget as HTMLElement).style.background = '#f8fafc' }}
                      onMouseLeave={e => { if (!isSelected) (e.currentTarget as HTMLElement).style.background = 'white' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <div style={{ width: '32px', height: '32px', borderRadius: '50%', background: sc.bg, color: sc.color, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: '0.78rem', flexShrink: 0 }}>
                          {(c.customer_name || c.phone).charAt(0).toUpperCase()}
                        </div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontWeight: 700, fontSize: '0.8rem', color: '#1e293b', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.customer_name || c.phone}</div>
                          <div style={{ fontSize: '0.67rem', color: '#94a3b8', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.model || ''} {c.reg_number ? `· ${c.reg_number}` : ''}</div>
                        </div>
                        <div style={{ flexShrink: 0, textAlign: 'right' }}>
                          <span style={{ background: sc.bg, color: sc.color, padding: '0.1rem 0.35rem', borderRadius: '10px', fontSize: '0.6rem', fontWeight: 700 }}>{c.status}</span>
                          <div style={{ fontSize: '0.6rem', color: '#94a3b8', marginTop: '0.15rem' }}>{new Date(c.last_message_at).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' })}</div>
                        </div>
                      </div>
                    </div>
                  )
                })}
                {filteredConvs.length === 0 && <div style={{ padding: '2rem', textAlign: 'center', color: '#94a3b8', fontSize: '0.78rem' }}>No conversations</div>}
              </div>
            </div>

            {selectedConv ? (
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', background: '#fff', borderRadius: '10px', border: '1px solid #e2e8f0', overflow: 'hidden' }}>
                <div style={{ padding: '0.75rem 1rem', borderBottom: '1px solid #e2e8f0', display: 'flex', alignItems: 'center', gap: '0.6rem', flexShrink: 0, background: '#f8fafc' }}>
                  <div style={{ width: '36px', height: '36px', borderRadius: '50%', background: '#eff6ff', color: '#2563eb', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, flexShrink: 0 }}>
                    {(selectedConv.customer_name || selectedConv.phone).charAt(0).toUpperCase()}
                  </div>
                  {editingConvInfo ? (
                    <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
                      <input className="inp" placeholder="Customer name" value={convNameDraft} onChange={e => setConvNameDraft(e.target.value)}
                        style={{ fontSize: '0.78rem', padding: '0.25rem 0.5rem', width: '150px' }} />
                      <input className="inp" placeholder="Reg number" value={convRegDraft} onChange={e => setConvRegDraft(e.target.value)}
                        style={{ fontSize: '0.78rem', padding: '0.25rem 0.5rem', width: '120px', textTransform: 'uppercase' }} />
                      <button className="btn btn--primary btn--sm" style={{ fontSize: '0.72rem', padding: '0.25rem 0.6rem' }} disabled={savingConvInfo} onClick={saveConvInfo}>
                        {savingConvInfo ? '⏳' : '✅ Save'}
                      </button>
                      <button className="btn btn--ghost btn--sm" style={{ fontSize: '0.72rem', padding: '0.25rem 0.6rem' }} onClick={() => setEditingConvInfo(false)}>Cancel</button>
                    </div>
                  ) : (
                    <div>
                      <div style={{ fontWeight: 800, fontSize: '0.88rem', color: '#1e293b' }}>{selectedConv.customer_name || selectedConv.phone}</div>
                      <div style={{ fontSize: '0.7rem', color: '#64748b' }}>{selectedConv.phone} · {selectedConv.model || ''} {selectedConv.reg_number || ''} · {selectedConv.ai_turns} AI turns</div>
                    </div>
                  )}
                  {!editingConvInfo && (
                    <>
                      {(!selectedConv.customer_name || !selectedConv.reg_number) && (
                        <button className="btn btn--ghost btn--sm" style={{ fontSize: '0.7rem', padding: '0.2rem 0.5rem' }} disabled={findingConvInfo} onClick={findConvInfo}>
                          {findingConvInfo ? '⏳' : '🔎 Auto-find'}
                        </button>
                      )}
                      <button className="btn btn--ghost btn--sm" style={{ fontSize: '0.7rem', padding: '0.2rem 0.5rem' }}
                        onClick={() => { setConvNameDraft(selectedConv.customer_name || ''); setConvRegDraft(selectedConv.reg_number || ''); setEditingConvInfo(true) }}>
                        ✏️ Edit
                      </button>
                      <button className="btn btn--ghost btn--sm" style={{ fontSize: '0.7rem', padding: '0.2rem 0.5rem' }} disabled={historyLoading}
                        onClick={async () => {
                          const next = !showHistory
                          setShowHistory(next)
                          if (next && historyLoadedForConv !== selectedConv.id) await loadServiceHistory()
                        }}>
                        {historyLoading ? '⏳' : showHistory ? '📜 Hide History' : '📜 Service History'}
                      </button>
                    </>
                  )}
                  <div style={{ flex: 1 }} />
                  {selectedConv.booking_id && <span style={{ background: '#dcfce7', color: '#15803d', padding: '0.2rem 0.6rem', borderRadius: '20px', fontSize: '0.72rem', fontWeight: 700 }}>✅ Booked #{selectedConv.booking_id}</span>}
                  <select value={selectedConv.status}
                    onChange={async e => {
                      await supabase.from('wa_conversations').update({ status: e.target.value }).eq('id', selectedConv.id)
                      setSelectedConv(p => p ? { ...p, status: e.target.value } : p)
                      setConversations(prev => prev.map(c => c.id === selectedConv.id ? { ...c, status: e.target.value } : c))
                    }}
                    className="inp" style={{ padding: '0.22rem 0.5rem', fontSize: '0.72rem', width: '120px' }}>
                    {Object.keys(STATUS_COLOR).map(s => <option key={s}>{s}</option>)}
                  </select>
                </div>

                {showHistory && (
                  <div style={{ padding: '0.75rem 1rem', borderBottom: '1px solid #e2e8f0', background: '#fffbeb', flexShrink: 0, maxHeight: '260px', overflow: 'auto' }}>
                    {historyLoading ? (
                      <div style={{ fontSize: '0.78rem', color: '#94a3b8' }}>Loading service history…</div>
                    ) : !historyVehicle && historyJobCards.length === 0 ? (
                      <div style={{ fontSize: '0.78rem', color: '#94a3b8' }}>No service history found for this phone/reg number.</div>
                    ) : (
                      <>
                        {historyVehicle && (
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '0.4rem', marginBottom: '0.65rem', fontSize: '0.75rem' }}>
                            <div><span style={{ color: '#92400e', fontWeight: 700 }}>Model: </span>{historyVehicle.model || '—'}</div>
                            <div><span style={{ color: '#92400e', fontWeight: 700 }}>Reg No: </span>{historyVehicle.vehicle_registration_number || '—'}</div>
                            <div><span style={{ color: '#92400e', fontWeight: 700 }}>Sale Date: </span>{historyVehicle.vehicle_sale_date ? new Date(historyVehicle.vehicle_sale_date).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }) : '—'}</div>
                            <div><span style={{ color: '#92400e', fontWeight: 700 }}>Last Service: </span>{historyVehicle.last_service_date ? new Date(historyVehicle.last_service_date).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }) : '—'} {historyVehicle.last_service_type ? `(${historyVehicle.last_service_type})` : ''}</div>
                            <div><span style={{ color: '#92400e', fontWeight: 700 }}>Next Due: </span>{historyVehicle.scheduled_next_service_date ? new Date(historyVehicle.scheduled_next_service_date).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }) : '—'} {historyVehicle.scheduled_next_service_type ? `(${historyVehicle.scheduled_next_service_type})` : ''}</div>
                            <div><span style={{ color: '#92400e', fontWeight: 700 }}>Ext. Warranty: </span>{historyVehicle.extended_warranty_product ? `${historyVehicle.extended_warranty_product} (till ${historyVehicle.extended_warranty_end_date ? new Date(historyVehicle.extended_warranty_end_date).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }) : '—'})` : 'None'}</div>
                          </div>
                        )}
                        {historyJobCards.length > 0 && (
                          <div>
                            <div style={{ fontWeight: 700, fontSize: '0.75rem', color: '#92400e', marginBottom: '0.3rem' }}>Past Job Cards ({historyJobCards.length})</div>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                              {historyJobCards.map((jc, i) => (
                                <div key={i} style={{ display: 'flex', gap: '0.75rem', fontSize: '0.72rem', color: '#78350f', flexWrap: 'wrap' }}>
                                  <span style={{ fontWeight: 700 }}>{jc.job_card_number || '—'}</span>
                                  <span>{jc.closed_date_time ? new Date(jc.closed_date_time).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }) : '—'}</span>
                                  <span>{jc.sr_type || ''}</span>
                                  <span>{jc.branch || ''}</span>
                                  <span>{jc.kms_run ? `${jc.kms_run} km` : ''}</span>
                                  <span style={{ marginLeft: 'auto', fontWeight: 700 }}>{jc.total_invoice_amount != null ? `₹${jc.total_invoice_amount.toLocaleString('en-IN')}` : ''}</span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                <div style={{ flex: 1, overflow: 'auto', padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.6rem', background: '#f0f2f5' }}>
                  {messages.length === 0 && <div style={{ textAlign: 'center', color: '#94a3b8', fontSize: '0.78rem', padding: '2rem' }}>No messages yet</div>}
                  {messages.map(msg => {
                    const isOut = msg.direction === 'outbound'
                    return (
                      <div key={msg.id} style={{ display: 'flex', justifyContent: isOut ? 'flex-end' : 'flex-start' }}>
                        <div style={{ maxWidth: '70%', background: isOut ? '#dcfce7' : '#fff', borderRadius: isOut ? '12px 12px 4px 12px' : '12px 12px 12px 4px', padding: '0.55rem 0.8rem', boxShadow: '0 1px 2px rgba(0,0,0,0.1)' }}>
                          {msg.ai_generated && <div style={{ fontSize: '0.62rem', color: '#16a34a', fontWeight: 700, marginBottom: '0.2rem' }}>🤖 AI Agent</div>}
                          {msg.sender === 'staff' && <div style={{ fontSize: '0.62rem', color: '#7c3aed', fontWeight: 700, marginBottom: '0.2rem' }}>👤 Staff</div>}
                          <div style={{ fontSize: '0.82rem', color: '#1e293b', whiteSpace: 'pre-wrap', lineHeight: 1.5 }}>{msg.body}</div>
                          <div style={{ fontSize: '0.62rem', color: '#94a3b8', marginTop: '0.25rem', textAlign: 'right' }}>
                            {new Date(msg.created_at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })}
                            {isOut && <span style={{ marginLeft: '0.3rem' }}>{msg.status === 'read' ? '✓✓' : msg.status === 'delivered' ? '✓✓' : '✓'}</span>}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>

                <div style={{ padding: '0.65rem 0.85rem', borderTop: '1px solid #e2e8f0', display: 'flex', gap: '0.5rem', flexShrink: 0, background: '#fff' }}>
                  <textarea value={manualMsg} onChange={e => setManualMsg(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void sendManualMessage() } }}
                    placeholder="Type a manual reply (overrides AI)… Enter to send" className="inp" rows={2}
                    style={{ flex: 1, resize: 'none', fontSize: '0.82rem' }} />
                  <button className="btn btn--sm" style={{ background: '#25D366', color: '#fff', border: 'none', fontWeight: 700, alignSelf: 'flex-end', padding: '0.5rem 0.9rem' }}
                    onClick={sendManualMessage} disabled={sendingManual || !manualMsg.trim()}>
                    {sendingManual ? '⏳' : '💬 Send'}
                  </button>
                </div>
              </div>
            ) : (
              <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8', flexDirection: 'column', gap: '0.5rem', background: '#fff', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
                <div style={{ fontSize: '3rem' }}>💬</div>
                <div style={{ fontWeight: 600 }}>Select a conversation</div>
              </div>
            )}
          </div>
        )}

        {/* ══ TEMPLATES ══ */}
        {tab === 'templates' && (
          <div>
            <div style={{ display:'flex', alignItems:'center', gap:'0.75rem', marginBottom:'1rem', flexWrap:'wrap' }}>
              <span style={{ fontWeight:800, fontSize:'1rem' }}>📋 WhatsApp Message Templates</span>
              <button className="btn btn--primary btn--sm" style={{ marginLeft:'auto', fontSize:'0.75rem' }}
                onClick={() => { setShowTemplateForm(true); setEditingTemplate(null); setTemplateForm({ display_name:'', name:'', category:'UTILITY', language:'en', header_type:'NONE', header_text:'', body_text:'', footer_text:'', buttons:'[{"type":"QUICK_REPLY","text":"Book Now"},{"type":"QUICK_REPLY","text":"Call Me"}]', variable_examples:'[{"name":"customer_name","example_value":"Rahul Sharma"},{"name":"model","example_value":"Nexon"}]', campaign_type:'service_reminder' }) }}>
                + Create Template
              </button>
              <button className="btn btn--ghost btn--sm" style={{ fontSize:'0.75rem', background:'#eff6ff', color:'#2563eb', border:'1px solid #bfdbfe' }} disabled={syncingTemplates}
                onClick={async () => {
                  setSyncingTemplates(true)
                  try {
                    const { ok, status, body } = await callTemplateSubmitApi({ action: 'import_from_meta' })
                    if (!ok) setToast(`❌ ${String(body.error || `Import failed (${status})`)}`)  
                    else { setToast(`✅ Imported ${String(body.imported ?? 0)} new, updated ${String(body.updated ?? 0)} from Meta`); await loadAll() }
                  } catch (_e) {
                    setToast(`❌ Network error: ${String(_e)}`)
                  } finally {
                    setSyncingTemplates(false)
                  }
                }}>
                {syncingTemplates ? '⏳ Importing…' : '⬇️ Import from Meta'}
              </button>
              <button className="btn btn--ghost btn--sm" style={{ fontSize:'0.75rem' }} disabled={syncingTemplates}
                onClick={async () => {
                  setSyncingTemplates(true)
                  try {
                    const { ok, status, body } = await callTemplateSubmitApi({ action: 'sync_all' })
                    if (!ok) setToast(`❌ ${String(body.error || `Sync failed (${status})`)}`)  
                    else { setToast(`✅ Synced ${String(body.synced || 0)} templates from Meta`); await loadAll() }
                  } catch (_e) {
                    setToast(`❌ Network error: ${String(_e)}`)
                  } finally {
                    setSyncingTemplates(false)
                  }
                }}>
                {syncingTemplates ? '⏳ Syncing…' : '🔄 Sync status'}
              </button>
            </div>

            <div style={{ background:'linear-gradient(135deg,#fffbeb 0%,#fef3c7 100%)', border:'1px solid #fcd34d', borderRadius:'10px', padding:'0.85rem 1rem', marginBottom:'1rem', fontSize:'0.78rem', color:'#92400e' }}>
              <strong>📌 How Meta approval works:</strong>
              <ol style={{ margin:'0.4rem 0 0 1rem', padding:0, lineHeight:1.8 }}>
                <li>Create template below → click <em>Submit for Approval</em></li>
                <li>Meta reviews within <strong>24–48 hours</strong></li>
                <li>Status turns <span style={{ color:'#16a34a', fontWeight:700 }}>Approved</span> → you can use it in campaigns</li>
                <li>Marketing templates can only be sent to customers who have opted in</li>
              </ol>
              <div style={{ marginTop:'0.5rem', paddingTop:'0.5rem', borderTop:'1px solid #fcd34d' }}>
                ⚠️ <strong>WABA ID required:</strong> Add your WhatsApp Business Account ID in Settings before submitting.
              </div>
            </div>

            <div style={{ display:'flex', gap:'0.4rem', flexWrap:'wrap', marginBottom:'0.85rem' }}>
              {['all','draft','pending','approved','rejected'].map(f => {
                const cnt = f === 'all' ? templates.length : templates.filter(t => t.status === f).length
                const colors: Record<string,string> = { approved:'#16a34a', pending:'#f59e0b', rejected:'#dc2626', draft:'#94a3b8', all:'#2563eb' }
                return (
                  <button key={f} onClick={() => setTemplateFilter(f)}
                    style={{ padding:'0.2rem 0.65rem', borderRadius:'12px', border:`1px solid ${templateFilter===f ? colors[f] : '#e2e8f0'}`, cursor:'pointer', fontSize:'0.72rem',
                      background: templateFilter===f ? colors[f] : '#f8fafc', color: templateFilter===f ? '#fff' : '#475569', fontWeight: templateFilter===f ? 700 : 400 }}>
                    {f.charAt(0).toUpperCase()+f.slice(1)} {cnt > 0 && <span style={{ opacity:0.8 }}>({cnt})</span>}
                  </button>
                )
              })}
            </div>

            <div style={{ display:'flex', flexDirection:'column', gap:'0.75rem' }}>
              {templates.filter(t => templateFilter === 'all' || t.status === templateFilter).map(tpl => {
                const statusColor = tpl.status==='approved' ? '#16a34a' : tpl.status==='pending' ? '#f59e0b' : tpl.status==='rejected' ? '#dc2626' : '#94a3b8'
                const statusBg    = tpl.status==='approved' ? '#dcfce7' : tpl.status==='pending' ? '#fffbeb' : tpl.status==='rejected' ? '#fee2e2' : '#f1f5f9'
                const categoryBg  = tpl.category==='MARKETING' ? '#ede9fe' : tpl.category==='UTILITY' ? '#dbeafe' : '#f0fdf4'
                const categoryColor = tpl.category==='MARKETING' ? '#7c3aed' : tpl.category==='UTILITY' ? '#1d4ed8' : '#16a34a'
                return (
                  <div key={tpl.id} style={{ border:'1px solid #e2e8f0', borderRadius:'10px', padding:'0.85rem 1rem', background:'#fff' }}>
                    <div style={{ display:'flex', alignItems:'flex-start', gap:'0.6rem', marginBottom:'0.5rem', flexWrap:'wrap' }}>
                      <div style={{ flex:1, minWidth:0 }}>
                        <div style={{ fontWeight:700, fontSize:'0.88rem' }}>{tpl.display_name}</div>
                        <div style={{ fontSize:'0.7rem', color:'#64748b', fontFamily:'monospace' }}>{tpl.name}</div>
                      </div>
                      <div style={{ display:'flex', gap:'0.35rem', flexWrap:'wrap', alignItems:'center' }}>
                        <span style={{ background:categoryBg, color:categoryColor, borderRadius:'20px', padding:'0.15rem 0.5rem', fontSize:'0.68rem', fontWeight:700 }}>{tpl.category}</span>
                        <span style={{ background:statusBg, color:statusColor, borderRadius:'20px', padding:'0.15rem 0.5rem', fontSize:'0.68rem', fontWeight:700, textTransform:'capitalize' }}>{tpl.status}</span>
                        {tpl.name === 'staff_task_assigned_v1' && (
                          <span style={{ background:'#e0f2fe', color:'#0369a1', borderRadius:'20px', padding:'0.15rem 0.5rem', fontSize:'0.68rem', fontWeight:700 }}>Task assign</span>
                        )}
                        {tpl.language && tpl.language !== 'en' && <span style={{ background:'#f1f5f9', color:'#475569', borderRadius:'20px', padding:'0.15rem 0.45rem', fontSize:'0.65rem' }}>{tpl.language.toUpperCase()}</span>}
                      </div>
                    </div>
                    <div style={{ fontSize:'0.78rem', color:'#374151', background:'#f8fafc', padding:'0.55rem 0.7rem', borderRadius:'7px', whiteSpace:'pre-wrap', lineHeight:1.55, marginBottom:'0.5rem', borderLeft:'3px solid #e2e8f0' }}>
                      {tpl.body_text}
                    </div>
                    {tpl.buttons && tpl.buttons.length > 0 && (
                      <div style={{ display:'flex', gap:'0.35rem', flexWrap:'wrap', marginBottom:'0.5rem' }}>
                        {tpl.buttons.map((b,i) => (
                          <span key={i} style={{ padding:'0.15rem 0.6rem', border:'1px solid #bfdbfe', borderRadius:'5px', fontSize:'0.68rem', color:'#1d4ed8', background:'#eff6ff' }}>{b.text}</span>
                        ))}
                      </div>
                    )}
                    {tpl.rejection_reason && (
                      <div style={{ fontSize:'0.72rem', color:'#dc2626', background:'#fff1f2', padding:'0.35rem 0.55rem', borderRadius:'6px', marginBottom:'0.45rem' }}>
                        ❌ <strong>Rejected:</strong> {tpl.rejection_reason}
                      </div>
                    )}
                    {tpl.submitted_at && <div style={{ fontSize:'0.68rem', color:'#94a3b8' }}>Submitted: {new Date(tpl.submitted_at).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}{tpl.approved_at ? ` · Approved: ${new Date(tpl.approved_at).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}` : ''}</div>}
                    {tpl.meta_template_id && <div style={{ fontSize:'0.65rem', color:'#94a3b8', fontFamily:'monospace' }}>Meta ID: {tpl.meta_template_id}</div>}
                    <div style={{ display:'flex', gap:'0.4rem', marginTop:'0.6rem', flexWrap:'wrap' }}>
                      {['draft','rejected'].includes(tpl.status) && (
                        <button className="btn btn--ghost btn--sm" style={{ fontSize:'0.72rem' }}
                          onClick={() => {
                            setEditingTemplate(tpl)
                            setTemplateForm({ display_name: tpl.display_name, name: tpl.name, category: tpl.category, language: tpl.language, header_type: tpl.header_type || 'NONE', header_text: tpl.header_text || '', body_text: tpl.body_text, footer_text: tpl.footer_text || '', buttons: JSON.stringify(tpl.buttons || [], null, 2), variable_examples: JSON.stringify(tpl.variable_examples || [], null, 2), campaign_type: tpl.campaign_type || 'service_reminder' })
                            setShowTemplateForm(true)
                          }}>✏️ Edit</button>
                      )}
                      {['draft','rejected'].includes(tpl.status) && (
                        <button className="btn btn--primary btn--sm" style={{ fontSize:'0.72rem' }} disabled={submittingTemplate === tpl.id}
                          onClick={async () => {
                            setSubmittingTemplate(tpl.id)
                            try {
                              const { ok, status, body } = await callTemplateSubmitApi({ action:'submit', template_id:tpl.id })
                              if (!ok) setToast(`❌ ${String(body.error || `Submit failed (${status})`)}`)  
                              else { setToast(`✅ ${String(body.message || 'Template submitted')}`); await loadAll() }
                            } catch (_e) {
                              setToast(`❌ Network error: ${String(_e)}`)
                            } finally {
                              setSubmittingTemplate(null)
                            }
                          }}>
                          {submittingTemplate === tpl.id ? '⏳ Submitting…' : '🚀 Submit for Approval'}
                        </button>
                      )}
                      {['pending'].includes(tpl.status) && (
                        <button className="btn btn--ghost btn--sm" style={{ fontSize:'0.72rem' }}
                          onClick={async () => {
                            try {
                              const { ok, status, body } = await callTemplateSubmitApi({ action:'sync_status', template_id:tpl.id })
                              if (!ok) setToast(`❌ ${String(body.error || `Status check failed (${status})`)}`)  
                              else { setToast(`Status: ${String(body.status || 'unknown')}`); await loadAll() }
                            } catch (_e) {
                              setToast(`❌ Network error: ${String(_e)}`)
                            }
                          }}>🔄 Check Status</button>
                      )}
                      {tpl.status === 'approved' && (
                        <button className="btn btn--ghost btn--sm" style={{ fontSize:'0.72rem', color:'#16a34a', borderColor:'#86efac' }}
                          onClick={() => { setTab('campaigns'); setToast(`✅ Template "${tpl.display_name}" ready — create campaign and select it`) }}>
                          📣 Use in Campaign
                        </button>
                      )}
                      {!['pending'].includes(tpl.status) && (
                        <button className="btn btn--ghost btn--sm" style={{ fontSize:'0.72rem', color:'#dc2626', marginLeft:'auto' }}
                          onClick={async () => {
                            if (!confirm(`Delete template "${tpl.display_name}"?`)) return
                            try {
                              const { ok, status, body } = await callTemplateSubmitApi({ action:'delete', template_id:tpl.id })
                              if (!ok) setToast(`❌ ${String(body.error || `Delete failed (${status})`)}`)  
                              else { setToast('🗑 Template deleted'); await loadAll() }
                            } catch (_e) {
                              setToast(`❌ Network error: ${String(_e)}`)
                            }
                          }}>🗑 Delete</button>
                      )}
                    </div>
                  </div>
                )
              })}
              {templates.filter(t => templateFilter === 'all' || t.status === templateFilter).length === 0 && (
                <div style={{ textAlign:'center', color:'#94a3b8', padding:'2rem', fontSize:'0.85rem' }}>
                  No templates in this view. Click <em>+ Create Template</em> to get started.
                </div>
              )}
            </div>

            {showTemplateForm && (
              <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.5)', zIndex:1000, display:'flex', alignItems:'flex-start', justifyContent:'center', overflowY:'auto', padding:'1.5rem' }}>
                <div style={{ background:'#fff', borderRadius:'12px', padding:'1.5rem', width:'100%', maxWidth:'680px', boxShadow:'0 20px 60px rgba(0,0,0,0.3)', marginTop:'1rem' }}>
                  <div style={{ display:'flex', alignItems:'center', marginBottom:'1rem' }}>
                    <span style={{ fontWeight:800, fontSize:'1rem' }}>{editingTemplate ? '✏️ Edit Template' : '➕ New Template'}</span>
                    <button style={{ marginLeft:'auto', background:'none', border:'none', fontSize:'1.3rem', cursor:'pointer', color:'#94a3b8' }} onClick={() => { setShowTemplateForm(false); setEditingTemplate(null) }}>✕</button>
                  </div>
                  <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'0.75rem', marginBottom:'0.75rem' }}>
                    <label className="field">
                      <span className="label">Display Name *</span>
                      <input className="inp" placeholder="e.g. Service Reminder" value={templateForm.display_name}
                        onChange={e => setTemplateForm(p => ({ ...p, display_name: e.target.value, name: p.name || e.target.value.toLowerCase().replace(/\s+/g,'_').replace(/[^a-z0-9_]/g,'') }))} />
                    </label>
                    <label className="field">
                      <span className="label">Template Name (snake_case) *</span>
                      <input className="inp" placeholder="service_reminder_v1" value={templateForm.name}
                        onChange={e => setTemplateForm(p => ({ ...p, name: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g,'') }))} />
                      <div style={{ fontSize:'0.65rem', color:'#94a3b8' }}>Auto-filled. Lowercase, no spaces. Cannot change after approval.</div>
                    </label>
                    <label className="field">
                      <span className="label">Category *</span>
                      <select className="inp" value={templateForm.category} onChange={e => setTemplateForm(p => ({ ...p, category: e.target.value }))}>
                        <option value="UTILITY">UTILITY (transactional — higher approval rate)</option>
                        <option value="MARKETING">MARKETING (promotional campaigns)</option>
                        <option value="AUTHENTICATION">AUTHENTICATION (OTPs)</option>
                      </select>
                    </label>
                    <label className="field">
                      <span className="label">Language *</span>
                      <select className="inp" value={templateForm.language} onChange={e => setTemplateForm(p => ({ ...p, language: e.target.value }))}>
                        <option value="en">English</option>
                        <option value="hi">Hindi</option>
                        <option value="en_IN">English (India)</option>
                        <option value="mr">Marathi</option>
                        <option value="gu">Gujarati</option>
                      </select>
                    </label>
                    <label className="field">
                      <span className="label">Campaign Type</span>
                      <select className="inp" value={templateForm.campaign_type} onChange={e => setTemplateForm(p => ({ ...p, campaign_type: e.target.value }))}>
                        <option value="service_reminder">Service Reminder</option>
                        <option value="ew_reminder">Extended Warranty Reminder</option>
                        <option value="feedback">Post-Service Feedback</option>
                        <option value="amc_renewal">AMC Renewal</option>
                        <option value="offer">Seasonal Offer</option>
                        <option value="custom">Custom</option>
                      </select>
                    </label>
                    <label className="field">
                      <span className="label">Header</span>
                      <select className="inp" value={templateForm.header_type} onChange={e => setTemplateForm(p => ({ ...p, header_type: e.target.value }))}>
                        <option value="NONE">No Header</option>
                        <option value="TEXT">Text Header</option>
                        <option value="IMAGE">Image (URL)</option>
                        <option value="VIDEO">Video</option>
                        <option value="DOCUMENT">Document</option>
                      </select>
                    </label>
                  </div>
                  {templateForm.header_type === 'TEXT' && (
                    <label className="field" style={{ marginBottom:'0.75rem' }}>
                      <span className="label">Header Text</span>
                      <input className="inp" placeholder="e.g. Service Reminder 🚗" value={templateForm.header_text}
                        onChange={e => setTemplateForm(p => ({ ...p, header_text: e.target.value }))} />
                    </label>
                  )}
                  <label className="field" style={{ marginBottom:'0.75rem' }}>
                    <span className="label">Body Text * (use {'{{1}}'} {'{{2}}'} for variables)</span>
                    <textarea className="inp" rows={5} placeholder="Namaste {{1}}! Your {{2}} is due for service..." value={templateForm.body_text}
                      onChange={e => setTemplateForm(p => ({ ...p, body_text: e.target.value }))}
                      style={{ resize:'vertical', fontFamily:'monospace', fontSize:'0.82rem' }} />
                    <div style={{ fontSize:'0.65rem', color:'#94a3b8' }}>Use {'{{1}}'} {'{{2}}'} {'{{3}}'} etc. for variables. Keep under 1024 chars.</div>
                  </label>
                  <label className="field" style={{ marginBottom:'0.75rem' }}>
                    <span className="label">Footer Text (optional)</span>
                    <input className="inp" placeholder="Reply STOP to opt out." value={templateForm.footer_text}
                      onChange={e => setTemplateForm(p => ({ ...p, footer_text: e.target.value }))} />
                  </label>
                  <label className="field" style={{ marginBottom:'0.75rem' }}>
                    <span className="label">Buttons (JSON array)</span>
                    <textarea className="inp" rows={4} value={templateForm.buttons}
                      onChange={e => setTemplateForm(p => ({ ...p, buttons: e.target.value }))}
                      style={{ fontFamily:'monospace', fontSize:'0.75rem', resize:'vertical' }} />
                    <div style={{ fontSize:'0.65rem', color:'#94a3b8' }}>Types: QUICK_REPLY · URL (needs url field) · PHONE_NUMBER (needs phone field). Max 3 buttons.</div>
                  </label>
                  <label className="field" style={{ marginBottom:'1rem' }}>
                    <span className="label">Variable Examples (JSON — required by Meta)</span>
                    <textarea className="inp" rows={4} value={templateForm.variable_examples}
                      onChange={e => setTemplateForm(p => ({ ...p, variable_examples: e.target.value }))}
                      style={{ fontFamily:'monospace', fontSize:'0.75rem', resize:'vertical' }} />
                    <div style={{ fontSize:'0.65rem', color:'#94a3b8' }}>Provide realistic example values for each {'{{variable}}'}. Meta uses these to review your template.</div>
                  </label>
                  <div style={{ display:'flex', gap:'0.5rem', justifyContent:'flex-end' }}>
                    <button className="btn btn--ghost" onClick={() => { setShowTemplateForm(false); setEditingTemplate(null) }}>Cancel</button>
                    <button className="btn btn--primary" disabled={!templateForm.body_text || !templateForm.name || !templateForm.display_name}
                      onClick={async () => {
                        let parsedButtons = null, parsedExamples = null
                        try { parsedButtons = JSON.parse(templateForm.buttons) } catch { setToast('❌ Buttons JSON is invalid'); return }
                        try { parsedExamples = JSON.parse(templateForm.variable_examples) } catch { setToast('❌ Variable Examples JSON is invalid'); return }
                        const payload = { display_name: templateForm.display_name, name: templateForm.name, category: templateForm.category, language: templateForm.language, status: 'draft', header_type: templateForm.header_type === 'NONE' ? null : templateForm.header_type, header_text: templateForm.header_text || null, body_text: templateForm.body_text, footer_text: templateForm.footer_text || null, buttons: parsedButtons, variable_examples: parsedExamples, campaign_type: templateForm.campaign_type, updated_at: new Date().toISOString() }
                        if (editingTemplate) {
                          const { error } = await supabase.from('wa_templates').update(payload).eq('id', editingTemplate.id)
                          if (error) { setToast(`❌ ${error.message}`); return }
                          setToast('✅ Template updated!')
                        } else {
                          const { error } = await supabase.from('wa_templates').insert([{ ...payload, created_at: new Date().toISOString() }])
                          if (error) { setToast(`❌ ${error.message}`); return }
                          setToast('✅ Template created! Now submit for Meta approval.')
                        }
                        setShowTemplateForm(false); setEditingTemplate(null); await loadAll()
                      }}>
                      💾 {editingTemplate ? 'Save Changes' : 'Save Template'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {tab === 'followups' && (
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '1rem', flexWrap: 'wrap' }}>
              <span style={{ fontWeight: 800, fontSize: '1rem' }}>🔁 Automated Follow-up & Reminders</span>
              <span style={{ fontSize: '0.72rem', background: '#dcfce7', color: '#16a34a', padding: '0.2rem 0.6rem', borderRadius: '12px', fontWeight: 600 }}>Generates 20–40% more bookings</span>
            </div>
            <div style={{ background: 'linear-gradient(135deg,#eff6ff 0%,#dbeafe 100%)', border: '1px solid #bfdbfe', borderRadius: '10px', padding: '0.85rem 1rem', marginBottom: '1rem', fontSize: '0.8rem', color: '#1e40af' }}>
              <strong>How it works:</strong> When you run a campaign, click <em>Enroll in Follow-up</em> — the AI automatically sends Day 1 → Day 3 → Day 7 reminders to customers who haven't booked yet.
            </div>
            <Section title="📝 Message Sequence (Edit Templates)">
              {followupSteps.map(step => (
                <div key={step.id} style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '0.75rem', marginBottom: '0.65rem', background: step.is_active ? '#fff' : '#f8fafc' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', marginBottom: '0.5rem' }}>
                    <span style={{ background: '#2563eb', color: '#fff', borderRadius: '20px', padding: '0.15rem 0.55rem', fontSize: '0.72rem', fontWeight: 700 }}>Day {step.day_offset}</span>
                    {!step.is_active && <span style={{ fontSize: '0.7rem', color: '#94a3b8' }}>DISABLED</span>}
                    <div style={{ marginLeft: 'auto', display: 'flex', gap: '0.4rem' }}>
                      <button className="btn btn--ghost btn--sm" style={{ fontSize: '0.72rem' }} onClick={() => { setEditingStep(step.id); setStepDraft(step.message_template) }}>✏️ Edit</button>
                      <button className="btn btn--ghost btn--sm" style={{ fontSize: '0.72rem', color: step.is_active ? '#ef4444' : '#16a34a' }}
                        onClick={async () => { await supabase.from('wa_followup_steps').update({ is_active: !step.is_active }).eq('id', step.id); await loadAll() }}>
                        {step.is_active ? '⏸ Disable' : '▶ Enable'}
                      </button>
                    </div>
                  </div>
                  {editingStep === step.id ? (
                    <div>
                      <textarea className="inp" rows={4} style={{ fontSize: '0.78rem', fontFamily: 'monospace', width: '100%', resize: 'vertical' }} value={stepDraft} onChange={e => setStepDraft(e.target.value)} />
                      <div style={{ display: 'flex', gap: '0.4rem', marginTop: '0.4rem' }}>
                        <button className="btn btn--primary btn--sm" style={{ fontSize: '0.75rem' }} disabled={savingStep}
                          onClick={async () => { setSavingStep(true); await supabase.from('wa_followup_steps').update({ message_template: stepDraft }).eq('id', step.id); setEditingStep(null); setSavingStep(false); await loadAll() }}>
                          {savingStep ? 'Saving…' : '💾 Save'}
                        </button>
                        <button className="btn btn--ghost btn--sm" style={{ fontSize: '0.75rem' }} onClick={() => setEditingStep(null)}>Cancel</button>
                      </div>
                    </div>
                  ) : (
                    <div style={{ fontSize: '0.77rem', color: '#374151', whiteSpace: 'pre-wrap', background: '#f8fafc', padding: '0.5rem 0.65rem', borderRadius: '6px', lineHeight: 1.5 }}>{step.message_template}</div>
                  )}
                </div>
              ))}
            </Section>
            <Section title="🚀 Enroll Campaign in Follow-up Sequence">
              {campaigns.filter(c => ['Completed','Running'].includes(c.status)).length === 0 ? (
                <p style={{ fontSize: '0.8rem', color: '#94a3b8' }}>No completed campaigns yet.</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  {campaigns.filter(c => ['Completed','Running'].includes(c.status)).map(camp => (
                    <div key={camp.id} style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', padding: '0.6rem 0.75rem', border: '1px solid #e2e8f0', borderRadius: '8px', background: '#fff' }}>
                      <div style={{ flex: 1 }}>
                        <div style={{ fontWeight: 600, fontSize: '0.82rem' }}>{camp.name}</div>
                        <div style={{ fontSize: '0.72rem', color: '#64748b' }}>{camp.sent_count || 0} sent · {camp.booked_count || 0} booked · {camp.status}</div>
                      </div>
                      <button className="btn btn--primary btn--sm" style={{ fontSize: '0.75rem', whiteSpace: 'nowrap' }} disabled={enrollingCamp === camp.id}
                        onClick={async () => {
                          setEnrollingCamp(camp.id)
                          const { data } = await getCachedSession()
                          const res = await fetch('https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/wa-followup-cron', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${data.session?.access_token}` }, body: JSON.stringify({ enroll_campaign_id: camp.id, sequence_id: 1 }) })
                          const result = await res.json()
                          setEnrollingCamp(null)
                          setToast(result.error ? `❌ ${result.error}` : `✅ Enrolled ${result.enrolled || 0} contacts!`)
                          await loadAll()
                        }}>
                        {enrollingCamp === camp.id ? '⏳ Enrolling…' : '🔁 Enroll Follow-ups'}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </Section>
          </div>
        )}

        {/* ══ SETTINGS ══ */}
        {tab === 'settings' && config && (
          <div style={{ maxWidth: '760px' }}>
            <div style={{ display: 'flex', alignItems: 'center', marginBottom: '1rem' }}>
              <span style={{ fontWeight: 800, fontSize: '1rem' }}>⚙️ Agent Settings</span>
              <button className="btn btn--primary btn--sm" style={{ marginLeft: 'auto' }} onClick={saveConfig} disabled={saving}>{saving ? 'Saving…' : '💾 Save Settings'}</button>
            </div>
            <Section title="📱 Meta WhatsApp API">
              <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '8px', padding: '0.75rem 0.9rem', marginBottom: '0.85rem', fontSize: '0.78rem', color: '#1e40af' }}>
                <div style={{ fontWeight: 700, marginBottom: '0.35rem' }}>📋 How to connect Meta WhatsApp</div>
                <div style={{ marginBottom: '0.25rem' }}>1. Go to <strong>Meta Business Suite → WhatsApp → Configuration</strong></div>
                <div style={{ marginBottom: '0.25rem' }}>2. Set Webhook URL to:</div>
                <div style={{ background: '#fff', border: '1px solid #93c5fd', borderRadius: '5px', padding: '0.3rem 0.55rem', fontFamily: 'monospace', fontSize: '0.75rem', marginBottom: '0.35rem', wordBreak: 'break-all', color: '#1e3a8a' }}>https://jmdndcphkmaljhwgzqxq.supabase.co/functions/v1/wa-webhook</div>
                <div style={{ marginBottom: '0.25rem' }}>3. Set Verify Token to the value below</div>
                <div>4. Subscribe to: <strong>messages</strong></div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.65rem' }}>
                <label className="field"><span className="label">Phone Number ID</span><input className="inp" placeholder="From Meta → API Setup" value={config.meta_phone_number_id || ''} onChange={e => setConfig(p => p ? { ...p, meta_phone_number_id: e.target.value } : p)} /></label>
                <label className="field"><span className="label">Permanent Access Token</span><input className="inp" type="password" autoComplete="off" placeholder={savedHint(config.meta_token_saved, 'EAA…')} value={newSecrets.meta_access_token} onChange={e => setNewSecrets(p => ({ ...p, meta_access_token: e.target.value }))} /></label>
                <label className="field" style={{ gridColumn: 'span 2' }}>
                  <span className="label">Webhook Verify Token</span>
                  <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
                    <input className="inp" style={{ flex: 1 }} autoComplete="off" placeholder={savedHint(config.verify_token_saved, 'e.g. techwheels_wa_2026')} value={newSecrets.wa_verify_token} onChange={e => setNewSecrets(p => ({ ...p, wa_verify_token: e.target.value }))} />
                    <button type="button" className="btn btn--ghost btn--sm" onClick={() => { setNewSecrets(p => ({ ...p, wa_verify_token: 'tw_' + crypto.randomUUID().replace(/-/g, '') })) }}>🔀 Generate</button>
                    <button type="button" className="btn btn--ghost btn--sm" onClick={() => { if (!newSecrets.wa_verify_token) { showToast('A saved token cannot be shown. Generate a new one, copy it, then save.'); return } navigator.clipboard.writeText(newSecrets.wa_verify_token); showToast('✅ Copied! Now save the settings.') }}>📋 Copy</button>
                  </div>
                </label>
                <label className="field">
                  <span className="label">Meta Booking Flow ID</span>
                  <input className="inp" placeholder="From Meta Flows (numeric Flow ID)" value={config.meta_booking_flow_id || ''} onChange={e => setConfig(p => p ? { ...p, meta_booking_flow_id: e.target.value } : p)} />
                  <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>If set, campaign booking starts with native WhatsApp Flow form.</div>
                </label>
                <label className="field">
                  <span className="label">Meta Flow CTA Label</span>
                  <input className="inp" placeholder="Book My Service" value={config.meta_booking_flow_cta || ''} onChange={e => setConfig(p => p ? { ...p, meta_booking_flow_cta: e.target.value } : p)} />
                  <div style={{ fontSize: '0.68rem', color: '#94a3b8' }}>Button text shown on the Flow message.</div>
                </label>
              </div>
            </Section>
            <Section title="🧠 OpenAI API (AI Replies)">
              <label className="field"><span className="label">OpenAI API Key</span><input className="inp" type="password" autoComplete="off" placeholder={savedHint(config.openai_key_saved, 'sk-proj-…')} value={newSecrets.openai_api_key} onChange={e => setNewSecrets(p => ({ ...p, openai_api_key: e.target.value }))} /></label>
            </Section>
            <Section title="🤖 Agent Identity">
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.65rem' }}>
                <label className="field"><span className="label">Agent Name</span><input className="inp" placeholder="e.g. Riya" value={config.agent_name} onChange={e => setConfig(p => p ? { ...p, agent_name: e.target.value } : p)} /></label>
                <label className="field"><span className="label">Business Name</span><input className="inp" placeholder="e.g. Techwheels Service" value={config.business_name} onChange={e => setConfig(p => p ? { ...p, business_name: e.target.value } : p)} /></label>
                <label className="field"><span className="label">Working Hours</span><input className="inp" placeholder="Mon-Sat 9AM-6PM" value={config.working_hours} onChange={e => setConfig(p => p ? { ...p, working_hours: e.target.value } : p)} /></label>
                <label className="field"><span className="label">Max AI Turns per Conversation</span><input className="inp" type="number" min={3} max={25} value={config.max_ai_turns} onChange={e => setConfig(p => p ? { ...p, max_ai_turns: parseInt(e.target.value) || 10 } : p)} /></label>
                <label className="field" style={{ gridColumn: 'span 2' }}><span className="label">Available Branches (comma separated)</span><input className="inp" value={(config.available_branches || []).join(', ')} onChange={e => setConfig(p => p ? { ...p, available_branches: e.target.value.split(',').map(s => s.trim()).filter(Boolean) } : p)} /></label>
              </div>
            </Section>
            <Section title="💬 AI System Prompt">
              <textarea className="inp" rows={8} value={config.system_prompt} onChange={e => setConfig(p => p ? { ...p, system_prompt: e.target.value } : p)} style={{ resize: 'vertical', fontFamily: 'monospace', fontSize: '0.8rem', width: '100%', boxSizing: 'border-box' }} />
            </Section>
            <Section title="📨 Message Templates">
              <label className="field"><span className="label">Greeting Message</span><textarea className="inp" rows={3} value={config.greeting_message} onChange={e => setConfig(p => p ? { ...p, greeting_message: e.target.value } : p)} style={{ resize: 'vertical' }} /></label>
              <label className="field" style={{ marginTop: '0.65rem' }}><span className="label">Booking Confirmation Message</span><textarea className="inp" rows={5} value={config.booking_confirm_msg} onChange={e => setConfig(p => p ? { ...p, booking_confirm_msg: e.target.value } : p)} style={{ resize: 'vertical' }} /></label>
              <label className="field" style={{ marginTop: '0.65rem' }}><span className="label">Closing / Thank You Message</span><textarea className="inp" rows={2} value={config.closing_message} onChange={e => setConfig(p => p ? { ...p, closing_message: e.target.value } : p)} style={{ resize: 'vertical' }} /></label>
            </Section>
            <Section title="📋 Staff task WhatsApp (Task Management)">
              {(() => {
                const staffTpl = templates.find(t => t.name === 'staff_task_assigned_v1')
                const staffOn = config.staff_task_notify_enabled !== false
                return (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                    <p style={{ margin: 0, fontSize: '0.78rem', color: '#64748b', lineHeight: 1.5 }}>
                      When a manager creates or reassigns a task, the assignee gets template{' '}
                      <code style={{ fontSize: '0.72rem', background: '#f1f5f9', padding: '0.1rem 0.35rem', borderRadius: 4 }}>staff_task_assigned_v1</code>{' '}
                      if it is <strong>approved</strong> on Meta and Employee Master has their 10-digit mobile.
                    </p>
                    <label className="field" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={staffOn}
                        onChange={e => setConfig(p => p ? { ...p, staff_task_notify_enabled: e.target.checked } : p)}
                      />
                      <span style={{ fontSize: '0.82rem' }}>Enable WhatsApp on task assign / reassign</span>
                    </label>
                    {staffTpl ? (
                      <div style={{ fontSize: '0.78rem', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8, padding: '0.55rem 0.7rem' }}>
                        <div><strong>{staffTpl.display_name}</strong> · status: <span style={{ textTransform: 'capitalize' }}>{staffTpl.status}</span></div>
                        {staffTpl.status !== 'approved' && (
                          <div style={{ marginTop: '0.45rem', color: '#b45309' }}>
                            Open the <button type="button" className="btn btn--ghost btn--sm" style={{ fontSize: '0.72rem', verticalAlign: 'baseline' }} onClick={() => setTab('templates')}>Templates</button> tab → Submit / Sync status.
                          </div>
                        )}
                        {staffTpl.status === 'approved' && (
                          <div style={{ marginTop: '0.35rem', color: '#16a34a' }}>✅ Ready — new tasks will send automatically.</div>
                        )}
                      </div>
                    ) : (
                      <div style={{ fontSize: '0.78rem', color: '#dc2626' }}>Template staff_task_assigned_v1 not found — run DB migration.</div>
                    )}
                  </div>
                )
              })()}
            </Section>
            <Section title="🚨 Escalation & Slot Settings">
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                <label className="field"><span className="label">Daily Slot Capacity</span><input className="inp" type="number" min={1} max={200} value={config.daily_slot_capacity ?? 40} onChange={e => setConfig(p => p ? { ...p, daily_slot_capacity: Number(e.target.value) } : p)} /></label>
                <label className="field"><span className="label">SA WhatsApp Number</span><input className="inp" placeholder="919876543210" value={config.sa_whatsapp_number ?? ''} onChange={e => setConfig(p => p ? { ...p, sa_whatsapp_number: e.target.value } : p)} /></label>
                <label className="field"><span className="label">Escalation Email</span><input className="inp" type="email" value={config.escalation_email ?? ''} onChange={e => setConfig(p => p ? { ...p, escalation_email: e.target.value } : p)} /></label>
                <label className="field"><span className="label">Escalation Phone</span><input className="inp" value={config.escalation_phone ?? ''} onChange={e => setConfig(p => p ? { ...p, escalation_phone: e.target.value } : p)} /></label>
              </div>
              <label className="field" style={{ marginTop: '0.5rem', display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}>
                <input type="checkbox" checked={config.staff_notify_on_escalation ?? true} onChange={e => setConfig(p => p ? { ...p, staff_notify_on_escalation: e.target.checked } : p)} />
                <span style={{ fontSize: '0.82rem' }}>Notify staff (WA + email) when AI escalates a customer</span>
              </label>
            </Section>
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '1rem' }}>
              <button className="btn btn--primary" onClick={saveConfig} disabled={saving}>{saving ? 'Saving…' : '💾 Save All Settings'}</button>
            </div>
          </div>
        )}

        {/* ══ TEST SIMULATOR ══ */}
        {tab === 'test' && (
          <div style={{ maxWidth: '600px' }}>
            <div style={{ display: 'flex', alignItems: 'center', marginBottom: '0.85rem', gap: '0.75rem' }}>
              <span style={{ fontWeight: 800, fontSize: '1rem' }}>🧪 Test AI Agent</span>
            </div>
            <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '8px', padding: '0.65rem 0.85rem', marginBottom: '1rem', fontSize: '0.78rem', color: '#92400e' }}>
              ⚡ This uses the real AI + DB — enter any test phone number. Set your OpenAI key in Settings first.
            </div>
            <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '0.85rem', marginBottom: '0.85rem', display: 'flex', gap: '0.65rem', alignItems: 'flex-end' }}>
              <label className="field" style={{ flex: 1, margin: 0 }}>
                <span className="label">Test Phone Number</span>
                <input className="inp" value={testPhone} onChange={e => setTestPhone(e.target.value.replace(/\D/g, '').slice(0, 10))} placeholder="10-digit mobile" maxLength={10} />
              </label>
              <button className="btn btn--ghost btn--sm" onClick={resetTestConv} disabled={!testConvId}>🔄 Reset</button>
            </div>
            <div style={{ background: '#e5ddd5', borderRadius: '10px', overflow: 'hidden', border: '1px solid #d1d5db', marginBottom: '0.75rem' }}>
              <div style={{ background: '#075e54', color: '#fff', padding: '0.65rem 1rem', display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                <div style={{ width: '34px', height: '34px', borderRadius: '50%', background: '#25D366', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '1rem' }}>🤖</div>
                <div>
                  <div style={{ fontWeight: 700, fontSize: '0.88rem' }}>{config?.agent_name || 'Riya'} — WA AI Agent</div>
                  <div style={{ fontSize: '0.7rem', opacity: 0.8 }}>{testLoading ? 'typing...' : 'online'}</div>
                </div>
              </div>
              <div style={{ height: '350px', overflowY: 'auto', padding: '1rem', display: 'flex', flexDirection: 'column', gap: '0.6rem', background: '#e5ddd5' }}>
                {testChat.length === 0 && <div style={{ textAlign: 'center', color: '#666', fontSize: '0.78rem', padding: '2rem' }}>Start typing to test the AI agent conversation flow</div>}
                {testChat.map((m, i) => (
                  <div key={i} style={{ display: 'flex', justifyContent: m.role === 'user' ? 'flex-end' : 'flex-start' }}>
                    <div style={{ maxWidth: '78%', background: m.role === 'user' ? '#dcf8c6' : '#fff', borderRadius: m.role === 'user' ? '10px 10px 2px 10px' : '10px 10px 10px 2px', padding: '0.5rem 0.75rem', boxShadow: '0 1px 2px rgba(0,0,0,0.12)' }}>
                      {m.role === 'agent' && <div style={{ fontSize: '0.65rem', color: '#075e54', fontWeight: 700, marginBottom: '0.15rem' }}>🤖 {config?.agent_name || 'Riya'}</div>}
                      <div style={{ fontSize: '0.83rem', color: '#1e293b', whiteSpace: 'pre-wrap', lineHeight: 1.45 }}>{m.text}</div>
                      <div style={{ fontSize: '0.6rem', color: '#94a3b8', textAlign: 'right', marginTop: '0.2rem' }}>{m.ts}</div>
                    </div>
                  </div>
                ))}
                {testLoading && (
                  <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
                    <div style={{ background: '#fff', borderRadius: '10px 10px 10px 2px', padding: '0.5rem 0.9rem', boxShadow: '0 1px 2px rgba(0,0,0,0.12)' }}>
                      <div style={{ display: 'flex', gap: '4px', alignItems: 'center', height: '16px' }}>
                        {[0,1,2].map(i => <div key={i} style={{ width: '6px', height: '6px', borderRadius: '50%', background: '#94a3b8' }} />)}
                      </div>
                    </div>
                  </div>
                )}
              </div>
              <div style={{ background: '#f0f0f0', padding: '0.55rem 0.75rem', display: 'flex', gap: '0.5rem', alignItems: 'flex-end' }}>
                <textarea value={testMessage} onChange={e => setTestMessage(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void sendTestMessage() } }}
                  placeholder="Type a message as customer… (Enter to send)" className="inp" rows={2}
                  style={{ flex: 1, resize: 'none', fontSize: '0.85rem', borderRadius: '20px', padding: '0.45rem 0.85rem' }} />
                <button onClick={sendTestMessage} disabled={testLoading || !testMessage.trim()}
                  style={{ width: '40px', height: '40px', borderRadius: '50%', background: testLoading || !testMessage.trim() ? '#94a3b8' : '#25D366', color: '#fff', border: 'none', cursor: 'pointer', fontSize: '1.1rem', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>➤</button>
              </div>
            </div>
            <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '0.75rem' }}>
              <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#475569', marginBottom: '0.5rem' }}>💡 Quick test messages:</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
                {['Hi','Yes, I want to book a service','Next Monday works for me','Morning slot please, Sitapura branch','YES, confirm the booking'].map(msg => (
                  <button key={msg} onClick={() => setTestMessage(msg)}
                    style={{ padding: '0.2rem 0.55rem', background: '#f1f5f9', border: '1px solid #e2e8f0', borderRadius: '12px', fontSize: '0.72rem', color: '#475569', cursor: 'pointer' }}>{msg}</button>
                ))}
              </div>
            </div>
          </div>
        )}

      </div>
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{ background: '#fff', borderRadius: '10px', border: '1px solid #e2e8f0', padding: '1rem 1.1rem', marginBottom: '0.85rem' }}>
      <div style={{ fontWeight: 700, fontSize: '0.85rem', color: '#1e293b', marginBottom: '0.75rem', paddingBottom: '0.5rem', borderBottom: '1px solid #f1f5f9' }}>{title}</div>
      {children}
    </div>
  )
}
