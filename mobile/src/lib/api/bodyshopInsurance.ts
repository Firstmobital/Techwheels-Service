/**
 * Insurance steps in the app: step 3 (claim intimation no.) and step 4 (survey & approval).
 * Same card fields, documents and functions as the old Bodyshop Repair screen and the web.
 * The approval copy goes through the same survey upload as the old screen, so the customer
 * approves it in the customer app (customer_set_survey_approval_decision), which ticks the item.
 */
import { supabase } from '../supabase'
import { AUTODOC_BUCKET } from '../autodocStorage'
import {
  resendSurveyApprovalToCustomer,
  uploadBodyshopRepairCardDocument,
  uploadBodyshopRepairDocument,
} from './bodyshopRepairDocumentUpload'
import type { StepResult } from './bodyshopSteps'
import type { PaymentType } from '../bodyshopSteps/appSteps'
import {
  ALL_CUSTOMER_DOC_KEYS,
  cleanClaimNo,
  cleanEmail,
  cleanPartsList,
  surveyorEmailProblem,
  type CustomerDocKey,
  type SurveyorEmailSource,
} from '../bodyshopSteps/insuranceApp'

/** Who intimates the claim; for Non-TMI the workshop mails the insurer (from the web, DBL-0302). */
export type PolicyType = 'TMI' | 'Non-TMI'

export type InsuranceCard = {
  id: number
  reception_entry_id: number | null
  reg_number: string | null
  job_card_no: string | null
  customer_name: string | null
  sa_name: string | null
  step: number | null
  payment_type: PaymentType | null
  overall_status: string | null
  insurance_company: string | null
  insurance_policy_no: string | null
  /** yyyy-mm-dd */
  insurance_valid_date: string | null
  insurance_type: PolicyType | null
  customer_type: string | null
  estimated_amount: number | null
  claim_intimation_no: string | null
  claim_intimated_at: string | null
  doc_claim_form: boolean | null
  doc_rc: boolean | null
  doc_rc_back: boolean | null
  doc_dl: boolean | null
  doc_dl_back: boolean | null
  doc_insurance: boolean | null
  doc_aadhaar: boolean | null
  doc_aadhaar_back: boolean | null
  doc_pan: boolean | null
  doc_gst: boolean | null
  doc_company_pan: boolean | null
  doc_bank_detail: boolean | null
  survey_date: string | null
  survey_status: string | null
  surveyor_name: string | null
  surveyor_contact: string | null
  /** DBL-0300: surveyor's email for this car */
  surveyor_email: string | null
  survay_info_by: string | null
  survay_info_at: string | null
  doc_survey_approval: boolean | null
  customer_survey_approval_status: string | null
  customer_survey_rejection_reason: string | null
  /** DBL-0235: an admin marked the approval done on the customer's behalf */
  customer_survey_bypassed_at: string | null
  customer_survey_bypassed_by_name: string | null
  customer_survey_bypass_reason: string | null
  insurance_approved_amount: number | null
  approved_parts: string | null
  customer_told_share_amount: number | null
  customer_told_share_at: string | null
}

const COLUMNS =
  'id, reception_entry_id, reg_number, job_card_no, customer_name, sa_name, step, payment_type, overall_status, insurance_company, ' +
  'insurance_policy_no, insurance_valid_date, insurance_type, customer_type, estimated_amount, claim_intimation_no, claim_intimated_at, ' +
  'doc_claim_form, doc_rc, doc_rc_back, doc_dl, doc_dl_back, doc_insurance, doc_aadhaar, doc_aadhaar_back, doc_pan, ' +
  'doc_gst, doc_company_pan, doc_bank_detail, survey_date, ' +
  'survey_status, surveyor_name, surveyor_contact, surveyor_email, survay_info_by, survay_info_at, doc_survey_approval, customer_survey_approval_status, ' +
  'customer_survey_rejection_reason, customer_survey_bypassed_at, customer_survey_bypassed_by_name, customer_survey_bypass_reason, ' +
  'insurance_approved_amount, approved_parts, customer_told_share_amount, customer_told_share_at'

export type InsuranceDocKey = CustomerDocKey | 'doc_survey_approval'
export type CardDoc = { key: InsuranceDocKey; fileName: string | null; url: string | null }

export async function loadInsuranceCard(cardId: number): Promise<{ card: InsuranceCard; docs: Partial<Record<InsuranceDocKey, CardDoc>> }> {
  const [cardRes, docRes] = await Promise.all([
    supabase.from('bodyshop_repair_cards').select(COLUMNS).eq('id', cardId).maybeSingle(),
    supabase.from('bodyshop_repair_card_documents')
      .select('doc_key, file_name, storage_bucket, storage_path, drive_url')
      .eq('repair_card_id', cardId).in('doc_key', [...ALL_CUSTOMER_DOC_KEYS, 'doc_survey_approval']),
  ])
  if (cardRes.error) throw new Error(cardRes.error.message)
  if (!cardRes.data) throw new Error('Repair card not found, or you cannot see it.')
  const docs: Partial<Record<InsuranceDocKey, CardDoc>> = {}
  for (const d of (docRes.data ?? []) as { doc_key: InsuranceDocKey; file_name: string | null; storage_bucket: string | null; storage_path: string | null; drive_url: string | null }[]) {
    let url = d.drive_url
    if (!url && d.storage_path) {
      const { data } = await supabase.storage.from(d.storage_bucket || AUTODOC_BUCKET).createSignedUrl(d.storage_path, 3600)
      url = data?.signedUrl ?? null
    }
    docs[d.doc_key] = { key: d.doc_key, fileName: d.file_name, url }
  }
  return { card: cardRes.data as unknown as InsuranceCard, docs }
}

async function patch(cardId: number, fields: Record<string, unknown>): Promise<void> {
  const { error } = await supabase.from('bodyshop_repair_cards').update(fields).eq('id', cardId)
  if (error) throw new Error(error.message)
}

// ── step 3 ──────────────────────────────────────────────────────────────────
export async function saveClaimNo(card: Pick<InsuranceCard, 'id' | 'claim_intimated_at'>, claimNo: string): Promise<void> {
  await patch(card.id, {
    claim_intimation_no: cleanClaimNo(claimNo),
    ...(card.claim_intimated_at ? {} : { claim_intimated_at: new Date().toISOString() }),
  })
}

// ── step 4 ──────────────────────────────────────────────────────────────────
type PickedFile = { uri: string; mime: string; name?: string | null }

function fileName(key: string, f: PickedFile): string {
  return f.name?.trim() || `${key}_${Date.now()}.${/pdf/i.test(f.mime) ? 'pdf' : 'jpg'}`
}

/** Claim form / RC / licence / policy / Aadhaar / PAN (and firm papers): upload, then mark it received on the card (as on the Receive screen). */
export async function uploadCardDoc(card: InsuranceCard, key: CustomerDocKey, f: PickedFile): Promise<void> {
  await uploadBodyshopRepairCardDocument({
    card: { id: card.id, reception_entry_id: card.reception_entry_id, reg_number: card.reg_number },
    docKey: key,
    localUri: f.uri,
    fileName: fileName(key, f),
    contentType: f.mime,
    mode: card[key] ? 'replace' : 'upload',
  })
  await patch(card.id, { [key]: true })
}

export type InsuranceDetails = { insurance_company: string; insurance_policy_no: string; insurance_valid_date: string; insurance_type: PolicyType | null }

/** Insurance company, policy type, policy no. and policy valid till: same columns and direct card update as the web (saveCustomerDetails). */
export async function saveInsuranceDetails(cardId: number, d: InsuranceDetails): Promise<void> {
  const t = (v: string) => v.trim() || null
  await patch(cardId, {
    insurance_company: t(d.insurance_company),
    insurance_policy_no: t(d.insurance_policy_no),
    insurance_valid_date: t(d.insurance_valid_date),
    insurance_type: d.insurance_type,
    updated_at: new Date().toISOString(),
  })
}

/** Active insurers, as the web's insurance company list (empty when the list cannot be read). */
export async function listInsurers(): Promise<string[]> {
  const { data, error } = await supabase.rpc('list_active_insurance_company_names')
  if (error) return []
  return ((data ?? []) as { display_name: string | null }[]).map((i) => String(i.display_name ?? '').trim()).filter(Boolean)
}

export type Surveyor = { name: string; phone: string; email: string | null }

/** Surveyors saved in Settings (empty when the user may not see the list). */
export async function listSurveyors(): Promise<Surveyor[]> {
  const { data, error } = await supabase.rpc('get_bodyshop_surveyor_options')
  if (error) return []
  return ((data ?? []) as { surveyor_name: string; surveyor_contact_number: string; surveyor_email: string | null }[])
    .map((s) => ({ name: s.surveyor_name.trim(), phone: s.surveyor_contact_number.trim(), email: s.surveyor_email }))
}

/**
 * DBL-0300: email to put in the box when the car has none saved (bodyshop_surveyor_email_suggestion).
 * Null when nothing is found or the suggestion cannot be read.
 */
export async function getSurveyorEmailSuggestion(cardId: number): Promise<{ email: string; source: SurveyorEmailSource } | null> {
  const { data, error } = await supabase.rpc('bodyshop_surveyor_email_suggestion', { p_card_id: cardId })
  if (error) return null
  const row = (Array.isArray(data) ? data[0] : data) as { email?: string | null; source?: string | null } | null | undefined
  const email = cleanEmail(row?.email)
  if (!row || !email) return null
  return { email, source: (row.source ?? 'none') as SurveyorEmailSource }
}

export async function saveSurvey(card: InsuranceCard, v: { date: string | null; name: string; phone: string; email: string }): Promise<void> {
  const emailProblem = surveyorEmailProblem(v.email)
  if (emailProblem) throw new Error(emailProblem)
  const { data: auth } = await supabase.auth.getUser()
  const actor = auth.user?.email ?? null
  const now = new Date().toISOString()
  await patch(card.id, {
    survey_date: v.date || null,
    surveyor_name: v.name.trim() || null,
    surveyor_contact: v.phone.trim() || null,
    surveyor_email: cleanEmail(v.email) || null,
    survay_info_updated_at: now,
    survay_info_updated_by: actor,
    ...(card.survay_info_at ? {} : { survay_info_at: now, survay_info_by: actor }),
  })
}

/**
 * Approval copy from the surveyor: same upload as the old screen. It marks the survey approved
 * (with the saved date and surveyor) and asks the customer to accept it in the customer app.
 */
export async function uploadApprovalCopy(card: InsuranceCard, f: PickedFile, hasDoc: boolean): Promise<string[]> {
  const { cardPatch, missingFields } = await uploadBodyshopRepairDocument({
    card,
    draftPatch: { survey_status: 'approved' },
    docKey: 'doc_survey_approval',
    localUri: f.uri,
    fileName: fileName('doc_survey_approval', f),
    contentType: f.mime,
    mode: hasDoc ? 'replace' : 'upload',
  })
  await patch(card.id, cardPatch)
  return missingFields
}

export async function sendApprovalAgain(cardId: number): Promise<void> {
  await resendSurveyApprovalToCustomer(cardId)
}

/** Admins only (the database checks): mark the customer's approval done when they cannot approve in the app (DBL-0235/0236). */
export async function bypassCustomerApproval(cardId: number, reason: string): Promise<void> {
  const { data, error } = await supabase.rpc('bodyshop_admin_bypass_customer_survey_approval', {
    p_card_id: cardId,
    p_reason: reason.trim(),
  })
  if (error) throw new Error(error.message)
  const r = (data ?? {}) as { ok?: boolean; error?: string }
  if (!r.ok) throw new Error(r.error || 'Could not bypass the customer approval')
}

export async function amIAdmin(): Promise<boolean> {
  const { data } = await supabase.rpc('is_admin')
  return data === true
}

export async function saveApprovedAmount(cardId: number, amount: number): Promise<void> {
  await patch(cardId, { insurance_approved_amount: amount, insurance_approved_at: new Date().toISOString() })
}

export async function saveApprovedParts(cardId: number, text: string): Promise<void> {
  await patch(cardId, { approved_parts: cleanPartsList(text) || null })
}

export async function setToldShare(cardId: number, amount: number): Promise<StepResult> {
  const { data, error } = await supabase.rpc('bodyshop_set_customer_told_share', { p_card_id: cardId, p_amount: amount })
  if (error) throw new Error(error.message)
  return data as StepResult
}
