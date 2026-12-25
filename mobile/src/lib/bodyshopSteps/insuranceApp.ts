/**
 * Insurance steps in the app: step 3 (tell the insurer) and step 4 (survey & approval).
 * Pure functions only (tested in insuranceApp.test.ts). The database checks the step gates.
 */

/** Same list as insurance_recon_claim_intimation_is_placeholder: these are not claim numbers. */
const PLACEHOLDERS = new Set(['BYMAIL', 'MAILCLAIM', 'MAIL', 'BYEMAIL', 'TBA', 'NA', 'PENDING', 'UNKNOWN', 'NIL'])

export function isPlaceholderClaimNo(v: string | null | undefined): boolean {
  const compact = String(v ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '')
  return !compact || PLACEHOLDERS.has(compact)
}

/** Trim and squash spaces; keep the insurer's own format (slashes, dashes). */
export function cleanClaimNo(v: string): string {
  return v.replace(/\s+/g, ' ').trim().toUpperCase()
}

/** A claim no. needs at least one digit and 5 characters, and is not "BY MAIL" / "NA" and similar. */
export function claimNoProblem(v: string): string | null {
  const c = cleanClaimNo(v)
  if (!c) return 'Type the claim intimation no.'
  if (isPlaceholderClaimNo(c)) return `"${c}" is not a claim no. Type the number from the insurer portal.`
  if (c.length < 5 || !/\d/.test(c)) return 'This looks too short. Check the number on the insurer portal.'
  return null
}

/** Indian mobile / landline: 10 digits after removing +91, 0 and spaces. */
export function phoneOk(v: string | null | undefined): boolean {
  const d = String(v ?? '').replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '')
  return d.length === 10
}

/** What the customer pays, as a starting point: estimate minus approved (never below 0). */
export function shareSuggestion(estimate: number | null | undefined, approved: number | null | undefined): number | null {
  if (estimate == null || approved == null || Number(approved) <= 0) return null
  return Math.max(0, Math.round(Number(estimate) - Number(approved)))
}

export type ApprovalCopyState = 'none' | 'waiting_customer' | 'approved' | 'rejected'

/** Approval copy: uploaded → the customer approves it in the customer app → ticks itself. */
export function approvalCopyState(p: { hasDoc: boolean; docFlag: boolean | null; customerStatus: string | null }): ApprovalCopyState {
  const s = String(p.customerStatus ?? '').trim().toLowerCase()
  if (p.docFlag || s === 'approved') return 'approved'
  if (!p.hasDoc) return 'none'
  if (s === 'rejected') return 'rejected'
  return 'waiting_customer'
}

export const APPROVAL_COPY_TEXT: Record<ApprovalCopyState, string> = {
  none: 'Upload the approval copy from the surveyor. The customer then sees it in the customer app.',
  waiting_customer: 'Uploaded. Waiting for the customer to accept it in the customer app; this ticks itself then.',
  approved: 'The customer accepted the approval.',
  rejected: 'The customer did not accept the approval. Talk to them, then upload a new copy or send it again.',
}

/** Approved parts: one per line, blank lines and repeats removed, for saving. */
export function cleanPartsList(text: string): string {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of text.split(/\r?\n|;/)) {
    const line = raw.replace(/\s+/g, ' ').trim()
    const key = line.toLowerCase()
    if (!line || seen.has(key)) continue
    seen.add(key)
    out.push(line)
  }
  return out.join('\n')
}

export function partsCount(text: string | null | undefined): number {
  return cleanPartsList(String(text ?? '')).split('\n').filter(Boolean).length
}

/** Customer documents the database needs before an insurance car can go to the floor. */
export type CustomerDocKey =
  | 'doc_claim_form' | 'doc_rc' | 'doc_rc_back' | 'doc_dl' | 'doc_dl_back' | 'doc_insurance'
  | 'doc_aadhaar' | 'doc_aadhaar_back' | 'doc_pan' | 'doc_gst' | 'doc_company_pan' | 'doc_bank_detail'

export const ALL_CUSTOMER_DOC_KEYS: readonly CustomerDocKey[] = [
  'doc_claim_form', 'doc_rc', 'doc_rc_back', 'doc_dl', 'doc_dl_back', 'doc_insurance',
  'doc_aadhaar', 'doc_aadhaar_back', 'doc_pan', 'doc_gst', 'doc_company_pan', 'doc_bank_detail',
]

const INDIVIDUAL_DOCS: { key: CustomerDocKey; label: string }[] = [
  { key: 'doc_claim_form', label: 'Claim form' },
  { key: 'doc_rc', label: 'RC (front)' },
  { key: 'doc_rc_back', label: 'RC (back)' },
  { key: 'doc_dl', label: 'Driving licence (front)' },
  { key: 'doc_dl_back', label: 'Driving licence (back)' },
  { key: 'doc_insurance', label: 'Policy copy' },
  { key: 'doc_aadhaar', label: 'Aadhaar (front)' },
  { key: 'doc_aadhaar_back', label: 'Aadhaar (back)' },
  { key: 'doc_pan', label: 'PAN card' },
]

const FIRM_DOCS: { key: CustomerDocKey; label: string }[] = [
  { key: 'doc_gst', label: 'GST certificate' },
  { key: 'doc_company_pan', label: 'Company PAN' },
  { key: 'doc_bank_detail', label: 'Bank details' },
]

/** Firm card: customer_type "firm" (or a company / GST type, as the customer app reads it). */
export function isFirmCustomer(customerType: string | null | undefined): boolean {
  const t = String(customerType ?? '').trim().toLowerCase()
  return t === 'firm' || t.includes('company') || t.includes('gst')
}

/** Documents to collect for the card, in screen order; firm cards add GST, company PAN and bank details. */
export function customerDocList(customerType: string | null | undefined): { key: CustomerDocKey; label: string }[] {
  return isFirmCustomer(customerType) ? [...INDIVIDUAL_DOCS, ...FIRM_DOCS] : [...INDIVIDUAL_DOCS]
}

// ── surveyor email (DBL-0300) ───────────────────────────────────────────────

/** Same shape the database reads as an email: something@something.tld, no spaces. */
const EMAIL_SHAPE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

export function cleanEmail(v: string | null | undefined): string {
  return String(v ?? '').trim()
}

export function emailOk(v: string | null | undefined): boolean {
  return EMAIL_SHAPE.test(cleanEmail(v))
}

/** Blank is fine (saved as empty); anything else must look like an email. */
export function surveyorEmailProblem(v: string | null | undefined): string | null {
  const e = cleanEmail(v)
  if (!e || emailOk(e)) return null
  return 'Surveyor email looks wrong. Type it like name@example.com, or leave it blank.'
}

export type SurveyorOption = { name: string; phone: string; email: string | null }

/** The list surveyor whose name is exactly what was typed (case and outer spaces ignored). */
export function findSurveyorByName<T extends SurveyorOption>(list: readonly T[], typed: string | null | undefined): T | null {
  const key = String(typed ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
  if (!key) return null
  return list.find((s) => s.name.replace(/\s+/g, ' ').trim().toLowerCase() === key) ?? null
}

/**
 * Email box after a surveyor is picked (or typed): the list row's email when it has one; without it,
 * keep what is in the box, unless the box still holds the email filled by an earlier pick (then empty it).
 */
export function emailAfterPick(current: string, picked: string | null | undefined, filledByEarlierPick: string | null): string {
  const e = cleanEmail(picked)
  if (e) return e
  if (filledByEarlierPick && cleanEmail(current) === cleanEmail(filledByEarlierPick)) return ''
  return current
}

/** Picker line under the surveyor's name: phone, and email when the list has one. */
export function surveyorOptionLine(s: SurveyorOption): string {
  return [s.phone, cleanEmail(s.email)].filter(Boolean).join(' · ')
}

export type SurveyorEmailSource = 'card' | 'surveyor_list' | 'last_used' | 'none'

/** Note under a prefilled email box; null when the suggestion should not fill the box. */
export function surveyorEmailPrefillNote(source: SurveyorEmailSource | string | null | undefined): string | null {
  if (source === 'surveyor_list') return 'From the surveyor list. Save to keep it on this car.'
  if (source === 'last_used') return 'Last used for this surveyor. Save to keep it on this car.'
  return null
}
