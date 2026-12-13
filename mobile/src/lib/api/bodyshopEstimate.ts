/**
 * Estimate screen (step 2): amount, estimate document and (cash) the customer's OK.
 * Same card fields and document table as the old Bodyshop Repair screen and the web.
 * Saving the first amount on a cash car queues the customer WhatsApp (database trigger).
 */
import { supabase } from '../supabase'
import { AUTODOC_BUCKET } from '../autodocStorage'
import { uploadBodyshopRepairCardDocument } from './bodyshopRepairDocumentUpload'
import type { PaymentType } from '../bodyshopSteps/appSteps'

export type EstimateCard = {
  id: number
  reception_entry_id: number | null
  reg_number: string | null
  job_card_no: string | null
  customer_name: string | null
  sa_name: string | null
  step: number | null
  payment_type: PaymentType | null
  insurance_company: string | null
  estimated_amount: number | null
  estimation_by: string | null
  estimation_at: string | null
  customer_approved: boolean | null
  overall_status: string | null
}

export type EstimateDoc = { fileName: string | null; uploadedAt: string | null; url: string | null; isPdf: boolean }

const COLUMNS =
  'id, reception_entry_id, reg_number, job_card_no, customer_name, sa_name, step, payment_type, insurance_company, ' +
  'estimated_amount, estimation_by, estimation_at, customer_approved, overall_status'

export async function loadEstimateCard(cardId: number): Promise<{ card: EstimateCard; doc: EstimateDoc | null }> {
  const [cardRes, docRes] = await Promise.all([
    supabase.from('bodyshop_repair_cards').select(COLUMNS).eq('id', cardId).maybeSingle(),
    supabase.from('bodyshop_repair_card_documents')
      .select('file_name, content_type, storage_bucket, storage_path, drive_url, uploaded_at')
      .eq('repair_card_id', cardId).eq('doc_key', 'doc_estimate').order('uploaded_at', { ascending: false }).limit(1),
  ])
  if (cardRes.error) throw new Error(cardRes.error.message)
  if (!cardRes.data) throw new Error('Repair card not found, or you cannot see it.')
  const d = (docRes.data ?? [])[0] as
    | { file_name: string | null; content_type: string | null; storage_bucket: string | null; storage_path: string | null; drive_url: string | null; uploaded_at: string | null }
    | undefined
  let doc: EstimateDoc | null = null
  if (d) {
    let url = d.drive_url
    if (!url && d.storage_path) {
      const { data } = await supabase.storage.from(d.storage_bucket || AUTODOC_BUCKET).createSignedUrl(d.storage_path, 3600)
      url = data?.signedUrl ?? null
    }
    const isPdf = /pdf/i.test(String(d.content_type ?? '')) || /\.pdf$/i.test(String(d.file_name ?? ''))
    doc = { fileName: d.file_name, uploadedAt: d.uploaded_at, url, isPdf }
  }
  return { card: cardRes.data as unknown as EstimateCard, doc }
}

/** Amount + who / when, the same fields the old screen and the web use. */
export async function saveEstimateAmount(cardId: number, amount: number): Promise<void> {
  const { data: auth } = await supabase.auth.getUser()
  const { error } = await supabase
    .from('bodyshop_repair_cards')
    .update({ estimated_amount: amount, estimation_at: new Date().toISOString(), estimation_by: auth.user?.email ?? null })
    .eq('id', cardId)
  if (error) throw new Error(error.message)
}

/** Cash cars: the customer said OK (or it is taken back). */
export async function setCustomerOk(cardId: number, ok: boolean): Promise<void> {
  const { error } = await supabase.from('bodyshop_repair_cards').update({ customer_approved: ok }).eq('id', cardId)
  if (error) throw new Error(error.message)
}

export async function uploadEstimateDoc(
  card: Pick<EstimateCard, 'id' | 'reception_entry_id' | 'reg_number'>,
  file: { uri: string; mime: string; name?: string | null },
  replace: boolean,
): Promise<void> {
  const isPdf = /pdf/i.test(file.mime)
  await uploadBodyshopRepairCardDocument({
    card: { id: card.id, reception_entry_id: card.reception_entry_id, reg_number: card.reg_number },
    docKey: 'doc_estimate',
    localUri: file.uri,
    fileName: file.name?.trim() || `doc_estimate_${Date.now()}.${isPdf ? 'pdf' : 'jpg'}`,
    contentType: file.mime,
    mode: replace ? 'replace' : 'upload',
  })
}
