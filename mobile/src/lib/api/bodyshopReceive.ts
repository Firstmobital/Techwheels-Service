/** "Receive the car" with claim details (Repair Tracker step 1, DBL-0392). The web uses the same calls (src/lib/api/bodyshopReceive.ts). */
import { FunctionsHttpError } from '@supabase/supabase-js'
import { supabase } from '../supabase'
import { policyFromRc, type PaperFound, type ReceiveDetails, type ReceiveInfo, type ReceivePolicy } from '../bodyshopSteps/receiveCar'
import { fetchRcForClaim, printClaimForm, transcribeAccidentVoice } from './claimIntimationForm'

function read(data: unknown, error: { message: string; code?: string } | null): ReceiveInfo {
  if (error?.code === 'PGRST202' || error?.code === '42883') throw new Error('The new form is not switched on in the database yet. Please use the web for now.')
  if (error) throw new Error(error.message)
  const r = data as (ReceiveInfo & { ok: boolean; error?: string }) | null
  if (!r?.ok) throw new Error(r?.error ?? 'Could not load the car.')
  return r
}

export async function getReceive(cardId: number): Promise<ReceiveInfo> {
  const { data, error } = await supabase.rpc('bodyshop_receive_get', { p_card_id: cardId })
  return read(data, error)
}

export async function saveReceive(
  cardId: number,
  change: { details?: ReceiveDetails; rc?: { replace?: boolean; source?: string; fetched_at?: string | null; rto_idspay_id?: string | null; data: Record<string, unknown> }; policy?: ReceivePolicy },
): Promise<ReceiveInfo> {
  const { data, error } = await supabase.rpc('bodyshop_receive_save', {
    p_card_id: cardId, p_details: change.details ?? null, p_rc: change.rc ?? null, p_policy: change.policy ?? null,
  })
  return read(data, error)
}

/** "Fetch details": owner, car and policy from the RC service, saved on the car. */
export async function fetchCarDetails(cardId: number, regNo: string, policy: ReceivePolicy, again: boolean): Promise<ReceiveInfo> {
  const rc = await fetchRcForClaim({ mode: 'staff' }, regNo, again)
  return saveReceive(cardId, {
    rc: { replace: true, source: rc.source, fetched_at: rc.fetched_at, rto_idspay_id: rc.rto_idspay_id, data: rc.data },
    policy: policyFromRc(rc.data, rc.matched_insurer?.display_name ?? null, policy),
  })
}

/** The insurance company's own form, filled with what is saved. */
export async function printReceiveForm(info: ReceiveInfo): Promise<{ url: string; file_name: string }> {
  if (!info.application_id) throw new Error('Fill in the details first.')
  return printClaimForm({ mode: 'staff' }, info.application_id)
}

export async function voiceToText(base64: string, isVideo: boolean, details: ReceiveDetails): Promise<string> {
  const r = await transcribeAccidentVoice({ mode: 'staff' }, {
    audio_base64: base64,
    mime_type: isVideo ? 'video/mp4' : 'audio/mp4',
    file_name: isVideo ? 'accident.mp4' : 'accident.m4a',
    damaged_parts: Array.isArray(details.damaged_parts) ? details.damaged_parts : [],
    accident_place: String(details.accident_place ?? ''),
  })
  return r.polished_cause
}

/** Details from the photo of a licence or PAN card that is saved on the car (they are not saved by this). */
export async function readPaper(cardId: number, docKey: string): Promise<PaperFound> {
  const { data, error } = await supabase.functions.invoke<{ ok: boolean; found?: PaperFound; error?: string }>('bodyshop-paper-read', { body: { repair_card_id: cardId, doc_key: docKey } })
  if (error) {
    const told = error instanceof FunctionsHttpError ? await (error.context as Response).json().catch(() => null) as { error?: string } | null : null
    throw new Error(told?.error ?? 'The photo could not be read. Check the internet and try again.')
  }
  if (!data?.ok || !data.found) throw new Error(data?.error ?? 'The photo could not be read.')
  return data.found
}
