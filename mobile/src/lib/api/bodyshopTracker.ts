/**
 * Repair Tracker (9 steps) in the app: list and car screen.
 * Same tables and database functions as the web tracker (src/pages/bodyshopRepair), so a change on
 * one shows on the other. Card visibility, step gates and permissions are checked in the database.
 */
import { supabase } from '../supabase'
import { AUTODOC_BUCKET } from '../autodocStorage'
import { extractGoogleDriveFileId, googleDriveThumbnailUrl } from './bodyshopFloorRoleWorkLog'
import { getStepChecklist, getStepTiming, isStepsNotInstalled, type ChecklistItem, type StepResult, type StepTiming } from './bodyshopSteps'
import type { MissingLabel, TrackerCard } from '../bodyshopSteps/trackerApp'
import type { CustomerGroup, PaymentType, StepStatus } from '../bodyshopSteps/appSteps'

export { isStepsNotInstalled }

function err(e: { message?: string } | null | undefined, fallback = 'Request failed'): never {
  throw new Error(e?.message ?? fallback)
}

const LIST_COLUMNS =
  'id, reg_number, job_card_no, customer_name, sa_name, sa_employee_code, step, payment_type, customer_type, ' +
  'hold_reason_code, hold_note, bodyshop_floor, promised_delivery_at'

type ListRow = {
  id: number
  reg_number: string | null
  job_card_no: string | null
  customer_name: string | null
  sa_name: string | null
  sa_employee_code: string | null
  step: number | null
  payment_type: PaymentType | null
  customer_type: string | null
  hold_reason_code: string | null
  hold_note: string | null
  bodyshop_floor: string | null
  promised_delivery_at: string | null
}

type BoardRow = {
  repair_card_id: number
  step: number
  missing: MissingLabel[] | null
  limit_minutes: number | null
  used_minutes: number | null
  status: StepStatus | null
}

function paymentTypeOf(r: Pick<ListRow, 'payment_type' | 'customer_type'>): PaymentType | null {
  if (r.payment_type) return r.payment_type
  const ct = String(r.customer_type ?? '').toLowerCase()
  if (ct === 'cash' || ct === 'foc') return ct
  if (ct === 'individual' || ct === 'firm') return 'insurance'
  return null
}

/** All active cards the user can see, with step, clock and what is missing. */
export async function listTrackerCards(): Promise<TrackerCard[]> {
  const rows: ListRow[] = []
  const PAGE = 1000
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from('bodyshop_repair_cards')
      .select(LIST_COLUMNS)
      .eq('overall_status', 'active')
      .order('id', { ascending: false })
      .range(from, from + PAGE - 1)
    if (error) err(error)
    const batch = (data ?? []) as unknown as ListRow[]
    rows.push(...batch)
    if (batch.length < PAGE) break
  }

  const board = new Map<number, BoardRow>()
  const ids = rows.map((r) => r.id)
  for (let i = 0; i < ids.length; i += 500) {
    const { data, error } = await supabase.rpc('bodyshop_step_board', { p_card_ids: ids.slice(i, i + 500) })
    if (error) err(error)
    for (const b of (data ?? []) as BoardRow[]) board.set(b.repair_card_id, b)
  }

  return rows.map((r) => {
    const b = board.get(r.id)
    return {
      id: r.id,
      regNumber: r.reg_number,
      jobCardNo: r.job_card_no,
      customerName: r.customer_name,
      saName: r.sa_name,
      saCode: r.sa_employee_code,
      step: Number(b?.step ?? r.step ?? 1),
      paymentType: paymentTypeOf(r),
      status: b?.status ?? null,
      usedMinutes: b?.used_minutes ?? null,
      limitMinutes: b?.limit_minutes ?? null,
      missing: b ? (b.missing ?? []).map((m) => ({ key: m.key, label: m.label })) : null,
      holdCode: r.hold_reason_code,
      holdNote: r.hold_note,
      floor: r.bodyshop_floor,
      promisedAt: r.promised_delivery_at,
    }
  })
}

/** Employee codes linked to the signed-in user, for the "Mine" filter (matches sa_employee_code). */
export async function getMyEmployeeCodes(): Promise<Set<string>> {
  const { data: auth } = await supabase.auth.getUser()
  const uid = auth.user?.id
  if (!uid) return new Set()
  const { data } = await supabase
    .from('user_employee_links')
    .select('employee_master(employee_code)')
    .eq('user_id', uid)
    .eq('is_active', true)
  const out = new Set<string>()
  for (const row of (data ?? []) as { employee_master: unknown }[]) {
    const em = Array.isArray(row.employee_master) ? row.employee_master : [row.employee_master]
    for (const e of em) {
      const code = String((e as { employee_code?: string } | null)?.employee_code ?? '').trim().toUpperCase()
      if (code) out.add(code)
    }
  }
  return out
}

// ── car screen ─────────────────────────────────────────────────────────────
export type TrackerCar = {
  id: number
  reception_entry_id: number | null
  reg_number: string | null
  job_card_no: string | null
  customer_name: string | null
  customer_phone: string | null
  sa_name: string | null
  step: number | null
  payment_type: PaymentType | null
  customer_group: CustomerGroup | null
  customer_type: string | null
  insurance_company: string | null
  hold_reason_code: string | null
  hold_note: string | null
  hold_started_at: string | null
  bodyshop_floor: string | null
  promised_delivery_at: string | null
  received_at: string | null
  overall_status: string | null
}

const CAR_COLUMNS =
  'id, reception_entry_id, reg_number, job_card_no, customer_name, customer_phone, sa_name, step, payment_type, customer_group, customer_type, ' +
  'insurance_company, hold_reason_code, hold_note, hold_started_at, bodyshop_floor, promised_delivery_at, received_at, overall_status'

export type CarPhoto = { id: string; kind: 'receive' | 'floor'; role: string | null; url: string | null; takenAt: string | null }

export type CarMoney = {
  invoice_number: string | null
  invoice_amount: number | null
  do_amount: number | null
  customer_diff_amount: number | null
  customer_settlement_kind: string | null
  customer_payment_status: string | null
}

export type FloorPerson = { role: string; name: string; status: string | null }

export type StepMove = {
  id: number
  from_step: number | null
  to_step: number
  direction: 'forward' | 'back' | 'initial'
  reason: string | null
  source: string
  created_at: string
}

export type CarDetail = {
  car: TrackerCar
  checklist: ChecklistItem[]
  timing: StepTiming | null
  photos: CarPhoto[]
  photoTotal: number
  floor: FloorPerson[]
  money: CarMoney | null
  moves: StepMove[]
}

async function safe<T>(p: PromiseLike<{ data: unknown; error: { message?: string } | null }>, fallback: T): Promise<T> {
  try {
    const { data, error } = await p
    return error ? fallback : ((data ?? fallback) as T)
  } catch {
    return fallback
  }
}

const FLOOR_PEOPLE: { key: string; label: string }[] = [
  { key: 'supervisor', label: 'Floor incharge' },
  { key: 'dentor', label: 'Denter' },
  { key: 'painter', label: 'Painter' },
  { key: 'rubbing', label: 'Rubbing' },
  { key: 'technician', label: 'Technician' },
  { key: 'electrician', label: 'Electrician' },
]

async function loadFloorTeam(car: TrackerCar): Promise<FloorPerson[]> {
  let rows = await safe(
    supabase.from('bodyshop_assignments').select('*').eq('is_active', true).eq('repair_card_id', car.id)
      .order('assigned_at', { ascending: false }).limit(1),
    [] as Record<string, unknown>[],
  )
  if (!rows.length && car.job_card_no) {
    rows = await safe(
      supabase.from('bodyshop_assignments').select('*').eq('is_active', true).is('repair_card_id', null)
        .eq('job_card_number', car.job_card_no.trim()).order('assigned_at', { ascending: false }).limit(1),
      [] as Record<string, unknown>[],
    )
  }
  const a = rows[0]
  if (!a) return []
  const s = (k: string) => (a[k] == null || a[k] === '' ? null : String(a[k]))
  return FLOOR_PEOPLE.flatMap((p) => {
    const name = s(`${p.key}_employee_name`) ?? s(`${p.key}_employee_code`)
    return name ? [{ role: p.label, name, status: s(`${p.key}_work_status`) }] : []
  })
}

/** Newest photos first (receive + floor work), at most `limit` with view links; the total counts all. */
async function loadPhotos(car: TrackerCar, limit: number): Promise<{ photos: CarPhoto[]; total: number }> {
  const intakeQ = supabase.from('bodyshop_intake_vehicle_photos').select('id, storage_bucket, storage_path, uploaded_at, drive_url')
  const intake = await safe(
    (car.reception_entry_id
      ? intakeQ.or(`repair_card_id.eq.${car.id},reception_entry_id.eq.${car.reception_entry_id}`)
      : intakeQ.eq('repair_card_id', car.id)
    ).order('uploaded_at', { ascending: false }).limit(200),
    [] as { id: number; storage_bucket: string | null; storage_path: string; uploaded_at: string | null; drive_url: string | null }[],
  )

  // photos taken for the estimate: cars are received without photos since DBL-0392
  const estimate = await safe(
    supabase.from('bodyshop_estimate_media').select('id, storage_bucket, storage_path, created_at')
      .eq('repair_card_id', car.id).eq('kind', 'photo').eq('is_active', true),
    [] as { id: number; storage_bucket: string | null; storage_path: string; created_at: string | null }[],
  )

  const logsQ = supabase.from('bodyshop_floor_role_daily_logs').select('id, floor_role')
  const logs = await safe(
    (car.job_card_no
      ? logsQ.or(`repair_card_id.eq.${car.id},job_card_number.eq.${car.job_card_no.trim()}`)
      : logsQ.eq('repair_card_id', car.id)
    ).limit(300),
    [] as { id: number; floor_role: string | null }[],
  )
  const roleOfLog = new Map(logs.map((l) => [l.id, l.floor_role]))
  const floor = logs.length
    ? await safe(
        supabase.from('bodyshop_floor_role_daily_log_photos').select('id, log_id, storage_bucket, storage_path, created_at, drive_url, drive_file_id')
          .in('log_id', logs.map((l) => l.id)).order('created_at', { ascending: false }).limit(300),
        [] as { id: number; log_id: number; storage_bucket: string | null; storage_path: string; created_at: string | null; drive_url: string | null; drive_file_id: string | null }[],
      )
    : []

  const seen = new Set<string>()
  const all = [
    ...floor.map((p) => ({ id: `f${p.id}`, kind: 'floor' as const, role: roleOfLog.get(p.log_id) ?? null, bucket: p.storage_bucket, path: p.storage_path, at: p.created_at, drive: extractGoogleDriveFileId(p.drive_file_id) || extractGoogleDriveFileId(p.drive_url) })),
    ...intake.map((p) => ({ id: `r${p.id}`, kind: 'receive' as const, role: null, bucket: p.storage_bucket, path: p.storage_path, at: p.uploaded_at, drive: extractGoogleDriveFileId(p.drive_url) })),
    ...estimate.map((p) => ({ id: `e${p.id}`, kind: 'receive' as const, role: null, bucket: p.storage_bucket, path: p.storage_path, at: p.created_at, drive: null })),
  ]
    .filter((p) => (p.path && !seen.has(p.path) ? (seen.add(p.path), true) : false))
    .sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')))

  const shown = all.slice(0, limit)
  const byBucket = new Map<string, string[]>()
  for (const p of shown) {
    if (p.drive) continue
    const b = p.bucket || AUTODOC_BUCKET
    byBucket.set(b, [...(byBucket.get(b) ?? []), p.path])
  }
  const urls = new Map<string, string>()
  for (const [bucket, paths] of byBucket) {
    try {
      const { data } = await supabase.storage.from(bucket).createSignedUrls(paths, 3600)
      for (const d of data ?? []) if (d.path && d.signedUrl) urls.set(d.path, d.signedUrl)
    } catch {
      // thumbnails are optional; the count still shows
    }
  }
  return {
    photos: shown.map((p) => ({ id: p.id, kind: p.kind, role: p.role, url: p.drive ? googleDriveThumbnailUrl(p.drive) : urls.get(p.path) ?? null, takenAt: p.at })),
    total: all.length,
  }
}

export async function loadCarDetail(cardId: number): Promise<CarDetail> {
  const { data, error } = await supabase.from('bodyshop_repair_cards').select(CAR_COLUMNS).eq('id', cardId).maybeSingle()
  if (error) err(error)
  if (!data) throw new Error('Repair card not found, or you cannot see it.')
  const car = data as unknown as TrackerCar

  const [checklist, timing, photos, floor, money, moves] = await Promise.all([
    getStepChecklist(cardId),
    getStepTiming(cardId),
    loadPhotos(car, 12),
    loadFloorTeam(car),
    safe(
      supabase.from('bodyshop_settlements')
        .select('invoice_number, invoice_amount, do_amount, customer_diff_amount, customer_settlement_kind, customer_payment_status')
        .eq('repair_card_id', cardId).order('updated_at', { ascending: false, nullsFirst: false }).limit(1),
      [] as CarMoney[],
    ).then((r) => r[0] ?? null),
    safe(
      supabase.from('bodyshop_step_moves').select('id, from_step, to_step, direction, reason, source, created_at')
        .eq('repair_card_id', cardId).order('created_at', { ascending: false }).limit(20),
      [] as StepMove[],
    ),
  ])
  return { car, checklist, timing, photos: photos.photos, photoTotal: photos.total, floor, money, moves }
}

// ── actions (all checked in the database) ──────────────────────────────────
export async function moveCar(cardId: number, direction: 'forward' | 'back', reason?: string): Promise<StepResult> {
  const { data, error } = await supabase.rpc('bodyshop_move_step', {
    p_card_id: cardId, p_direction: direction, p_reason: reason?.trim() || null, p_source: 'app',
  })
  if (error) err(error)
  return data as StepResult
}

export async function putOnHold(cardId: number, reason: string, note?: string): Promise<StepResult> {
  const { data, error } = await supabase.rpc('bodyshop_set_hold', { p_card_id: cardId, p_reason_code: reason, p_note: note?.trim() || null })
  if (error) err(error)
  return data as StepResult
}

export async function endHold(cardId: number): Promise<StepResult> {
  const { data, error } = await supabase.rpc('bodyshop_clear_hold', { p_card_id: cardId })
  if (error) err(error)
  return data as StepResult
}

/** Hand tick for an item the database cannot check by itself. */
export async function tickItem(cardId: number, step: number, itemKey: string, done: boolean): Promise<StepResult> {
  const { data, error } = await supabase.rpc('bodyshop_step_tick_item', {
    p_card_id: cardId, p_step: step, p_item_key: itemKey, p_done: done, p_value: null, p_file_url: null,
  })
  if (error) err(error)
  return data as StepResult
}
