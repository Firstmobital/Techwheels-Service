/**
 * Steps 6–9 in the app: re-inspection (6), invoice (7), DO (8), delivery (9).
 * Same functions as the web car screen (CarMoney / bodyshopCarDetail):
 * bodyshop_save_reinspection_extras, upsert_bodyshop_settlement_header, bodyshop_save_invoice_extras, bodyshop_save_short_payment,
 * bodyshop_step_tick_item and the doc_invoice card document. Customer payment and gate pass
 * belong to accounts, so the app only shows them.
 */
import * as FileSystem from 'expo-file-system/legacy'
import { supabase } from '../supabase'
import { AUTODOC_BUCKET } from '../autodocStorage'
import { uploadBodyshopRepairCardDocument } from './bodyshopRepairDocumentUpload'
import type { StepResult } from './bodyshopSteps'
import type { PaymentType } from '../bodyshopSteps/appSteps'
import { safeFileName, type RiDoneBy, type RiPhotoSource, type ShortReasonCode } from '../bodyshopSteps/finishApp'

export type FinishCard = {
  id: number
  reception_entry_id: number | null
  reg_number: string | null
  job_card_no: string | null
  customer_name: string | null
  step: number | null
  payment_type: PaymentType | null
  overall_status: string | null
  insurance_company: string | null
  claim_intimation_no: string | null
  estimated_amount: number | null
  insurance_approved_amount: number | null
  billed_amount: number | null
  paint_material_amount: number | null
  consumables_amount: number | null
  surveyor_name: string | null
  reinspection_status: string | null
  reinspection_type: string | null
  reinspection_by: string | null
  reinspection_at: string | null
  /** DBL-0269: step 6 items "Parts entry done" and "Final labour amount". */
  reinspection_parts_entry_done: boolean | null
  reinspection_final_labour_amount: number | null
  /** DBL-0372: the total above, split by who pays. Missing until the database update is applied. */
  final_labour_customer_amount?: number | null
  final_labour_insurance_amount?: number | null
  do_amount: number | null
  customer_payment_status: string | null
  customer_settlement_kind: string | null
  customer_told_share_amount: number | null
}

const COLUMNS =
  'id, reception_entry_id, reg_number, job_card_no, customer_name, step, payment_type, overall_status, insurance_company, claim_intimation_no, ' +
  'estimated_amount, insurance_approved_amount, billed_amount, paint_material_amount, consumables_amount, surveyor_name, reinspection_status, ' +
  'reinspection_type, reinspection_by, reinspection_at, reinspection_parts_entry_done, reinspection_final_labour_amount, final_labour_customer_amount, final_labour_insurance_amount, do_amount, customer_payment_status, customer_settlement_kind, customer_told_share_amount'

const COLUMNS_BEFORE_0372 = COLUMNS.replace(', final_labour_customer_amount, final_labour_insurance_amount', '')
const COLUMNS_BEFORE_0269 = COLUMNS_BEFORE_0372.replace(', reinspection_parts_entry_done, reinspection_final_labour_amount', '')

export type Settlement = {
  invoice_number: string | null
  invoice_date: string | null
  invoice_amount: number | null
  invoice_dms_amount_at_save: number | null
  invoice_amount_variance_reason: string | null
  do_amount: number | null
  do_reference: string | null
}

export type DmsInvoice = { invoice_number: string | null; invoice_date: string | null; total_invoice_amount: number | null; account: string | null }
export type MailboxDo = { do_amount: number | null; email_date: string | null; email_subject: string | null }
export type ReasonRow = { reason_code: ShortReasonCode; amount: number; note: string | null }

export type FinishData = {
  card: FinishCard
  settlement: Settlement | null
  dms: DmsInvoice | null
  mailboxDo: MailboxDo | null
  invoiceCopy: { fileName: string | null; url: string | null } | null
  reasons: ReasonRow[]
  /** DBL-0307: active re-inspection photos (empty when the database update is not applied yet). */
  riPhotos: ReinspectionPhoto[]
  /** Signed-in person's employee code, to mark "You" in the floor incharge list. */
  myEmployeeCode: string | null
}

export type ReinspectionPhoto = {
  id: number
  storage_path: string
  source: RiPhotoSource | null
  uploaded_by_name: string | null
  created_at: string
  url: string | null
}

async function signed(bucket: string | null, path: string | null): Promise<string | null> {
  if (!path) return null
  if (/^https?:\/\//.test(path)) return path
  const { data } = await supabase.storage.from(bucket || AUTODOC_BUCKET).createSignedUrl(path, 3600)
  return data?.signedUrl ?? null
}

export async function loadFinish(cardId: number): Promise<FinishData> {
  let cardRes = await supabase.from('bodyshop_repair_cards').select(COLUMNS).eq('id', cardId).maybeSingle()
  if (cardRes.error && /final_labour_(customer|insurance)_amount/.test(cardRes.error.message)) {
    cardRes = await supabase.from('bodyshop_repair_cards').select(COLUMNS_BEFORE_0372).eq('id', cardId).maybeSingle()
  }
  if (cardRes.error && /reinspection_(parts_entry_done|final_labour_amount)/.test(cardRes.error.message)) {
    // database update DBL-0269 not applied yet: load without the two step 6 columns
    cardRes = await supabase.from('bodyshop_repair_cards').select(COLUMNS_BEFORE_0269).eq('id', cardId).maybeSingle()
  }
  if (cardRes.error) throw new Error(cardRes.error.message)
  if (!cardRes.data) throw new Error('Repair card not found, or you cannot see it.')
  const card = cardRes.data as unknown as FinishCard
  const jc = (card.job_card_no ?? '').trim()

  const [stRes, dmsRes, mailRes, docRes, reasonRes, riPhotos, myCode] = await Promise.all([
    supabase.from('bodyshop_settlements')
      .select('invoice_number, invoice_date, invoice_amount, invoice_dms_amount_at_save, invoice_amount_variance_reason, do_amount, do_reference')
      .eq('repair_card_id', cardId).order('updated_at', { ascending: false, nullsFirst: false }).limit(1),
    jc ? supabase.rpc('bodyshop_latest_live_dms_invoice', { p_job_card_no: jc }) : Promise.resolve({ data: [], error: null }),
    supabase.rpc('bodyshop_mailbox_do', { p_card_id: cardId }),
    supabase.from('bodyshop_repair_card_documents').select('file_name, storage_bucket, storage_path, drive_url')
      .eq('repair_card_id', cardId).eq('doc_key', 'doc_invoice').maybeSingle(),
    supabase.from('bodyshop_short_payment_reasons').select('reason_code, amount, note').eq('repair_card_id', cardId).is('replaced_at', null).order('id'),
    loadReinspectionPhotos(cardId).catch(() => [] as ReinspectionPhoto[]),
    supabase.rpc('my_employee_code').then((r) => (r.error ? null : String(r.data ?? '').trim() || null), () => null),
  ])
  const st = ((stRes.data ?? []) as Settlement[])[0] ?? null
  const dms = ((dmsRes.error ? [] : dmsRes.data ?? []) as DmsInvoice[])[0] ?? null
  const mailboxDo = ((mailRes.error ? [] : mailRes.data ?? []) as MailboxDo[])[0] ?? null
  const d = docRes.data as { file_name: string | null; storage_bucket: string | null; storage_path: string | null; drive_url: string | null } | null
  const invoiceCopy = d ? { fileName: d.file_name, url: d.drive_url || (await signed(d.storage_bucket, d.storage_path)) } : null
  return { card, settlement: st, dms, mailboxDo, invoiceCopy, reasons: (reasonRes.data ?? []) as ReasonRow[], riPhotos, myEmployeeCode: myCode }
}

/** Signed link for a file saved on a hand-ticked item (DO copy, delivery photo). */
export function fileLink(path: string | null): Promise<string | null> {
  return signed(AUTODOC_BUCKET, path)
}

type Rpc = { ok: boolean; error?: string }
function rpcResult(data: unknown, error: { message: string } | null): StepResult {
  if (error) throw new Error(error.message)
  const r = (data ?? { ok: true }) as Rpc
  return { ok: r.ok !== false, error: r.error }
}

type PickedFile = { uri: string; mime: string; name?: string | null }

/** Step 7: PDF or photo of the DMS invoice (card document doc_invoice). */
export async function uploadInvoiceCopy(card: FinishCard, f: PickedFile, replace: boolean): Promise<void> {
  await uploadBodyshopRepairCardDocument({
    card: { id: card.id, reception_entry_id: card.reception_entry_id, reg_number: card.reg_number },
    docKey: 'doc_invoice',
    localUri: f.uri,
    fileName: safeFileName(f.name, `invoice_${Date.now()}.${/pdf/i.test(f.mime) ? 'pdf' : 'jpg'}`),
    contentType: f.mime,
    mode: replace ? 'replace' : 'upload',
  })
}

// ── hand ticks ──────────────────────────────────────────────────────────────
export async function tickItem(cardId: number, step: number, key: string, done: boolean, value?: string | null, fileUrl?: string | null): Promise<StepResult> {
  const { data, error } = await supabase.rpc('bodyshop_step_tick_item', {
    p_card_id: cardId, p_step: step, p_item_key: key, p_done: done, p_value: value ?? null, p_file_url: fileUrl ?? null,
  })
  return rpcResult(data, error)
}

/** Store a file under the card's documents folder (same place the web keeps the DO copy); returns the path. */
async function uploadCardFile(cardId: number, folder: string, f: PickedFile): Promise<string> {
  const { data: dc } = await supabase.rpc('my_dealer_code')
  const dealer = String(dc ?? '').trim().toUpperCase() || 'TATA_DEFAULT'
  const ext = /pdf/i.test(f.mime) ? 'pdf' : 'jpg'
  const name = safeFileName(f.name, `${folder}.${ext}`)
  const path = `${dealer}/service-advisor-bodyshop-docs/${cardId}/${folder}/${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${name}`
  let uri = f.uri
  if (uri.startsWith('content://') || uri.startsWith('ph://')) {
    const cacheUri = `${FileSystem.cacheDirectory}bs_${folder}_${Date.now()}.${ext}`
    await FileSystem.copyAsync({ from: uri, to: cacheUri })
    uri = cacheUri
  }
  const { data: s, error } = await supabase.storage.from(AUTODOC_BUCKET).createSignedUploadUrl(path)
  if (error || !s?.signedUrl) throw new Error(error?.message ?? 'Could not prepare the upload')
  const up = await FileSystem.uploadAsync(s.signedUrl, uri, {
    httpMethod: 'PUT',
    uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
    headers: { 'Content-Type': f.mime || 'application/octet-stream' },
  })
  if (up.status < 200 || up.status >= 300) throw new Error(`Upload failed (HTTP ${up.status})`)
  return path
}

// ── step 6 (re-inspection) ──────────────────────────────────────────────────
export async function saveReinspection(cardId: number, type: RiDoneBy, by: string): Promise<void> {
  const { error } = await supabase.from('bodyshop_repair_cards').update({
    reinspection_status: 'completed',
    reinspection_type: type,
    reinspection_by: by,
    reinspection_at: new Date().toISOString(),
  }).eq('id', cardId)
  if (error) throw new Error(error.message)
}

// DBL-0307: re-inspection photos. One row per photo in bodyshop_reinspection_photos; the file sits in the
// card's documents folder under reinspection_photo/. Removing a photo only marks the row not active.
export async function loadReinspectionPhotos(cardId: number): Promise<ReinspectionPhoto[]> {
  const { data, error } = await supabase.from('bodyshop_reinspection_photos')
    .select('id, storage_path, source, uploaded_by_name, created_at')
    .eq('repair_card_id', cardId).eq('is_active', true).order('created_at').order('id')
  if (error) throw new Error(error.message)
  const rows = (data ?? []) as Omit<ReinspectionPhoto, 'url'>[]
  return Promise.all(rows.map(async (r) => ({ ...r, url: await signed(AUTODOC_BUCKET, r.storage_path) })))
}

/** Uploads one photo at once and files it under this card (vehicle and job card are taken from the card). */
export async function uploadReinspectionPhoto(card: FinishCard, f: PickedFile, source: RiPhotoSource, byName: string): Promise<void> {
  const path = await uploadCardFile(card.id, 'reinspection_photo', { ...f, name: f.name || `${source}.jpg` })
  const { error } = await supabase.from('bodyshop_reinspection_photos').insert({
    repair_card_id: card.id,
    job_card_no: card.job_card_no,
    reg_number: card.reg_number,
    storage_path: path,
    source,
    uploaded_by_name: byName,
  })
  if (error) {
    if (/bodyshop_reinspection_photos|PGRST205|42P01/i.test(`${error.message} ${(error as { code?: string }).code ?? ''}`)) {
      throw new Error('Re-inspection photos cannot be saved yet: the database update is not applied. Ask the admin.')
    }
    throw new Error(error.message)
  }
}

export async function removeReinspectionPhoto(photoId: number): Promise<void> {
  const { error } = await supabase.from('bodyshop_reinspection_photos').update({ is_active: false }).eq('id', photoId)
  if (error) throw new Error(error.message)
}

/**
 * "Final labour amount" from the customer and from the insurance (0 allowed), in step 6 with "Parts entry done".
 * On a cash car it is asked at step 7: partsEntryDone null. Throws when not saved.
 */
export async function saveFinalLabour(cardId: number, partsEntryDone: boolean | null, customer: number, insurance: number): Promise<void> {
  let { data, error } = await supabase.rpc('bodyshop_save_final_labour', {
    p_card_id: cardId,
    p_customer_amount: customer,
    p_insurance_amount: insurance,
    p_parts_entry_done: partsEntryDone,
  })
  if (error?.code === 'PGRST202' && partsEntryDone !== null) {
    // database update DBL-0372 not applied yet: only the total can be kept
    ;({ data, error } = await supabase.rpc('bodyshop_save_reinspection_extras', { p_card_id: cardId, p_parts_entry_done: partsEntryDone, p_final_labour_amount: customer + insurance }))
  }
  if (error) {
    if (/bodyshop_save_(reinspection_extras|final_labour)|PGRST202|42883/i.test(`${error.message} ${(error as { code?: string }).code ?? ''}`)) {
      throw new Error('Parts entry and labour amount cannot be saved yet: the database update is not applied. Ask the admin.')
    }
    throw new Error(error.message)
  }
  const r = (data ?? {}) as Rpc
  if (r.ok === false) throw new Error(r.error ?? 'Parts entry and labour amount not saved.')
}

// ── step 7 (invoice) ───────────────────────────────────────────────────────
export async function saveInvoice(cardId: number, v: {
  number: string; date: string; amount: number; reason: string | null; dms: DmsInvoice | null
}): Promise<void> {
  const dmsAmt = v.dms?.total_invoice_amount
  const usesDms = v.dms != null && dmsAmt != null && Math.abs(v.amount - Number(dmsAmt)) <= 0.5 && (v.dms.invoice_number ?? '') === v.number.trim()
  const { error } = await supabase.rpc('upsert_bodyshop_settlement_header', {
    p_repair_card_id: cardId,
    p_invoice_number: v.number.trim(),
    p_invoice_date: v.date,
    p_invoice_amount: v.amount,
    p_invoice_source: usesDms ? 'psf_revenue_dms' : 'manual',
    p_invoice_account: usesDms ? v.dms?.account ?? null : null,
    ...(v.reason ? { p_invoice_amount_reason: v.reason } : {}),
  })
  if (error) throw new Error(error.message)
}

export async function saveInvoiceExtras(cardId: number, paint: number, consumables: number): Promise<StepResult> {
  const { data, error } = await supabase.rpc('bodyshop_save_invoice_extras', { p_card_id: cardId, p_paint_material: paint, p_consumables: consumables })
  return rpcResult(data, error)
}

// ── step 8 ──────────────────────────────────────────────────────────────────
export async function saveDo(cardId: number, amount: number, reference: string): Promise<void> {
  const { error } = await supabase.rpc('upsert_bodyshop_settlement_header', {
    p_repair_card_id: cardId,
    p_do_amount: amount,
    p_do_reference: reference.trim() || null,
  })
  if (error) throw new Error(error.message)
}

export async function uploadDoCopy(cardId: number, f: PickedFile, doDate: string | null): Promise<StepResult> {
  const path = await uploadCardFile(cardId, 'do_copy', f)
  return tickItem(cardId, 8, 'do_copy', true, JSON.stringify({ do_date: doDate || null, email_received_on: null }), path)
}

export async function saveShortPayment(cardId: number, rows: { code: ShortReasonCode; amount: number; note?: string }[]): Promise<StepResult> {
  const { data, error } = await supabase.rpc('bodyshop_save_short_payment', { p_card_id: cardId, p_reasons: rows })
  return rpcResult(data, error)
}

// ── step 9 ──────────────────────────────────────────────────────────────────
export async function uploadDeliveryPhoto(cardId: number, f: PickedFile): Promise<StepResult> {
  const path = await uploadCardFile(cardId, 'delivery_photo', f)
  return tickItem(cardId, 9, 'delivery_photo', true, null, path)
}

/** After step 9: mark the car delivered (bodyshop_mark_delivered re-checks the step 9 list). */
export async function markDelivered(cardId: number): Promise<StepResult> {
  const { data, error } = await supabase.rpc('bodyshop_mark_delivered', { p_card_id: cardId, p_source: 'app' })
  if (error) {
    if (/bodyshop_mark_delivered|PGRST202|42883/i.test(`${error.message} ${(error as { code?: string }).code ?? ''}`)) {
      throw new Error('"Mark delivered" is not switched on in the database yet. Ask the admin to apply the latest update.')
    }
    throw new Error(error.message)
  }
  const r = (data ?? {}) as { ok?: boolean; error?: string; missing?: { key: string; label: string }[] }
  return { ok: r.ok === true, error: r.error, missing: r.missing }
}
