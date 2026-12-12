/**
 * bodyshop-doc-read/extract.ts — prompt and result checks for reading an insurer's approval copy
 * (Repair Tracker redesign phase 7). Pure: no Deno / network imports (tested by
 * scripts/bodyshop-notify.harness.ts).
 */

export const READ_SYSTEM = `You read documents for a car dealership bodyshop in India.
You get one insurer document: usually the surveyor's approval / assessment sheet for an accident repair claim.
Read ONLY what is printed. Never guess or invent a number, name or part. If a value is not on the document, use null.

Reply ONLY with JSON of this shape:
{
  "document_type": "approval" | "estimate" | "do" | "other",
  "insurer": string | null,
  "claim_no": string | null,
  "reg_number": string | null,
  "surveyor": string | null,
  "approved_amount": number | null,      // total net amount the insurer approved / assessed as payable, in rupees
  "parts_amount": number | null,
  "labour_amount": number | null,
  "paint_amount": number | null,
  "depreciation_amount": number | null,
  "excess_amount": number | null,        // compulsory / voluntary excess (deductible)
  "lines": [ { "description": string, "kind": "part" | "labour" | "paint", "action": "replace" | "repair" | "paint" | null, "amount": number | null } ],
  "notes": string                         // one short line: what could not be read, or ""
}
Amounts are plain numbers without commas or the rupee sign. List every approved line you can read, in order.
Do not include lines the surveyor rejected or struck out.`

export type ReadLine = { description: string; kind: 'part' | 'labour' | 'paint'; action: 'replace' | 'repair' | 'paint' | null; amount: number | null }
export type ReadResult = {
  document_type: 'approval' | 'estimate' | 'do' | 'other'
  insurer: string | null
  claim_no: string | null
  reg_number: string | null
  surveyor: string | null
  approved_amount: number | null
  parts_amount: number | null
  labour_amount: number | null
  paint_amount: number | null
  depreciation_amount: number | null
  excess_amount: number | null
  lines: ReadLine[]
  notes: string
}

function amount(v: unknown): number | null {
  if (v == null || v === '') return null
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[₹,\s]/g, '').replace(/^Rs\.?/i, ''))
  if (!Number.isFinite(n) || n < 0 || n > 1e8) return null
  return Math.round(n * 100) / 100
}
function text(v: unknown, max = 120): string | null {
  if (typeof v !== 'string') return null
  const t = v.replace(/\s+/g, ' ').trim().slice(0, max)
  return t || null
}

/** Clean what the model returned: wrong types become null, odd lines are dropped. */
export function cleanReadResult(raw: unknown): ReadResult {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const docType = ['approval', 'estimate', 'do', 'other'].includes(String(r.document_type)) ? (r.document_type as ReadResult['document_type']) : 'other'
  const lines: ReadLine[] = []
  for (const l of Array.isArray(r.lines) ? r.lines.slice(0, 200) : []) {
    const o = (l && typeof l === 'object' ? l : {}) as Record<string, unknown>
    const description = text(o.description)
    if (!description) continue
    const kind = (['part', 'labour', 'paint'].includes(String(o.kind)) ? o.kind : 'part') as ReadLine['kind']
    const action = (['replace', 'repair', 'paint'].includes(String(o.action)) ? o.action : null) as ReadLine['action']
    lines.push({ description, kind, action, amount: amount(o.amount) })
  }
  return {
    document_type: docType,
    insurer: text(r.insurer),
    claim_no: text(r.claim_no, 60),
    reg_number: text(r.reg_number, 20),
    surveyor: text(r.surveyor),
    approved_amount: amount(r.approved_amount),
    parts_amount: amount(r.parts_amount),
    labour_amount: amount(r.labour_amount),
    paint_amount: amount(r.paint_amount),
    depreciation_amount: amount(r.depreciation_amount),
    excess_amount: amount(r.excess_amount),
    lines,
    notes: text(r.notes, 300) ?? '',
  }
}

/** Same normalisation as public.normalize_insurance_claim_no / registration compare. */
export function sameRef(a: string | null | undefined, b: string | null | undefined): boolean | null {
  const n = (v: string | null | undefined) => String(v ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '')
  if (!n(a) || !n(b)) return null
  return n(a) === n(b)
}

/** Content part for the OpenAI chat API: image as data URL, PDF as a file. Null when the type is not readable. */
export function contentPartFor(contentType: string | null | undefined, base64: string, fileName = 'document.pdf'):
  | { type: 'image_url'; image_url: { url: string; detail: 'high' } }
  | { type: 'file'; file: { filename: string; file_data: string } }
  | null {
  const ct = String(contentType ?? '').toLowerCase()
  if (ct === 'image/jpeg' || ct === 'image/jpg' || ct === 'image/png' || ct === 'image/webp') {
    return { type: 'image_url', image_url: { url: `data:${ct === 'image/jpg' ? 'image/jpeg' : ct};base64,${base64}`, detail: 'high' } }
  }
  if (ct === 'application/pdf') return { type: 'file', file: { filename: fileName, file_data: `data:application/pdf;base64,${base64}` } }
  return null
}
