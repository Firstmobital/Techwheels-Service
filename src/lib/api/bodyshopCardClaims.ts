import { supabase } from '../supabase'

export interface CardClaims {
  /** Second claim numbers saved on this file. */
  second: string[]
  /** Every claim no. of the car: files, insurer mails and the insurance portal list. */
  car: {
    claim_no: string
    insurer: string | null
    first_mail: string | null
    loss_date: string | null
    files: { id: number; job_card_no: string | null; second: boolean }[]
  }[]
}

/** null: this user may not see the file's claims. */
export async function getCardClaims(cardId: number): Promise<CardClaims | null> {
  const { data, error } = await supabase.rpc('bodyshop_card_claims', { p_repair_card_id: cardId })
  if (error) throw new Error(error.message)
  return (data as CardClaims | null) ?? null
}
