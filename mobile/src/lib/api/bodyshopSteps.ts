/**
 * Repair Tracker (9 steps) — app calls. Server side: supabase/migrations/20261217100000 (steps, gates, holds)
 * and 20261217130000 (floor jobs). All checks (permissions, gates, owner) happen in the database.
 */
import * as FileSystem from 'expo-file-system/legacy'
import { supabase } from '../supabase'
import { AUTODOC_BUCKET } from '../autodocStorage'
import { postUniversalDriveWithRetry } from './postUniversalDriveUpload'
import { uploadBodyshopRepairCardDocument } from './bodyshopRepairDocumentUpload'
import {
  intakeFileName,
  legacyCustomerType,
  normaliseJobCardNo,
  type CustomerGroup,
  type MissingItem,
  type MyFloorJob,
  type PaymentType,
  type StepStatus,
} from '../bodyshopSteps/appSteps'
import { withoutRejected, type PaperFile } from '../bodyshopSteps/receivePapers'

export type StepResult = { ok: boolean; error?: string; missing?: MissingItem[] }

export type ChecklistItem = MissingItem & { hint: string; auto: boolean; done: boolean }

export type StepTiming = {
  step: number
  limit_minutes: number
  used_minutes: number
  on_hold: boolean
  status: StepStatus | null
  day_minutes: number
}

export type ReceiveCard = {
  id: number
  reception_entry_id: number | null
  job_card_no: string | null
  reg_number: string | null
  customer_name: string | null
  customer_phone: string | null
  sa_name: string | null
  step: number | null
  payment_type: PaymentType | null
  customer_group: CustomerGroup | null
  customer_type: string | null
  promised_delivery_at: string | null
  overall_status: string | null
  doc_claim_form: boolean | null
  doc_rc: boolean | null
  doc_dl: boolean | null
  doc_insurance: boolean | null
  branch: string | null
}

const CARD_COLUMNS =
  'id, reception_entry_id, job_card_no, reg_number, customer_name, customer_phone, sa_name, step, payment_type, customer_group, customer_type, ' +
  'promised_delivery_at, overall_status, doc_claim_form, doc_rc, doc_dl, doc_insurance, branch, ' +
  'doc_rc_back, doc_dl_back, doc_aadhaar, doc_aadhaar_back, doc_pan, doc_kyc, doc_gst, doc_company_pan, doc_bank_detail, doc_tp_affidavit, doc_towing_bill, doc_rejected_keys'

function err(e: { message?: string } | null | undefined, fallback = 'Request failed'): never {
  throw new Error(e?.message ?? fallback)
}

/** True when the 9-step database update is not installed yet. */
export function isStepsNotInstalled(e: unknown): boolean {
  const m = e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e ?? '')
  return /bodyshop_(step|my_floor|floor_start|floor_report)\w*|column .*\.(step|payment_type|customer_group)\b/i.test(m)
    && /does not exist|could not find|schema cache/i.test(m)
}

// ── receive screen ─────────────────────────────────────────────────────────
export async function loadReceiveCard(cardId: number): Promise<ReceiveCard> {
  const { data, error } = await supabase.from('bodyshop_repair_cards').select(CARD_COLUMNS).eq('id', cardId).maybeSingle()
  if (error) err(error)
  if (!data) throw new Error('Repair card not found, or you cannot see it.')
  return data as unknown as ReceiveCard
}

/** The files of the car, also those the customer sent that nobody has checked yet. */
export async function listPaperFiles(cardId: number): Promise<PaperFile[]> {
  const { data, error } = await supabase.from('bodyshop_repair_card_documents')
    .select('doc_key, storage_bucket, storage_path, drive_url, uploaded_by').eq('repair_card_id', cardId)
  if (error) err(error)
  return (data ?? []) as PaperFile[]
}

/** A link to look at a paper: our own storage first, else Drive (as the web does). */
export async function paperUrl(f: PaperFile): Promise<string> {
  if (f.storage_path) {
    const { data } = await supabase.storage.from(f.storage_bucket || AUTODOC_BUCKET).createSignedUrl(f.storage_path, 3600)
    if (data?.signedUrl) return data.signedUrl
  }
  if (f.drive_url?.trim()) return f.drive_url.trim()
  throw new Error('The file could not be opened.')
}

/** The advisor has looked at the paper: it counts, and it is no longer on the rejected list. */
export async function approvePaper(cardId: number, docKey: string): Promise<void> {
  // read again: the list is written whole, and the customer app may have changed it meanwhile
  const { data, error } = await supabase.from('bodyshop_repair_cards').select('doc_rejected_keys').eq('id', cardId).single()
  if (error) err(error)
  const { error: saveError } = await supabase.from('bodyshop_repair_cards')
    .update({ [docKey]: true, doc_rejected_keys: withoutRejected(data.doc_rejected_keys, docKey) }).eq('id', cardId).select('id').single()
  if (saveError) err(saveError)
}

export async function getStepChecklist(cardId: number, step?: number): Promise<ChecklistItem[]> {
  const { data, error } = await supabase.rpc('bodyshop_step_checklist', { p_card_id: cardId, p_step: step ?? null })
  if (error) err(error)
  return ((data as { items?: ChecklistItem[] } | null)?.items ?? []) as ChecklistItem[]
}

export async function getStepTiming(cardId: number): Promise<StepTiming | null> {
  const { data, error } = await supabase.rpc('bodyshop_step_timing', { p_card_id: cardId })
  if (error) err(error)
  const row = Array.isArray(data) ? data[0] : data
  return (row ?? null) as StepTiming | null
}

export async function getMinReceivePhotos(): Promise<number> {
  const { data } = await supabase.from('bodyshop_step_config').select('min_receive_photos').eq('id', 1).maybeSingle()
  return Number((data as { min_receive_photos?: number } | null)?.min_receive_photos ?? 8)
}

export async function listIntakePhotoNames(card: Pick<ReceiveCard, 'id' | 'reception_entry_id'>): Promise<string[]> {
  const filter = card.reception_entry_id
    ? `repair_card_id.eq.${card.id},reception_entry_id.eq.${card.reception_entry_id}`
    : `repair_card_id.eq.${card.id}`
  const { data, error } = await supabase.from('bodyshop_intake_vehicle_photos').select('file_name').or(filter)
  if (error) err(error)
  return (data ?? []).map((r: { file_name: string | null }) => String(r.file_name ?? ''))
}

export async function moveStepForward(cardId: number): Promise<StepResult> {
  const { data, error } = await supabase.rpc('bodyshop_move_step', {
    p_card_id: cardId, p_direction: 'forward', p_reason: null, p_source: 'app',
  })
  if (error) err(error)
  return data as StepResult
}

export async function saveJobCardNo(cardId: number, jobCardNo: string): Promise<void> {
  const { error } = await supabase.from('bodyshop_repair_cards').update({ job_card_no: normaliseJobCardNo(jobCardNo) }).eq('id', cardId)
  if (error) err(error)
}

export async function savePaymentTypeAndGroup(cardId: number, paymentType: PaymentType | null, group: CustomerGroup | null): Promise<void> {
  const { error } = await supabase
    .from('bodyshop_repair_cards')
    .update({ payment_type: paymentType, customer_group: group, customer_type: legacyCustomerType(paymentType, group) })
    .eq('id', cardId)
  if (error) err(error)
}

export async function setPromisedDelivery(cardId: number, atIso: string, reason?: string): Promise<StepResult> {
  const { data, error } = await supabase.rpc('bodyshop_change_promised_delivery', { p_card_id: cardId, p_new_at: atIso, p_reason: reason ?? null })
  if (error) err(error)
  return data as StepResult
}

/** One paper (photo or file): upload, then mark it received on the card. */
export async function uploadReceiveDocument(
  card: ReceiveCard,
  docKey: string,
  photo: { uri: string; mime: string; name?: string | null },
): Promise<void> {
  await uploadBodyshopRepairCardDocument({
    card: { id: card.id, reception_entry_id: card.reception_entry_id, reg_number: card.reg_number },
    docKey,
    localUri: photo.uri,
    fileName: photo.name || `${docKey}_${Date.now()}.${photo.mime.includes('pdf') ? 'pdf' : 'jpg'}`,
    contentType: photo.mime,
    mode: 'replace', // also over an unchecked file of the customer: its old Drive link must go
  })
  await approvePaper(card.id, docKey)
}

/**
 * One receive photo, stored like the web intake upload (same folder, metadata row and Drive sync).
 * The file name carries the slot so the app can tick Front / Back / … .
 */
export async function uploadIntakePhoto(card: ReceiveCard, slotId: string, photo: { uri: string; mime: string }): Promise<void> {
  const receptionId = Number(card.reception_entry_id)
  if (!Number.isFinite(receptionId) || receptionId <= 0) throw new Error('This car has no reception entry, so photos cannot be saved here.')
  const jc = String(card.job_card_no ?? '').trim()
  const reg = String(card.reg_number ?? '').trim().toUpperCase()
  if (!jc) throw new Error('Enter the job card no. first, then take the photos.')
  if (!reg) throw new Error('The car number is missing on this card.')

  const { data: dc } = await supabase.rpc('my_dealer_code')
  const dealer = String(dc ?? '').trim().toUpperCase()
  if (!dealer) throw new Error('Your dealer is not set up. Ask the admin.')

  const fileName = intakeFileName(slotId)
  const path = `${dealer}/service-advisor-bodyshop-intake/${receptionId}/${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${fileName}`
  let uri = photo.uri
  if (uri.startsWith('content://') || uri.startsWith('ph://')) {
    const cacheUri = `${FileSystem.cacheDirectory}bs_intake_${Date.now()}.jpg`
    await FileSystem.copyAsync({ from: uri, to: cacheUri })
    uri = cacheUri
  }
  const { data: signed, error: signErr } = await supabase.storage.from(AUTODOC_BUCKET).createSignedUploadUrl(path)
  if (signErr || !signed?.signedUrl) err(signErr, 'Could not prepare the upload')
  const up = await FileSystem.uploadAsync(signed.signedUrl, uri, {
    httpMethod: 'PUT',
    uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
    headers: { 'Content-Type': photo.mime || 'image/jpeg' },
  })
  if (up.status < 200 || up.status >= 300) throw new Error(`Photo upload failed (HTTP ${up.status})`)
  let size = 0
  try {
    const info = await FileSystem.getInfoAsync(uri)
    size = info.exists && 'size' in info ? Number(info.size ?? 0) : 0
  } catch {
    size = 0
  }
  const customerType = ['individual', 'firm', 'cash', 'foc'].includes(String(card.customer_type)) ? card.customer_type : 'individual'
  const { data: meta, error: metaErr } = await supabase
    .from('bodyshop_intake_vehicle_photos')
    .insert({
      dealer_code: dealer,
      repair_card_id: card.id,
      reception_entry_id: receptionId,
      job_card_no: jc,
      reg_number: reg,
      customer_type: customerType,
      storage_bucket: AUTODOC_BUCKET,
      storage_path: path,
      file_name: fileName,
      content_type: photo.mime || 'image/jpeg',
      file_size_bytes: size,
    })
    .select('id')
    .single()
  if (metaErr || !meta?.id) err(metaErr, 'Could not save the photo record')
  // Drive copy, as on the web; the photo stays saved even if this fails.
  void postUniversalDriveWithRetry({
    resource_type: 'bodyshop_intake_photo',
    resource_id: meta.id,
    bucket_id: AUTODOC_BUCKET,
    object_name: path,
    file_type: 'intake_photo',
    file_size_mb: Number((size / (1024 * 1024)).toFixed(3)),
    registration_no: reg,
  }).catch(() => undefined)
}

// ── floor jobs ─────────────────────────────────────────────────────────────
export async function fetchMyFloorJobs(): Promise<MyFloorJob[]> {
  const { data, error } = await supabase.rpc('bodyshop_my_floor_jobs')
  if (error) err(error)
  return (data ?? []) as MyFloorJob[]
}

export async function startFloorJob(job: Pick<MyFloorJob, 'job_card_number' | 'floor_role'>): Promise<StepResult> {
  const { data, error } = await supabase.rpc('bodyshop_floor_start_role', { p_job_card_number: job.job_card_number, p_role: job.floor_role })
  if (error) err(error)
  return data as StepResult
}

export async function reportFloorProblem(
  job: Pick<MyFloorJob, 'job_card_number' | 'floor_role'>,
  reason: string,
  note?: string,
): Promise<StepResult> {
  const { data, error } = await supabase.rpc('bodyshop_floor_report_problem', {
    p_job_card_number: job.job_card_number, p_role: job.floor_role, p_reason: reason, p_note: note?.trim() || null,
  })
  if (error) err(error)
  return data as StepResult
}
