/**
 * Steps 6–9 in the app (re-inspection, invoice, DO, delivery): pure helpers.
 * Step 6 is the re-inspection (insurance only) and step 7 the invoice (every car), since DBL-0269.
 * The rules match the database gates (bodyshop_step_item_auto, bodyshop_short_payment_state)
 * and the web car screen (CarMoney).
 */

export type ShortReasonCode =
  | 'depreciation' | 'excess' | 'part_rejected' | 'labour_reduced' | 'paint_reduced' | 'not_covered' | 'salvage' | 'other'

export const SHORT_REASONS: readonly { code: ShortReasonCode; label: string }[] = [
  { code: 'depreciation', label: 'Depreciation on parts' },
  { code: 'excess', label: 'Compulsory excess / deductible' },
  { code: 'part_rejected', label: 'Part rejected by surveyor' },
  { code: 'labour_reduced', label: 'Labour reduced' },
  { code: 'paint_reduced', label: 'Paint % reduced' },
  { code: 'not_covered', label: 'Not covered by policy' },
  { code: 'salvage', label: 'Salvage value' },
  { code: 'other', label: 'Other' },
]

export function shortReasonLabel(code: string | null | undefined): string {
  return SHORT_REASONS.find((r) => r.code === code)?.label ?? 'Choose reason'
}

/** Which of steps 6–9 this car is at (null when it is somewhere else or not active). */
export function finishStepOf(step: number | null | undefined, overallStatus: string | null | undefined): 6 | 7 | 8 | 9 | null {
  if (overallStatus !== 'active') return null
  const s = Number(step)
  return s === 6 || s === 7 || s === 8 || s === 9 ? s : null
}

/** Insurance cars (null payment type counts as insurance) go through 6 and 8. */
export function isInsuranceCar(paymentType: string | null | undefined): boolean {
  return paymentType !== 'cash' && paymentType !== 'foc'
}

const round2 = (n: number) => Math.round(n * 100) / 100

/** The database asks for a reason when the invoice differs from DMS by more than ₹0.50. */
export function invoiceNeedsReason(invoice: number | null, dms: number | null | undefined): boolean {
  return invoice != null && dms != null && Math.abs(invoice - Number(dms)) > 0.5
}

/** Gate "Matches DMS invoice": within ₹1. Null when one side is missing. */
export function matchesDms(invoice: number | null | undefined, dms: number | null | undefined): boolean | null {
  if (invoice == null || dms == null) return null
  return Math.abs(Number(invoice) - Number(dms)) < 1
}

/** Invoice − DO, or null when either is missing. */
export function shortAmount(invoice: number | null | undefined, doAmount: number | null | undefined): number | null {
  if (invoice == null || doAmount == null) return null
  return round2(Number(invoice) - Number(doAmount))
}

export type ReasonLine = { code: ShortReasonCode | null; amount: string; note: string }

/** Reads "1,234.50" / "₹ 1234" as rupees; blank → 0; anything else → NaN. */
export function lineAmount(text: string): number {
  const t = text.replace(/[₹,\s]/g, '')
  if (!t) return 0
  return /^\d+(\.\d{1,2})?$/.test(t) ? Number(t) : NaN
}

export type ReasonsCheck = { total: number; gap: number | null; ok: boolean; problem: string | null }

/**
 * Same rule as bodyshop_short_payment_state: ok when nothing is short (≤ ₹0.50),
 * or the reasons add up to invoice − DO within ₹1.
 */
export function checkReasons(short: number | null, lines: ReasonLine[]): ReasonsCheck {
  const filled = lines.filter((l) => l.code || l.amount.trim() || l.note.trim())
  const amounts = filled.map((l) => lineAmount(l.amount))
  const total = round2(amounts.reduce((t, a) => t + (Number.isNaN(a) ? 0 : a), 0))
  if (amounts.some((a) => Number.isNaN(a))) return { total, gap: null, ok: false, problem: 'Amounts must be numbers.' }
  if (filled.some((l) => !l.code)) return { total, gap: null, ok: false, problem: 'Choose a reason for every line.' }
  if (filled.some((l) => l.code === 'other' && !l.note.trim())) return { total, gap: null, ok: false, problem: 'Write a note for "Other".' }
  if (short == null) return { total, gap: null, ok: false, problem: 'Save the invoice and DO amount first.' }
  const gap = round2(short - total)
  if (short <= 0.5) return { total, gap, ok: total === 0 || Math.abs(gap) <= 1, problem: total === 0 || Math.abs(gap) <= 1 ? null : 'Nothing is short; remove the reasons.' }
  const ok = Math.abs(gap) <= 1
  return { total, gap, ok, problem: ok ? null : gap > 0 ? `₹${gap.toLocaleString('en-IN')} still to explain.` : `Reasons are ₹${(-gap).toLocaleString('en-IN')} more than the short amount.` }
}

/** Steps 6–9 this car goes through: insurance 6, 7, 8, 9; cash / FOC only 7 and 9. */
export function finishStepsFor(paymentType: string | null | undefined): number[] {
  return isInsuranceCar(paymentType) ? [6, 7, 8, 9] : [7, 9]
}

export type RiExtrasCheck = { ok: boolean; customer: number | null; insurance: number | null; problem: string | null }

/**
 * Re-inspection extras (step 6): same rule as bodyshop_save_final_labour and the step 6 gate. Parts entry must be done; the
 * labour from the customer and from the insurance (DBL-0373) must each be a number of rupees, 0 or more (0 allowed).
 */
export function checkRiExtras(partsEntryDone: boolean, customerText: string, insuranceText: string): RiExtrasCheck {
  const read = (s: string) => {
    const t = s.replace(/[₹,\s]/g, '')
    return t && /^\d+(\.\d{1,2})?$/.test(t) ? Number(t) : null
  }
  const customer = read(customerText), insurance = read(insuranceText)
  const empty = !customerText.trim() || !insuranceText.trim()
  if (empty) return { ok: false, customer, insurance, problem: 'Enter the final labour amount from the customer and from the insurance (0 if none).' }
  if (customer == null || insurance == null) return { ok: false, customer, insurance, problem: 'Final labour amount must be a number in rupees, like 4500 or 4500.50.' }
  // The tick may be saved as not done (to undo a wrong tick); the car leaves step 6 only once it is done.
  if (!partsEntryDone) return { ok: true, customer, insurance, problem: 'Saved as not done: the car moves on from step 6 only once "Parts entry done" is ticked.' }
  return { ok: true, customer, insurance, problem: null }
}

export type RiDoneBy = 'floor_incharge' | 'surveyor' | 'other'

export const RI_DONE_BY: readonly { key: RiDoneBy; label: string }[] = [
  { key: 'surveyor', label: 'Surveyor' },
  { key: 'floor_incharge', label: 'Floor Incharge' },
  { key: 'other', label: 'Other' },
]

/** Name saved in reinspection_by, as the old Floor screen does. Null when a name is still needed. */
export function riDoneByName(type: RiDoneBy, typed: string, surveyorName: string | null | undefined): string | null {
  const t = typed.trim()
  if (type === 'other') return t || null
  if (t) return t
  if (type === 'surveyor') return (surveyorName ?? '').trim() || 'Surveyor'
  return 'Floor Incharge'
}

/** Old cards may hold any spelling; map it to one of the three. */
export function normaliseRiType(v: string | null | undefined): RiDoneBy | null {
  const s = String(v ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_')
  if (s === 'floor_incharge' || s === 'surveyor' || s === 'other') return s
  return null
}

// ── step 6: floor incharge name + re-inspection photos (DBL-0307) ─────────────
export type RiFloorIncharge = { name: string; code: string; hint: string }

/** Owner's list: the floor incharges who may record a re-inspection (fixed here, not read from the employee list). */
export const RI_FLOOR_INCHARGES: readonly RiFloorIncharge[] = [
  { name: 'PRATEEK MAMODIA', code: 'PM2_3000840', hint: '3rd floor' },
  { name: 'RAM PRASAD', code: 'PRP1_3000840', hint: '2nd floor' },
]

const normCode = (v: string | null | undefined) => String(v ?? '').trim().toUpperCase()

/** True when this list entry is the signed-in person (their employee code matches). */
export function isMe(person: RiFloorIncharge, myEmployeeCode: string | null | undefined): boolean {
  const me = normCode(myEmployeeCode)
  return me !== '' && normCode(person.code) === me
}

/** The list entry saved as reinspection_by, if it is one of the floor incharges. */
export function riFloorInchargeByName(name: string | null | undefined): RiFloorIncharge | null {
  const n = String(name ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
  return n ? RI_FLOOR_INCHARGES.find((p) => p.name === n) ?? null : null
}

export type RiPhotoSource = 'gallery' | 'camera'

/**
 * "Re-inspection done" button: Floor Incharge needs a picked name and at least 1 photo;
 * Other needs a typed name; Surveyor works as before (no photos needed).
 */
export function riDoneEnabled(type: RiDoneBy, pickedName: string | null | undefined, photoCount: number, typedName: string): boolean {
  if (type === 'floor_incharge') return !!riFloorInchargeByName(pickedName) && photoCount >= 1
  if (type === 'other') return typedName.trim() !== ''
  return true
}

/** Photos added under this name (same person picked at upload); case and spaces ignored. */
export function riPhotosBy<T extends { uploaded_by_name: string | null }>(photos: T[], name: string | null | undefined): T[] {
  const key = String(name ?? '').trim().toUpperCase()
  if (!key) return []
  return photos.filter((p) => String(p.uploaded_by_name ?? '').trim().toUpperCase() === key)
}

/** Short line under the button saying what is still needed (null when nothing). */
export function riDoneMissing(type: RiDoneBy, pickedName: string | null | undefined, photoCount: number): string | null {
  if (type !== 'floor_incharge') return null
  if (!riFloorInchargeByName(pickedName)) return 'Pick your name first.'
  if (photoCount < 1) return 'Add at least 1 photo.'
  return null
}

/** Customer payment line on step 9 (accounts own this; the app only shows it). */
export function customerPaymentText(status: string | null | undefined, settlementKind: string | null | undefined): { text: string; done: boolean } {
  if ((settlementKind ?? '') === 'none') return { text: 'Nothing to collect from the customer', done: true }
  const s = String(status ?? '').trim().toLowerCase()
  if (s === 'received') return { text: settlementKind === 'refund' ? 'Refund given' : 'Customer payment received', done: true }
  if (s === 'partial') return { text: 'Part payment received; accounts to collect the rest', done: false }
  return { text: settlementKind === 'refund' ? 'Refund not given yet' : 'Customer payment not received yet', done: false }
}

/** File name safe for storage paths. */
export function safeFileName(name: string | null | undefined, fallback: string): string {
  const n = (name ?? '').trim() || fallback
  return n.replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80)
}
