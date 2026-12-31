// Edits made on the 9-step car screen that used to live only in the classic Repair Tracker page.
// Each one writes the same columns, the same way, as the classic page did (through updateRepairCard,
// so the operational-stage write guard and the database triggers still apply).
import { supabase } from '../supabase'
import { AUTODOC_BUCKET } from '../autodocStorage'
import { getCachedUserResponse } from '../session'
import { postUniversalDriveWithRetry } from './postUniversalDriveUpload'
import { getRepairCard, updateRepairCard as rawUpdateRepairCard, type RepairCard } from './bodyshopRepair'
import { validateRepairCardPatchForOperationalStage } from '../bodyshopOperationalWriteGuard'
import { explainStageBlock } from '../bodyshopStageBlock'
import { applyExtraDecision, cleanSurveyorEmail, parseApprovedParts, parseExtraApprovals, stripRejectedDoc, type ApprovedPartsPayload } from '../bodyshopCarEditsParse'

export { cleanSurveyorEmail, parseApprovedParts, parseExtraApprovals, rejectedDocReason, stripRejectedDoc } from '../bodyshopCarEditsParse'
export type { ApprovedPart, ExtraPart, ExtraPartStatus } from '../bodyshopCarEditsParse'

/** Documents whose card column is a yes/no "advisor checked" flag (classic page: legacy boolean docs). */
export const FLAG_DOC_KEYS = [
  'doc_claim_form', 'doc_rc', 'doc_rc_back', 'doc_dl', 'doc_dl_back', 'doc_insurance',
  'doc_aadhaar', 'doc_aadhaar_back', 'doc_pan', 'doc_kyc', 'doc_gst', 'doc_company_pan', 'doc_bank_detail',
  'doc_tp_affidavit', 'doc_towing_bill',
] as const
export type FlagDocKey = (typeof FLAG_DOC_KEYS)[number]
export type EditableDocKey = FlagDocKey | 'doc_survey_approval' | 'doc_estimate'

/** Document keys the Drive copy accepts (universal-drive-upload BODYSHOP_DOC_KEYS). */
const DRIVE_DOC_KEYS = new Set([
  'doc_claim_form', 'doc_rc', 'doc_rc_back', 'doc_insurance', 'doc_dl', 'doc_dl_back', 'doc_aadhaar', 'doc_aadhaar_back',
  'doc_pan', 'doc_kyc', 'doc_gst', 'doc_company_pan', 'doc_bank_detail', 'doc_tp_affidavit', 'doc_estimate',
  'doc_survey_approval', 'doc_job_card', 'job_card',
])

type DriveRow = { id: number; doc_key: string; storage_bucket: string | null; storage_path: string | null; file_size_bytes: number | null; drive_url: string | null; reg_number: string | null }

/**
 * Copy a card document to Google Drive (the edge function writes drive_url back on the row), as the classic
 * page did after every upload and when a car was opened. Best effort: a failure leaves the file in storage.
 */
export async function syncCardDocToDrive(row: DriveRow, regNo: string | null): Promise<boolean> {
  if (row.drive_url || !row.storage_path || !DRIVE_DOC_KEYS.has(row.doc_key)) return false
  try {
    const { res, body } = await postUniversalDriveWithRetry({
      resource_type: 'bodyshop_document',
      resource_id: row.id,
      bucket_id: row.storage_bucket || AUTODOC_BUCKET,
      object_name: row.storage_path,
      file_type: row.doc_key === 'job_card' ? 'doc_estimate' : row.doc_key,
      file_size_mb: row.file_size_bytes ? Number((row.file_size_bytes / (1024 * 1024)).toFixed(3)) : undefined,
      registration_no: String(row.reg_number || regNo || '').trim().toUpperCase(),
    }, 35000)
    return res.ok && !body?.error && body?.ok !== false
  } catch {
    return false
  }
}

/** When a car is opened: copy up to `max` of its documents that are not on Drive yet (classic page behaviour). */
export function syncCarDocsToDrive(rows: DriveRow[], regNo: string | null, max = 10): void {
  const todo = rows.filter((r) => !r.drive_url && r.storage_path && DRIVE_DOC_KEYS.has(r.doc_key)).slice(0, max)
  void (async () => {
    for (const r of todo) await syncCardDocToDrive(r, regNo)
  })()
}

/**
 * The file (or part of the change) was saved, but the rest was refused. Callers reload the car and show the
 * message, so the person sees what was kept.
 */
export class SavedButNotFinished extends Error {
  readonly saved = true
}

/** updateRepairCard, with the old-stage refusal put in plain words ("first the system needs …"). */
async function updateRepairCard(id: number, patch: Partial<RepairCard>, opts: { card: RepairCard }): Promise<RepairCard> {
  try {
    return await rawUpdateRepairCard(id, patch, opts)
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e)
    const plain = explainStageBlock(opts.card as unknown as Record<string, unknown>, raw)
    throw new Error(plain ?? raw)
  }
}

/** Dealer of the car's Reception entry (rows keep it so branch users see them); falls back to the user's own. */
async function cardDealerCode(card: RepairCard, own: string): Promise<string> {
  if (!card.reception_entry_id) return own
  const { data } = await supabase.from('service_reception_entries').select('dealer_code').eq('id', card.reception_entry_id).maybeSingle()
  return String((data as { dealer_code?: string | null } | null)?.dealer_code ?? '').trim().toUpperCase() || own
}

async function myDealerCode(): Promise<string> {
  const { data: dealer } = await supabase.rpc('my_dealer_code')
  return String(dealer ?? '').trim().toUpperCase() || 'TATA_DEFAULT'
}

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
  const dealerCode = await myDealerCode()
  const rowDealer = await cardDealerCode(card, dealerCode)
  const safeName = (file.name || docKey).replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80)
  const path = `${dealerCode}/service-advisor-bodyshop-docs/${card.id}/${docKey}/${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${safeName}`
  const up = await supabase.storage.from(AUTODOC_BUCKET).upload(path, file, { upsert: false, contentType: file.type || 'application/octet-stream' })
  if (up.error) throw new Error(`Upload failed: ${up.error.message}`)

  const { data: existing } = await supabase.from('bodyshop_repair_card_documents').select('id').eq('repair_card_id', card.id).eq('doc_key', docKey).maybeSingle()
  const by = await actor()
  const { data: saved, error } = await supabase.from('bodyshop_repair_card_documents').upsert({
    dealer_code: rowDealer,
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
    .select('id, doc_key, storage_bucket, storage_path, file_size_bytes, drive_url, reg_number')
    .single()
  if (error || !saved) throw new Error(`The file was uploaded but could not be saved on the car: ${error?.message ?? 'no row returned'}`)
  void syncCardDocToDrive(saved as DriveRow, card.reg_number)

  let patch: Partial<RepairCard> | null = null
  if (docKey === 'doc_survey_approval') {
    patch = {
      customer_survey_approval_status: 'pending',
      customer_survey_rejection_reason: null,
      customer_survey_decided_at: null,
      doc_survey_approval: false,
    }
  } else if ((FLAG_DOC_KEYS as readonly string[]).includes(docKey)) {
    // Classic rule: a first upload by the advisor counts as checked; a new file over an existing one
    // (approved, rejected or waiting) needs a fresh check.
    patch = {
      [docKey]: existing ? false : true,
      doc_rejected_keys: stripRejectedDoc(card.doc_rejected_keys, docKey),
    } as Partial<RepairCard>
  }
  if (!patch) return card
  const guard = validateRepairCardPatchForOperationalStage(card, patch)
  try {
    if (!guard.ok) throw new Error(guard.message)
    return await updateRepairCard(card.id, patch, { card })
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e)
    const plain = explainStageBlock(card as unknown as Record<string, unknown>, raw) ?? raw
    throw new SavedButNotFinished(
      `The file is saved on the car, but it cannot be ${docKey === 'doc_survey_approval' ? 'sent to the customer' : 'ticked'} yet. ${plain.replace(/^Not saved yet: f/, 'F')}`
      + (docKey === 'doc_survey_approval' ? '' : ' Then press Approve for it under Documents.'),
    )
  }
}

/** Advisor check of a flag document: approve, or reject with a reason (customer can upload again). */
export async function decideCardDocument(stale: RepairCard, docKey: FlagDocKey, approved: boolean, reason?: string): Promise<RepairCard> {
  // Re-read: doc_rejected_keys is rewritten whole, and the customer app may have changed it meanwhile.
  const card = await getRepairCard(stale.id)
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
  /** DBL-0300: blank saves as null */
  surveyor_email: string
  survey_status: 'hold' | 'approved' | ''
  survey_hold_reason: string
}

export async function saveSurvey(card: RepairCard, s: SurveyInput): Promise<RepairCard> {
  if (s.survey_status === 'hold' && !s.survey_hold_reason.trim()) throw new Error('Write the hold remark.')
  const email = cleanSurveyorEmail(s.surveyor_email)
  const by = await actor()
  const now = new Date().toISOString()
  const patch: Partial<RepairCard> = {
    survey_date: s.survey_date || null,
    surveyor_name: s.surveyor_name.trim() || null,
    surveyor_contact: s.surveyor_contact.trim() || null,
    surveyor_email: email,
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

/**
 * Admin only (DBL-0235): mark the approval copy approved on the customer's behalf when the customer does not
 * approve it in the customer app. The database checks the admin role and records who, when and why.
 */
export async function bypassCustomerSurveyApproval(card: RepairCard, reason: string): Promise<void> {
  const why = reason.trim()
  if (why.length < 5) throw new Error('Write why you are bypassing the customer approval.')
  const { data, error } = await supabase.rpc('bodyshop_admin_bypass_customer_survey_approval', { p_card_id: card.id, p_reason: why })
  if (error) throw new Error(error.message)
  const r = (data ?? {}) as { ok?: boolean; error?: string }
  if (!r.ok) throw new Error(r.error || 'Could not bypass the customer approval.')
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
  /** Policy type: decides who intimates the claim; '' = not set. */
  insurance_type: '' | 'TMI' | 'Non-TMI'
}

/**
 * Insurer details (classic SA tab). Customer name and phone come from Reception: the Reception sync trigger
 * overwrites them on the card, so they are not written here.
 */
export async function saveCustomerDetails(card: RepairCard, d: CustomerDetails): Promise<RepairCard> {
  const t = (v: string) => v.trim() || null
  return updateRepairCard(card.id, {
    insurance_company: t(d.insurance_company),
    insurance_policy_no: t(d.insurance_policy_no),
    insurance_valid_date: t(d.insurance_valid_date),
    insurance_type: d.insurance_type || null,
  }, { card })
}

/**
 * Estimate amount (classic Estimation tab). The estimate file is uploaded with uploadCardDocument('doc_estimate').
 * The 9 steps have no separate EDP approval of the estimate, but the database's old stage 7 still waits for
 * estimation_approved_by (claim, survey and floor saves are refused until it is set). So the person who saves
 * the estimate is recorded as approving it, in a second save once the estimate is in.
 */
export async function saveEstimate(card: RepairCard, amount: number): Promise<RepairCard> {
  if (!(amount > 0)) throw new Error('Enter the estimate amount.')
  const saved = await updateRepairCard(card.id, { estimated_amount: amount, estimation_at: new Date().toISOString(), estimation_by: await actor() }, { card })
  if (String(saved.estimation_approved_by ?? '').trim()) return saved
  try {
    return await approveEstimate(saved)
  } catch {
    return saved // approval can be pressed later ("Approve estimate")
  }
}

/** Classic "Approve estimation" (old stage 7). */
export async function approveEstimate(card: RepairCard): Promise<RepairCard> {
  if (!(Number(card.estimated_amount ?? 0) > 0)) throw new Error('Save the estimate amount first.')
  const by = await actor()
  if (!by) throw new Error('Sign in again.')
  return updateRepairCard(card.id, { estimation_approved_by: by }, { card })
}

export type BodyshopFloorName = 'Floor 2' | 'Floor 3'

/**
 * Send the car to Floor 2 or Floor 3 (classic "Send to Floor"). The Floor page lists only cars with a floor.
 * Insurance: the survey must be done and the customer must have approved the approval copy.
 * Cash / FOC have no survey, but the old stage 9 still waits for a survey date and status, so those are
 * filled in (today, approved) first when empty.
 */
export async function sendToFloor(card: RepairCard, floor: BodyshopFloorName, paymentType: 'insurance' | 'cash' | 'foc' | null): Promise<RepairCard> {
  if ((card.bodyshop_floor ?? '') === floor) throw new Error(`The car is already on ${floor}.`)
  const by = await actor()
  const now = new Date().toISOString()
  let cur = card
  const insurance = paymentType !== 'cash' && paymentType !== 'foc'
  const status = String(cur.survey_status ?? '').trim().toLowerCase()
  if (insurance) {
    if (String(cur.customer_survey_approval_status ?? '').toLowerCase() !== 'approved') {
      throw new Error('The customer has not approved the approval copy in the customer app yet.')
    }
    if (!cur.survey_date) throw new Error('Enter the survey date first.')
    if (status !== 'approved' && status !== 'hold') throw new Error('Set the survey status (approved or hold) first.')
    if (status === 'hold' && !String(cur.survey_hold_reason ?? '').trim()) throw new Error('Write the survey hold remark first.')
  } else if (!cur.survey_date || (status !== 'approved' && status !== 'hold')) {
    cur = await updateRepairCard(cur.id, {
      survey_date: cur.survey_date || now.slice(0, 10),
      survey_status: status === 'hold' || status === 'approved' ? status : 'approved',
      survay_info_updated_by: by,
      survay_info_updated_at: now,
      ...(cur.survay_info_by ? {} : { survay_info_by: by }),
      ...(cur.survay_info_at ? {} : { survay_info_at: now }),
    }, { card: cur })
  }
  const wasOn = ['floor 2', 'floor 3'].includes(String(cur.bodyshop_floor ?? '').trim().toLowerCase())
  return updateRepairCard(cur.id, {
    bodyshop_floor: floor,
    ...(!wasOn && !String(cur.bodyshop_floor_since_at ?? '').trim() ? { bodyshop_floor_since_at: now } : {}),
  }, { card: cur })
}

/** intimatedAt: undefined keeps the stored time, null clears it. */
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

/** Re-inspection done (classic QC/RI fields). Ticks "Re-inspection" in step 6. */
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

/**
 * Final labour amount from the customer and from the insurance (DBL-0373), 0 if none, before GST. In step 6 together with
 * "Parts entry done" (both are needed to leave it); on a cash car in step 7, with partsEntryDone null.
 */
export async function saveFinalLabour(card: RepairCard, partsEntryDone: boolean | null, customer: number, insurance: number): Promise<RepairCard> {
  if (![customer, insurance].every((n) => Number.isFinite(n) && n >= 0)) throw new Error('Enter the final labour amount from the customer and from the insurance (0 if none).')
  const total = Math.round((customer + insurance) * 100) / 100
  let { data, error } = await supabase.rpc('bodyshop_save_final_labour', {
    p_card_id: card.id,
    p_customer_amount: customer,
    p_insurance_amount: insurance,
    p_parts_entry_done: partsEntryDone,
  })
  if (error?.code === 'PGRST202' && partsEntryDone !== null) {
    // database update DBL-0373 not applied yet: only the total can be kept
    ;({ data, error } = await supabase.rpc('bodyshop_save_reinspection_extras', { p_card_id: card.id, p_parts_entry_done: partsEntryDone, p_final_labour_amount: total }))
  }
  if (error) throw new Error(error.message)
  const r = (data ?? {}) as { ok?: boolean; error?: string }
  if (!r.ok) throw new Error(r.error || 'Could not save the re-inspection details.')
  return { ...card, reinspection_parts_entry_done: partsEntryDone ?? card.reinspection_parts_entry_done, reinspection_final_labour_amount: total, final_labour_customer_amount: customer, final_labour_insurance_amount: insurance }
}

/** Car photos at receiving (classic "Receiving photos"): storage + bodyshop_intake_vehicle_photos. */
export async function uploadIntakePhotos(card: RepairCard, files: File[]): Promise<number> {
  if (!card.reception_entry_id) throw new Error('This car has no Reception entry, so its photos cannot be saved. Open it from Reception first.')
  if (files.length > 20) throw new Error('Upload at most 20 photos at a time.')
  const dealerCode = await myDealerCode()
  const rowDealer = await cardDealerCode(card, dealerCode)
  const folder = `${dealerCode}/service-advisor-bodyshop-intake/${card.reception_entry_id}`
  const by = await actor()
  let n = 0
  for (const file of files) {
    const safeName = (file.name || 'photo.jpg').replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80)
    const path = `${folder}/${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${safeName}`
    const up = await supabase.storage.from(AUTODOC_BUCKET).upload(path, file, { upsert: false, contentType: file.type || 'application/octet-stream' })
    if (up.error) throw new Error(`${n} uploaded; then failed: ${up.error.message}`)
    const { data: ph, error } = await supabase.from('bodyshop_intake_vehicle_photos').insert({
      dealer_code: rowDealer,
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
      uploaded_by: by || 'system',
      uploaded_at: new Date().toISOString(),
    }).select('id').single()
    if (error || !ph) throw new Error(`${n} uploaded; then failed: ${error?.message ?? 'no row returned'}`)
    // Drive copy, as the classic page did (the edge function writes drive_url back). Best effort.
    void postUniversalDriveWithRetry({
      resource_type: 'bodyshop_intake_photo',
      resource_id: (ph as { id: number }).id,
      bucket_id: AUTODOC_BUCKET,
      object_name: path,
      file_type: 'intake_photo',
      file_size_mb: Number((file.size / (1024 * 1024)).toFixed(3)),
      registration_no: String(card.reg_number ?? '').trim().toUpperCase(),
    }).catch(() => undefined)
    n += 1
  }
  return n
}

/** Approve / reject one extra part, or attach its approval photo. Keeps every other key of the stored JSON. */
export async function decideExtraApproval(stale: RepairCard, index: number, change: { status?: 'approved' | 'rejected'; photo?: File }): Promise<RepairCard> {
  // Re-read: the floor page and the app also write additional_approval, and the whole JSON is saved back.
  const card = await getRepairCard(stale.id)
  const raw = String(card.additional_approval ?? '').trim()
  const target = parseExtraApprovals(raw).parts[index]
  if (!target) throw new Error('Extra part not found.')
  if (parseExtraApprovals(raw).text) throw new Error('This extra approval was written as plain text and cannot be decided here.')
  let photo = target.photo
  if (change.photo) {
    const safe = (change.photo.name || 'approval.jpg').replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80)
    // Storage only accepts a non-admin upload under the user's own dealer folder.
    const dealerCode = await myDealerCode()
    const path = `${dealerCode}/bodyshop-additional-approval/${card.id}/decision/${Date.now()}_${safe}`
    const up = await supabase.storage.from(AUTODOC_BUCKET).upload(path, change.photo, { upsert: false, contentType: change.photo.type || 'application/octet-stream' })
    if (up.error) throw new Error(`Upload failed: ${up.error.message}`)
    photo = { bucket: AUTODOC_BUCKET, path, name: change.photo.name }
    // Classic page: also a photo row and a Drive copy, so the insurer evidence is in the car's Drive folder.
    const { data: ph } = await supabase.from('bodyshop_intake_vehicle_photos').insert({
      dealer_code: await cardDealerCode(card, dealerCode),
      repair_card_id: card.id,
      reception_entry_id: card.reception_entry_id,
      job_card_no: card.job_card_no,
      reg_number: card.reg_number,
      customer_type: card.customer_type,
      storage_bucket: AUTODOC_BUCKET,
      storage_path: path,
      file_name: change.photo.name,
      content_type: change.photo.type || null,
      file_size_bytes: change.photo.size,
      uploaded_by: (await actor()) || 'system',
      uploaded_at: new Date().toISOString(),
    }).select('id').maybeSingle()
    if (ph) {
      void postUniversalDriveWithRetry({
        resource_type: 'bodyshop_intake_photo',
        resource_id: (ph as { id: number }).id,
        bucket_id: AUTODOC_BUCKET,
        object_name: path,
        file_type: 'additional_approval_approval_photo',
        file_size_mb: Number((change.photo.size / (1024 * 1024)).toFixed(3)),
        registration_no: String(card.reg_number ?? '').trim().toUpperCase(),
      }).catch(() => undefined)
    }
  }
  const next = applyExtraDecision(raw, index, { status: change.status, photo, by: await actor(), now: new Date().toISOString() })
  return updateRepairCard(card.id, { additional_approval: next }, { card })
}
