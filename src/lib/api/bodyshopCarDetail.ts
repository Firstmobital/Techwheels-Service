// Read helpers for the 9-step car screen (Repair Tracker redesign phase 3).
// Every call is best-effort: a table that is not installed yet (9-step migration) or not readable
// for this user returns an empty list instead of failing the whole screen.
import { supabase } from '../supabase'
import { AUTODOC_BUCKET } from '../autodocStorage'
import type { RepairCard } from './bodyshopRepair'
import { getReceptionEntriesByIds } from './reception'
import { resolveModelFuel, type ServiceVehicleRecord, type VehicleModelFuel } from '../vehicleModelFuel'

export type PromisedChangeRow = {
  id: number
  old_at: string | null
  new_at: string
  reason: string | null
  changed_by: string | null
  changed_at: string
}
export type HoldEventRow = {
  id: number
  reason_code: string | null
  started_at: string
  ended_at: string | null
  actor: string | null
}
export type StageHistoryRow = {
  id: number
  from_stage: number | null
  to_stage: number
  source: string
  reason: string | null
  actor: string | null
  created_at: string
}
export type AlertLogRow = {
  id: number
  step: number | null
  alert_type: string
  recipients: string
  channel: string
  payload: Record<string, unknown>
  status: 'pending' | 'sent' | 'failed' | 'skipped'
  created_at: string
  sent_at: string | null
  /** phase 7 sender: why it was skipped / failed */
  error?: string | null
}
/** Phase 7: what was read from an uploaded insurer document (bodyshop_doc_reads). */
export type DocReadLine = { description: string; kind: 'part' | 'labour' | 'paint'; action: string | null; amount: number | null }
export type DocReadRow = {
  id: number
  doc_key: string
  status: 'queued' | 'reading' | 'done' | 'failed'
  result: {
    document_type?: string
    insurer?: string | null
    claim_no?: string | null
    reg_number?: string | null
    surveyor?: string | null
    approved_amount?: number | null
    parts_amount?: number | null
    labour_amount?: number | null
    paint_amount?: number | null
    depreciation_amount?: number | null
    excess_amount?: number | null
    lines?: DocReadLine[]
    notes?: string
    checks?: { claim_matches: boolean | null; reg_matches: boolean | null }
  } | null
  error: string | null
  created_at: string
  read_at: string | null
  applied_at: string | null
  applied_fields: string[] | null
}
/** Phase 7: DO email the insurance mailbox feed holds for this car. */
export type MailboxDo = {
  event_id: number
  claim_no: string | null
  insurer: string | null
  do_amount: number | null
  email_date: string | null
  email_subject: string | null
  matched_by: 'matcher' | 'claim_no'
}
export type IntakePhotoRow = {
  id: number
  storage_bucket: string | null
  storage_path: string
  drive_url: string | null
  drive_file_id?: string | null
  file_size_bytes?: number | null
  file_name: string | null
  uploaded_at: string | null
  uploaded_by: string | null
}
export type CardDocumentRow = {
  id: number
  doc_key: string
  storage_bucket: string | null
  storage_path: string | null
  drive_url: string | null
  drive_file_id?: string | null
  file_size_bytes?: number | null
  file_name: string | null
  content_type: string | null
  uploaded_by: string | null
  uploaded_at: string | null
}
export type PartsRequestRow = {
  id: number
  part_number: string | null
  part_description: string | null
  quantity: number | null
  status: string | null
  ordered_at: string | null
  eta_date: string | null
  received_at: string | null
  remarks: string | null
}
export type SettlementRow = {
  id: number
  invoice_number: string | null
  invoice_date: string | null
  invoice_amount: number | null
  invoice_dms_amount_at_save: number | null
  do_amount: number | null
  do_released_amount: number | null
  do_status: string | null
  do_reference: string | null
  customer_diff_amount: number | null
  customer_settlement_kind: string | null
  customer_payment_status: string | null
  invoice_amount_variance_reason: string | null
  updated_at: string | null
}

/** Floor roles in the order the floor works them; keys are the column prefixes in bodyshop_assignments. */
export const FLOOR_ROLES: readonly { key: string; label: string }[] = [
  { key: 'supervisor', label: 'Floor incharge' },
  { key: 'dentor', label: 'Denter' },
  { key: 'dentor_helper', label: 'Denter helper' },
  { key: 'painter', label: 'Painter' },
  { key: 'painter_helper', label: 'Painter helper' },
  { key: 'technician', label: 'Technician' },
  { key: 'electrician', label: 'Electrician' },
  { key: 'rubbing', label: 'Rubbing' },
  { key: 'det', label: 'Detailing' },
  { key: 'parts_incharge', label: 'Parts incharge' },
  { key: 'edp', label: 'EDP' },
]
export type FloorRoleRow = {
  key: string
  label: string
  name: string | null
  status: string | null
  remark: string | null
  inAt: string | null
  outAt: string | null
}
export type FloorAssignment = {
  id: number
  assignedAt: string | null
  completedAt: string | null
  reopenCount: number
  lastReopenReason: string | null
  roles: FloorRoleRow[]
}

async function safe<T>(p: PromiseLike<{ data: unknown; error: { message?: string } | null }>, fallback: T): Promise<T> {
  try {
    const { data, error } = await p
    if (error) return fallback
    return (data ?? fallback) as T
  } catch {
    return fallback
  }
}

/** Model as received at reception, and fuel from the DMS service record of the same car number. */
export async function getCarModelFuel(card: Pick<RepairCard, 'reg_number' | 'reception_entry_id'>): Promise<VehicleModelFuel> {
  const reg = String(card.reg_number ?? '').replace(/\s+/g, '').toUpperCase()
  const [entry, records] = await Promise.all([
    card.reception_entry_id
      ? getReceptionEntriesByIds([card.reception_entry_id]).then((r) => (r.error ? null : r.data?.[0] ?? null)).catch(() => null)
      : null,
    reg
      ? safe(
          supabase.from('all_service_data').select('model, product_line, powertrain_type')
            .eq('vehicle_registration_number', reg).order('last_updated_at', { ascending: false, nullsFirst: false }).limit(5),
          [] as ServiceVehicleRecord[],
        )
      : [],
  ])
  return resolveModelFuel(entry?.model, records)
}

export function listPromisedChanges(cardId: number): Promise<PromisedChangeRow[]> {
  return safe(
    supabase.from('bodyshop_promised_delivery_changes').select('id, old_at, new_at, reason, changed_by, changed_at')
      .eq('repair_card_id', cardId).order('changed_at', { ascending: false }).limit(50),
    [] as PromisedChangeRow[],
  )
}

export function listHoldEvents(cardId: number): Promise<HoldEventRow[]> {
  return safe(
    supabase.from('bodyshop_hold_events').select('id, reason_code, started_at, ended_at, actor')
      .eq('repair_card_id', cardId).order('started_at', { ascending: false }).limit(50),
    [] as HoldEventRow[],
  )
}

export function listStageHistory(cardId: number): Promise<StageHistoryRow[]> {
  return safe(
    supabase.from('bodyshop_repair_card_stage_history').select('id, from_stage, to_stage, source, reason, actor, created_at')
      .eq('repair_card_id', cardId).order('created_at', { ascending: false }).limit(80),
    [] as StageHistoryRow[],
  )
}

export function listCardAlerts(cardId: number): Promise<AlertLogRow[]> {
  return safe(
    // '*' so the phase 7 columns (error) come along once installed, without breaking before
    supabase.from('bodyshop_alert_log').select('*')
      .eq('repair_card_id', cardId).order('created_at', { ascending: false }).limit(80),
    [] as AlertLogRow[],
  )
}

export async function listIntakePhotos(card: Pick<RepairCard, 'id' | 'reception_entry_id'>): Promise<IntakePhotoRow[]> {
  const cols = 'id, storage_bucket, storage_path, drive_url, drive_file_id, file_size_bytes, file_name, uploaded_at, uploaded_by'
  const q = supabase.from('bodyshop_intake_vehicle_photos').select(cols)
  const filtered = card.reception_entry_id
    ? q.or(`repair_card_id.eq.${card.id},reception_entry_id.eq.${card.reception_entry_id}`)
    : q.eq('repair_card_id', card.id)
  // since DBL-0392 most cars are received without photos: the photos taken for the estimate are shown too (negative id)
  const [intake, estimate] = await Promise.all([
    safe(filtered.order('uploaded_at', { ascending: true }).limit(200), [] as IntakePhotoRow[]),
    safe(
      supabase.from('bodyshop_estimate_media').select('id, slot, storage_bucket, storage_path, file_size_bytes, created_at')
        .eq('repair_card_id', card.id).eq('kind', 'photo').eq('is_active', true).order('id'),
      [] as { id: number; slot: string | null; storage_bucket: string; storage_path: string; file_size_bytes: number | null; created_at: string }[],
    ),
  ])
  const rows: IntakePhotoRow[] = [...intake, ...estimate.map((p) => ({
    id: -p.id, storage_bucket: p.storage_bucket, storage_path: p.storage_path, drive_url: null, drive_file_id: null,
    file_size_bytes: p.file_size_bytes, file_name: `estimate_${p.slot ?? 'photo'}.jpg`, uploaded_at: p.created_at, uploaded_by: null,
  }))]
  const seen = new Set<string>()
  return rows.filter((r) => (seen.has(r.storage_path) ? false : (seen.add(r.storage_path), true)))
}

export async function listCardDocuments(card: Pick<RepairCard, 'id' | 'reception_entry_id'>): Promise<CardDocumentRow[]> {
  const cols = 'id, doc_key, storage_bucket, storage_path, drive_url, drive_file_id, file_size_bytes, file_name, content_type, uploaded_by, uploaded_at'
  const q = supabase.from('bodyshop_repair_card_documents').select(cols)
  const filtered = card.reception_entry_id
    ? q.or(`repair_card_id.eq.${card.id},reception_entry_id.eq.${card.reception_entry_id}`)
    : q.eq('repair_card_id', card.id)
  return safe(filtered.order('uploaded_at', { ascending: false }).limit(100), [] as CardDocumentRow[])
}

export function listCardPartsRequests(cardId: number): Promise<PartsRequestRow[]> {
  return safe(
    supabase.from('bodyshop_parts_requests')
      .select('id, part_number, part_description, quantity, status, ordered_at, eta_date, received_at, remarks')
      .eq('repair_card_id', cardId).order('created_at', { ascending: true }),
    [] as PartsRequestRow[],
  )
}

export async function getLatestSettlement(cardId: number): Promise<SettlementRow | null> {
  const rows = await safe(
    supabase.from('bodyshop_settlements')
      .select('id, invoice_number, invoice_date, invoice_amount, invoice_dms_amount_at_save, do_amount, do_released_amount, do_status, do_reference, customer_diff_amount, customer_settlement_kind, customer_payment_status, invoice_amount_variance_reason, updated_at')
      .eq('repair_card_id', cardId).order('updated_at', { ascending: false, nullsFirst: false }).limit(1),
    [] as SettlementRow[],
  )
  return rows[0] ?? null
}

export async function getActiveFloorAssignment(card: Pick<RepairCard, 'id' | 'job_card_no'>): Promise<FloorAssignment | null> {
  let rows = await safe(
    supabase.from('bodyshop_assignments').select('*').eq('is_active', true).eq('repair_card_id', card.id)
      .order('assigned_at', { ascending: false }).limit(1),
    [] as Record<string, unknown>[],
  )
  if (!rows.length && card.job_card_no) {
    rows = await safe(
      supabase.from('bodyshop_assignments').select('*').eq('is_active', true).is('repair_card_id', null)
        .eq('job_card_number', card.job_card_no.trim()).order('assigned_at', { ascending: false }).limit(1),
      [] as Record<string, unknown>[],
    )
  }
  const a = rows[0]
  if (!a) return null
  const s = (k: string) => (a[k] == null || a[k] === '' ? null : String(a[k]))
  return {
    id: Number(a.id),
    assignedAt: s('assigned_at'),
    completedAt: s('bs_floor_completed_at'),
    reopenCount: Number(a.bs_floor_reopen_count ?? 0),
    lastReopenReason: s('bs_floor_last_reopen_reason'),
    roles: FLOOR_ROLES.map((r) => ({
      key: r.key,
      label: r.label,
      name: s(`${r.key}_employee_name`) ?? s(`${r.key}_employee_code`),
      status: s(`${r.key}_work_status`),
      remark: s(`${r.key}_remark`),
      inAt: s(`${r.key}_in_ts`),
      outAt: s(`${r.key}_out_ts`),
    })),
  }
}

/** user id → name, for the history "By" column. Unknown ids are left out. */
export async function lookupUserNames(ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const uniq = [...new Set(ids.filter((x): x is string => !!x && /^[0-9a-f-]{36}$/i.test(x)))]
  const out = new Map<string, string>()
  if (!uniq.length) return out
  const rows = await safe(
    supabase.from('users').select('id, full_name, email').in('id', uniq.slice(0, 200)),
    [] as { id: string; full_name: string | null; email: string | null }[],
  )
  for (const r of rows) out.set(r.id, r.full_name?.trim() || r.email?.split('@')[0] || '')
  return out
}

/** Signed URL for a stored photo or document; Drive link as fallback. */
export async function fileViewUrl(row: { storage_bucket: string | null; storage_path: string | null; drive_url: string | null }): Promise<string | null> {
  if (row.storage_path) {
    try {
      const { data, error } = await supabase.storage.from(row.storage_bucket || AUTODOC_BUCKET).createSignedUrl(row.storage_path, 3600)
      if (!error && data?.signedUrl) return data.signedUrl
    } catch {
      /* fall back to Drive */
    }
  }
  return row.drive_url?.trim() || null
}

export async function photoThumbUrls(rows: IntakePhotoRow[]): Promise<Map<number, string>> {
  const out = new Map<number, string>()
  const byBucket = new Map<string, IntakePhotoRow[]>()
  for (const r of rows) {
    const b = r.storage_bucket || AUTODOC_BUCKET
    byBucket.set(b, [...(byBucket.get(b) ?? []), r])
  }
  for (const [bucket, list] of byBucket) {
    try {
      const { data } = await supabase.storage.from(bucket).createSignedUrls(list.map((r) => r.storage_path), 3600)
      data?.forEach((d, i) => {
        if (d.signedUrl) out.set(list[i].id, d.signedUrl)
      })
    } catch {
      /* thumbnails are optional */
    }
  }
  return out
}

// ── Money (phase 4) ──────────────────────────────────────────────────────────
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

export type ShortReasonRow = { id: number; reason_code: ShortReasonCode; amount: number; note: string | null; created_at: string }

export function listShortPaymentReasons(cardId: number): Promise<ShortReasonRow[]> {
  return safe(
    supabase.from('bodyshop_short_payment_reasons').select('id, reason_code, amount, note, created_at')
      .eq('repair_card_id', cardId).is('replaced_at', null).order('id'),
    [] as ShortReasonRow[],
  )
}

export type ChecklistItemRow = { step: number; item_key: string; done: boolean; value: string | null; file_url: string | null; done_at: string | null }

export function listChecklistItems(cardId: number): Promise<ChecklistItemRow[]> {
  return safe(
    supabase.from('bodyshop_step_checklist_items').select('step, item_key, done, value, file_url, done_at').eq('repair_card_id', cardId),
    [] as ChecklistItemRow[],
  )
}

type RpcResult = { ok: boolean; error?: string; short?: number; reasons_total?: number }

export async function saveShortPayment(cardId: number, rows: { code: ShortReasonCode; amount: number; note?: string }[]): Promise<RpcResult> {
  const { data, error } = await supabase.rpc('bodyshop_save_short_payment', { p_card_id: cardId, p_reasons: rows })
  if (error) throw new Error(error.message)
  return data as RpcResult
}

export async function saveInvoiceExtras(cardId: number, paintMaterial: number, consumables: number): Promise<RpcResult> {
  const { data, error } = await supabase.rpc('bodyshop_save_invoice_extras', {
    p_card_id: cardId, p_paint_material: paintMaterial, p_consumables: consumables,
  })
  if (error) throw new Error(error.message)
  return data as RpcResult
}

/** Upload the DO copy next to the card's other documents; returns the storage path. */
export async function uploadDoCopy(cardId: number, file: File): Promise<string> {
  const { data: dealer } = await supabase.rpc('my_dealer_code')
  const dealerCode = String(dealer ?? '').trim().toUpperCase() || 'TATA_DEFAULT'
  const safeName = (file.name || 'do-copy').replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80)
  const path = `${dealerCode}/service-advisor-bodyshop-docs/${cardId}/do_copy/${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${safeName}`
  const { error } = await supabase.storage.from(AUTODOC_BUCKET).upload(path, file, {
    upsert: false,
    contentType: file.type || 'application/octet-stream',
  })
  if (error) throw new Error(`Upload failed: ${error.message}`)
  return path
}

// ── phase 7: document reading and DO from the mailbox ─────────────────────────
export function listDocReads(cardId: number): Promise<DocReadRow[]> {
  return safe(
    supabase.from('bodyshop_doc_reads').select('id, doc_key, status, result, error, created_at, read_at, applied_at, applied_fields')
      .eq('repair_card_id', cardId).order('created_at', { ascending: false }).limit(5),
    [] as DocReadRow[],
  )
}

export async function getMailboxDo(cardId: number): Promise<MailboxDo | null> {
  const rows = await safe(supabase.rpc('bodyshop_mailbox_do', { p_card_id: cardId }), [] as MailboxDo[])
  return rows[0] ?? null
}

export async function requestDocRead(cardId: number): Promise<{ ok: boolean; error?: string; queued?: boolean }> {
  const { data, error } = await supabase.rpc('bodyshop_request_doc_read', { p_card_id: cardId, p_doc_key: 'doc_survey_approval' })
  if (error) return { ok: false, error: error.message }
  return data as { ok: boolean; error?: string; queued?: boolean }
}

export async function applyDocRead(readId: number, fields: ('approved_amount' | 'approved_parts')[]): Promise<{ ok: boolean; error?: string }> {
  const { data, error } = await supabase.rpc('bodyshop_apply_doc_read', { p_read_id: readId, p_fields: fields })
  if (error) return { ok: false, error: error.message }
  return data as { ok: boolean; error?: string }
}
