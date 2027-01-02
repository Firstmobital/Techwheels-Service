/** Settings, Insurance companies: where the details go on an insurer's blank claim form. */
import type { ClaimFormItem } from '../../../supabase/functions/_shared/claimFormMaps.ts'
import type { ClaimFormKey } from '../../../supabase/functions/_shared/claimFormSetup.ts'
import { invokeClaimFn } from './claimIntimationForm'

export type { ClaimFormItem, ClaimFormKey }
export type ClaimFormStatus = 'ready' | 'draft' | 'blank' | 'error'
export type OpenedClaimForm = {
  sha256: string
  pdf: Uint8Array
  keys: ClaimFormKey[]
  sample: Record<string, string>
  status: 'approved' | 'draft' | 'none'
  map: { unit: number; size: number; items: ClaimFormItem[] } | null
}
export type FormPlaces = { sha256: string; size: number; items: ClaimFormItem[] }

const bytesOf = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))

export async function claimFormStatuses(): Promise<Record<number, ClaimFormStatus>> {
  const { forms } = await invokeClaimFn<{ forms: Array<{ id: number; status: ClaimFormStatus }> }>({ action: 'form_setup_status' })
  return Object.fromEntries(forms.map((f) => [f.id, f.status]))
}

export async function openClaimForm(companyId: number): Promise<OpenedClaimForm> {
  const { pdf_base64, ...rest } = await invokeClaimFn<Omit<OpenedClaimForm, 'pdf'> & { pdf_base64: string }>({ action: 'form_setup_open', company_id: companyId })
  return { ...rest, pdf: bytesOf(pdf_base64) }
}

export async function readClaimForm(layout: string): Promise<Record<string, string>> {
  return (await invokeClaimFn<{ places: Record<string, string> }>({ action: 'form_setup_read', layout })).places
}

export async function testPrintClaimForm(companyId: number, places: FormPlaces): Promise<Uint8Array> {
  return bytesOf((await invokeClaimFn<{ pdf_base64: string }>({ action: 'form_setup_test', company_id: companyId, ...places })).pdf_base64)
}

export async function saveClaimForm(companyId: number, places: FormPlaces, approve: boolean): Promise<void> {
  await invokeClaimFn({ action: 'form_setup_save', company_id: companyId, approve, ...places })
}
