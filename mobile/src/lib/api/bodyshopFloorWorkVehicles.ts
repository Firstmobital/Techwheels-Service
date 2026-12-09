import { supabase } from '../supabase'
import type { FloorWorkVehicleMeta } from '../bodyshopFloorWork/display'
import {
  inferRegistrationFromAssignmentKey,
  isSystemJobCardKey,
} from '../bodyshopFloorWork/display'
import { isLiveOnFloorRepairCard } from '../bodyshopFloorLive'
import { resolveBodyshopFloorSinceIso } from '../bodyshopFloorAge'
import { BODYSHOP_FLOOR_WORK_ON_FLOOR_FROM_IST } from '../bodyshopFloorWork/eligibility'

const JC_CHUNK = 80

function normKey(value: string): string {
  return String(value ?? '').trim().toUpperCase()
}

function mergeMeta(
  map: Record<string, FloorWorkVehicleMeta>,
  assignmentKey: string,
  patch: Partial<FloorWorkVehicleMeta>,
): void {
  const k = normKey(assignmentKey)
  if (!k) return
  const prev = map[k] ?? { reg: null, customer: null, model: null }
  map[k] = {
    reg: patch.reg ?? prev.reg,
    customer: patch.customer ?? prev.customer,
    model: patch.model ?? prev.model,
    systemJobCardNo: patch.systemJobCardNo ?? prev.systemJobCardNo,
    floorSinceAt: patch.floorSinceAt ?? prev.floorSinceAt,
    bodyshopFloor: patch.bodyshopFloor ?? prev.bodyshopFloor,
    qcStatus: patch.qcStatus ?? prev.qcStatus,
    repairCardId: patch.repairCardId ?? prev.repairCardId,
  }
}

async function attachRepairCardFloorTiming(
  map: Record<string, FloorWorkVehicleMeta>,
  keys: string[],
): Promise<void> {
  for (let i = 0; i < keys.length; i += JC_CHUNK) {
    const chunk = keys.slice(i, i + JC_CHUNK)
    const { data, error } = await supabase
      .from('bodyshop_repair_cards')
      .select('job_card_no, reg_number, created_at, bodyshop_floor, bodyshop_floor_since_at, survay_info_updated_at')
      .in('job_card_no', chunk)
    if (error) throw new Error(error.message)
    for (const c of data ?? []) {
      const jc = normKey(String(c.job_card_no ?? ''))
      if (!jc) continue
      const since = resolveBodyshopFloorSinceIso(c)
      const patch: Partial<FloorWorkVehicleMeta> = { bodyshopFloor: c.bodyshop_floor ?? null }
      if (since) patch.floorSinceAt = since
      mergeMeta(map, jc, patch)
    }
  }

  const regKeys = keys.filter((k) => inferRegistrationFromAssignmentKey(k))
  for (let i = 0; i < regKeys.length; i += JC_CHUNK) {
    const chunk = regKeys.slice(i, i + JC_CHUNK)
    const { data, error } = await supabase
      .from('bodyshop_repair_cards')
      .select('job_card_no, reg_number, created_at, bodyshop_floor, bodyshop_floor_since_at, survay_info_updated_at')
      .in('reg_number', chunk)
    if (error) throw new Error(error.message)
    for (const c of data ?? []) {
      const reg = normKey(String(c.reg_number ?? ''))
      if (!reg) continue
      for (const assignmentKey of keys) {
        if (normKey(assignmentKey) !== reg && inferRegistrationFromAssignmentKey(assignmentKey) !== reg) continue
        const since = resolveBodyshopFloorSinceIso(c)
        const patch: Partial<FloorWorkVehicleMeta> = { bodyshopFloor: c.bodyshop_floor ?? null }
        if (since && !String(map[assignmentKey]?.floorSinceAt ?? '').trim()) {
          patch.floorSinceAt = since
        }
        mergeMeta(map, assignmentKey, patch)
      }
    }
  }
}

export async function fetchRepairCardVehicleByJcs(
  assignmentKeys: string[],
): Promise<Record<string, FloorWorkVehicleMeta>> {
  const keys = Array.from(new Set(assignmentKeys.map(normKey).filter(Boolean)))
  const map: Record<string, FloorWorkVehicleMeta> = {}
  if (keys.length === 0) return map

  for (const k of keys) {
    map[k] = { reg: inferRegistrationFromAssignmentKey(k), customer: null, model: null }
  }

  for (let i = 0; i < keys.length; i += JC_CHUNK) {
    const chunk = keys.slice(i, i + JC_CHUNK)
    const { data, error } = await supabase
      .from('bodyshop_repair_cards')
      .select('id, job_card_no, reg_number, customer_name, qc_status')
      .in('job_card_no', chunk)
    if (error) throw new Error(error.message)
    for (const c of data ?? []) {
      const jc = normKey(String(c.job_card_no ?? ''))
      if (!jc) continue
      mergeMeta(map, jc, {
        reg: c.reg_number ?? null,
        customer: c.customer_name ?? null,
        systemJobCardNo: jc,
        qcStatus: c.qc_status ?? null,
        repairCardId: typeof c.id === 'number' ? c.id : null,
      })
    }
  }

  const regSearch = Array.from(
    new Set([
      ...keys.filter((k) => inferRegistrationFromAssignmentKey(k)),
      ...keys.filter((k) => !isSystemJobCardKey(k)),
    ].map(normKey)),
  )

  for (let i = 0; i < regSearch.length; i += JC_CHUNK) {
    const chunk = regSearch.slice(i, i + JC_CHUNK)
    const { data, error } = await supabase
      .from('bodyshop_repair_cards')
      .select('id, job_card_no, reg_number, customer_name, qc_status')
      .in('reg_number', chunk)
    if (error) throw new Error(error.message)
    for (const c of data ?? []) {
      const reg = normKey(String(c.reg_number ?? ''))
      if (!reg) continue
      for (const assignmentKey of keys) {
        if (normKey(assignmentKey) === reg || inferRegistrationFromAssignmentKey(assignmentKey) === reg) {
          mergeMeta(map, assignmentKey, {
            reg: c.reg_number ?? null,
            customer: c.customer_name ?? null,
            systemJobCardNo: normKey(String(c.job_card_no ?? '')),
            qcStatus: c.qc_status ?? null,
            repairCardId: typeof c.id === 'number' ? c.id : null,
          })
        }
      }
    }
  }

  const needModel = keys.filter((k) => !String(map[k]?.model ?? '').trim())
  for (let i = 0; i < needModel.length; i += 100) {
    const batch = needModel.slice(i, i + 100)
    const { data, error } = await supabase.rpc('list_floor_work_vehicle_labels', { p_keys: batch })
    if (error) continue
    const rows = (Array.isArray(data) ? data : data ? [data] : []) as Array<{
      lookup_key?: string | null
      model?: string | null
      customer_name?: string | null
      reg_number?: string | null
    }>
    for (const row of rows) {
      const key = normKey(String(row.lookup_key ?? ''))
      if (!key) continue
      mergeMeta(map, key, {
        model: row.model ?? null,
        customer: row.customer_name ?? null,
        reg: row.reg_number ?? null,
      })
    }
  }

  const needReception = keys.filter((k) => !String(map[k]?.reg ?? '').trim() && isSystemJobCardKey(k))
  for (let i = 0; i < needReception.length; i += 100) {
    const batch = needReception.slice(i, i + 100)
    const { data, error } = await supabase.rpc('list_reception_entries_by_jc_numbers', {
      p_jc_numbers: batch,
    })
    if (error) continue
    const rows = (Array.isArray(data) ? data : data ? [data] : []) as Array<{
      jc_number?: string | null
      reg_number?: string | null
      owner_name?: string | null
      model?: string | null
    }>
    for (const row of rows) {
      const jc = normKey(String(row.jc_number ?? ''))
      if (!jc) continue
      mergeMeta(map, jc, {
        reg: row.reg_number ?? null,
        customer: row.owner_name ?? null,
        model: row.model ?? null,
      })
    }
  }

  for (const k of keys) {
    if (!String(map[k]?.reg ?? '').trim()) {
      const inferred = inferRegistrationFromAssignmentKey(k)
      if (inferred) mergeMeta(map, k, { reg: inferred })
    }
  }

  await attachRepairCardFloorTiming(map, keys)

  return map
}

/** Merge repair-card QC + id into minimal meta (all JC chunks — for worker list filtering). */
export async function attachQcStatusToVehicleMeta(
  map: Record<string, FloorWorkVehicleMeta>,
  keys: string[],
): Promise<Record<string, FloorWorkVehicleMeta>> {
  const out = { ...map }
  const uniq = Array.from(new Set(keys.map(normKey).filter(Boolean)))
  for (let i = 0; i < uniq.length; i += JC_CHUNK) {
    const chunk = uniq.slice(i, i + JC_CHUNK)
    const { data, error } = await supabase
      .from('bodyshop_repair_cards')
      .select('id, job_card_no, qc_status')
      .in('job_card_no', chunk)
    if (error) {
      console.warn('attachQcStatusToVehicleMeta:', error.message)
      continue
    }
    for (const c of data ?? []) {
      const jc = normKey(String(c.job_card_no ?? ''))
      if (!jc) continue
      mergeMeta(out, jc, {
        qcStatus: c.qc_status ?? null,
        repairCardId: typeof c.id === 'number' ? c.id : null,
      })
    }
  }
  return out
}

export async function fetchLiveOnFloorJobCardKeys(): Promise<string[]> {
  return fetchLiveOnFloorJobCardKeysSince(BODYSHOP_FLOOR_WORK_ON_FLOOR_FROM_IST)
}

const LIVE_FLOOR_STAGE_OR =
  'and(overall_status.eq.active,operational_stage.gte.11,operational_stage.lte.14),and(overall_status.eq.active,operational_stage.is.null,current_stage.gte.11,current_stage.lte.14),and(overall_status.is.null,operational_stage.gte.11,operational_stage.lte.14),and(overall_status.is.null,operational_stage.is.null,current_stage.gte.11,current_stage.lte.14)'

type LiveFloorCardRow = {
  id?: number | null
  job_card_no: string | null
  reg_number?: string | null
  customer_name?: string | null
  bodyshop_floor?: string | null
  bodyshop_floor_since_at?: string | null
  survay_info_updated_at?: string | null
  qc_status?: string | null
  current_stage: number | null
  operational_stage?: number | null
  overall_status: string | null
  updated_at?: string | null
  created_at?: string | null
}

export const BODYSHOP_FLOOR_INCHARGE_CARD_SELECT =
  'id, job_card_no, reg_number, customer_name, customer_phone, branch, bodyshop_floor, bodyshop_floor_since_at, survay_info_updated_at, additional_approval, qc_status, qc_fail_reason, qc_checked_by, qc_checked_at, reinspection_status, reinspection_type, reinspection_by, reinspection_at, current_stage, operational_stage, overall_status, sa_name, sa_employee_code, reception_entry_id, created_at, updated_at'

/** Stage 11–14 repair cards only (indexed filter — not full dealer history). */
export async function fetchBodyshopFloorStageRepairCardRows(
  select = BODYSHOP_FLOOR_INCHARGE_CARD_SELECT,
): Promise<LiveFloorCardRow[]> {
  return fetchLiveFloorStageRows(select)
}

async function fetchLiveFloorStageRows(select: string): Promise<LiveFloorCardRow[]> {
  const all: LiveFloorCardRow[] = []
  const page = 1000
  for (let from = 0; ; from += page) {
    const { data, error } = await supabase
      .from('bodyshop_repair_cards')
      .select(select)
      .or(LIVE_FLOOR_STAGE_OR)
      .order('id', { ascending: false })
      .range(from, from + page - 1)
    if (error) throw new Error(error.message)
    const batch = (data ?? []) as unknown as LiveFloorCardRow[]
    all.push(...batch)
    if (batch.length < page) break
  }
  return all
}

/** Live stage 11–14 only — does not scan delivered repair-card history. */
export async function fetchLiveOnFloorVehicleCatalog(): Promise<{
  jobCardKeys: string[]
  metaByJc: Record<string, FloorWorkVehicleMeta>
}> {
  const data = await fetchLiveFloorStageRows(
    'id, job_card_no, reg_number, customer_name, bodyshop_floor, bodyshop_floor_since_at, survay_info_updated_at, qc_status, current_stage, operational_stage, overall_status, updated_at, created_at',
  )
  const metaByJc: Record<string, FloorWorkVehicleMeta> = {}
  const jobCardKeys: string[] = []
  for (const row of data) {
    if (!isLiveOnFloorRepairCard(row)) continue
    const jc = normKey(String(row.job_card_no ?? ''))
    if (!jc || metaByJc[jc]) continue
    const since = resolveBodyshopFloorSinceIso(row) ?? (String(row.created_at ?? '').trim() || null)
    metaByJc[jc] = {
      reg: row.reg_number ? normKey(String(row.reg_number)) : null,
      customer: row.customer_name ?? null,
      systemJobCardNo: jc,
      repairCardId: typeof row.id === 'number' ? row.id : Number(row.id) || null,
      bodyshopFloor: row.bodyshop_floor ?? null,
      qcStatus: row.qc_status ?? null,
      floorSinceAt: since,
    }
    jobCardKeys.push(jc)
  }
  return { jobCardKeys, metaByJc }
}

/** Live stage 11–14 (for vehicle meta). Task visibility still uses assignment floor date from Oct go-live. */
export async function fetchLiveOnFloorJobCardKeysSince(_eligibleFromIst: string): Promise<string[]> {
  const catalog = await fetchLiveOnFloorVehicleCatalog()
  return catalog.jobCardKeys
}
