import { parseIst } from '../ist'
import * as FileSystem from 'expo-file-system/legacy'
import { supabase } from '../supabase'
import { AUTODOC_BUCKET } from '../autodocStorage'
import type { PickedBodyshopFile } from '../bodyshopRepairDocPicker'

export type TaskPriority = 'low' | 'medium' | 'high' | 'urgent'
export type TaskStatus =
  | 'pending'
  | 'in_progress'
  | 'on_hold'
  | 'done_pending_verify'
  | 'completed'
  | 'cancelled'

export type TaskLogActionType =
  | 'created'
  | 'status_change'
  | 'comment'
  | 'reassigned'
  | 'due_changed'
  | 'proof_uploaded'
  | 'edited'

export interface StaffTask {
  id: number
  task_no: string
  dealer_code: string
  branch: string | null
  department: string | null
  title: string
  description: string | null
  priority: TaskPriority
  status: TaskStatus
  hold_reason: string | null
  assigned_to_employee_code: string
  assigned_to_name: string
  assigned_to_user_id: string | null
  assigned_by_user_id: string
  assigned_by_name: string
  due_at: string | null
  started_at: string | null
  done_at: string | null
  closed_at: string | null
  closed_by: string | null
  linked_job_card_no: string | null
  linked_reg_number: string | null
  require_proof: boolean
  proof_attachment_path: string | null
  proof_attachment_name: string | null
  proof_uploaded_at: string | null
  proof_uploaded_by: string | null
  source_type: 'manual' | 'recurring' | 'system_auto'
  created_at: string
  updated_at: string
}

export interface StaffTaskLog {
  id: number
  task_id: number
  action_type: TaskLogActionType
  old_status: string | null
  new_status: string | null
  remark: string | null
  attachment_path: string | null
  attachment_name: string | null
  actor_user_id: string | null
  actor_name: string
  created_at: string
}

export interface AssignableEmployee {
  employee_code: string
  employee_name: string
  department: string | null
  location: string | null
  role: string | null
  user_id?: string | null
  is_admin?: boolean
}

export interface TaskAccessContext {
  userId: string | null
  actorName: string
  dealerCode: string
  isAdmin: boolean
  canManage: boolean
  myEmployeeCodes: string[]
}

export interface StaffTaskNavCounts {
  my_open: number
  verify_queue: number
  overdue_my: number
  badge: number
}

export interface EmployeeTaskSummary {
  employeeCode: string
  employeeName: string
  department: string
  branch: string
  total: number
  pending: number
  inProgress: number
  onHold: number
  pendingVerify: number
  overdue: number
  completed: number
}

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  pending: 'Pending',
  in_progress: 'In Progress',
  on_hold: 'On Hold',
  done_pending_verify: 'Pending Verify',
  completed: 'Completed',
  cancelled: 'Cancelled',
}

export const TASK_PRIORITY_LABELS: Record<TaskPriority, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  urgent: 'Urgent',
}

export const TASK_PRIORITY_RANK: Record<TaskPriority, number> = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
}

export type StaffTaskWhatsAppNotifyResult = {
  ok: boolean
  skipped?: string
  error?: string
}

export async function notifyStaffTaskWhatsApp(taskId: number): Promise<StaffTaskWhatsAppNotifyResult> {
  try {
    const { data, error } = await supabase.functions.invoke('wa-staff-task-notify', {
      body: { task_id: taskId },
    })
    if (error) return { ok: false, error: error.message }
    const result = (data ?? {}) as StaffTaskWhatsAppNotifyResult
    if (result.ok) return { ok: true }
    return {
      ok: false,
      skipped: result.skipped,
      error: result.error,
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'WhatsApp notify failed' }
  }
}

export function staffTaskWhatsAppToast(result: StaffTaskWhatsAppNotifyResult): string | null {
  if (result.ok) return 'WhatsApp sent to assignee'
  if (result.skipped === 'no_mobile') return 'WhatsApp skipped: assignee has no mobile number'
  if (result.skipped === 'template_not_approved') return 'WhatsApp skipped: submit staff_task_assigned_v1 for Meta approval'
  if (result.skipped === 'disabled' || result.skipped === 'meta_not_configured') return null
  if (result.error) return `WhatsApp not sent: ${result.error}`
  return null
}

export function isTaskOpen(status: TaskStatus): boolean {
  return status !== 'completed' && status !== 'cancelled'
}

export function isTaskOverdue(task: Pick<StaffTask, 'status' | 'due_at'>): boolean {
  if (!isTaskOpen(task.status) || task.status === 'done_pending_verify') return false
  if (!task.due_at) return false
  const ms = new Date(task.due_at).getTime()
  return Number.isFinite(ms) && ms < Date.now()
}

export function syntheticUserEmployeeCodes(userId: string | null, isAdmin: boolean): string[] {
  if (!userId) return []
  const shortId = userId.replace(/-/g, '').slice(0, 6).toUpperCase()
  if (!shortId) return []
  const out = [`USER-${shortId}`]
  if (isAdmin) out.push(`ADMIN-${shortId}`)
  return out
}

export function isMyAssignedTask(task: StaffTask, ctx: TaskAccessContext): boolean {
  if (ctx.userId && task.assigned_to_user_id && task.assigned_to_user_id === ctx.userId) {
    return true
  }
  const code = String(task.assigned_to_employee_code ?? '').trim().toUpperCase()
  return Boolean(code && ctx.myEmployeeCodes.includes(code))
}

/** Open work on my queue — I still need to act (not verify-wait or closed). */
export function isTaskForMeToDo(task: StaffTask, ctx: TaskAccessContext): boolean {
  if (!isMyAssignedTask(task, ctx)) return false
  return task.status === 'pending' || task.status === 'in_progress' || task.status === 'on_hold'
}

export function countTasksForMeToDo(tasks: StaffTask[], ctx: TaskAccessContext): number {
  return tasks.filter((t) => isTaskForMeToDo(t, ctx)).length
}

export function buildEmployeeSummaryRows(tasks: StaffTask[]): EmployeeTaskSummary[] {
  const map = new Map<string, EmployeeTaskSummary>()
  for (const t of tasks) {
    if (t.status === 'cancelled') continue
    const key = String(t.assigned_to_employee_code ?? '').trim().toUpperCase() || t.assigned_to_name
    const existing = map.get(key) ?? {
      employeeCode: t.assigned_to_employee_code,
      employeeName: t.assigned_to_name,
      department: t.department || '—',
      branch: t.branch || '—',
      total: 0,
      pending: 0,
      inProgress: 0,
      onHold: 0,
      pendingVerify: 0,
      overdue: 0,
      completed: 0,
    }
    existing.total += 1
    if (t.status === 'pending') existing.pending += 1
    else if (t.status === 'in_progress') existing.inProgress += 1
    else if (t.status === 'on_hold') existing.onHold += 1
    else if (t.status === 'done_pending_verify') existing.pendingVerify += 1
    else if (t.status === 'completed') existing.completed += 1
    if (isTaskOverdue(t)) existing.overdue += 1
    map.set(key, existing)
  }
  return Array.from(map.values()).sort(
    (a, b) =>
      b.overdue - a.overdue
      || (b.pending + b.inProgress + b.onHold + b.pendingVerify) - (a.pending + a.inProgress + a.onHold + a.pendingVerify)
      || a.employeeName.localeCompare(b.employeeName),
  )
}

function sanitizeFileNamePart(name: string): string {
  return String(name ?? '')
    .trim()
    .replace(/\s+/g, '_')
    .replace(/[^a-zA-Z0-9._-]/g, '') || 'proof'
}

export async function loadTaskAccessContext(): Promise<TaskAccessContext> {
  const { data: authData } = await supabase.auth.getUser()
  const user = authData.user
  const userId = user?.id ?? null

  const [isAdminRes, canModifyRes, myEmpCodeRes, myDealerRes, linksRes, userProfileRes] = await Promise.all([
    supabase.rpc('is_admin'),
    supabase.rpc('has_module_modify', { p_module_name: 'task_management' }),
    supabase.rpc('my_employee_code'),
    supabase.rpc('my_dealer_code'),
    userId
      ? supabase.from('user_employee_links').select('employee_code').eq('user_id', userId)
      : Promise.resolve({ data: [] as Array<{ employee_code: string | null }> }),
    userId
      ? supabase.from('users').select('full_name, email').eq('id', userId).maybeSingle()
      : Promise.resolve({ data: null }),
  ])

  const isAdmin = isAdminRes.data === true
  const canManage = isAdmin || canModifyRes.data === true

  const codeSet = new Set<string>()
  const primaryCode = String(myEmpCodeRes.data ?? '').trim().toUpperCase()
  if (primaryCode) codeSet.add(primaryCode)
  for (const row of (linksRes.data ?? []) as Array<{ employee_code?: string | null }>) {
    const c = String(row.employee_code ?? '').trim().toUpperCase()
    if (c) codeSet.add(c)
  }
  for (const synthetic of syntheticUserEmployeeCodes(userId, isAdmin)) {
    codeSet.add(synthetic)
  }

  const profileData = userProfileRes.data as { full_name?: string | null; email?: string | null } | null
  const actorName =
    String(profileData?.full_name ?? '').trim()
    || String(user?.user_metadata?.full_name ?? '').trim()
    || String(profileData?.email ?? user?.email ?? '').trim()
    || 'Staff'

  const dealerCode =
    String(myDealerRes.data ?? '').trim().toUpperCase()
    || String(user?.user_metadata?.dealer_code ?? '').trim().toUpperCase()
    || '3000840'

  return {
    userId,
    actorName,
    dealerCode,
    isAdmin,
    canManage,
    myEmployeeCodes: Array.from(codeSet),
  }
}

export async function listAssignableEmployees(): Promise<AssignableEmployee[]> {
  const rpcRes = await supabase.rpc('list_task_assignable_people')
  if (!rpcRes.error && Array.isArray(rpcRes.data)) {
    return normalizeAssignableEmployees(rpcRes.data as AssignableEmployee[])
  }

  const allEmpRows: Array<{
    employee_code?: string | null
    employee_name?: string | null
    department?: string | null
    location?: string | null
    role?: string | null
    is_active?: boolean | null
  }> = []

  const pageSize = 1000
  for (let offset = 0; offset < 10000; offset += pageSize) {
    const { data, error } = await supabase
      .from('employee_master')
      .select('employee_code, employee_name, department, location, role, is_active')
      .order('employee_name', { ascending: true })
      .range(offset, offset + pageSize - 1)

    if (error) throw new Error(error.message)
    const batch = (data ?? []) as typeof allEmpRows
    allEmpRows.push(...batch)
    if (batch.length < pageSize) break
  }

  const [usersRes, linksRes] = await Promise.all([
    supabase.from('users').select('id, full_name, email, role, branch, is_active'),
    supabase
      .from('user_employee_links')
      .select('user_id, employee_code, is_primary, is_active, created_at')
      .order('is_primary', { ascending: false })
      .order('created_at', { ascending: false }),
  ])

  const userRows = (usersRes.error ? [] : usersRes.data ?? []) as Array<{
    id: string
    full_name?: string | null
    email?: string | null
    role?: string | null
    branch?: string | null
    is_active?: boolean | null
  }>
  const linkRows = (linksRes.error ? [] : linksRes.data ?? []) as Array<{
    user_id: string
    employee_code?: string | null
    is_active?: boolean | null
  }>

  const userById = new Map(userRows.map((u) => [u.id, u]))
  const userIdByEmpCode = new Map<string, string>()
  const linkedUserIds = new Set<string>()
  for (const link of linkRows) {
    if (link.is_active === false) continue
    const code = String(link.employee_code ?? '').trim().toUpperCase()
    if (!code || !link.user_id) continue
    if (!userIdByEmpCode.has(code)) userIdByEmpCode.set(code, link.user_id)
  }

  const combined: AssignableEmployee[] = []
  for (const row of allEmpRows) {
    if (row.is_active === false) continue
    const code = String(row.employee_code ?? '').trim().toUpperCase()
    const name = String(row.employee_name ?? '').trim()
    if (!code || !name) continue
    const uid = userIdByEmpCode.get(code) ?? null
    if (uid) linkedUserIds.add(uid)
    const linkedUser = uid ? userById.get(uid) : undefined
    combined.push({
      employee_code: code,
      employee_name: name,
      department: row.department ? String(row.department).trim() : null,
      location: row.location ? String(row.location).trim() : null,
      role: row.role ? String(row.role).trim() : null,
      user_id: uid,
      is_admin: linkedUser?.role === 'admin',
    })
  }

  for (const u of userRows) {
    if (u.is_active === false || linkedUserIds.has(u.id)) continue
    const isAdm = u.role === 'admin'
    const shortId = u.id.replace(/-/g, '').slice(0, 6).toUpperCase()
    const displayName = String(u.full_name ?? '').trim() || String(u.email ?? '').trim() || 'App User'
    combined.push({
      employee_code: `${isAdm ? 'ADMIN' : 'USER'}-${shortId}`,
      employee_name: displayName,
      department: isAdm ? 'Admin' : null,
      location: u.branch ? String(u.branch).trim() : null,
      role: isAdm ? 'Admin' : String(u.role ?? 'Staff'),
      user_id: u.id,
      is_admin: isAdm,
    })
  }

  return normalizeAssignableEmployees(combined)
}

function normalizeAssignableEmployees(rows: AssignableEmployee[]): AssignableEmployee[] {
  const seen = new Set<string>()
  const out: AssignableEmployee[] = []
  for (const row of rows) {
    const code = String(row.employee_code ?? '').trim().toUpperCase()
    const name = String(row.employee_name ?? '').trim()
    if (!code || !name || seen.has(code)) continue
    seen.add(code)
    out.push({
      employee_code: code,
      employee_name: name,
      department: row.department ? String(row.department).trim() : null,
      location: row.location ? String(row.location).trim() : null,
      role: row.role ? String(row.role).trim() : null,
      user_id: row.user_id ?? null,
      is_admin: Boolean(row.is_admin),
    })
  }
  return out.sort((a, b) => {
    const adminDiff = Number(Boolean(b.is_admin)) - Number(Boolean(a.is_admin))
    if (adminDiff !== 0) return adminDiff
    return a.employee_name.localeCompare(b.employee_name)
  })
}

const STAFF_TASK_LIST_COLUMNS =
  'id, task_no, dealer_code, branch, department, title, description, priority, status, hold_reason, assigned_to_employee_code, assigned_to_name, assigned_to_user_id, assigned_by_user_id, assigned_by_name, due_at, started_at, done_at, closed_at, closed_by, linked_job_card_no, linked_reg_number, require_proof, proof_attachment_path, proof_attachment_name, proof_uploaded_at, proof_uploaded_by, source_type, group_id, group_item_no, created_at, updated_at'

export type StaffTaskListQuery = {
  from?: string
  to?: string
  field?: 'created_at' | 'updated_at' | 'due_at' | 'closed_at'
}

/** Tasks for the board period only. Open history outside the period is not downloaded. */
export async function listStaffTasks(query: StaffTaskListQuery = {}): Promise<StaffTask[]> {
  const field = query.field ?? 'created_at'
  const from = String(query.from ?? '').trim()
  const to = String(query.to ?? '').trim()
  let q = supabase.from('staff_tasks').select(STAFF_TASK_LIST_COLUMNS)
  if (from) q = q.gte(field, `${from}T00:00:00+05:30`)
  if (to) q = q.lte(field, `${to}T23:59:59.999+05:30`)
  const { data, error } = await q.order('updated_at', { ascending: false }).limit(1000)
  if (error) throw new Error(error.message)
  return (data ?? []) as StaffTask[]
}

export async function listStaffTaskLogs(taskId: number): Promise<StaffTaskLog[]> {
  const { data, error } = await supabase
    .from('staff_task_logs')
    .select('*')
    .eq('task_id', taskId)
    .order('created_at', { ascending: false })
    .limit(150)

  if (error) throw new Error(error.message)
  return (data ?? []) as StaffTaskLog[]
}

export async function createStaffTask(input: {
  title: string
  description?: string | null
  priority: TaskPriority
  branch?: string | null
  department?: string | null
  dueAt?: string | null
  assignedToEmployeeCode: string
  assignedToName: string
  assignedToUserId?: string | null
  linkedJobCardNo?: string | null
  linkedRegNumber?: string | null
  requireProof: boolean
  dealerCode: string
  actorName: string
}): Promise<StaffTask> {
  const title = input.title.trim()
  if (!title) throw new Error('Task title is required')
  const empCode = input.assignedToEmployeeCode.trim().toUpperCase()
  const empName = input.assignedToName.trim()
  if (!empCode || !empName) throw new Error('Assignee is required')

  let dueIso: string | null = null
  if (input.dueAt && input.dueAt.trim()) {
    const parsed = parseIst(input.dueAt)
    if (!Number.isNaN(parsed.getTime())) {
      dueIso = parsed.toISOString()
    }
  }

  const { data, error } = await supabase
    .from('staff_tasks')
    .insert({
      dealer_code: input.dealerCode.trim().toUpperCase() || '3000840',
      branch: input.branch?.trim() || null,
      department: input.department?.trim() || null,
      title,
      description: input.description?.trim() || null,
      priority: input.priority,
      status: 'pending',
      assigned_to_employee_code: empCode,
      assigned_to_name: empName,
      assigned_to_user_id: input.assignedToUserId ?? null,
      assigned_by_name: input.actorName.trim() || 'Manager',
      due_at: dueIso,
      linked_job_card_no: input.linkedJobCardNo?.trim().toUpperCase() || null,
      linked_reg_number: input.linkedRegNumber?.trim().toUpperCase() || null,
      require_proof: Boolean(input.requireProof),
      source_type: 'manual',
    })
    .select('*')
    .single()

  if (error || !data) throw new Error(error?.message ?? 'Failed to create task')
  const created = data as StaffTask

  await supabase.from('staff_task_logs').insert({
    task_id: created.id,
    action_type: 'created',
    new_status: 'pending',
    remark: `Assigned to ${empName} (${empCode})${created.require_proof ? ' · Proof required' : ''}`,
    actor_name: input.actorName.trim() || 'Manager',
  })

  return created
}

export async function updateStaffTaskStatus(
  taskId: number,
  nextStatus: TaskStatus,
  remark?: string | null,
  actorName?: string | null,
): Promise<StaffTask> {
  const { data, error } = await supabase.rpc('update_staff_task_status', {
    p_task_id: taskId,
    p_next_status: nextStatus,
    p_remark: remark?.trim() || null,
    p_actor_name: actorName?.trim() || null,
  })
  if (error || !data) throw new Error(error?.message ?? 'Failed to update task status')
  return data as StaffTask
}

export async function reassignStaffTask(
  task: StaffTask,
  employee: Pick<AssignableEmployee, 'employee_code' | 'employee_name' | 'department' | 'location' | 'user_id'>,
  remark: string | null,
  actorName: string,
): Promise<StaffTask> {
  const code = employee.employee_code.trim().toUpperCase()
  const name = employee.employee_name.trim()
  const { data, error } = await supabase.rpc('reassign_staff_task', {
    p_task_id: task.id,
    p_employee_code: code,
    p_employee_name: name,
    p_user_id: employee.user_id ?? null,
    p_department: employee.department ?? task.department,
    p_branch: employee.location ?? task.branch,
    p_remark: remark?.trim() || null,
    p_actor_name: actorName.trim() || null,
  })
  if (error || !data) throw new Error(error?.message ?? 'Failed to reassign task')
  return data as StaffTask
}

export async function patchStaffTask(
  taskId: number,
  input: {
    title?: string | null
    description?: string | null
    priority?: TaskPriority | null
    dueAt?: string | null
    branch?: string | null
    department?: string | null
    linkedJobCardNo?: string | null
    linkedRegNumber?: string | null
    actorName: string
  },
): Promise<StaffTask> {
  const { data, error } = await supabase.rpc('patch_staff_task', {
    p_task_id: taskId,
    p_title: input.title?.trim() || null,
    p_description: input.description !== undefined ? input.description : null,
    p_priority: input.priority ?? null,
    p_due_at: input.dueAt ? new Date(input.dueAt).toISOString() : null,
    p_branch: input.branch?.trim() || null,
    p_department: input.department?.trim() || null,
    p_linked_job_card_no: input.linkedJobCardNo?.trim().toUpperCase() || null,
    p_linked_reg_number: input.linkedRegNumber?.trim().toUpperCase() || null,
    p_actor_name: input.actorName.trim() || null,
  })
  if (error || !data) throw new Error(error?.message ?? 'Failed to update task details')
  return data as StaffTask
}

export async function getStaffTaskNavCounts(): Promise<StaffTaskNavCounts> {
  const { data, error } = await supabase.rpc('staff_task_nav_counts')
  if (error) throw new Error(error.message)
  const row = (data ?? {}) as Partial<StaffTaskNavCounts>
  return {
    my_open: Number(row.my_open ?? 0),
    verify_queue: Number(row.verify_queue ?? 0),
    overdue_my: Number(row.overdue_my ?? 0),
    badge: Number(row.badge ?? 0),
  }
}

export async function addStaffTaskRemark(
  taskId: number,
  remark: string,
  actorName: string,
): Promise<StaffTaskLog> {
  const clean = remark.trim()
  if (!clean) throw new Error('Remark cannot be empty')
  const { data, error } = await supabase.rpc('add_staff_task_remark', {
    p_task_id: taskId,
    p_remark: clean,
    p_actor_name: actorName.trim() || null,
  })
  if (error || !data) throw new Error(error?.message ?? 'Failed to add remark')
  return data as StaffTaskLog
}

export async function uploadStaffTaskProofMobile(
  task: StaffTask,
  picked: PickedBodyshopFile,
  actorName: string,
  remark?: string | null,
): Promise<StaffTask> {
  const dealer = String(task.dealer_code || '3000840').trim().toUpperCase()
  const safeName = sanitizeFileNamePart(picked.fileName)
  const storagePath = `${dealer}/staff-task-proofs/${task.id}/${Date.now()}_${safeName}`
  const mimeType = picked.contentType || 'application/octet-stream'

  const { data: signed, error: signErr } = await supabase.storage
    .from(AUTODOC_BUCKET)
    .createSignedUploadUrl(storagePath)

  if (signErr || !signed?.signedUrl) {
    throw new Error(signErr?.message ?? 'Could not get upload URL for proof')
  }

  let uploadUri = picked.uri
  if (!uploadUri.startsWith('file://')) {
    const cacheTarget = `${FileSystem.cacheDirectory ?? ''}task_proof_${Date.now()}_${safeName}`
    await FileSystem.copyAsync({ from: uploadUri, to: cacheTarget })
    uploadUri = cacheTarget
  }

  const uploadResult = await FileSystem.uploadAsync(signed.signedUrl, uploadUri, {
    httpMethod: 'PUT',
    uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
    headers: { 'Content-Type': mimeType },
  })
  if (uploadResult.status < 200 || uploadResult.status >= 300) {
    throw new Error(`Proof upload failed (HTTP ${uploadResult.status})`)
  }

  const { data, error } = await supabase.rpc('attach_staff_task_proof', {
    p_task_id: task.id,
    p_attachment_path: storagePath,
    p_attachment_name: picked.fileName,
    p_remark: remark?.trim() || null,
    p_actor_name: actorName.trim() || null,
  })
  if (error || !data) throw new Error(error?.message ?? 'Failed to save uploaded proof')
  return data as StaffTask
}

export async function getStaffTaskProofSignedUrl(storagePath: string): Promise<string> {
  const { data, error } = await supabase.storage
    .from(AUTODOC_BUCKET)
    .createSignedUrl(storagePath, 300)
  if (error || !data?.signedUrl) {
    throw new Error(error?.message ?? 'Unable to open proof file')
  }
  return data.signedUrl
}
