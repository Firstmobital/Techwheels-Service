// "Receive the car" with claim details (Repair Tracker step 1, DBL-0392): reading, saving, RC details and the insurer's claim form.
import { supabase } from '../supabase'
import { policyFromRc, type ReceiveDetails, type ReceiveInfo, type ReceivePolicy } from '../bodyshopSteps/receiveCar'
import { fetchRcForClaim, printClaimForm } from './claimIntimationForm'

/** The database update DBL-0392 is not there yet: the car page then shows the earlier list. */
export class ReceiveNotInstalled extends Error {}

type Raw = ReceiveInfo & { ok: boolean; error?: string }
type RpcError = { message: string; code?: string }

function read(data: unknown, error: RpcError | null): ReceiveInfo {
  if (error) {
    if (error.code === 'PGRST202' || error.code === '42883') throw new ReceiveNotInstalled(error.message)
    throw new Error(error.message)
  }
  const r = data as Raw | null
  if (!r?.ok) throw new Error(r?.error ?? 'Could not load the car.')
  return r
}

export async function getReceive(cardId: number): Promise<ReceiveInfo> {
  const { data, error } = await supabase.rpc('bodyshop_receive_get', { p_card_id: cardId })
  return read(data, error)
}

export type RcSave = { replace?: boolean; source?: 'rto_idspay' | 'live' | 'manual'; fetched_at?: string | null; rto_idspay_id?: string | null; data: Record<string, unknown> }

export async function saveReceive(cardId: number, change: { details?: ReceiveDetails; rc?: RcSave; policy?: ReceivePolicy }): Promise<ReceiveInfo> {
  const { data, error } = await supabase.rpc('bodyshop_receive_save', {
    p_card_id: cardId, p_details: change.details ?? null, p_rc: change.rc ?? null, p_policy: change.policy ?? null,
  })
  return read(data, error)
}

/** "Fetch details": owner, car and policy from the RC service, saved on the car. */
export async function fetchCarDetails(cardId: number, regNo: string, policy: ReceivePolicy, again: boolean): Promise<ReceiveInfo> {
  const rc = await fetchRcForClaim(regNo, again)
  return saveReceive(cardId, {
    rc: { replace: true, source: rc.source, fetched_at: rc.fetched_at, rto_idspay_id: rc.rto_idspay_id, data: rc.data },
    policy: policyFromRc(rc.data, rc.matched_insurer?.display_name ?? null, policy),
  })
}

/** The insurance company's own form, filled with what is saved. */
export async function printReceiveForm(info: ReceiveInfo): Promise<string> {
  if (!info.application_id) throw new Error('Fill in the details first.')
  return (await printClaimForm(info.application_id)).url
}
