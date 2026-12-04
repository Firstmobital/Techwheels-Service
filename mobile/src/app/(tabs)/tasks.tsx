import { useCallback, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  FlatList,
  Linking,
  Modal,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { useFocusEffect } from 'expo-router'
import { SafeAreaView } from 'react-native-safe-area-context'
import { Icon } from '../../components/ui/Icon'
import { TaskManagementAnalyticsMobile } from '../../components/staff/TaskManagementAnalyticsMobile'
import { TaskPeriodFilterBar } from '../../components/staff/TaskPeriodFilterBar'
import {
  taskMatchesPeriod,
  taskPeriodRangeFromPreset,
  type TaskDateRangePreset,
  type TaskPeriodField,
} from '../../lib/taskPeriodFilter'
import { StaffNavigationChrome } from '../../components/staff/StaffScreenShell'
import { StaffRefreshButton } from '../../components/staff/StaffRefreshButton'
import { pickBodyshopRepairDocument } from '../../lib/bodyshopRepairDocPicker'
import {
  addStaffTaskRemark,
  buildEmployeeSummaryRows,
  createStaffTask,
  getStaffTaskProofSignedUrl,
  countTasksForMeToDo,
  isMyAssignedTask,
  isTaskForMeToDo,
  isTaskOverdue,
  listAssignableEmployees,
  listStaffTaskLogs,
  listStaffTasks,
  loadTaskAccessContext,
  notifyStaffTaskWhatsApp,
  patchStaffTask,
  reassignStaffTask,
  staffTaskWhatsAppToast,
  TASK_PRIORITY_LABELS,
  TASK_PRIORITY_RANK,
  TASK_STATUS_LABELS,
  updateStaffTaskStatus,
  uploadStaffTaskProofMobile,
  type AssignableEmployee,
  type StaffTask,
  type StaffTaskLog,
  type TaskAccessContext,
  type TaskPriority,
  type TaskStatus,
} from '../../lib/api/tasks'

type ViewTab = 'for_me_to_do' | 'all_tasks' | 'my_tasks' | 'assigned_by_me' | 'team_board' | 'reports'
type InlineMode = null | 'hold' | 'reopen' | 'reassign' | 'cancel' | 'edit'

function fmtTs(v: string | null | undefined): string {
  if (!v) return '—'
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function toDueStr(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function defaultDueString(): string {
  return toDueStr(new Date(Date.now() + 4 * 60 * 60 * 1000))
}

function duePresetString(preset: '2h' | 'today6' | 'tmrw6' | '3d'): string {
  const now = new Date()
  if (preset === '2h') return toDueStr(new Date(Date.now() + 2 * 60 * 60 * 1000))
  if (preset === 'today6') {
    const d = new Date(now)
    d.setHours(18, 0, 0, 0)
    if (d.getTime() < Date.now()) d.setDate(d.getDate() + 1)
    return toDueStr(d)
  }
  if (preset === 'tmrw6') {
    const d = new Date(now)
    d.setDate(d.getDate() + 1)
    d.setHours(18, 0, 0, 0)
    return toDueStr(d)
  }
  const d = new Date(now)
  d.setDate(d.getDate() + 3)
  d.setHours(18, 0, 0, 0)
  return toDueStr(d)
}

function formatRelDue(dueAt: string | null | undefined, status: TaskStatus): string | null {
  if (!dueAt || status === 'completed' || status === 'cancelled') return null
  const ms = new Date(dueAt).getTime()
  if (!Number.isFinite(ms)) return null
  const diffMin = Math.round((ms - Date.now()) / 60000)
  if (diffMin < 0) {
    const absMin = Math.abs(diffMin)
    if (absMin < 60) return `Overdue ${absMin}m`
    const hrs = Math.round(absMin / 60)
    return hrs < 48 ? `Overdue ${hrs}h` : `Overdue ${Math.round(hrs / 24)}d`
  }
  if (diffMin < 60) return `Due in ${diffMin}m`
  const hrs = Math.round(diffMin / 60)
  return hrs < 48 ? `Due in ${hrs}h` : `Due in ${Math.round(hrs / 24)}d`
}

function statusAccentColor(status: TaskStatus, overdue: boolean): string {
  if (overdue) return '#dc2626'
  if (status === 'in_progress') return '#2563eb'
  if (status === 'on_hold') return '#ea580c'
  if (status === 'done_pending_verify') return '#7c3aed'
  if (status === 'completed') return '#16a34a'
  return '#cbd5e1'
}

function statusColors(status: TaskStatus): { bg: string; border: string; text: string } {
  if (status === 'pending') return { bg: '#fef3c7', border: '#fde68a', text: '#92400e' }
  if (status === 'in_progress') return { bg: '#dbeafe', border: '#bfdbfe', text: '#1d4ed8' }
  if (status === 'on_hold') return { bg: '#ffedd5', border: '#fed7aa', text: '#9a3412' }
  if (status === 'done_pending_verify') return { bg: '#ede9fe', border: '#ddd6fe', text: '#6d28d9' }
  if (status === 'completed') return { bg: '#dcfce7', border: '#86efac', text: '#166534' }
  return { bg: '#f1f5f9', border: '#cbd5e1', text: '#64748b' }
}

function priorityColors(priority: TaskPriority): { bg: string; text: string } {
  if (priority === 'urgent') return { bg: '#fee2e2', text: '#b91c1c' }
  if (priority === 'high') return { bg: '#ffedd5', text: '#c2410c' }
  if (priority === 'medium') return { bg: '#e0f2fe', text: '#0369a1' }
  return { bg: '#f1f5f9', text: '#475569' }
}

export default function TasksScreen() {
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null)

  const [ctx, setCtx] = useState<TaskAccessContext | null>(null)
  const [tasks, setTasks] = useState<StaffTask[]>([])
  const [employees, setEmployees] = useState<AssignableEmployee[]>([])

  const [viewTab, setViewTab] = useState<ViewTab>('for_me_to_do')
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<string>('all')
  const [employeeFilter, setEmployeeFilter] = useState<string>('all')
  const [overdueOnly, setOverdueOnly] = useState(false)
  const [proofRequiredOnly, setProofRequiredOnly] = useState(false)
  const [periodPreset, setPeriodPreset] = useState<TaskDateRangePreset>('this-month')
  const [periodCustomFrom, setPeriodCustomFrom] = useState('')
  const [periodCustomTo, setPeriodCustomTo] = useState('')
  const [periodField, setPeriodField] = useState<TaskPeriodField>('created_at')
  const boardReadyRef = useRef(false)

  const periodRange = useMemo(
    () => taskPeriodRangeFromPreset(periodPreset, periodCustomFrom, periodCustomTo),
    [periodPreset, periodCustomFrom, periodCustomTo],
  )

  // Detail modal
  const [selectedTask, setSelectedTask] = useState<StaffTask | null>(null)
  const [logs, setLogs] = useState<StaffTaskLog[]>([])
  const [loadingLogs, setLoadingLogs] = useState(false)
  const [inlineMode, setInlineMode] = useState<InlineMode>(null)
  const [actionReason, setActionReason] = useState('')
  const [reassignCode, setReassignCode] = useState('')
  const [reassignSearch, setReassignSearch] = useState('')
  const [empFilterOpen, setEmpFilterOpen] = useState(false)
  const [empFilterSearch, setEmpFilterSearch] = useState('')
  const [remarkDraft, setRemarkDraft] = useState('')
  const [uploadingProof, setUploadingProof] = useState(false)
  const [editTitle, setEditTitle] = useState('')
  const [editPriority, setEditPriority] = useState<TaskPriority>('medium')
  const [editDueAt, setEditDueAt] = useState(defaultDueString())

  // Create modal
  const [createOpen, setCreateOpen] = useState(false)
  const [formTitle, setFormTitle] = useState('')
  const [formDesc, setFormDesc] = useState('')
  const [formAssigneeCode, setFormAssigneeCode] = useState('')
  const [empSearch, setEmpSearch] = useState('')
  const [formPriority, setFormPriority] = useState<TaskPriority>('medium')
  const [formDueAt, setFormDueAt] = useState(defaultDueString())
  const [formBranch, setFormBranch] = useState('')
  const [formDept, setFormDept] = useState('')
  const [formRegNo, setFormRegNo] = useState('')
  const [formJcNo, setFormJcNo] = useState('')
  const [formRequireProof, setFormRequireProof] = useState(false)

  const notify = useCallback((msg: string, ok = true) => {
    setToast({ msg, ok })
    setTimeout(() => setToast((prev) => (prev?.msg === msg ? null : prev)), 3500)
  }, [])

  const loadAll = useCallback(async (isRefresh = false) => {
    if (!isRefresh) setLoading(true)
    else setRefreshing(true)
    try {
      const [access, taskRows] = await Promise.all([
        loadTaskAccessContext(),
        listStaffTasks({ from: periodRange.from, to: periodRange.to, field: periodField }),
      ])
      setCtx(access)
      setTasks(taskRows)
      if (!isRefresh) {
        setViewTab('for_me_to_do')
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to load tasks', false)
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
    void listAssignableEmployees()
      .then(setEmployees)
      .catch(() => setEmployees([]))
  }, [notify, periodRange.from, periodRange.to, periodField])

  useFocusEffect(
    useCallback(() => {
      const keepTab = boardReadyRef.current
      boardReadyRef.current = true
      void loadAll(keepTab)
    }, [loadAll]),
  )

  const openDetail = useCallback(async (task: StaffTask) => {
    setSelectedTask(task)
    setInlineMode(null)
    setActionReason('')
    setRemarkDraft('')
    setReassignCode(task.assigned_to_employee_code)
    setReassignSearch('')
    setLoadingLogs(true)
    try {
      const rows = await listStaffTaskLogs(task.id)
      setLogs(rows)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to load task activity', false)
    } finally {
      setLoadingLogs(false)
    }
  }, [notify])

  const tabScopedTasks = useMemo(() => {
    if (!ctx) return tasks
    if (viewTab === 'for_me_to_do') return tasks.filter((t) => isTaskForMeToDo(t, ctx))
    if (viewTab === 'my_tasks') return tasks.filter((t) => isMyAssignedTask(t, ctx))
    if (viewTab === 'assigned_by_me') return tasks.filter((t) => ctx.userId && t.assigned_by_user_id === ctx.userId)
    return tasks
  }, [tasks, viewTab, ctx])

  const periodScopedTasks = useMemo(
    () => tabScopedTasks.filter((t) => taskMatchesPeriod(t, periodRange, periodField)),
    [tabScopedTasks, periodRange, periodField],
  )

  const kpis = useMemo(() => {
    const base = periodScopedTasks.filter((t) => t.status !== 'cancelled')
    return {
      total: base.length,
      pending: base.filter((t) => t.status === 'pending').length,
      inProgress: base.filter((t) => t.status === 'in_progress').length,
      onHold: base.filter((t) => t.status === 'on_hold').length,
      pendingVerify: base.filter((t) => t.status === 'done_pending_verify').length,
      overdue: base.filter((t) => isTaskOverdue(t)).length,
      completed: base.filter((t) => t.status === 'completed').length,
    }
  }, [periodScopedTasks])

  const filteredTasks = useMemo(() => {
    const q = search.trim().toLowerCase()
    const list = periodScopedTasks.filter((t) => {
      if (statusFilter !== 'all' && t.status !== statusFilter) return false
      if (employeeFilter !== 'all' && t.assigned_to_employee_code !== employeeFilter) return false
      if (overdueOnly && !isTaskOverdue(t)) return false
      if (proofRequiredOnly && !t.require_proof) return false
      if (q) {
        const hay = [
          t.task_no,
          t.title,
          t.assigned_to_name,
          t.assigned_to_employee_code,
          t.linked_reg_number ?? '',
          t.linked_job_card_no ?? '',
          t.branch ?? '',
          t.department ?? '',
        ]
          .join(' ')
          .toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })

    return list.sort((a, b) => {
      const aDone = a.status === 'completed' || a.status === 'cancelled' ? 1 : 0
      const bDone = b.status === 'completed' || b.status === 'cancelled' ? 1 : 0
      if (aDone !== bDone) return aDone - bDone
      const aOver = isTaskOverdue(a) ? 0 : 1
      const bOver = isTaskOverdue(b) ? 0 : 1
      if (aOver !== bOver) return aOver - bOver
      const prioDiff = TASK_PRIORITY_RANK[a.priority] - TASK_PRIORITY_RANK[b.priority]
      if (prioDiff !== 0) return prioDiff
      return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
    })
  }, [periodScopedTasks, search, statusFilter, employeeFilter, overdueOnly, proofRequiredOnly])

  const teamRows = useMemo(() => buildEmployeeSummaryRows(filteredTasks), [filteredTasks])

  const pickerEmployees = useMemo(() => {
    const q = empSearch.trim().toLowerCase()
    if (!q) return employees
    return employees.filter((e) =>
      `${e.employee_name} ${e.employee_code} ${e.department ?? ''} ${e.location ?? ''} ${e.role ?? ''} ${e.is_admin ? 'admin' : ''}`
        .toLowerCase()
        .includes(q),
    )
  }, [employees, empSearch])

  const reassignEmployees = useMemo(() => {
    const q = reassignSearch.trim().toLowerCase()
    if (!q) return employees
    return employees.filter((e) =>
      `${e.employee_name} ${e.employee_code} ${e.department ?? ''} ${e.location ?? ''} ${e.role ?? ''} ${e.is_admin ? 'admin' : ''}`
        .toLowerCase()
        .includes(q),
    )
  }, [employees, reassignSearch])

  const filterModalEmployees = useMemo(() => {
    const q = empFilterSearch.trim().toLowerCase()
    if (!q) return employees
    return employees.filter((e) =>
      `${e.employee_name} ${e.employee_code} ${e.department ?? ''} ${e.location ?? ''} ${e.role ?? ''} ${e.is_admin ? 'admin' : ''}`
        .toLowerCase()
        .includes(q),
    )
  }, [employees, empFilterSearch])

  function openCreateModal() {
    setFormTitle('')
    setFormDesc('')
    setFormAssigneeCode('')
    setEmpSearch('')
    setFormPriority('medium')
    setFormDueAt(defaultDueString())
    setFormBranch('')
    setFormDept('')
    setFormRegNo('')
    setFormJcNo('')
    setFormRequireProof(false)
    setCreateOpen(true)
  }

  async function handleCreate() {
    if (!ctx) return
    const emp = employees.find((e) => e.employee_code === formAssigneeCode)
    if (!formTitle.trim()) {
      notify('Task title is required', false)
      return
    }
    if (!emp) {
      notify('Select an employee', false)
      return
    }
    setSaving(true)
    try {
      const created = await createStaffTask({
        title: formTitle,
        description: formDesc,
        priority: formPriority,
        branch: formBranch || emp.location,
        department: formDept || emp.department,
        dueAt: formDueAt || null,
        assignedToEmployeeCode: emp.employee_code,
        assignedToName: emp.employee_name,
        assignedToUserId: emp.user_id ?? null,
        linkedRegNumber: formRegNo || null,
        linkedJobCardNo: formJcNo || null,
        requireProof: formRequireProof,
        dealerCode: ctx.dealerCode,
        actorName: ctx.actorName,
      })
      setTasks((prev) => [created, ...prev])
      setCreateOpen(false)
      const wa = await notifyStaffTaskWhatsApp(created.id)
      const waLine = staffTaskWhatsAppToast(wa)
      notify(`Created ${created.task_no}${waLine ? ` · ${waLine}` : ''}`)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to create task', false)
    } finally {
      setSaving(false)
    }
  }

  async function handleStatusTransition(nextStatus: TaskStatus, remark?: string) {
    if (!selectedTask || !ctx) return
    if (nextStatus === 'on_hold' && !String(remark ?? '').trim()) {
      notify('Hold reason is required', false)
      return
    }
    if (
      (selectedTask.status === 'done_pending_verify' || selectedTask.status === 'completed')
      && (nextStatus === 'in_progress' || nextStatus === 'pending')
      && !String(remark ?? '').trim()
    ) {
      notify('Reopen reason is required', false)
      return
    }
    if (
      (nextStatus === 'done_pending_verify' || nextStatus === 'completed')
      && selectedTask.require_proof
      && !selectedTask.proof_attachment_path
    ) {
      notify('Proof attachment is required before marking this task done', false)
      return
    }
    setSaving(true)
    try {
      const updated = await updateStaffTaskStatus(selectedTask.id, nextStatus, remark, ctx.actorName)
      setSelectedTask(updated)
      setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)))
      setInlineMode(null)
      setActionReason('')
      const rows = await listStaffTaskLogs(updated.id)
      setLogs(rows)
      notify(`Updated to ${TASK_STATUS_LABELS[updated.status]}`)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to update status', false)
    } finally {
      setSaving(false)
    }
  }

  async function handleReassign() {
    if (!selectedTask || !ctx) return
    const emp = employees.find((e) => e.employee_code === reassignCode)
    if (!emp || emp.employee_code === selectedTask.assigned_to_employee_code) {
      notify('Select a different employee', false)
      return
    }
    setSaving(true)
    try {
      const updated = await reassignStaffTask(selectedTask, emp, actionReason, ctx.actorName)
      setSelectedTask(updated)
      setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)))
      setInlineMode(null)
      setActionReason('')
      const rows = await listStaffTaskLogs(updated.id)
      setLogs(rows)
      const wa = await notifyStaffTaskWhatsApp(updated.id)
      const waLine = staffTaskWhatsAppToast(wa)
      notify(`Reassigned to ${updated.assigned_to_name}${waLine ? ` · ${waLine}` : ''}`)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to reassign task', false)
    } finally {
      setSaving(false)
    }
  }

  async function handleUploadProof() {
    if (!selectedTask || !ctx) return
    const picked = await pickBodyshopRepairDocument()
    if (!picked) return
    setUploadingProof(true)
    try {
      const updated = await uploadStaffTaskProofMobile(selectedTask, picked, ctx.actorName)
      setSelectedTask(updated)
      setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)))
      const rows = await listStaffTaskLogs(updated.id)
      setLogs(rows)
      notify('Completion proof uploaded')
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to upload proof', false)
    } finally {
      setUploadingProof(false)
    }
  }

  async function handleOpenProof(storagePath: string | null | undefined) {
    if (!storagePath) return
    try {
      const url = await getStaffTaskProofSignedUrl(storagePath)
      await Linking.openURL(url)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to open proof', false)
    }
  }

  async function handleSaveTaskEdits() {
    if (!selectedTask || !ctx) return
    if (!editTitle.trim()) {
      notify('Task title is required', false)
      return
    }
    setSaving(true)
    try {
      const updated = await patchStaffTask(selectedTask.id, {
        title: editTitle,
        priority: editPriority,
        dueAt: editDueAt ? new Date(editDueAt.replace(' ', 'T')).toISOString() : null,
        actorName: ctx.actorName,
      })
      setSelectedTask(updated)
      setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)))
      setInlineMode(null)
      const rows = await listStaffTaskLogs(updated.id)
      setLogs(rows)
      notify('Task details updated')
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to update task', false)
    } finally {
      setSaving(false)
    }
  }

  async function handleAddRemark() {
    if (!selectedTask || !ctx || !remarkDraft.trim()) return
    setSaving(true)
    try {
      const log = await addStaffTaskRemark(selectedTask.id, remarkDraft, ctx.actorName)
      setLogs((prev) => [log, ...prev])
      setRemarkDraft('')
      notify('Remark added')
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to add remark', false)
    } finally {
      setSaving(false)
    }
  }

  const canManage = ctx?.canManage ?? false

  return (
    <SafeAreaView style={S.root} edges={['top']}>
      <StaffNavigationChrome
        title="Tasks"
        subtitle="Assign · proof · verify"
        rightAction={
          <View style={S.headerActions}>
            {canManage && (
              <TouchableOpacity style={S.newBtn} onPress={openCreateModal} accessibilityLabel="Create new task">
                <Icon name="plus" size={14} color="#fff" strokeWidth={2.6} />
                <Text style={S.newBtnText}>New</Text>
              </TouchableOpacity>
            )}
            <StaffRefreshButton onPress={() => void loadAll(true)} />
          </View>
        }
      />

      {toast && (
        <View style={[S.toast, !toast.ok && S.toastErr]}>
          <Text style={[S.toastText, !toast.ok && S.toastErrText]}>{toast.msg}</Text>
        </View>
      )}

      {viewTab === 'reports' ? (
        <ScrollView contentContainerStyle={{ paddingBottom: 40 }}>
          <View style={{ paddingHorizontal: 14, paddingTop: 8 }}>
            <TaskPeriodFilterBar
              preset={periodPreset}
              onPresetChange={setPeriodPreset}
              customFrom={periodCustomFrom}
              customTo={periodCustomTo}
              onCustomFromChange={setPeriodCustomFrom}
              onCustomToChange={setPeriodCustomTo}
              periodField={periodField}
              onPeriodFieldChange={setPeriodField}
            />
          </View>
          <TaskManagementAnalyticsMobile periodRange={periodRange} />
        </ScrollView>
      ) : loading ? (
        <ActivityIndicator style={{ marginTop: 48 }} size="large" color="#2563eb" />
      ) : (
        <FlatList
          data={viewTab === 'team_board' ? ([] as StaffTask[]) : filteredTasks}
          keyExtractor={(item) => String(item.id)}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void loadAll(true)} />}
          contentContainerStyle={{ paddingBottom: 100 }}
          ListHeaderComponent={
            <View style={S.controlsWrap}>
              <View style={S.heroCard}>
                <View style={S.heroTop}>
                  <View style={S.heroIconWrap}>
                    <Icon name="check-circle" size={22} color="#fff" strokeWidth={2.2} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={S.heroTitle}>
                      {viewTab === 'for_me_to_do'
                        ? 'For Me To Do'
                        : canManage
                          ? 'Manager board'
                          : 'My work queue'}
                    </Text>
                    <Text style={S.heroSub}>
                      {kpis.overdue > 0
                        ? `${kpis.overdue} overdue · ${kpis.pendingVerify} awaiting verify`
                        : `${kpis.inProgress} in progress · ${kpis.pendingVerify} to verify`}
                    </Text>
                  </View>
                </View>
                <View style={S.heroStats}>
                  <View style={S.heroStat}>
                    <Text style={S.heroStatVal}>{kpis.pending}</Text>
                    <Text style={S.heroStatLbl}>Pending</Text>
                  </View>
                  <View style={S.heroStat}>
                    <Text style={S.heroStatVal}>{kpis.inProgress}</Text>
                    <Text style={S.heroStatLbl}>Active</Text>
                  </View>
                  <View style={S.heroStat}>
                    <Text style={[S.heroStatVal, kpis.overdue > 0 && { color: '#fecaca' }]}>
                      {kpis.overdue}
                    </Text>
                    <Text style={S.heroStatLbl}>Overdue</Text>
                  </View>
                </View>
              </View>
              {/* Tabs */}
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={S.rowGap}>
                <TouchableOpacity
                  style={[S.tabChip, viewTab === 'for_me_to_do' && S.tabChipActive]}
                  onPress={() => setViewTab('for_me_to_do')}
                >
                  <Text style={[S.tabChipText, viewTab === 'for_me_to_do' && S.tabChipTextActive]}>
                    My To Do ({ctx ? countTasksForMeToDo(tasks, ctx) : 0})
                  </Text>
                </TouchableOpacity>
                {canManage && (
                  <TouchableOpacity
                    style={[S.tabChip, viewTab === 'all_tasks' && S.tabChipActive]}
                    onPress={() => setViewTab('all_tasks')}
                  >
                    <Text style={[S.tabChipText, viewTab === 'all_tasks' && S.tabChipTextActive]}>
                      All ({tasks.length})
                    </Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity
                  style={[S.tabChip, viewTab === 'my_tasks' && S.tabChipActive]}
                  onPress={() => setViewTab('my_tasks')}
                >
                  <Text style={[S.tabChipText, viewTab === 'my_tasks' && S.tabChipTextActive]}>
                    All My Tasks ({ctx ? tasks.filter((t) => isMyAssignedTask(t, ctx)).length : 0})
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[S.tabChip, viewTab === 'assigned_by_me' && S.tabChipActive]}
                  onPress={() => setViewTab('assigned_by_me')}
                >
                  <Text style={[S.tabChipText, viewTab === 'assigned_by_me' && S.tabChipTextActive]}>
                    Assigned By Me
                  </Text>
                </TouchableOpacity>
                {canManage && (
                  <TouchableOpacity
                    style={[S.tabChip, viewTab === 'team_board' && S.tabChipActive]}
                    onPress={() => setViewTab('team_board')}
                  >
                    <Text style={[S.tabChipText, viewTab === 'team_board' && S.tabChipTextActive]}>
                      Team Board
                    </Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity
                  style={[S.tabChip, viewTab === 'reports' && S.tabChipActive]}
                  onPress={() => setViewTab('reports')}
                >
                  <Text style={[S.tabChipText, viewTab === 'reports' && S.tabChipTextActive]}>
                    Reports
                  </Text>
                </TouchableOpacity>
              </ScrollView>

              {/* KPI Chips */}
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={S.rowGap}>
                {([
                  { key: 'all', label: 'All', val: kpis.total, danger: false },
                  { key: 'pending', label: 'Pending', val: kpis.pending, danger: false },
                  { key: 'in_progress', label: 'In Progress', val: kpis.inProgress, danger: false },
                  { key: 'on_hold', label: 'On Hold', val: kpis.onHold, danger: false },
                  { key: 'done_pending_verify', label: 'Pending Verify', val: kpis.pendingVerify, danger: false },
                  { key: 'overdue', label: 'Overdue', val: kpis.overdue, danger: true },
                  { key: 'completed', label: 'Completed', val: kpis.completed, danger: false },
                ] as const).map((kpi) => {
                  const active = kpi.key === 'overdue'
                    ? overdueOnly
                    : (!overdueOnly && statusFilter === kpi.key)
                  return (
                    <TouchableOpacity
                      key={kpi.key}
                      style={[
                        S.kpiChip,
                        kpi.danger && S.kpiChipDanger,
                        active && S.kpiChipActive,
                      ]}
                      onPress={() => {
                        if (kpi.key === 'overdue') {
                          setStatusFilter('all')
                          setOverdueOnly((v) => !v)
                        } else {
                          setOverdueOnly(false)
                          setStatusFilter(kpi.key)
                        }
                      }}
                    >
                      <Text style={[S.kpiLabel, kpi.danger && { color: '#b91c1c' }]}>{kpi.label}</Text>
                      <Text style={[S.kpiVal, kpi.danger && { color: '#b91c1c' }]}>{kpi.val}</Text>
                    </TouchableOpacity>
                  )
                })}
              </ScrollView>

              <TaskPeriodFilterBar
                preset={periodPreset}
                onPresetChange={setPeriodPreset}
                customFrom={periodCustomFrom}
                customTo={periodCustomTo}
                onCustomFromChange={setPeriodCustomFrom}
                onCustomToChange={setPeriodCustomTo}
                periodField={periodField}
                onPeriodFieldChange={setPeriodField}
              />

              {/* Search & Extra Filters */}
              <View style={S.searchRow}>
                <TextInput
                  style={S.searchInput}
                  placeholder="Search task no, title, employee, reg no..."
                  placeholderTextColor="#94a3b8"
                  value={search}
                  onChangeText={setSearch}
                />
                {canManage && employees.length > 0 && (
                  <TouchableOpacity
                    style={[S.filterPill, employeeFilter !== 'all' && S.filterPillActive]}
                    onPress={() => {
                      setEmpFilterSearch('')
                      setEmpFilterOpen(true)
                    }}
                  >
                    <Text style={[S.filterPillText, employeeFilter !== 'all' && S.filterPillTextActive]}>
                      {employeeFilter === 'all' ? `Emp (${employees.length})` : employeeFilter}
                    </Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity
                  style={[S.filterPill, proofRequiredOnly && S.filterPillActive]}
                  onPress={() => setProofRequiredOnly((v) => !v)}
                >
                  <Text style={[S.filterPillText, proofRequiredOnly && S.filterPillTextActive]}>
                    Proof Req
                  </Text>
                </TouchableOpacity>
              </View>

              {employeeFilter !== 'all' && (
                <View style={S.activeFilterRow}>
                  <Text style={S.activeFilterText}>Filtered employee: {employeeFilter}</Text>
                  <TouchableOpacity onPress={() => setEmployeeFilter('all')}>
                    <Text style={S.clearLink}>Clear</Text>
                  </TouchableOpacity>
                </View>
              )}

              {/* Team Board View */}
              {viewTab === 'team_board' && (
                <View style={{ marginTop: 8, gap: 8 }}>
                  {teamRows.length === 0 ? (
                    <Text style={S.emptyText}>No employee task summaries found.</Text>
                  ) : (
                    teamRows.map((row) => (
                      <TouchableOpacity
                        key={row.employeeCode}
                        style={S.card}
                        onPress={() => {
                          setEmployeeFilter(row.employeeCode)
                          setViewTab('all_tasks')
                        }}
                      >
                        <View style={S.cardTop}>
                          <Text style={S.cardTitle}>{row.employeeName}</Text>
                          <Text style={S.monoText}>{row.employeeCode}</Text>
                        </View>
                        <Text style={S.cardSub}>{row.department} · {row.branch}</Text>
                        <View style={S.teamStatsRow}>
                          <Text style={S.statText}>Pending: {row.pending}</Text>
                          <Text style={S.statText}>WIP: {row.inProgress}</Text>
                          <Text style={S.statText}>Verify: {row.pendingVerify}</Text>
                          <Text style={[S.statText, row.overdue > 0 && { color: '#b91c1c', fontWeight: '800' }]}>
                            Overdue: {row.overdue}
                          </Text>
                          <Text style={[S.statText, { color: '#166534' }]}>Done: {row.completed}</Text>
                        </View>
                      </TouchableOpacity>
                    ))
                  )}
                </View>
              )}
            </View>
          }
          ListEmptyComponent={
            viewTab === 'team_board' ? null : (
              <Text style={S.emptyText}>No tasks found for the current filters.</Text>
            )
          }
          renderItem={({ item }) => {
            const st = statusColors(item.status)
            const pr = priorityColors(item.priority)
            const overdue = isTaskOverdue(item)
            const relDue = formatRelDue(item.due_at, item.status)
            const accent = statusAccentColor(item.status, overdue)
            return (
              <TouchableOpacity
                style={[
                  S.card,
                  { marginHorizontal: 14, marginBottom: 10, borderLeftWidth: 4, borderLeftColor: accent },
                  overdue && { backgroundColor: '#fff9f9', borderColor: '#fecaca' },
                ]}
                onPress={() => void openDetail(item)}
              >
                <View style={S.cardTop}>
                  <Text style={S.monoText}>{item.task_no}</Text>
                  <View style={S.badgeRow}>
                    <View style={[S.pill, { backgroundColor: pr.bg }]}>
                      <Text style={[S.pillText, { color: pr.text }]}>{TASK_PRIORITY_LABELS[item.priority]}</Text>
                    </View>
                    <View style={[S.pill, { backgroundColor: st.bg, borderColor: st.border, borderWidth: 1 }]}>
                      <Text style={[S.pillText, { color: st.text }]}>{TASK_STATUS_LABELS[item.status]}</Text>
                    </View>
                    {overdue && (
                      <View style={[S.pill, { backgroundColor: '#fee2e2' }]}>
                        <Text style={[S.pillText, { color: '#b91c1c' }]}>OVERDUE</Text>
                      </View>
                    )}
                  </View>
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <Text style={S.cardTitle}>{item.title}</Text>
                  {ctx && isTaskForMeToDo(item, ctx) ? (
                    <View style={[S.pill, { backgroundColor: '#dbeafe' }]}>
                      <Text style={[S.pillText, { color: '#1d4ed8' }]}>My task</Text>
                    </View>
                  ) : null}
                </View>
                <Text style={S.cardSub}>
                  To: {item.assigned_to_name} ({item.assigned_to_employee_code}) · By: {item.assigned_by_name}
                </Text>
                <View style={S.cardFoot}>
                  <Text style={[S.cardMeta, overdue && { color: '#b91c1c', fontWeight: '700' }]}>
                    Due: {fmtTs(item.due_at)}{relDue ? ` (${relDue})` : ''}
                  </Text>
                  <Text
                    style={[
                      S.cardMeta,
                      item.proof_attachment_path
                        ? { color: '#166534', fontWeight: '700' }
                        : item.require_proof
                          ? { color: '#b91c1c', fontWeight: '700' }
                          : null,
                    ]}
                  >
                    {item.proof_attachment_path
                      ? 'Proof: Uploaded'
                      : item.require_proof
                        ? 'Proof: Required'
                        : 'Proof: Optional'}
                  </Text>
                </View>
              </TouchableOpacity>
            )
          }}
        />
      )}

      {/* Employee / Admin Filter Modal */}
      <Modal visible={empFilterOpen} animationType="slide" onRequestClose={() => setEmpFilterOpen(false)}>
        <SafeAreaView style={S.modalRoot}>
          <View style={S.modalHead}>
            <Text style={S.modalTitle}>Filter by Employee / Admin</Text>
            <TouchableOpacity onPress={() => setEmpFilterOpen(false)}>
              <Text style={S.clearLink}>Close</Text>
            </TouchableOpacity>
          </View>
          <View style={{ padding: 14, gap: 8 }}>
            <TextInput
              style={S.input}
              placeholder="Search name, code, dept, branch, admin..."
              placeholderTextColor="#94a3b8"
              value={empFilterSearch}
              onChangeText={setEmpFilterSearch}
              autoFocus
            />
            <Text style={S.countHint}>
              Showing {filterModalEmployees.length} of {employees.length}
            </Text>
          </View>
          <FlatList
            data={filterModalEmployees}
            keyExtractor={(emp) => emp.employee_code}
            contentContainerStyle={{ paddingHorizontal: 14, paddingBottom: 40, gap: 6 }}
            ListHeaderComponent={
              <TouchableOpacity
                style={[S.empRowItem, { borderRadius: 8, borderWidth: 1, borderColor: '#cbd5e1', marginBottom: 6 }, employeeFilter === 'all' && S.empRowItemActive]}
                onPress={() => {
                  setEmployeeFilter('all')
                  setEmpFilterOpen(false)
                }}
              >
                <Text style={S.empRowName}>All Employees & Admins</Text>
                <Text style={S.empRowMeta}>Clear employee filter</Text>
              </TouchableOpacity>
            }
            ListEmptyComponent={<Text style={S.emptyListHint}>No matching employee or admin found.</Text>}
            renderItem={({ item: emp }) => {
              const active = employeeFilter === emp.employee_code
              return (
                <TouchableOpacity
                  style={[S.empRowItem, { borderRadius: 8, borderWidth: 1, borderColor: '#e2e8f0' }, active && S.empRowItemActive]}
                  onPress={() => {
                    setEmployeeFilter(emp.employee_code)
                    setEmpFilterOpen(false)
                  }}
                >
                  <View style={S.cardTop}>
                    <Text style={[S.empRowName, active && { color: '#1d4ed8' }]}>
                      {emp.employee_name}
                    </Text>
                    {emp.is_admin ? (
                      <View style={S.adminTag}>
                        <Text style={S.adminTagText}>Admin</Text>
                      </View>
                    ) : null}
                  </View>
                  <Text style={S.empRowMeta}>
                    {[emp.employee_code, emp.department, emp.location, emp.role].filter(Boolean).join(' · ')}
                  </Text>
                </TouchableOpacity>
              )
            }}
          />
        </SafeAreaView>
      </Modal>

      {/* Create Task Modal */}
      <Modal visible={createOpen} animationType="slide" onRequestClose={() => setCreateOpen(false)}>
        <SafeAreaView style={S.modalRoot}>
          <View style={S.modalHead}>
            <Text style={S.modalTitle}>Create New Task</Text>
            <TouchableOpacity onPress={() => setCreateOpen(false)}>
              <Text style={S.clearLink}>Close</Text>
            </TouchableOpacity>
          </View>
          <ScrollView contentContainerStyle={S.modalBody}>
            <Text style={S.label}>Task Title *</Text>
            <TextInput
              style={S.input}
              placeholder="Enter task title"
              placeholderTextColor="#94a3b8"
              value={formTitle}
              onChangeText={setFormTitle}
            />

            <Text style={S.label}>Instructions / Description</Text>
            <TextInput
              style={[S.input, { minHeight: 72, textAlignVertical: 'top' }]}
              multiline
              placeholder="Optional details..."
              placeholderTextColor="#94a3b8"
              value={formDesc}
              onChangeText={setFormDesc}
            />

            <Text style={S.label}>Assign To Employee / Admin *</Text>
            <TextInput
              style={S.input}
              placeholder="Search name, code, dept, branch, admin..."
              placeholderTextColor="#94a3b8"
              value={empSearch}
              onChangeText={setEmpSearch}
            />
            <Text style={S.countHint}>
              Showing {pickerEmployees.length} of {employees.length}
              {formAssigneeCode ? ` · Selected: ${formAssigneeCode}` : ''}
            </Text>
            <ScrollView nestedScrollEnabled style={S.empListBox}>
              {pickerEmployees.length === 0 ? (
                <Text style={S.emptyListHint}>No matching employee or admin found.</Text>
              ) : (
                pickerEmployees.map((emp) => {
                  const active = formAssigneeCode === emp.employee_code
                  return (
                    <TouchableOpacity
                      key={emp.employee_code}
                      style={[S.empRowItem, active && S.empRowItemActive]}
                      onPress={() => {
                        setFormAssigneeCode(emp.employee_code)
                        if (emp.location) setFormBranch(emp.location)
                        if (emp.department) setFormDept(emp.department)
                      }}
                    >
                      <View style={S.cardTop}>
                        <Text style={[S.empRowName, active && { color: '#1d4ed8' }]}>
                          {emp.employee_name}
                        </Text>
                        {emp.is_admin ? (
                          <View style={S.adminTag}>
                            <Text style={S.adminTagText}>Admin</Text>
                          </View>
                        ) : null}
                      </View>
                      <Text style={S.empRowMeta}>
                        {[emp.employee_code, emp.department, emp.location, emp.role].filter(Boolean).join(' · ')}
                      </Text>
                    </TouchableOpacity>
                  )
                })
              )}
            </ScrollView>

            <Text style={S.label}>Priority</Text>
            <View style={S.rowGapWrap}>
              {(['low', 'medium', 'high', 'urgent'] as TaskPriority[]).map((p) => {
                const active = formPriority === p
                return (
                  <TouchableOpacity
                    key={p}
                    style={[S.tabChip, active && S.tabChipActive]}
                    onPress={() => setFormPriority(p)}
                  >
                    <Text style={[S.tabChipText, active && S.tabChipTextActive]}>{TASK_PRIORITY_LABELS[p]}</Text>
                  </TouchableOpacity>
                )
              })}
            </View>

            <Text style={S.label}>Due Date & Time (YYYY-MM-DD HH:MM)</Text>
            <View style={S.rowGapWrap}>
              {([
                { key: '2h', label: '+2 hrs' },
                { key: 'today6', label: 'Today 6 PM' },
                { key: 'tmrw6', label: 'Tmrw 6 PM' },
                { key: '3d', label: '+3 Days' },
              ] as const).map((preset) => (
                <TouchableOpacity
                  key={preset.key}
                  style={S.presetChip}
                  onPress={() => setFormDueAt(duePresetString(preset.key))}
                >
                  <Text style={S.presetChipText}>{preset.label}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <TextInput
              style={S.input}
              placeholder="2026-12-01 18:00"
              placeholderTextColor="#94a3b8"
              value={formDueAt}
              onChangeText={setFormDueAt}
            />

            <Text style={S.label}>Branch & Department</Text>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <TextInput
                style={[S.input, { flex: 1 }]}
                placeholder="Branch"
                placeholderTextColor="#94a3b8"
                value={formBranch}
                onChangeText={setFormBranch}
              />
              <TextInput
                style={[S.input, { flex: 1 }]}
                placeholder="Department"
                placeholderTextColor="#94a3b8"
                value={formDept}
                onChangeText={setFormDept}
              />
            </View>

            <Text style={S.label}>Linked Reg No / Job Card No (Optional)</Text>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <TextInput
                style={[S.input, { flex: 1 }]}
                placeholder="Reg No"
                placeholderTextColor="#94a3b8"
                autoCapitalize="characters"
                value={formRegNo}
                onChangeText={(t) => setFormRegNo(t.toUpperCase())}
              />
              <TextInput
                style={[S.input, { flex: 1 }]}
                placeholder="Job Card No"
                placeholderTextColor="#94a3b8"
                autoCapitalize="characters"
                value={formJcNo}
                onChangeText={(t) => setFormJcNo(t.toUpperCase())}
              />
            </View>

            <TouchableOpacity
              style={[S.proofToggleBox, formRequireProof && S.proofToggleBoxActive]}
              onPress={() => setFormRequireProof((v) => !v)}
            >
              <Text style={[S.proofToggleTitle, formRequireProof && { color: '#1d4ed8' }]}>
                Completion Proof Required: {formRequireProof ? 'YES (Mandatory)' : 'NO (Optional)'}
              </Text>
              <Text style={S.cardMeta}>
                Tap to toggle. When YES, staff must upload a photo or PDF before marking Done.
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[S.primaryBtn, saving && { opacity: 0.6 }]}
              disabled={saving}
              onPress={() => void handleCreate()}
            >
              <Text style={S.primaryBtnText}>{saving ? 'Creating...' : 'Create Task'}</Text>
            </TouchableOpacity>
          </ScrollView>
        </SafeAreaView>
      </Modal>

      {/* Task Detail Modal */}
      <Modal visible={Boolean(selectedTask)} animationType="slide" onRequestClose={() => setSelectedTask(null)}>
        {selectedTask && ctx && (() => {
          const task = selectedTask
          const st = statusColors(task.status)
          const overdue = isTaskOverdue(task)
          const canActAsWorker = isMyAssignedTask(task, ctx) || canManage
          const proofMissing = task.require_proof && !task.proof_attachment_path
          return (
            <SafeAreaView style={S.modalRoot}>
              <View style={S.modalHead}>
                <View style={{ flex: 1 }}>
                  <Text style={S.monoText}>{task.task_no}</Text>
                  <Text style={S.modalTitle} numberOfLines={2}>{task.title}</Text>
                </View>
                <TouchableOpacity onPress={() => setSelectedTask(null)}>
                  <Text style={S.clearLink}>Close</Text>
                </TouchableOpacity>
              </View>

              <ScrollView contentContainerStyle={S.modalBody}>
                <View style={S.badgeRow}>
                  <View style={[S.pill, { backgroundColor: st.bg, borderColor: st.border, borderWidth: 1 }]}>
                    <Text style={[S.pillText, { color: st.text }]}>{TASK_STATUS_LABELS[task.status]}</Text>
                  </View>
                  <View style={[S.pill, { backgroundColor: priorityColors(task.priority).bg }]}>
                    <Text style={[S.pillText, { color: priorityColors(task.priority).text }]}>
                      {TASK_PRIORITY_LABELS[task.priority]}
                    </Text>
                  </View>
                  {overdue && (
                    <View style={[S.pill, { backgroundColor: '#fee2e2' }]}>
                      <Text style={[S.pillText, { color: '#b91c1c' }]}>OVERDUE</Text>
                    </View>
                  )}
                </View>

                {/* Workflow Progress */}
                <View style={S.stepperRow}>
                  {[
                    { num: 1, label: 'Assigned' },
                    { num: 2, label: task.status === 'on_hold' ? 'On Hold' : 'Working' },
                    { num: 3, label: 'Verify' },
                    { num: 4, label: 'Closed' },
                  ].map((step) => {
                    const currentStep =
                      task.status === 'cancelled' ? 0
                        : task.status === 'pending' ? 1
                          : task.status === 'in_progress' || task.status === 'on_hold' ? 2
                            : task.status === 'done_pending_verify' ? 3
                              : 4
                    const done = currentStep > step.num
                    const active = currentStep === step.num
                    return (
                      <View
                        key={step.num}
                        style={[
                          S.stepBox,
                          done && S.stepBoxDone,
                          active && (task.status === 'on_hold' ? S.stepBoxHold : S.stepBoxActive),
                        ]}
                      >
                        <Text style={S.stepNum}>{step.num}.</Text>
                        <Text style={S.stepLabel}>{step.label}</Text>
                      </View>
                    )
                  })}
                </View>

                {task.description ? (
                  <View style={S.box}>
                    <Text style={S.boxTitle}>Description</Text>
                    <Text style={S.boxText}>{task.description}</Text>
                  </View>
                ) : null}

                <View style={S.box}>
                  <Text style={S.boxTitle}>Details</Text>
                  <Text style={S.kvLine}>Assigned To: {task.assigned_to_name} ({task.assigned_to_employee_code})</Text>
                  <Text style={S.kvLine}>Assigned By: {task.assigned_by_name}</Text>
                  <Text style={S.kvLine}>Branch / Dept: {[task.branch, task.department].filter(Boolean).join(' · ') || '—'}</Text>
                  <Text style={S.kvLine}>Due Date: {fmtTs(task.due_at)}</Text>
                  <Text style={S.kvLine}>Started: {fmtTs(task.started_at)} · Done: {fmtTs(task.done_at)}</Text>
                  {task.closed_by ? <Text style={S.kvLine}>Closed By: {task.closed_by} ({fmtTs(task.closed_at)})</Text> : null}
                  {task.linked_reg_number || task.linked_job_card_no ? (
                    <Text style={S.kvLine}>
                      Vehicle: {[task.linked_reg_number, task.linked_job_card_no].filter(Boolean).join(' · ')}
                    </Text>
                  ) : null}
                  {task.status === 'on_hold' && task.hold_reason ? (
                    <Text style={[S.kvLine, { color: '#9a3412', fontWeight: '700' }]}>Hold Reason: {task.hold_reason}</Text>
                  ) : null}
                </View>

                {/* Proof Section */}
                <View style={S.box}>
                  <Text style={S.boxTitle}>
                    Completion Proof ({task.require_proof ? 'Required' : 'Optional'})
                  </Text>
                  {task.proof_attachment_path ? (
                    <Text style={S.kvLine}>
                      Uploaded: {task.proof_attachment_name || 'Proof file'} ({fmtTs(task.proof_uploaded_at)})
                    </Text>
                  ) : (
                    <Text style={S.cardMeta}>No proof uploaded yet.</Text>
                  )}
                  <View style={[S.rowGapWrap, { marginTop: 8 }]}>
                    {task.proof_attachment_path ? (
                      <TouchableOpacity style={S.secondaryBtn} onPress={() => void handleOpenProof(task.proof_attachment_path)}>
                        <Text style={S.secondaryBtnText}>View Proof</Text>
                      </TouchableOpacity>
                    ) : null}
                    {canActAsWorker && task.status !== 'completed' && task.status !== 'cancelled' && (
                      <TouchableOpacity
                        style={[S.secondaryBtn, uploadingProof && { opacity: 0.6 }]}
                        disabled={uploadingProof}
                        onPress={() => void handleUploadProof()}
                      >
                        <Text style={S.secondaryBtnText}>
                          {uploadingProof ? 'Uploading...' : task.proof_attachment_path ? 'Replace Proof' : 'Upload Proof'}
                        </Text>
                      </TouchableOpacity>
                    )}
                  </View>
                </View>

                {/* Actions */}
                {task.status !== 'cancelled' && (
                  <View style={S.box}>
                    <Text style={S.boxTitle}>Actions</Text>
                    <View style={S.rowGapWrap}>
                      {canActAsWorker && (task.status === 'pending' || task.status === 'on_hold') && (
                        <TouchableOpacity
                          style={S.actionBtnPrimary}
                          disabled={saving}
                          onPress={() => void handleStatusTransition('in_progress', task.status === 'on_hold' ? 'Resumed work' : 'Started work')}
                        >
                          <Text style={S.actionBtnPrimaryText}>
                            {task.status === 'on_hold' ? 'Resume Work' : 'Start Work'}
                          </Text>
                        </TouchableOpacity>
                      )}
                      {canActAsWorker && (task.status === 'pending' || task.status === 'in_progress') && (
                        <TouchableOpacity
                          style={S.secondaryBtn}
                          disabled={saving}
                          onPress={() => { setInlineMode(inlineMode === 'hold' ? null : 'hold'); setActionReason('') }}
                        >
                          <Text style={S.secondaryBtnText}>Put On Hold</Text>
                        </TouchableOpacity>
                      )}
                      {canActAsWorker && (task.status === 'pending' || task.status === 'in_progress') && (
                        <TouchableOpacity
                          style={[S.actionBtnPrimary, (saving || proofMissing) && { opacity: 0.5 }]}
                          disabled={saving || proofMissing}
                          onPress={() => void handleStatusTransition('done_pending_verify', 'Marked done for verification')}
                        >
                          <Text style={S.actionBtnPrimaryText}>Mark Done</Text>
                        </TouchableOpacity>
                      )}
                      {canManage && task.status === 'done_pending_verify' && (
                        <TouchableOpacity
                          style={[S.actionBtnSuccess, (saving || proofMissing) && { opacity: 0.5 }]}
                          disabled={saving || proofMissing}
                          onPress={() => void handleStatusTransition('completed', 'Verified and closed')}
                        >
                          <Text style={S.actionBtnPrimaryText}>Approve & Close</Text>
                        </TouchableOpacity>
                      )}
                      {canManage && task.status !== 'completed' && task.status !== 'cancelled' && (
                        <TouchableOpacity
                          style={S.secondaryBtn}
                          disabled={saving}
                          onPress={() => {
                            setEditTitle(task.title)
                            setEditPriority(task.priority)
                            setEditDueAt(task.due_at ? toDueStr(new Date(task.due_at)) : defaultDueString())
                            setInlineMode(inlineMode === 'edit' ? null : 'edit')
                          }}
                        >
                          <Text style={S.secondaryBtnText}>Edit Details</Text>
                        </TouchableOpacity>
                      )}
                      {canManage && (task.status === 'done_pending_verify' || task.status === 'completed') && (
                        <TouchableOpacity
                          style={S.secondaryBtn}
                          disabled={saving}
                          onPress={() => { setInlineMode(inlineMode === 'reopen' ? null : 'reopen'); setActionReason('') }}
                        >
                          <Text style={S.secondaryBtnText}>Reopen</Text>
                        </TouchableOpacity>
                      )}
                      {canManage && task.status !== 'completed' && (
                        <TouchableOpacity
                          style={S.secondaryBtn}
                          disabled={saving}
                          onPress={() => {
                            setInlineMode(inlineMode === 'reassign' ? null : 'reassign')
                            setActionReason('')
                            setReassignCode(task.assigned_to_employee_code)
                          }}
                        >
                          <Text style={S.secondaryBtnText}>Reassign</Text>
                        </TouchableOpacity>
                      )}
                      {canManage && task.status !== 'completed' && (
                        <TouchableOpacity
                          style={[S.secondaryBtn, { borderColor: '#fecaca', backgroundColor: '#fef2f2' }]}
                          disabled={saving}
                          onPress={() => { setInlineMode(inlineMode === 'cancel' ? null : 'cancel'); setActionReason('') }}
                        >
                          <Text style={[S.secondaryBtnText, { color: '#b91c1c' }]}>Cancel Task</Text>
                        </TouchableOpacity>
                      )}
                    </View>

                    {proofMissing && task.status !== 'completed' && (
                      <Text style={{ fontSize: 12, color: '#b91c1c', fontWeight: '700', marginTop: 8 }}>
                        Upload Photo or PDF proof above before marking Done or Closing.
                      </Text>
                    )}

                    {inlineMode === 'edit' && (
                      <View style={S.inlinePanel}>
                        <Text style={S.label}>Title</Text>
                        <TextInput
                          style={S.input}
                          value={editTitle}
                          onChangeText={setEditTitle}
                          placeholderTextColor="#94a3b8"
                        />
                        <Text style={S.label}>Priority</Text>
                        <View style={S.rowGapWrap}>
                          {(['low', 'medium', 'high', 'urgent'] as TaskPriority[]).map((p) => (
                            <TouchableOpacity
                              key={p}
                              style={[S.presetChip, editPriority === p && { backgroundColor: '#2563eb', borderColor: '#2563eb' }]}
                              onPress={() => setEditPriority(p)}
                            >
                              <Text style={[S.presetChipText, editPriority === p && { color: '#fff' }]}>
                                {TASK_PRIORITY_LABELS[p]}
                              </Text>
                            </TouchableOpacity>
                          ))}
                        </View>
                        <Text style={S.label}>Due (YYYY-MM-DD HH:mm)</Text>
                        <TextInput
                          style={S.input}
                          value={editDueAt}
                          onChangeText={setEditDueAt}
                          placeholderTextColor="#94a3b8"
                        />
                        <TouchableOpacity
                          style={S.actionBtnPrimary}
                          disabled={saving || !editTitle.trim()}
                          onPress={() => void handleSaveTaskEdits()}
                        >
                          <Text style={S.actionBtnPrimaryText}>Save Changes</Text>
                        </TouchableOpacity>
                      </View>
                    )}

                    {inlineMode === 'hold' && (
                      <View style={S.inlinePanel}>
                        <Text style={S.label}>Hold Reason *</Text>
                        <TextInput
                          style={S.input}
                          placeholder="Enter hold reason..."
                          placeholderTextColor="#94a3b8"
                          value={actionReason}
                          onChangeText={setActionReason}
                        />
                        <TouchableOpacity
                          style={S.actionBtnPrimary}
                          disabled={saving || !actionReason.trim()}
                          onPress={() => void handleStatusTransition('on_hold', actionReason)}
                        >
                          <Text style={S.actionBtnPrimaryText}>Confirm Hold</Text>
                        </TouchableOpacity>
                      </View>
                    )}

                    {inlineMode === 'reopen' && (
                      <View style={S.inlinePanel}>
                        <Text style={S.label}>Reopen Reason *</Text>
                        <TextInput
                          style={S.input}
                          placeholder="Enter reopen reason..."
                          placeholderTextColor="#94a3b8"
                          value={actionReason}
                          onChangeText={setActionReason}
                        />
                        <TouchableOpacity
                          style={S.actionBtnPrimary}
                          disabled={saving || !actionReason.trim()}
                          onPress={() => void handleStatusTransition('in_progress', actionReason)}
                        >
                          <Text style={S.actionBtnPrimaryText}>Confirm Reopen</Text>
                        </TouchableOpacity>
                      </View>
                    )}

                    {inlineMode === 'reassign' && (
                      <View style={S.inlinePanel}>
                        <Text style={S.label}>Select New Assignee (Employee / Admin) *</Text>
                        <TextInput
                          style={S.input}
                          placeholder="Search name, code, dept, admin..."
                          placeholderTextColor="#94a3b8"
                          value={reassignSearch}
                          onChangeText={setReassignSearch}
                        />
                        <Text style={S.countHint}>
                          Showing {reassignEmployees.length} of {employees.length}
                        </Text>
                        <ScrollView nestedScrollEnabled style={S.empListBox}>
                          {reassignEmployees.length === 0 ? (
                            <Text style={S.emptyListHint}>No matching employee or admin found.</Text>
                          ) : (
                            reassignEmployees.map((emp) => {
                              const active = reassignCode === emp.employee_code
                              return (
                                <TouchableOpacity
                                  key={emp.employee_code}
                                  style={[S.empRowItem, active && S.empRowItemActive]}
                                  onPress={() => setReassignCode(emp.employee_code)}
                                >
                                  <View style={S.cardTop}>
                                    <Text style={[S.empRowName, active && { color: '#1d4ed8' }]}>
                                      {emp.employee_name}
                                    </Text>
                                    {emp.is_admin ? (
                                      <View style={S.adminTag}>
                                        <Text style={S.adminTagText}>Admin</Text>
                                      </View>
                                    ) : null}
                                  </View>
                                  <Text style={S.empRowMeta}>
                                    {[emp.employee_code, emp.department, emp.location, emp.role].filter(Boolean).join(' · ')}
                                  </Text>
                                </TouchableOpacity>
                              )
                            })
                          )}
                        </ScrollView>
                        <TextInput
                          style={S.input}
                          placeholder="Optional remark..."
                          placeholderTextColor="#94a3b8"
                          value={actionReason}
                          onChangeText={setActionReason}
                        />
                        <TouchableOpacity
                          style={S.actionBtnPrimary}
                          disabled={saving}
                          onPress={() => void handleReassign()}
                        >
                          <Text style={S.actionBtnPrimaryText}>Save Reassignment</Text>
                        </TouchableOpacity>
                      </View>
                    )}

                    {inlineMode === 'cancel' && (
                      <View style={S.inlinePanel}>
                        <Text style={[S.label, { color: '#b91c1c' }]}>Confirm Cancel Task (Optional Reason)</Text>
                        <TextInput
                          style={S.input}
                          placeholder="Reason for cancelling..."
                          placeholderTextColor="#94a3b8"
                          value={actionReason}
                          onChangeText={setActionReason}
                        />
                        <TouchableOpacity
                          style={[S.actionBtnPrimary, { backgroundColor: '#dc2626' }]}
                          disabled={saving}
                          onPress={() => void handleStatusTransition('cancelled', actionReason.trim() || 'Cancelled by manager')}
                        >
                          <Text style={S.actionBtnPrimaryText}>Confirm Cancel Task</Text>
                        </TouchableOpacity>
                      </View>
                    )}
                  </View>
                )}

                {/* Activity & Remarks */}
                <View style={S.box}>
                  <Text style={S.boxTitle}>Activity & Remarks ({logs.length})</Text>
                  <View style={{ flexDirection: 'row', gap: 8, marginBottom: 10 }}>
                    <TextInput
                      style={[S.input, { flex: 1 }]}
                      placeholder="Add remark..."
                      placeholderTextColor="#94a3b8"
                      value={remarkDraft}
                      onChangeText={setRemarkDraft}
                    />
                    <TouchableOpacity
                      style={[S.actionBtnPrimary, (!remarkDraft.trim() || saving) && { opacity: 0.5 }]}
                      disabled={!remarkDraft.trim() || saving}
                      onPress={() => void handleAddRemark()}
                    >
                      <Text style={S.actionBtnPrimaryText}>Send</Text>
                    </TouchableOpacity>
                  </View>
                  {loadingLogs ? (
                    <ActivityIndicator size="small" color="#2563eb" />
                  ) : logs.length === 0 ? (
                    <Text style={S.cardMeta}>No activity logged yet.</Text>
                  ) : (
                    logs.map((log) => (
                      <View key={log.id} style={S.logItem}>
                        <View style={S.cardTop}>
                          <Text style={S.logActor}>{log.actor_name}</Text>
                          <Text style={S.cardMeta}>{fmtTs(log.created_at)}</Text>
                        </View>
                        {log.remark ? <Text style={S.logBody}>{log.remark}</Text> : null}
                        {log.attachment_path ? (
                          <TouchableOpacity style={{ marginTop: 4 }} onPress={() => void handleOpenProof(log.attachment_path)}>
                            <Text style={S.clearLink}>View Attachment ({log.attachment_name || 'File'})</Text>
                          </TouchableOpacity>
                        ) : null}
                      </View>
                    ))
                  )}
                </View>
              </ScrollView>
            </SafeAreaView>
          )
        })()}
      </Modal>
    </SafeAreaView>
  )
}

const S = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#f8fafc' },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  newBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#2563eb',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  newBtnText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  heroCard: {
    backgroundColor: '#1d4ed8',
    borderRadius: 16,
    padding: 14,
    marginBottom: 4,
    gap: 12,
  },
  heroTop: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  heroIconWrap: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.16)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroTitle: { color: '#fff', fontSize: 16, fontWeight: '800' },
  heroSub: { color: '#bfdbfe', fontSize: 12, marginTop: 2, fontWeight: '600' },
  heroStats: { flexDirection: 'row', gap: 8 },
  heroStat: {
    flex: 1,
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderRadius: 10,
    paddingVertical: 8,
    alignItems: 'center',
  },
  heroStatVal: { color: '#fff', fontSize: 18, fontWeight: '800' },
  heroStatLbl: { color: '#dbeafe', fontSize: 10, fontWeight: '700', marginTop: 2, textTransform: 'uppercase' },
  toast: {
    marginHorizontal: 14,
    marginTop: 8,
    padding: 10,
    borderRadius: 8,
    backgroundColor: '#dcfce7',
    borderWidth: 1,
    borderColor: '#86efac',
  },
  toastErr: { backgroundColor: '#fee2e2', borderColor: '#fca5a5' },
  toastText: { fontSize: 12.5, fontWeight: '700', color: '#166534' },
  toastErrText: { color: '#b91c1c' },
  controlsWrap: { padding: 14, gap: 10 },
  rowGap: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  rowGapWrap: { flexDirection: 'row', gap: 8, flexWrap: 'wrap', alignItems: 'center' },
  tabChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#fff',
  },
  tabChipActive: { backgroundColor: '#1d4ed8', borderColor: '#1d4ed8' },
  tabChipText: { fontSize: 12.5, fontWeight: '700', color: '#334155' },
  tabChipTextActive: { color: '#fff' },
  kpiChip: {
    minWidth: 84,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    backgroundColor: '#fff',
  },
  kpiChipDanger: { borderColor: '#fecaca', backgroundColor: '#fef2f2' },
  kpiChipActive: { borderColor: '#2563eb', borderWidth: 2 },
  kpiLabel: { fontSize: 10.5, fontWeight: '700', color: '#64748b' },
  kpiVal: { fontSize: 16, fontWeight: '800', color: '#0f172a', marginTop: 2 },
  searchRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  searchInput: {
    flex: 1,
    height: 40,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 12,
    fontSize: 13,
    color: '#0f172a',
  },
  filterPill: {
    height: 40,
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#fff',
    justifyContent: 'center',
  },
  filterPillActive: { backgroundColor: '#eff6ff', borderColor: '#2563eb' },
  filterPillText: { fontSize: 12, fontWeight: '700', color: '#475569' },
  filterPillTextActive: { color: '#1d4ed8' },
  activeFilterRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#eff6ff',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  activeFilterText: { fontSize: 12, fontWeight: '700', color: '#1d4ed8' },
  clearLink: { fontSize: 12.5, fontWeight: '700', color: '#2563eb' },
  card: {
    backgroundColor: '#fff',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    padding: 12,
    gap: 6,
    shadowColor: '#0f172a',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.06,
    shadowRadius: 3,
    elevation: 1,
  },
  cardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  monoText: { fontSize: 11.5, fontWeight: '700', color: '#475569' },
  badgeRow: { flexDirection: 'row', gap: 6, flexWrap: 'wrap', alignItems: 'center' },
  pill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  pillText: { fontSize: 10.5, fontWeight: '700' },
  cardTitle: { fontSize: 14, fontWeight: '800', color: '#0f172a' },
  cardSub: { fontSize: 12, color: '#475569' },
  cardFoot: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 2 },
  cardMeta: { fontSize: 11.5, color: '#64748b' },
  teamStatsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 4 },
  statText: { fontSize: 12, fontWeight: '700', color: '#334155' },
  emptyText: { textAlign: 'center', color: '#64748b', marginTop: 32, fontSize: 13 },
  modalRoot: { flex: 1, backgroundColor: '#f8fafc' },
  modalHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: '#fff',
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    gap: 10,
  },
  modalTitle: { fontSize: 16, fontWeight: '800', color: '#0f172a' },
  modalBody: { padding: 16, gap: 12, paddingBottom: 60 },
  label: { fontSize: 12, fontWeight: '700', color: '#334155', marginTop: 4 },
  input: {
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 13.5,
    color: '#0f172a',
  },
  empPickChip: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#fff',
  },
  empPickChipActive: { backgroundColor: '#2563eb', borderColor: '#2563eb' },
  empPickText: { fontSize: 12, fontWeight: '700', color: '#334155' },
  countHint: { fontSize: 11, fontWeight: '600', color: '#64748b' },
  empListBox: {
    maxHeight: 220,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    backgroundColor: '#fff',
  },
  empRowItem: {
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderBottomColor: '#e2e8f0',
    backgroundColor: '#fff',
    gap: 2,
  },
  empRowItemActive: { backgroundColor: '#eff6ff', borderColor: '#2563eb' },
  empRowName: { fontSize: 13.5, fontWeight: '700', color: '#0f172a' },
  empRowMeta: { fontSize: 11.5, color: '#64748b' },
  adminTag: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
    backgroundColor: '#ede9fe',
  },
  adminTagText: { fontSize: 10, fontWeight: '800', color: '#6d28d9' },
  emptyListHint: { padding: 14, textAlign: 'center', fontSize: 12.5, color: '#64748b' },
  presetChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#fff',
  },
  presetChipText: { fontSize: 11.5, fontWeight: '700', color: '#1e293b' },
  stepperRow: {
    flexDirection: 'row',
    gap: 6,
  },
  stepBox: {
    flex: 1,
    paddingVertical: 7,
    paddingHorizontal: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    backgroundColor: '#fff',
    alignItems: 'center',
  },
  stepBoxDone: { borderColor: '#86efac', backgroundColor: '#f0fdf4' },
  stepBoxActive: { borderColor: '#2563eb', backgroundColor: '#eff6ff', borderWidth: 1.5 },
  stepBoxHold: { borderColor: '#fdba74', backgroundColor: '#fff7ed', borderWidth: 1.5 },
  stepNum: { fontSize: 10, fontWeight: '800', color: '#64748b' },
  stepLabel: { fontSize: 11, fontWeight: '800', color: '#0f172a' },
  proofToggleBox: {
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#cbd5e1',
    backgroundColor: '#fff',
    gap: 4,
    marginTop: 4,
  },
  proofToggleBoxActive: { borderColor: '#2563eb', backgroundColor: '#eff6ff' },
  proofToggleTitle: { fontSize: 13, fontWeight: '800', color: '#0f172a' },
  primaryBtn: {
    backgroundColor: '#2563eb',
    borderRadius: 10,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 8,
  },
  primaryBtnText: { color: '#fff', fontSize: 14, fontWeight: '800' },
  box: {
    backgroundColor: '#fff',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    padding: 12,
    gap: 6,
  },
  boxTitle: { fontSize: 11.5, fontWeight: '800', textTransform: 'uppercase', color: '#64748b' },
  boxText: { fontSize: 13.5, color: '#1e293b', lineHeight: 20 },
  kvLine: { fontSize: 12.5, color: '#334155' },
  actionBtnPrimary: {
    backgroundColor: '#2563eb',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    justifyContent: 'center',
    alignItems: 'center',
  },
  actionBtnSuccess: {
    backgroundColor: '#16a34a',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    justifyContent: 'center',
    alignItems: 'center',
  },
  actionBtnPrimaryText: { color: '#fff', fontSize: 12.5, fontWeight: '700' },
  secondaryBtn: {
    backgroundColor: '#f1f5f9',
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  secondaryBtnText: { color: '#334155', fontSize: 12.5, fontWeight: '700' },
  inlinePanel: {
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    gap: 8,
  },
  logItem: {
    padding: 10,
    borderRadius: 8,
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    marginBottom: 8,
  },
  logActor: { fontSize: 12, fontWeight: '800', color: '#0f172a' },
  logBody: { fontSize: 12.5, color: '#334155', marginTop: 4 },
})
