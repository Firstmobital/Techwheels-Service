// Which checklist items act right in their row (CarQuickActions.tsx).
import type { EditableDocKey } from '../../lib/api/bodyshopCarEdits'

export type UploadSpec = { doc: EditableDocKey | 'photos' | 'invoice'; label: string; accept: string; multiple?: boolean; ok: string }
export const UPLOADS: Record<string, UploadSpec> = {
  receive_photos: { doc: 'photos', label: 'Upload car photos', accept: 'image/*', multiple: true, ok: 'Car photos added.' },
  claim_form: { doc: 'doc_claim_form', label: 'Upload the claim form', accept: 'image/*,application/pdf', ok: 'Claim form uploaded.' },
  doc_rc: { doc: 'doc_rc', label: 'Upload the RC', accept: 'image/*,application/pdf', ok: 'RC uploaded.' },
  doc_dl: { doc: 'doc_dl', label: 'Upload the DL', accept: 'image/*,application/pdf', ok: 'Driving licence uploaded.' },
  doc_policy: { doc: 'doc_insurance', label: 'Upload the policy', accept: 'image/*,application/pdf', ok: 'Policy uploaded.' },
  approval_copy: { doc: 'doc_survey_approval', label: 'Upload the approval copy', accept: 'image/*,application/pdf', ok: 'Approval copy uploaded. It ticks once the customer approves it in the customer app.' },
  invoice_copy: { doc: 'invoice', label: 'Upload the invoice copy', accept: 'image/*,application/pdf', ok: 'Invoice copy uploaded.' },
}

export type EditKind = 'jobcard' | 'estimate' | 'claim' | 'survey_date' | 'surveyor' | 'approved_amount'
export const EDITS: Record<string, { kind: EditKind; label: string }> = {
  job_card_no: { kind: 'jobcard', label: 'Fix the job card number' },
  estimate: { kind: 'estimate', label: 'Enter the estimate' },
  claim_intimation_no: { kind: 'claim', label: 'Enter the claim intimation no.' },
  survey_date: { kind: 'survey_date', label: 'Enter the survey date' },
  surveyor: { kind: 'surveyor', label: 'Enter the surveyor' },
  approved_amount: { kind: 'approved_amount', label: 'Enter the approved amount' },
}

/** "Floor and team assigned": while the car has no floor, the row sends it to Floor 2 / 3 right there. */
export function hasQuickAction(key: string, card?: { bodyshop_floor?: string | null }): boolean {
  if (key === 'floor_team') return !String(card?.bodyshop_floor ?? '').trim()
  return key in UPLOADS || key in EDITS
}

