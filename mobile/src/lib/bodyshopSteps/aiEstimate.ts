/**
 * Step 2 estimate made by an AI employee and approved by a person (DBL-0328).
 * Pure functions only (tested in aiEstimate.test.ts). Totals shown after a save always come from the database.
 */
import type { PaymentType } from './appSteps'

export type AiStatus = 'collecting' | 'queued' | 'working' | 'needs_staff' | 'draft' | 'approved' | 'done' | 'own'
export type LineKind = 'part' | 'labour' | 'paint' | 'consumable'
export type LineAction = 'replace' | 'repair' | 'remove_refit'
export type LineSection = 'visible' | 'possible'

export type EstimateLine = {
  id?: string
  section: LineSection
  kind: LineKind
  action: LineAction | null
  part_no: string | null
  labour_code: string | null
  description: string
  hsn: string | null
  qty: number
  hours: number | null
  rate: number | null
  gst_pct: number
  total?: number | null
  rate_source?: string | null
  evidence?: string | null
  added_by?: string | null
  changed_by?: string | null
}

export type EstimateTotals = {
  parts?: number; labour?: number; taxable?: number; gst?: number; total?: number
  possible_total?: number; lines?: number; missing_rates?: number
}

export type EstimatePhoto = { slot: string | null; source: string; media_id: number; storage_bucket: string; storage_path: string; taken_at: string | null }
export type EstimateVideo = {
  id: number; storage_bucket: string; storage_path: string; seconds: number | null; taken_at: string | null
  transcript: string | null; transcript_status: 'queued' | 'processing' | 'done' | 'failed' | null
}

export type AiEstimate = {
  enabled: boolean
  min_photos: number
  status: AiStatus | null
  vehicle_kind: 'EV' | 'PV' | null
  wait_reason: string | null
  staff_reason: string | null
  ai_note: string | null
  rev: number
  version: number
  lines: EstimateLine[]
  totals: EstimateTotals
  approved_by_name: string | null
  approved_at: string | null
  photos: EstimatePhoto[]
  video: EstimateVideo | null
  can_edit: boolean
  can_approve: boolean
  manager_limit: number | null
}

export const PHOTO_SLOTS: readonly { id: string; label: string }[] = [
  { id: 'front', label: 'Front' }, { id: 'back', label: 'Back' }, { id: 'left', label: 'Left' }, { id: 'right', label: 'Right' },
  ...[1, 2, 3, 4, 5, 6].map((n) => ({ id: `damage${n}`, label: `Damage ${n}` })),
]
export const VIDEO_MAX_SECONDS = 90
export const VIDEO_MIN_SECONDS = 5

export const KIND_LABEL: Record<LineKind, string> = { part: 'Part', labour: 'Labour', paint: 'Paint', consumable: 'Consumable' }
export const ACTION_LABEL: Record<LineAction, string> = { replace: 'Replace', repair: 'Repair', remove_refit: 'Remove & refit' }

export type EstimateView = 'form' | 'choose' | 'collect' | 'working' | 'staff' | 'draft' | 'approved' | 'done'

/** Which screen step 2 shows. 'form' = staff enter amount and file themselves, exactly as before. */
export function estimateView(p: {
  ai: AiEstimate | null
  atStep2: boolean
  hasAmount: boolean
  /** what the person tapped on this phone; nothing is saved until the first photo */
  picked: 'ai' | 'own' | null
}): EstimateView {
  const { ai } = p
  if (!ai || !ai.enabled) return 'form'
  switch (ai.status) {
    case 'draft': return 'draft'
    case 'approved': return 'approved'
    case 'done': return 'done'
    case 'own': return 'form'
    case 'queued':
    case 'working': return p.atStep2 ? 'working' : 'form'
    case 'needs_staff': return p.atStep2 ? 'staff' : 'form'
    default:
  }
  if (!p.atStep2 || p.hasAmount || !ai.can_edit) return 'form'
  if (p.picked === 'own') return 'form'
  const begun = !!ai.video || ai.photos.some((x) => x.source === 'estimate')
  return p.picked === 'ai' || begun ? 'collect' : 'choose'
}

export function photoBySlot(photos: EstimatePhoto[]): Map<string, EstimatePhoto> {
  return new Map(photos.filter((p) => p.slot).map((p) => [p.slot as string, p]))
}

/** What is still needed before the AI starts, for the footer. */
export function mediaLeft(ai: Pick<AiEstimate, 'photos' | 'video' | 'min_photos'>): string[] {
  const n = ai.min_photos - photoBySlot(ai.photos).size
  return [...(n > 0 ? [`${n} photo${n === 1 ? '' : 's'}`] : []), ...(ai.video ? [] : ['the video'])]
}

/** One line for the "AI is working" screen or the wait after the last photo. */
export function waitText(ai: Pick<AiEstimate, 'status' | 'video' | 'wait_reason' | 'vehicle_kind'>): string {
  if (ai.status === 'working') return `The ${ai.vehicle_kind ?? 'AI'} estimate employee is finding the parts, labour and rates.`
  if (ai.status === 'queued') return `Sent to the ${ai.vehicle_kind ?? 'AI'} estimate employee. It starts by itself.`
  if (ai.wait_reason) return ai.wait_reason
  const t = ai.video?.transcript_status
  if (t === 'queued' || t === 'processing') return 'Writing down what you said in the video…'
  return 'Everything is there. The AI starts in a moment.'
}

const num = (t: string) => { const s = t.replace(/[₹,\s]/g, ''); return /^\d+(\.\d+)?$/.test(s) ? Number(s) : null }

export type LineDraft = {
  section: LineSection; kind: LineKind; action: LineAction | null; description: string
  code: string; qty: string; rate: string; gst: string
}

export function lineToDraft(l?: EstimateLine | null): LineDraft {
  return {
    section: l?.section ?? 'visible', kind: l?.kind ?? 'part', action: l ? l.action : 'replace', description: l?.description ?? '',
    code: (l?.kind && l.kind !== 'part' ? l.labour_code : l?.part_no) ?? '',
    qty: String(l?.qty ?? 1), rate: l?.rate == null ? '' : String(l.rate), gst: String(l?.gst_pct ?? 18),
  }
}

/** The edited line, or what is wrong with it. An empty rate is allowed (it must be filled before approval). */
export function draftToLine(d: LineDraft, old?: EstimateLine | null): { line: EstimateLine } | { error: string } {
  const description = d.description.trim()
  if (description.length < 2) return { error: 'Write what it is, e.g. Front bumper.' }
  const qty = num(d.qty)
  if (!qty || qty > 999) return { error: 'Check the quantity.' }
  const rate = d.rate.trim() ? num(d.rate) : null
  if (d.rate.trim() && (!rate || rate > 9_999_999)) return { error: 'Check the rate. Numbers only, before GST.' }
  const gst = num(d.gst)
  if (gst == null || gst > 40) return { error: 'Check the GST %.' }
  const code = d.code.trim().toUpperCase() || null
  return {
    line: {
      ...old, section: d.section, kind: d.kind, action: d.action, description, qty, rate, gst_pct: gst,
      part_no: d.kind === 'part' ? code : null, labour_code: d.kind === 'part' ? null : code,
      hsn: old?.hsn ?? null, hours: old?.hours ?? null,
    },
  }
}

/** With GST, the same rounding as the database (each tax half to 2 decimals). For the line editor only. */
export function lineTotal(qty: number | null, rate: number | null, gst: number | null): number | null {
  if (!qty || !rate || gst == null) return null
  const r = (x: number) => Math.round((x + Number.EPSILON) * 100) / 100
  const taxable = r(qty * r(rate))
  return r(taxable + 2 * r((taxable * gst) / 200))
}
export const draftTotal = (d: LineDraft) => lineTotal(num(d.qty), num(d.rate), num(d.gst))

/** Why "Approve" cannot be pressed, or null. */
export function approveBlock(ai: Pick<AiEstimate, 'lines' | 'totals' | 'can_approve'>): string | null {
  const missing = Number(ai.totals.missing_rates ?? 0)
  if (missing > 0) return `${missing} line${missing === 1 ? ' has' : 's have'} no rate. Tap to fill ${missing === 1 ? 'it' : 'them'}.`
  if (!(Number(ai.totals.total ?? 0) > 0)) return 'Add at least one line with a rate.'
  if (!ai.can_approve) return "Only this car's advisor, a manager or the owner can approve."
  return null
}

/** What happens after "Approve", in plain words. */
export function approveText(pt: PaymentType | null | undefined, total: string, nextLabel: string | null, atStep2: boolean): string {
  const base = `${total}. The PDF is made and attached, and the amount is filled in.`
  if (!atStep2) return base
  if (pt === 'cash') return `${base} The customer gets the amount on WhatsApp. The car moves on after the customer's OK.`
  return nextLabel ? `${base} The car then moves to ${nextLabel} by itself.` : base
}
