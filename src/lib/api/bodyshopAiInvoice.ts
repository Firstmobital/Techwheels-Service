// The invoice made by the AI employee (DBL-0372). docs/ai-os-platform/BODYSHOP_INVOICE_EMPLOYEE.md
import { supabase } from '../supabase'

export type AiInvoice = {
  status: 'waiting' | 'queued' | 'working' | 'needs_staff' | 'checked' | 'done' | 'manual'
  message: string | null
  question: { key: string; question: string; choices?: string[] } | null
  steps: { at: string; step: string; detail: string }[]
  next_check_at: string | null
  updated_at: string
}

/** null = nothing yet, or the AI invoice is not installed. `on` = switched on. */
export async function getAiInvoice(cardId: number): Promise<{ on: boolean; row: AiInvoice | null }> {
  const [s, r] = await Promise.all([
    supabase.from('bodyshop_ai_invoice_settings').select('enabled').eq('id', 1).maybeSingle(),
    supabase.from('bodyshop_ai_invoices').select('status, message, question, steps, next_check_at, updated_at').eq('repair_card_id', cardId).maybeSingle(),
  ])
  return { on: !s.error && s.data?.enabled === true, row: r.error ? null : (r.data as AiInvoice | null) }
}

export async function aiInvoiceAct(cardId: number, action: 'start' | 'answer' | 'manual', answer?: string): Promise<void> {
  const { data, error } = await supabase.rpc('bodyshop_ai_invoice_act', { p_card_id: cardId, p_action: action, p_answer: answer ?? null })
  if (error) throw new Error(error.message)
  const r = (data ?? {}) as { ok?: boolean; error?: string }
  if (!r.ok) throw new Error(r.error || 'This did not work. Please try again.')
}
