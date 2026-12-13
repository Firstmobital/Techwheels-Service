// Edits made on the 9-step car screen that used to live only in the classic Repair Tracker page.
// Each one writes the same columns, the same way, as the classic page did (through updateRepairCard,
// so the operational-stage write guard and the database triggers still apply).
import { supabase } from '../supabase'
import { AUTODOC_BUCKET } from '../autodocStorage'
import { getCachedUserResponse } from '../session'
import { updateRepairCard, type RepairCard } from './bodyshopRepair'
import { applyExtraDecision, parseApprovedParts, parseExtraApprovals, stripRejectedDoc, type ApprovedPartsPayload } from '../bodyshopCarEditsParse'

export { parseApprovedParts, parseExtraApprovals, rejectedDocReason, stripRejectedDoc } from '../bodyshopCarEditsParse'
export type { ApprovedPart, ExtraPart, ExtraPartStatus } from '../bodyshopCarEditsParse'

/** Documents whose card column is a yes/no "advisor checked" flag (classic page: legacy boolean docs). */
export const FLAG_DOC_KEYS = [
  'doc_claim_form', 'doc_rc', 'doc_rc_back', 'doc_dl', 'doc_dl_back', 'doc_insurance',
  'doc_aadhaar', 'doc_aadhaar_back', 'doc_pan', 'doc_kyc', 'doc_gst', 'doc_company_pan', 'doc_bank_detail',
] as const
export type FlagDocKey = (typeof FLAG_DOC_KEYS)[number]
export type EditableDocKey = FlagDocKey | 'doc_survey_approval' | 'doc_estimate'

async function actor(): Promise<string | null> {
  const res = await getCachedUserResponse()
  return res.data.user?.email || res.data.user?.id || null
}

/**
 * Upload (or replace) one card document: storage + bodyshop_repair_card_documents, as the classic page does.
 * Flag documents are marked checked (a replaced file that was checked goes back to unchecked);
 * the approval copy is sent to the customer app for approval, exactly like the classic Survey tab.
 */
export async function uploadCardDocument(card: RepairCard, docKey: EditableDocKey, file: File): Promise<RepairCard> {
  const { data: dealer } = await supabase.rpc('my_dealer_code')
  const dealerCode = String(dealer ?? '').trim().toUpperCase() || 'TATA_DEFAULT'
  const safeName = (file.name || docKey).replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80)
  const path = `${dealerCode}/service-advisor-bodyshop-docs/${card.id}/${docKey}/${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${safeName}`
  const up = await supabase.storage.from(AUTODOC_BUCKET).upload(path, file, { upsert: false, contentType: file.type || 'application/octet-stream' })
  if (up.error) throw new Error(`Upload failed: ${up.error.message}`)

  const { data: existing } = await supabase.from('bodyshop_repair_card_documents').select('id').eq('repair_card_id', card.id).eq('doc_key', docKey).maybeSingle()
  const by = await actor()
  const { error } = await supabase.from('bodyshop_repair_card_documents').upsert({
    dealer_code: dealerCode,
    repair_card_id: card.id,
    reception_entry_id: card.reception_entry_id,
    reg_number: card.reg_number ? card.reg_number.toUpperCase() : null,
    doc_key: docKey,
    storage_bucket: AUTODOC_BUCKET,
    storage_path: path,
    file_name: file.name,
    content_type: file.type || null,
    file_size_bytes: file.size,
    uploaded_by: by,
    uploaded_at: new Date().toISOString(),
    drive_url: null,
    drive_file_id: null,
  }, { onConflict: 'repair_card_id,doc_key' })
  if (error) throw new Error(`The file was uploaded but could not be saved on the car: ${error.message}`)

  if (docKey === 'doc_survey_approval') {
    return updateRepairCard(card.id, {
      customer_survey_approval_status: 'pending',
      customer_survey_rejection_reason: null,
      customer_survey_decided_at: null,
      doc_survey_approval: false,
    }, { card })
  }
  if ((FLAG_DOC_KEYS as readonly string[]).includes(docKey)) {
    const wasChecked = Boolean((card as unknown as Record<string, unknown>)[docKey])
    return updateRepairCard(card.id, {
      [docKey]: existing && wasChecked ? false : true,
      doc_rejected_keys: stripRejectedDoc(card.doc_rejected_keys, docKey),
    } as Partial<RepairCard>, { card })
  }
  return card
}

/** Advisor check of a flag document: approve, or reject with a reason (customer can upload again). */
export async function decideCardDocument(card: RepairCard, docKey: FlagDocKey, approved: boolean, reason?: string): Promise<RepairCard> {
  if (!approved && (card as unknown as Record<string, unknown>)[docKey]) throw new Error('Once approved, a document cannot be rejected. Upload a new file instead.')
  const rest = stripRejectedDoc(card.doc_rejected_keys, docKey)
  const r = String(reason ?? '').trim()
  return updateRepairCard(card.id, {
    [docKey]: approved,
    doc_rejected_keys: approved ? rest : [...rest, r ? `${docKey}::${r}` : docKey],
  } as Partial<RepairCard>, { card })
}

export type SurveyInput = {
  survey_date: string | null
  surveyor_name: string
  surveyor_contact: string
  survey_status: 'hold' | 'approved' | ''
  survey_hold_reason: string
}

export async function saveSurvey(card: RepairCard, s: SurveyInput): Promise<RepairCard> {
  if (s.survey_status === 'hold' && !s.survey_hold_reason.trim()) throw new Error('Write the hold remark.')
  const by = await actor()
  const now = new Date().toISOString()
  const patch: Partial<RepairCard> = {
    survey_date: s.survey_date || null,
    surveyor_name: s.surveyor_name.trim() || null,
    surveyor_contact: s.surveyor_contact.trim() || null,
    survey_status: s.survey_status || null,
    survey_hold_reason: s.survey_status === 'hold' ? s.survey_hold_reason.trim() : null,
    survay_info_updated_by: by,
    survay_info_updated_at: now,
  }
  if (!card.survay_info_by) patch.survay_info_by = by
  if (!card.survay_info_at) patch.survay_info_at = now
  return updateRepairCard(card.id, patch, { card })
}

/** Send the approval copy to the customer app again (classic "Resend to customer"). */
export async function resendSurveyApproval(card: RepairCard): Promise<RepairCard> {
  return updateRepairCard(card.id, {
    customer_survey_approval_status: 'pending',
    customer_survey_rejection_reason: null,
    customer_survey_decided_at: null,
    doc_survey_approval: false,
    bodyshop_survey_manager_verify_status: null,
    bodyshop_survey_manager_verified_by: null,
    bodyshop_survey_manager_verified_at: null,
    bodyshop_survey_manager_verify_remark: null,
  }, { card })
}

export async function saveApprovedAmount(card: RepairCard, amount: number): Promise<RepairCard> {
  if (!(amount > 0)) throw new Error('Enter the approved amount.')
  return updateRepairCard(card.id, {
    insurance_approved_amount: amount,
    ...(card.insurance_approved_at ? {} : { insurance_approved_at: new Date().toISOString() }),
  }, { card })
}

/** Same JSON the classic "Approved parts" editor saves. */
export async function saveApprovedParts(card: RepairCard, lines: { part_no: string; part_description: string }[]): Promise<RepairCard> {
  const clean = lines.map((l) => ({ part_no: l.part_no.trim(), part_description: l.part_description.trim() })).filter((l) => l.part_no || l.part_description)
  if (!clean.length) throw new Error('Add at least one approved part.')
  if (clean.some((l) => !l.part_no || !l.part_description)) throw new Error('Every part needs a part no. and a description.')
  const by = (await actor()) ?? ''
  const now = new Date().toISOString()
  const prev = new Map(parseApprovedParts(card.approved_parts).parts.map((p) => [`${p.part_no}|${p.part_description}`, p]))
  const payload: ApprovedPartsPayload = {
    version: 1,
    parts: clean.map((l) => prev.get(`${l.part_no}|${l.part_description}`) ?? { ...l, approved_at: now, approved_by: by }),
    finalized_at: now,
    finalized_by: by,
  }
  return updateRepairCard(card.id, { approved_parts: JSON.stringify(payload) }, { card })
}

/**
 * Job card no. and KM reading. With a Reception entry both are saved on Reception (RPC bodyshop_save_reception_jc_km,
 * as the classic page did) and the card follows through trg_sync_bodyshop_card_from_reception.
 */
export async function saveJobCardAndKm(card: RepairCard, change: { jobCardNo?: string; km?: number | null }): Promise<RepairCard> {
  const jc = change.jobCardNo !== undefined ? change.jobCardNo.trim().toUpperCase() : undefined
  if (jc !== undefined && !jc) throw new Error('Enter the job card number.')
  if (jc !== undefined && jc.length < 25) throw new Error('The job card number must be at least 25 characters.')
  if (change.km != null && !(change.km >= 0)) throw new Error('KM reading must be 0 or more.')
  if (card.reception_entry_id) {
    const { data, error } = await supabase.rpc('bodyshop_save_reception_jc_km', {
      p_reception_entry_id: card.reception_entry_id,
      ...(jc !== undefined ? { p_jc_number: jc } : {}),
      ...(change.km !== undefined ? { p_km_reading: change.km } : {}),
    })
    if (error) throw new Error(error.message)
    if (!Array.isArray(data) || !data.length) throw new Error('Not saved: you cannot change this Reception entry.')
    return card
  }
  if (jc === undefined) throw new Error('This car has no Reception entry, so the KM reading cannot be saved.')
  return updateRepairCard(card.id, { job_card_no: jc }, { card })
}

export async function getReceptionKm(receptionEntryId: number | null): Promise<number | null> {
  if (!receptionEntryId) return null
  const { data } = await supabase.from('service_reception_entries').select('km_reading').eq('id', receptionEntryId).maybeSingle()
  return (data as { km_reading: number | null } | null)?.km_reading ?? null
}

export type CustomerDetails = {
  customer_name: string
  customer_phone: string
  insurance_company: string
  insurance_policy_no: string
  insurance_valid_date: string
}

/** Customer and insurer details (classic SA tab "Receiving details"). */
export async function saveCustomerDetails(card: RepairCard, d: CustomerDetails): Promise<RepairCard> {
  const t = (v: string) => v.trim() || null
  return updateRepairCard(card.id, {
    customer_name: t(d.customer_name),
    customer_phone: t(d.customer_phone),
    insurance_company: t(d.insurance_company),
    insurance_policy_no: t(d.insurance_policy_no),
    insurance_valid_date: t(d.insurance_valid_date),
  }, { card })
}

/** Estimate amount (classic Estimation tab). The estimate file is uploaded with uploadCardDocument('doc_estimate'). */
export async function saveEstimate(card: RepairCard, amount: number): Promise<RepairCard> {
  if (!(amount > 0)) throw new Error('Enter the estimate amount.')
  return updateRepairCard(card.id, { estimated_amount: amount, estimation_at: new Date().toISOString(), estimation_by: await actor() }, { card })
}

export async function saveClaimIntimation(card: RepairCard, claimNo: string, intimatedAt?: string | null): Promise<RepairCard> {
  const v = claimNo.trim()
  if (!v) throw new Error('Enter the claim intimation number.')
  const patch: Partial<RepairCard> = { claim_intimation_no: v }
  if (intimatedAt !== undefined) patch.claim_intimated_at = intimatedAt
  const saved = await updateRepairCard(card.id, patch, { card })
  const { data } = await supabase.auth.getUser()
  if (data.user?.id) {
    await supabase.from('audit_logs').insert({
      actor_id: data.user.id,
      action: 'bodyshop_claim_intimation_saved',
      resource_type: 'bodyshop_repair_card',
      resource_id: String(card.id),
      details: { claim_intimation_no: v, source: 'car_screen' },
    })
  }
  return saved
}

export type ReinspectionBy = 'surveyor' | 'floor_incharge' | 'other'

/** Re-inspection done (classic QC/RI fields). Ticks "Re-inspection" in step 7. */
export async function saveReinspection(card: RepairCard, by: ReinspectionBy, name: string, atIso: string): Promise<RepairCard> {
  const who = name.trim() || (by === 'surveyor' ? (card.surveyor_name ?? '').trim() : '')
  if (!who) throw new Error('Write who did the re-inspection.')
  return updateRepairCard(card.id, {
    reinspection_status: 'completed',
    reinspection_type: by,
    reinspection_by: who,
    reinspection_at: atIso,
  }, { card })
}

/** Car photos at receiving (classic "Receiving photos"): storage + bodyshop_intake_vehicle_photos. */
export async function uploadIntakePhotos(card: RepairCard, files: File[]): Promise<number> {
  const { data: dealer } = await supabase.rpc('my_dealer_code')
  const dealerCode = String(dealer ?? '').trim().toUpperCase() || 'TATA_DEFAULT'
  const folder = `${dealerCode}/service-advisor-bodyshop-intake/${card.reception_entry_id ?? `card-${card.id}`}`
  let n = 0
  for (const file of files) {
    const safeName = (file.name || 'photo.jpg').replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80)
    const path = `${folder}/${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${safeName}`
    const up = await supabase.storage.from(AUTODOC_BUCKET).upload(path, file, { upsert: false, contentType: file.type || 'application/octet-stream' })
    if (up.error) throw new Error(`${n} uploaded; then failed: ${up.error.message}`)
    const { error } = await supabase.from('bodyshop_intake_vehicle_photos').insert({
      dealer_code: dealerCode,
      repair_card_id: card.id,
      reception_entry_id: card.reception_entry_id,
      job_card_no: card.job_card_no,
      reg_number: card.reg_number,
      customer_type: card.customer_type,
      storage_bucket: AUTODOC_BUCKET,
      storage_path: path,
      file_name: file.name,
      content_type: file.type || null,
      file_size_bytes: file.size,
    })
    if (error) throw new Error(`${n} uploaded; then failed: ${error.message}`)
    n += 1
  }
  return n
}

/** Approve / reject one extra part, or attach its approval photo. Keeps every other key of the stored JSON. */
export async function decideExtraApproval(card: RepairCard, index: number, change: { status?: 'approved' | 'rejected'; photo?: File }): Promise<RepairCard> {
  const raw = String(card.additional_approval ?? '').trim()
  const target = parseExtraApprovals(raw).parts[index]
  if (!target) throw new Error('Extra part not found.')
  if (parseExtraApprovals(raw).text) throw new Error('This extra approval was written as plain text and cannot be decided here.')
  let photo = target.photo
  if (change.photo) {
    const safe = (change.photo.name || 'approval.jpg').replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80)
    const path = `bodyshop-additional-approval/${card.id}/decision/${Date.now()}_${safe}`
    const up = await supabase.storage.from(AUTODOC_BUCKET).upload(path, change.photo, { upsert: false, contentType: change.photo.type || 'application/octet-stream' })
    if (up.error) throw new Error(`Upload failed: ${up.error.message}`)
    photo = { bucket: AUTODOC_BUCKET, path, name: change.photo.name }
  }
  const next = applyExtraDecision(raw, index, { status: change.status, photo, by: await actor(), now: new Date().toISOString() })
  return updateRepairCard(card.id, { additional_approval: next }, { card })
}
