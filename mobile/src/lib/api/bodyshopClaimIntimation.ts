/** Claim intimation mail for Non-TMI cars (DBL-0302, DBL-0393). The web uses the same calls (src/lib/api/bodyshopClaimIntimation.ts). */
import { FunctionsHttpError } from '@supabase/supabase-js'
import { supabase } from '../supabase'
import type { IntimationDetails, IntimationFacts, IntimationReading } from '../bodyshopMail/claimIntimation'

type Answer = { ok?: boolean; error?: string }

export async function getClaimIntimation(cardId: number): Promise<IntimationFacts> {
  const { data, error } = await supabase.rpc('bodyshop_claim_intimation_get', { p_card_id: cardId })
  if (error) throw new Error(error.message)
  const r = data as (IntimationFacts & Answer) | null
  if (!r?.ok) throw new Error(r?.error ?? 'Could not prepare the mail.')
  return r
}

/** Saves the draft; a new insurer address is kept with the insurer for all later cars. */
export async function saveClaimIntimationDraft(cardId: number, details: IntimationDetails, insurerEmails: string[], cc: string[]): Promise<void> {
  const { data, error } = await supabase.rpc('bodyshop_claim_intimation_save', {
    p_card_id: cardId, p_details: details, p_insurer_email: insurerEmails.join(','), p_cc: cc.join(','),
  })
  if (error) throw new Error(error.message)
  const r = data as Answer | null
  if (!r?.ok) throw new Error(r?.error ?? 'Could not save.')
}

async function call<T extends Answer>(body: Record<string, unknown>, broken: string): Promise<T> {
  const { data, error } = await supabase.functions.invoke<T>('bodyshop-claim-intimation', { body })
  if (error) {
    const told = error instanceof FunctionsHttpError ? await (error.context as Response).json().catch(() => null) as Answer | null : null
    throw new Error(told?.error ?? broken)
  }
  if (!data?.ok) throw new Error(data?.error ?? broken)
  return data
}

export async function readClaimDocuments(cardId: number): Promise<IntimationReading> {
  return (await call<Answer & { reading: IntimationReading }>({ action: 'read', card_id: cardId }, 'The documents could not be read. Please type the details.')).reading
}

/** Returns a warning when the mail went out but could not be recorded. */
export async function sendClaimIntimation(cardId: number, previewText: string, seenSentAt: string | null, confirm: boolean): Promise<string | null> {
  const r = await call<Answer & { warning?: string }>(
    { action: 'send', card_id: cardId, preview_text: previewText, seen_sent_at: seenSentAt, confirm },
    'The connection broke, so it is not known whether the mail went out. Close this screen and check the car before sending again.')
  return r.warning ?? null
}
