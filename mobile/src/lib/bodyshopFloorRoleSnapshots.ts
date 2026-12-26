/** Floor role rows — aligned with web BodyshopRepairPage FLOOR_ROLES / FLOOR_ROLE_COLUMNS. */

export type FloorRoleSnapshot = {
  role: string
  roleLabel: string
  assigned: boolean
  employeeName: string | null
  workStatus: string | null
  displayStatus: string
  inTs: string | null
  outTs: string | null
  reason: string | null
}

const ROLE_SPECS: {
  roleLabel: string
  nameKey: string
  codeKey: string
  statusKey: string
  remarkKey: string
  inKey: string
  outKey: string
}[] = [
  { roleLabel: 'Floor Incharge', nameKey: 'supervisor_employee_name', codeKey: 'supervisor_employee_code', statusKey: 'supervisor_work_status', remarkKey: 'supervisor_remark', inKey: 'supervisor_in_ts', outKey: 'supervisor_out_ts' },
  { roleLabel: 'Denter', nameKey: 'dentor_employee_name', codeKey: 'dentor_employee_code', statusKey: 'dentor_work_status', remarkKey: 'dentor_remark', inKey: 'dentor_in_ts', outKey: 'dentor_out_ts' },
  { roleLabel: 'Denter Helper', nameKey: 'dentor_helper_employee_name', codeKey: 'dentor_helper_employee_code', statusKey: 'dentor_helper_work_status', remarkKey: 'dentor_helper_remark', inKey: 'dentor_helper_in_ts', outKey: 'dentor_helper_out_ts' },
  { roleLabel: 'Painter', nameKey: 'painter_employee_name', codeKey: 'painter_employee_code', statusKey: 'painter_work_status', remarkKey: 'painter_remark', inKey: 'painter_in_ts', outKey: 'painter_out_ts' },
  { roleLabel: 'Painter Helper', nameKey: 'painter_helper_employee_name', codeKey: 'painter_helper_employee_code', statusKey: 'painter_helper_work_status', remarkKey: 'painter_helper_remark', inKey: 'painter_helper_in_ts', outKey: 'painter_helper_out_ts' },
  { roleLabel: 'Technician', nameKey: 'technician_employee_name', codeKey: 'technician_employee_code', statusKey: 'technician_work_status', remarkKey: 'technician_remark', inKey: 'technician_in_ts', outKey: 'technician_out_ts' },
  { roleLabel: 'Rubbing', nameKey: 'rubbing_employee_name', codeKey: 'rubbing_employee_code', statusKey: 'rubbing_work_status', remarkKey: 'rubbing_remark', inKey: 'rubbing_in_ts', outKey: 'rubbing_out_ts' },
  { roleLabel: 'EDP', nameKey: 'edp_employee_name', codeKey: 'edp_employee_code', statusKey: 'edp_work_status', remarkKey: 'edp_remark', inKey: 'edp_in_ts', outKey: 'edp_out_ts' },
  { roleLabel: 'Parts Incharge', nameKey: 'parts_incharge_employee_name', codeKey: 'parts_incharge_employee_code', statusKey: 'parts_incharge_work_status', remarkKey: 'parts_incharge_remark', inKey: 'parts_incharge_in_ts', outKey: 'parts_incharge_out_ts' },
]

function str(row: Record<string, unknown>, key: string): string | null {
  const v = String(row[key] ?? '').trim()
  return v || null
}

export function buildFloorRoleSnapshots(row: Record<string, unknown> | null | undefined): FloorRoleSnapshot[] {
  if (!row) return []
  return ROLE_SPECS.map((spec) => {
    const employeeCode = str(row, spec.codeKey)
    const employeeName = str(row, spec.nameKey)
    const rawStatus = str(row, spec.statusKey)?.toLowerCase() ?? ''
    const isNotRequired =
      String(employeeCode ?? '').toUpperCase() === 'NOT_REQUIRED' || rawStatus === 'not_required'

    if (!employeeCode || !employeeName || isNotRequired) {
      return {
        role: spec.roleLabel,
        roleLabel: spec.roleLabel,
        assigned: false,
        employeeName: null,
        workStatus: null,
        displayStatus: 'Not Required',
        inTs: null,
        outTs: null,
        reason: null,
      }
    }

    const normalized =
      rawStatus === 'hold' || rawStatus === 'completed' ? rawStatus : 'work_inprocess'
    const remark = str(row, spec.remarkKey)

    return {
      role: spec.roleLabel,
      roleLabel: spec.roleLabel,
      assigned: true,
      employeeName,
      workStatus: normalized,
      displayStatus:
        normalized === 'hold' ? 'Hold' : normalized === 'completed' ? 'Completed' : 'In progress',
      inTs: str(row, spec.inKey),
      outTs: str(row, spec.outKey),
      reason: normalized === 'hold' ? remark : null,
    }
  })
}

export function formatElapsedSinceIso(iso: string | null | undefined, nowMs = Date.now()): string | null {
  const raw = String(iso ?? '').trim()
  if (!raw) return null
  const start = new Date(raw).getTime()
  if (Number.isNaN(start)) return null
  let ms = nowMs - start
  if (ms < 0) ms = 0
  const totalMins = Math.floor(ms / 60000)
  const days = Math.floor(totalMins / (60 * 24))
  const hours = Math.floor((totalMins % (60 * 24)) / 60)
  const mins = totalMins % 60
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${mins}m`
  return `${Math.max(1, mins)}m`
}

export function formatRoleWorkTiming(snapshot: FloorRoleSnapshot): string | null {
  if (!snapshot.assigned) return null
  if (snapshot.workStatus === 'completed') {
    if (snapshot.outTs) {
      const d = new Date(snapshot.outTs)
      if (!Number.isNaN(d.getTime())) {
        return `Completed ${d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' })}`
      }
    }
    return 'Completed'
  }
  if (snapshot.workStatus === 'work_inprocess' && snapshot.inTs) {
    const elapsed = formatElapsedSinceIso(snapshot.inTs)
    return elapsed ? `Running ${elapsed}` : null
  }
  if (snapshot.workStatus === 'hold' && snapshot.inTs) {
    const elapsed = formatElapsedSinceIso(snapshot.inTs)
    return elapsed ? `On hold · ${elapsed}` : 'On hold'
  }
  return null
}