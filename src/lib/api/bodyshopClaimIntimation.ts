// Claim intimation mail to the insurance company for Non-TMI cars (DBL-0302). The details are saved by the database;
// the edge function bodyshop-claim-intimation reads the documents and sends the mail from the workshop's Gmail.
import { supabase } from '../supabase'
import { getSupabaseBaseUrl } from '../env'
import { getCachedSession } from '../session'
import type { IntimationDetails, IntimationFacts, IntimationReading, IntimationWorkshop } from '../bodyshopSteps'

type Answer = { ok?: boolean; error?: string }

function message(error: { message: string; code?: string }): string {
  return error.code === 'PGRST202' || error.code === '42883' || error.code === 'PGRST205' || error.code === '42P01'
    ? 'The claim intimation needs the latest database update (DBL-0302).' : error.message
}

export async function getClaimIntimation(cardId: number): Promise<IntimationFacts> {
  const { data, error } = await supabase.rpc('bodyshop_claim_intimation_get', { p_card_id: cardId })
  if (error) throw new Error(message(error))
  const r = data as (IntimationFacts & Answer) | null
  if (!r?.ok) throw new Error(r?.error ?? 'Could not prepare the mail.')
  return r
}

/** Saves the draft; a new insurer address is kept with the insurer for all later cars. */
export async function saveClaimIntimationDraft(cardId: number, details: IntimationDetails, insurerEmails: string[], cc: string[]): Promise<void> {
  const { data, error } = await supabase.rpc('bodyshop_claim_intimation_save', {
    p_card_id: cardId, p_details: details, p_insurer_email: insurerEmails.join(','), p_cc: cc.join(','),
  })
  if (error) throw new Error(message(error))
  const r = data as Answer | null
  if (!r?.ok) throw new Error(r?.error ?? 'Could not save.')
}

async function call<T extends Answer>(body: Record<string, unknown>, broken: string): Promise<T> {
  const session = (await getCachedSession()).data.session
  if (!session?.access_token) throw new Error('Session expired. Please log in again.')
  let res: Response
  try {
    res = await fetch(`${getSupabaseBaseUrl()}/functions/v1/bodyshop-claim-intimation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify(body),
    })
  } catch {
    throw new Error(broken)
  }
  const r = (await res.json().catch(() => null)) as T | null
  if (!r?.ok) throw new Error(r?.error ?? (res.status >= 500 ? broken : `The mail service answered ${res.status}.`))
  return r
}

export async function readClaimDocuments(cardId: number): Promise<IntimationReading> {
  return (await call<Answer & { reading: IntimationReading }>({ action: 'read', card_id: cardId }, 'The documents could not be read. Please type the details.')).reading
}

/** Returns a warning when the mail went out but could not be recorded. */
export async function sendClaimIntimation(cardId: number, previewText: string, seenSentAt: string | null, confirm: boolean): Promise<string | null> {
  const r = await call<Answer & { warning?: string }>(
    { action: 'send', card_id: cardId, preview_text: previewText, seen_sent_at: seenSentAt, confirm },
    'The connection broke, so it is not known whether the mail went out. Close this window and check the car before sending again.')
  return r.warning ?? null
}

// ── answers of the insurer (DBL-0306) ───────────────────────────────────────
export type ClaimReplyField = 'claim_no' | 'surveyor_name' | 'surveyor_contact' | 'surveyor_email'
export type ClaimReplyRow = {
  id: number; from_address: string | null; subject: string | null; received_at: string | null; status: 'waiting' | 'done' | 'failed'
  filled: { field: ClaimReplyField; value: string; old: string | null }[]
  not_filled: { field: ClaimReplyField; value: string; why: 'other' | 'check' | 'sender' | 'closed' }[]
}

export async function listClaimReplies(cardId: number): Promise<ClaimReplyRow[]> {
  const { data, error } = await supabase.from('bodyshop_claim_replies')
    .select('id, from_address, subject, received_at, status, filled, not_filled').eq('repair_card_id', cardId).order('received_at', { ascending: false })
  if (error) throw new Error(message(error))
  return (data ?? []) as ClaimReplyRow[]
}

// ── workshop details per branch (Settings) ──────────────────────────────────
export type WorkshopForm = Record<Exclude<keyof IntimationWorkshop, 'intimation_cc'>, string> & { intimation_cc: string }

export async function listWorkshops(): Promise<{ branches: string[]; rows: IntimationWorkshop[] }> {
  const [w, b] = await Promise.all([
    supabase.from('bodyshop_workshop_settings')
      .select('branch, workshop_name, address, city, state, pincode, landmark, contact_name, contact_mobile, alternate_mobile, email, intimation_cc, intimator_name, intimator_mobile').order('branch'),
    supabase.from('service_branches').select('name').order('name'),
  ])
  if (w.error) throw new Error(message(w.error))
  const rows = (w.data ?? []) as IntimationWorkshop[]
  const branches = [...rows.map((r) => r.branch)]
  for (const x of (b.data ?? []) as { name: string | null }[]) {
    const n = (x.name ?? '').trim()
    if (n && !branches.some((y) => y.toLowerCase() === n.toLowerCase())) branches.push(n)
  }
  return { branches, rows }
}

export async function saveWorkshop(f: WorkshopForm): Promise<void> {
  const { branch, ...rest } = f
  const { data, error } = await supabase.rpc('bodyshop_save_workshop_settings', { p_branch: branch, p: rest })
  if (error) throw new Error(message(error))
  const r = data as Answer | null
  if (!r?.ok) throw new Error(r?.error ?? 'Could not save.')
}
