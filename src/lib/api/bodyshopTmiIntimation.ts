// Claim intimation of TMI cars on the TMI portal by the AI employee (DBL-0311). Rules and state live in the database.
import { supabase } from '../supabase'

export const TMI_DAMAGE = [
  ['front', 'Front'], ['front_left', 'Front left'], ['front_right', 'Front right'], ['rear', 'Rear'], ['rear_left', 'Rear left'], ['rear_right', 'Rear right'], ['roof', 'Roof'],
] as const
export type TmiDetails = {
  accident_date?: string; accident_time?: string; state?: string; city?: string; pincode?: string; place?: string
  description?: string; driver_name?: string; damage?: string[]; loss?: string; third_party?: string
}
export type TmiIntimation = {
  enabled: boolean; login_needed: boolean; browser_taken: boolean; can_edit: boolean
  status: 'to_read' | 'reading' | 'papers' | 'ai_reading' | 'compare' | 'comparing' | 'needs_staff' | 'ready' | 'filing' | 'filed' | 'unsure' | null
  details: TmiDetails; problems: string[]; notes: string[]; claim_no: string | null; filed_at: string | null
}
type Answer = { ok?: boolean; error?: string }

/** null: the database does not have DBL-0311 yet, so nothing is shown. */
export async function getTmiIntimation(cardId: number): Promise<TmiIntimation | null> {
  const { data, error } = await supabase.rpc('bodyshop_tmi_intimation_get', { p_card_id: cardId })
  if (error) {
    if (['PGRST202', '42883'].includes(error.code)) return null
    throw new Error(error.message)
  }
  const r = data as (TmiIntimation & Answer) | null
  if (!r?.ok) throw new Error(r?.error ?? 'Could not load the TMI claim intimation.')
  return r
}

export async function saveTmiIntimation(cardId: number, details: TmiDetails, checkedPortal: boolean): Promise<void> {
  const { data, error } = await supabase.rpc('bodyshop_tmi_intimation_save', { p_card_id: cardId, p_details: details, p_checked: checkedPortal })
  if (error) throw new Error(error.message)
  const r = data as Answer | null
  if (!r?.ok) throw new Error(r?.error ?? 'Could not save.')
}
