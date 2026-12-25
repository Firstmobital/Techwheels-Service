// Pure helpers for the car-screen edits (no Supabase): parsing the JSON/text the classic page stored.

export type ApprovedPart = { part_no: string; part_description: string; approved_at: string; approved_by: string }
export type ApprovedPartsPayload = { version: 1; parts?: ApprovedPart[]; finalized_at: string | null; finalized_by: string | null }

/** Approved parts saved by the classic page (JSON) or by the approval-copy reading (plain text lines). */
export function parseApprovedParts(raw: string | null | undefined): { parts: ApprovedPart[]; text: string | null } {
  const v = String(raw ?? '').trim()
  if (!v) return { parts: [], text: null }
  try {
    const p = JSON.parse(v) as ApprovedPartsPayload
    if (p && Array.isArray(p.parts)) return { parts: p.parts, text: null }
  } catch {
    /* plain text */
  }
  return { parts: [], text: v }
}

export function stripRejectedDoc(raw: string[] | null | undefined, key: string): string[] {
  return (Array.isArray(raw) ? raw : []).filter((e) => {
    const s = String(e ?? '').trim()
    return s !== key && !s.startsWith(`${key}::`)
  })
}

export function rejectedDocReason(raw: string[] | null | undefined, key: string): string | null | undefined {
  for (const e of Array.isArray(raw) ? raw : []) {
    const s = String(e ?? '').trim()
    if (s === key) return null
    if (s.startsWith(`${key}::`)) return s.slice(key.length + 2).trim() || null
  }
  return undefined
}

// ── extra approvals (additional_approval JSON, same shape the classic Survey tab reads and writes) ──
export type ExtraPartStatus = 'pending' | 'approved' | 'rejected'
export type ExtraPart = {
  index: number
  part_no: string | null
  part_description: string | null
  reason: string | null
  image: { bucket: string | null; path: string } | null
  status: ExtraPartStatus
  decided_at: string | null
  decided_by: string | null
  photo: { bucket: string | null; path: string; name: string | null } | null
}
export type Json = Record<string, unknown>
const st = (v: unknown, dflt: ExtraPartStatus): ExtraPartStatus => (v === 'pending' || v === 'approved' || v === 'rejected' ? v : dflt)
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null)

export function parseExtraApprovals(raw: string | null | undefined): { parts: ExtraPart[]; requestedAt: string | null; requestedBy: string | null; text: string | null } {
  const t = String(raw ?? '').trim()
  if (!t) return { parts: [], requestedAt: null, requestedBy: null, text: null }
  let o: Json
  try {
    o = JSON.parse(t) as Json
  } catch {
    return { parts: [], requestedAt: null, requestedBy: null, text: t }
  }
  const req = (o.request ?? {}) as Json
  const dec = (o.decision ?? {}) as Json
  let reqParts = Array.isArray(req.parts) ? (req.parts as Json[]) : []
  reqParts = reqParts.filter((p) => p && (p.part_no || p.part_description || p.reason || p.part_image_path))
  if (!reqParts.length && (req.part_no || req.part_description || req.reason || req.part_image_path)) reqParts = [req]
  const legacy = st(dec.status, 'pending')
  const byIdx = new Map<number, Json>()
  for (const d of Array.isArray(dec.parts) ? (dec.parts as Json[]) : []) {
    const i = Number(d?.part_index)
    if (Number.isInteger(i) && i >= 0) byIdx.set(i, d)
  }
  const parts = reqParts.map((p, i): ExtraPart => {
    const d = byIdx.get(i)
    const photoPath = str(d?.approval_photo_path) ?? str(dec.approval_photo_path)
    return {
      index: i,
      part_no: str(p.part_no),
      part_description: str(p.part_description),
      reason: str(p.reason),
      image: str(p.part_image_path) ? { bucket: str(p.part_image_bucket), path: String(p.part_image_path) } : null,
      status: st(d?.status, legacy),
      decided_at: str(d?.decided_at) ?? str(dec.decided_at),
      decided_by: str(d?.decided_by) ?? str(dec.decided_by),
      photo: photoPath ? { bucket: str(d?.approval_photo_bucket) ?? str(dec.approval_photo_bucket), path: photoPath, name: str(d?.approval_photo_file_name) ?? str(dec.approval_photo_file_name) } : null,
    }
  })
  return { parts, requestedAt: str(req.requested_at), requestedBy: str(req.requested_by), text: null }
}


/** New additional_approval JSON after a decision or a new approval photo on one part. Other keys are kept. */
export function applyExtraDecision(
  raw: string,
  index: number,
  change: { status?: 'approved' | 'rejected'; photo: ExtraPart['photo']; by: string | null; now: string },
): string {
  const o = JSON.parse(raw) as Json
  const cur = parseExtraApprovals(raw).parts
  if (!cur[index]) throw new Error('Extra part not found.')
  if (change.status === 'approved' && !change.photo) throw new Error('Upload the approval photo first.')
  const next = cur.map((p) => (p.index !== index ? p : {
    ...p,
    photo: change.photo,
    ...(change.status ? { status: change.status, decided_at: change.now, decided_by: change.by } : {}),
  }))
  const pending = next.some((p) => p.status === 'pending')
  const all = (x: ExtraPartStatus) => next.every((p) => p.status === x)
  const dec = (o.decision ?? {}) as Json
  o.version = o.version ?? 1
  o.decision = {
    ...dec,
    // same rule as the classic page: mixed or open → 'pending' (per-part statuses decide what is done)
    status: pending ? 'pending' : all('approved') ? 'approved' : all('rejected') ? 'rejected' : 'pending',
    parts: next.map((p) => ({
      part_index: p.index,
      status: p.status,
      decided_at: p.decided_at,
      decided_by: p.decided_by,
      approval_photo_bucket: p.photo?.bucket ?? null,
      approval_photo_path: p.photo?.path ?? null,
      approval_photo_file_name: p.photo?.name ?? null,
    })),
    ...(change.status ? { decided_at: change.now, decided_by: change.by } : {}),
  }
  return JSON.stringify(o)
}

/**
 * Surveyor email on the Survey & approval form (DBL-0300): blank saves as null; anything else must look like
 * name@domain.tld (same shape the database checks in bodyshop_surveyor_email_suggestion).
 */
export function cleanSurveyorEmail(raw: string | null | undefined): string | null {
  const v = String(raw ?? '').trim()
  if (!v) return null
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) throw new Error('The surveyor email does not look right. Write it like name@example.com, or leave it blank.')
  return v
}
