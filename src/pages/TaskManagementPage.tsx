import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  addStaffTaskRemark,
  buildEmployeeSummaryRows,
  createStaffTask,
  getStaffTaskProofSignedUrl,
  isMyAssignedTask,
  isTaskOverdue,
  listAssignableEmployees,
  listStaffTaskLogs,
  listStaffTasks,
  loadTaskAccessContext,
  reassignStaffTask,
  TASK_PRIORITY_LABELS,
  TASK_PRIORITY_RANK,
  TASK_STATUS_LABELS,
  updateStaffTaskStatus,
  uploadStaffTaskProof,
  type AssignableEmployee,
  type StaffTask,
  type StaffTaskLog,
  type TaskAccessContext,
  type TaskPriority,
  type TaskStatus,
} from '../lib/api/tasks'
import './TaskManagementPage.css'

type ViewTab = 'my_tasks' | 'assigned_by_me' | 'team_board' | 'all_tasks'
type InlineActionMode = null | 'hold' | 'reopen' | 'reassign'

function fmtTs(v: string | null | undefined): string {
  if (!v) return '—'
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) return '—'
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function defaultDueInputValue(): string {
  const d = new Date(Date.now() + 4 * 60 * 60 * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function formatLogActionLabel(log: StaffTaskLog): string {
  if (log.action_type === 'created') return 'Task Created'
  if (log.action_type === 'status_change') {
    const from = log.old_status ? (TASK_STATUS_LABELS[log.old_status as TaskStatus] ?? log.old_status) : ''
    const to = log.new_status ? (TASK_STATUS_LABELS[log.new_status as TaskStatus] ?? log.new_status) : ''
    return from && to ? `Status: ${from} -> ${to}` : `Status: ${to || 'Updated'}`
  }
  if (log.action_type === 'proof_uploaded') return 'Proof Uploaded'
  if (log.action_type === 'reassigned') return 'Reassigned'
  if (log.action_type === 'due_changed') return 'Due Date Updated'
  if (log.action_type === 'edited') return 'Task Edited'
  return 'Remark'
}

function EmployeeSearchPicker({
  employees,
  value,
  onChange,
  placeholder = 'Select Employee or Admin',
  allowAll = false,
  allLabel = 'All Employees',
  fullWidth = false,
  inlineMenu = false,
}: {
  employees: AssignableEmployee[]
  value: string
  onChange: (code: string) => void
  placeholder?: string
  allowAll?: boolean
  allLabel?: string
  fullWidth?: boolean
  inlineMenu?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!open) return
    function onDocMouseDown(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocMouseDown)
    window.setTimeout(() => inputRef.current?.focus(), 0)
    return () => document.removeEventListener('mousedown', onDocMouseDown)
  }, [open])

  const selectedEmp = useMemo(
    () => employees.find((e) => e.employee_code === value) ?? null,
    [employees, value],
  )

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return employees
    return employees.filter((e) =>
      [
        e.employee_name,
        e.employee_code,
        e.department ?? '',
        e.location ?? '',
        e.role ?? '',
        e.is_admin ? 'admin' : '',
      ]
        .join(' ')
        .toLowerCase()
        .includes(q),
    )
  }, [employees, query])

  const buttonText =
    allowAll && value === 'all'
      ? `${allLabel} (${employees.length})`
      : selectedEmp
        ? `${selectedEmp.employee_name} (${selectedEmp.employee_code})${selectedEmp.is_admin ? ' [Admin]' : ''}`
        : placeholder

  return (
    <div
      ref={wrapRef}
      className={`tm-emp-picker ${fullWidth ? 'tm-emp-picker--full' : ''} ${inlineMenu ? 'tm-emp-picker--inline' : ''}`}
    >
      <button
        type="button"
        className="tm-emp-trigger"
        onClick={() => {
          setOpen((prev) => {
            if (!prev) setQuery('')
            return !prev
          })
        }}
      >
        <span className={`tm-emp-trigger__label ${!selectedEmp && !(allowAll && value === 'all') ? 'tm-emp-trigger__muted' : ''}`}>
          {buttonText}
        </span>
        <span className="tm-emp-trigger__caret">{open ? 'Close' : 'Search'}</span>
      </button>

      {open && (
        <div className="tm-emp-menu">
          <div className="tm-emp-menu__search">
            <input
              ref={inputRef}
              type="text"
              className="inp"
              placeholder="Search name, code, dept, branch, admin..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="tm-emp-menu__count">
              Showing {filtered.length} of {employees.length}
            </div>
          </div>
          <div className="tm-emp-menu__list">
            {allowAll && (
              <button
                type="button"
                className={`tm-emp-opt ${value === 'all' ? 'is-selected' : ''}`}
                onClick={() => {
                  onChange('all')
                  setOpen(false)
                }}
              >
                <span className="tm-emp-opt__name">{allLabel}</span>
                <span className="tm-emp-opt__meta">Show all employees & admins</span>
              </button>
            )}
            {filtered.length === 0 ? (
              <div style={{ padding: '14px 12px', fontSize: 12.5, color: 'var(--muted)', textAlign: 'center' }}>
                No matching employee or admin found.
              </div>
            ) : (
              filtered.map((emp) => {
                const isSelected = emp.employee_code === value
                const metaParts = [emp.employee_code, emp.department, emp.location, emp.role]
                  .filter(Boolean)
                  .join(' · ')
                return (
                  <button
                    key={emp.employee_code}
                    type="button"
                    className={`tm-emp-opt ${isSelected ? 'is-selected' : ''}`}
                    onClick={() => {
                      onChange(emp.employee_code)
                      setOpen(false)
                    }}
                  >
                    <div className="tm-emp-opt__top">
                      <span className="tm-emp-opt__name">{emp.employee_name}</span>
                      {emp.is_admin && <span className="tm-emp-opt__admin">Admin</span>}
                    </div>
                    <span className="tm-emp-opt__meta">{metaParts}</span>
                  </button>
                )
              })
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export default function TaskManagementPage() {
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null)

  const [ctx, setCtx] = useState<TaskAccessContext | null>(null)
  const [tasks, setTasks] = useState<StaffTask[]>([])
  const [employees, setEmployees] = useState<AssignableEmployee[]>([])

  const [viewTab, setViewTab] = useState<ViewTab>('my_tasks')
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<string>('all')
  const [priorityFilter, setPriorityFilter] = useState<string>('all')
  const [branchFilter, setBranchFilter] = useState<string>('all')
  const [deptFilter, setDeptFilter] = useState<string>('all')
  const [employeeFilter, setEmployeeFilter] = useState<string>('all')
  const [overdueOnly, setOverdueOnly] = useState(false)
  const [proofRequiredOnly, setProofRequiredOnly] = useState(false)

  // Create modal state
  const [createOpen, setCreateOpen] = useState(false)
  const [formTitle, setFormTitle] = useState('')
  const [formDesc, setFormDesc] = useState('')
  const [formAssigneeCode, setFormAssigneeCode] = useState('')
  const [formPriority, setFormPriority] = useState<TaskPriority>('medium')
  const [formDueAt, setFormDueAt] = useState(defaultDueInputValue())
  const [formBranch, setFormBranch] = useState('')
  const [formDept, setFormDept] = useState('')
  const [formJcNo, setFormJcNo] = useState('')
  const [formRegNo, setFormRegNo] = useState('')
  const [formRequireProof, setFormRequireProof] = useState(false)

  // Detail modal state
  const [selectedTask, setSelectedTask] = useState<StaffTask | null>(null)
  const [taskLogs, setTaskLogs] = useState<StaffTaskLog[]>([])
  const [loadingLogs, setLoadingLogs] = useState(false)
  const [remarkDraft, setRemarkDraft] = useState('')
  const [inlineMode, setInlineMode] = useState<InlineActionMode>(null)
  const [actionReason, setActionReason] = useState('')
  const [reassignCode, setReassignCode] = useState('')
  const [uploadingProof, setUploadingProof] = useState(false)
  const proofInputRef = useRef<HTMLInputElement | null>(null)

  const notify = useCallback((msg: string, ok = true) => {
    setToast({ msg, ok })
    window.setTimeout(() => {
      setToast((prev) => (prev?.msg === msg ? null : prev))
    }, 3600)
  }, [])

  const loadAll = useCallback(async (keepTab = false) => {
    setLoading(true)
    try {
      const [access, taskRows, empRows] = await Promise.all([
        loadTaskAccessContext(),
        listStaffTasks(),
        listAssignableEmployees(),
      ])
      setCtx(access)
      setTasks(taskRows)
      setEmployees(empRows)
      if (!keepTab) {
        setViewTab(access.canManage ? 'all_tasks' : 'my_tasks')
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to load tasks', false)
    } finally {
      setLoading(false)
    }
  }, [notify])

  useEffect(() => {
    void loadAll(false)
  }, [loadAll])

  const openTaskDetail = useCallback(async (task: StaffTask) => {
    setSelectedTask(task)
    setInlineMode(null)
    setActionReason('')
    setRemarkDraft('')
    setReassignCode(task.assigned_to_employee_code)
    setLoadingLogs(true)
    try {
      const logs = await listStaffTaskLogs(task.id)
      setTaskLogs(logs)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to load task activity', false)
    } finally {
      setLoadingLogs(false)
    }
  }, [notify])

  const refreshSelectedLogs = useCallback(async (taskId: number) => {
    try {
      const logs = await listStaffTaskLogs(taskId)
      setTaskLogs(logs)
    } catch {
      // ignore transient log reload failure
    }
  }, [])

  const branches = useMemo(
    () => Array.from(new Set(tasks.map((t) => String(t.branch ?? '').trim()).filter(Boolean))).sort(),
    [tasks],
  )

  const departments = useMemo(
    () => Array.from(new Set(tasks.map((t) => String(t.department ?? '').trim()).filter(Boolean))).sort(),
    [tasks],
  )

  const allFilterEmployees = useMemo(() => {
    const map = new Map<string, AssignableEmployee>()
    for (const emp of employees) {
      map.set(emp.employee_code, emp)
    }
    for (const t of tasks) {
      const code = String(t.assigned_to_employee_code ?? '').trim().toUpperCase()
      if (!code || map.has(code)) continue
      map.set(code, {
        employee_code: code,
        employee_name: t.assigned_to_name,
        department: t.department,
        location: t.branch,
        role: null,
        user_id: t.assigned_to_user_id,
        is_admin: code.startsWith('ADMIN-'),
      })
    }
    return Array.from(map.values()).sort((a, b) => {
      const adminDiff = Number(Boolean(b.is_admin)) - Number(Boolean(a.is_admin))
      if (adminDiff !== 0) return adminDiff
      return a.employee_name.localeCompare(b.employee_name)
    })
  }, [employees, tasks])

  // Scope by tab (before status/overdue KPI filtering)
  const tabScopedTasks = useMemo(() => {
    if (!ctx) return tasks
    if (viewTab === 'my_tasks') {
      return tasks.filter((t) => isMyAssignedTask(t, ctx))
    }
    if (viewTab === 'assigned_by_me') {
      return tasks.filter((t) => ctx.userId && t.assigned_by_user_id === ctx.userId)
    }
    return tasks
  }, [tasks, viewTab, ctx])

  const kpis = useMemo(() => {
    const base = tabScopedTasks.filter((t) => t.status !== 'cancelled')
    return {
      total: base.length,
      pending: base.filter((t) => t.status === 'pending').length,
      inProgress: base.filter((t) => t.status === 'in_progress').length,
      onHold: base.filter((t) => t.status === 'on_hold').length,
      pendingVerify: base.filter((t) => t.status === 'done_pending_verify').length,
      overdue: base.filter((t) => isTaskOverdue(t)).length,
      completed: base.filter((t) => t.status === 'completed').length,
    }
  }, [tabScopedTasks])

  const filteredTasks = useMemo(() => {
    const q = search.trim().toLowerCase()
    const list = tabScopedTasks.filter((t) => {
      if (statusFilter !== 'all' && t.status !== statusFilter) return false
      if (priorityFilter !== 'all' && t.priority !== priorityFilter) return false
      if (branchFilter !== 'all' && String(t.branch ?? '').trim() !== branchFilter) return false
      if (deptFilter !== 'all' && String(t.department ?? '').trim() !== deptFilter) return false
      if (employeeFilter !== 'all' && t.assigned_to_employee_code !== employeeFilter) return false
      if (overdueOnly && !isTaskOverdue(t)) return false
      if (proofRequiredOnly && !t.require_proof) return false
      if (q) {
        const hay = [
          t.task_no,
          t.title,
          t.description ?? '',
          t.assigned_to_name,
          t.assigned_to_employee_code,
          t.assigned_by_name,
          t.linked_job_card_no ?? '',
          t.linked_reg_number ?? '',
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

      const aDue = a.due_at ? new Date(a.due_at).getTime() : Number.MAX_SAFE_INTEGER
      const bDue = b.due_at ? new Date(b.due_at).getTime() : Number.MAX_SAFE_INTEGER
      if (aDue !== bDue) return aDue - bDue

      return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime()
    })
  }, [
    tabScopedTasks,
    search,
    statusFilter,
    priorityFilter,
    branchFilter,
    deptFilter,
    employeeFilter,
    overdueOnly,
    proofRequiredOnly,
  ])

  const teamSummaryRows = useMemo(() => buildEmployeeSummaryRows(filteredTasks), [filteredTasks])

  function clearFilters() {
    setSearch('')
    setStatusFilter('all')
    setPriorityFilter('all')
    setBranchFilter('all')
    setDeptFilter('all')
    setEmployeeFilter('all')
    setOverdueOnly(false)
    setProofRequiredOnly(false)
  }

  function openCreateModal() {
    setFormTitle('')
    setFormDesc('')
    setFormAssigneeCode('')
    setFormPriority('medium')
    setFormDueAt(defaultDueInputValue())
    setFormBranch('')
    setFormDept('')
    setFormJcNo('')
    setFormRegNo('')
    setFormRequireProof(false)
    setCreateOpen(true)
  }

  function handleAssigneePicked(code: string) {
    setFormAssigneeCode(code)
    const found = employees.find((e) => e.employee_code === code)
    if (found) {
      if (found.location) setFormBranch(found.location)
      if (found.department) setFormDept(found.department)
    }
  }

  async function handleCreateSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!ctx) return
    const emp = employees.find((item) => item.employee_code === formAssigneeCode)
    if (!formTitle.trim()) {
      notify('Enter a task title', false)
      return
    }
    if (!emp) {
      notify('Select an employee to assign this task', false)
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
        linkedJobCardNo: formJcNo || null,
        linkedRegNumber: formRegNo || null,
        requireProof: formRequireProof,
        dealerCode: ctx.dealerCode,
        actorName: ctx.actorName,
      })
      setTasks((prev) => [created, ...prev])
      setCreateOpen(false)
      notify(`Created ${created.task_no} for ${created.assigned_to_name}`)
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
      notify('Proof attachment (photo or PDF) is required before marking this task done', false)
      return
    }

    setSaving(true)
    try {
      const updated = await updateStaffTaskStatus(selectedTask.id, nextStatus, remark, ctx.actorName)
      setSelectedTask(updated)
      setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)))
      setInlineMode(null)
      setActionReason('')
      await refreshSelectedLogs(updated.id)
      notify(`Task moved to ${TASK_STATUS_LABELS[updated.status]}`)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to update status', false)
    } finally {
      setSaving(false)
    }
  }

  async function handleReassignSubmit() {
    if (!selectedTask || !ctx) return
    const emp = employees.find((e) => e.employee_code === reassignCode)
    if (!emp) {
      notify('Select an employee to reassign', false)
      return
    }
    if (emp.employee_code === selectedTask.assigned_to_employee_code) {
      notify('Select a different employee to reassign', false)
      return
    }
    setSaving(true)
    try {
      const updated = await reassignStaffTask(selectedTask, emp, actionReason, ctx.actorName)
      setSelectedTask(updated)
      setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)))
      setInlineMode(null)
      setActionReason('')
      await refreshSelectedLogs(updated.id)
      notify(`Reassigned ${updated.task_no} to ${updated.assigned_to_name}`)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to reassign task', false)
    } finally {
      setSaving(false)
    }
  }

  async function handleAddRemarkSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!selectedTask || !ctx || !remarkDraft.trim()) return
    setSaving(true)
    try {
      const log = await addStaffTaskRemark(selectedTask.id, remarkDraft, ctx.actorName)
      setTaskLogs((prev) => [log, ...prev])
      setRemarkDraft('')
      notify('Remark added')
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to add remark', false)
    } finally {
      setSaving(false)
    }
  }

  async function handleProofFilePicked(files: FileList | null) {
    if (!selectedTask || !ctx || !files || files.length === 0) return
    const file = files[0]
    setUploadingProof(true)
    try {
      const updated = await uploadStaffTaskProof(selectedTask, file, ctx.actorName)
      setSelectedTask(updated)
      setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)))
      await refreshSelectedLogs(updated.id)
      notify('Completion proof uploaded')
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to upload proof', false)
    } finally {
      setUploadingProof(false)
      if (proofInputRef.current) proofInputRef.current.value = ''
    }
  }

  async function handleOpenProof(storagePath: string | null | undefined) {
    if (!storagePath) return
    try {
      const url = await getStaffTaskProofSignedUrl(storagePath)
      window.open(url, '_blank', 'noopener,noreferrer')
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to open proof file', false)
    }
  }

  const canManage = ctx?.canManage ?? false

  return (
    <div className="tm-page">
      <div className="tm-header">
        <div>
          <h1 className="tm-title">Task Management</h1>
          <p className="tm-sub">
            Assign, track, attach completion proof (when required), and verify team tasks across departments.
          </p>
        </div>
        <div className="tm-header-actions">
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() => void loadAll(true)}
            disabled={loading}
          >
            {loading ? 'Refreshing...' : 'Refresh'}
          </button>
          {canManage && (
            <button type="button" className="btn btn--primary" onClick={openCreateModal}>
              + New Task
            </button>
          )}
        </div>
      </div>

      {toast && (
        <div className={`tm-toast ${toast.ok ? '' : 'tm-toast--err'}`}>
          {toast.msg}
        </div>
      )}

      {/* KPI Strip */}
      <div className="tm-kpis">
        <button
          type="button"
          className={`tm-kpi ${statusFilter === 'all' && !overdueOnly ? 'is-active' : ''}`}
          onClick={() => { setStatusFilter('all'); setOverdueOnly(false) }}
        >
          <span className="tm-kpi__label">Total</span>
          <span className="tm-kpi__val">{kpis.total}</span>
        </button>
        <button
          type="button"
          className={`tm-kpi ${statusFilter === 'pending' && !overdueOnly ? 'is-active' : ''}`}
          onClick={() => { setStatusFilter('pending'); setOverdueOnly(false) }}
        >
          <span className="tm-kpi__label">Pending</span>
          <span className="tm-kpi__val">{kpis.pending}</span>
        </button>
        <button
          type="button"
          className={`tm-kpi ${statusFilter === 'in_progress' && !overdueOnly ? 'is-active' : ''}`}
          onClick={() => { setStatusFilter('in_progress'); setOverdueOnly(false) }}
        >
          <span className="tm-kpi__label">In Progress</span>
          <span className="tm-kpi__val">{kpis.inProgress}</span>
        </button>
        <button
          type="button"
          className={`tm-kpi ${statusFilter === 'on_hold' && !overdueOnly ? 'is-active' : ''}`}
          onClick={() => { setStatusFilter('on_hold'); setOverdueOnly(false) }}
        >
          <span className="tm-kpi__label">On Hold</span>
          <span className="tm-kpi__val">{kpis.onHold}</span>
        </button>
        <button
          type="button"
          className={`tm-kpi ${statusFilter === 'done_pending_verify' && !overdueOnly ? 'is-active' : ''}`}
          onClick={() => { setStatusFilter('done_pending_verify'); setOverdueOnly(false) }}
        >
          <span className="tm-kpi__label">Pending Verify</span>
          <span className="tm-kpi__val">{kpis.pendingVerify}</span>
        </button>
        <button
          type="button"
          className={`tm-kpi tm-kpi--danger ${overdueOnly ? 'is-active' : ''}`}
          onClick={() => { setStatusFilter('all'); setOverdueOnly((prev) => !prev) }}
        >
          <span className="tm-kpi__label">Overdue</span>
          <span className="tm-kpi__val">{kpis.overdue}</span>
        </button>
        <button
          type="button"
          className={`tm-kpi ${statusFilter === 'completed' && !overdueOnly ? 'is-active' : ''}`}
          onClick={() => { setStatusFilter('completed'); setOverdueOnly(false) }}
        >
          <span className="tm-kpi__label">Completed</span>
          <span className="tm-kpi__val">{kpis.completed}</span>
        </button>
      </div>

      {/* View Tabs */}
      <div className="tm-tabs">
        {canManage && (
          <button
            type="button"
            className={`tm-tab ${viewTab === 'all_tasks' ? 'is-active' : ''}`}
            onClick={() => setViewTab('all_tasks')}
          >
            All Tasks ({tasks.length})
          </button>
        )}
        <button
          type="button"
          className={`tm-tab ${viewTab === 'my_tasks' ? 'is-active' : ''}`}
          onClick={() => setViewTab('my_tasks')}
        >
          My Tasks ({ctx ? tasks.filter((t) => isMyAssignedTask(t, ctx)).length : 0})
        </button>
        <button
          type="button"
          className={`tm-tab ${viewTab === 'assigned_by_me' ? 'is-active' : ''}`}
          onClick={() => setViewTab('assigned_by_me')}
        >
          Assigned By Me ({ctx?.userId ? tasks.filter((t) => t.assigned_by_user_id === ctx.userId).length : 0})
        </button>
        {canManage && (
          <button
            type="button"
            className={`tm-tab ${viewTab === 'team_board' ? 'is-active' : ''}`}
            onClick={() => setViewTab('team_board')}
          >
            Team Board (Employee-wise)
          </button>
        )}
      </div>

      {/* Filters Bar */}
      <div className="tm-filters">
        <input
          type="text"
          className="inp"
          placeholder="Search task no, title, employee, JC / Reg no..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select className="sel" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="all">All Status</option>
          <option value="pending">Pending</option>
          <option value="in_progress">In Progress</option>
          <option value="on_hold">On Hold</option>
          <option value="done_pending_verify">Pending Verify</option>
          <option value="completed">Completed</option>
          <option value="cancelled">Cancelled</option>
        </select>
        <select className="sel" value={priorityFilter} onChange={(e) => setPriorityFilter(e.target.value)}>
          <option value="all">All Priority</option>
          <option value="urgent">Urgent</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
        </select>
        {branches.length > 0 && (
          <select className="sel" value={branchFilter} onChange={(e) => setBranchFilter(e.target.value)}>
            <option value="all">All Branches</option>
            {branches.map((b) => (
              <option key={b} value={b}>{b}</option>
            ))}
          </select>
        )}
        {departments.length > 0 && (
          <select className="sel" value={deptFilter} onChange={(e) => setDeptFilter(e.target.value)}>
            <option value="all">All Departments</option>
            {departments.map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>
        )}
        {canManage && allFilterEmployees.length > 0 && (
          <EmployeeSearchPicker
            employees={allFilterEmployees}
            value={employeeFilter}
            onChange={setEmployeeFilter}
            allowAll
            allLabel="All Employees"
          />
        )}
        <button
          type="button"
          className={`tm-toggle-pill ${overdueOnly ? 'is-on' : ''}`}
          onClick={() => setOverdueOnly((v) => !v)}
        >
          Overdue Only
        </button>
        <button
          type="button"
          className={`tm-toggle-pill tm-toggle-pill--info ${proofRequiredOnly ? 'is-on' : ''}`}
          onClick={() => setProofRequiredOnly((v) => !v)}
        >
          Proof Required
        </button>
        <button type="button" className="btn btn--ghost btn--sm" onClick={clearFilters}>
          Clear
        </button>
      </div>

      {/* Main Content */}
      {loading ? (
        <div className="tm-card">
          <div className="tm-empty">Loading tasks...</div>
        </div>
      ) : viewTab === 'team_board' ? (
        <div className="tm-card">
          <div className="tm-table-wrap">
            {teamSummaryRows.length === 0 ? (
              <div className="tm-empty">No employee task records match the current filters.</div>
            ) : (
              <table className="tm-table">
                <thead>
                  <tr>
                    <th>Employee</th>
                    <th>Department</th>
                    <th>Branch</th>
                    <th>Pending</th>
                    <th>In Progress</th>
                    <th>On Hold</th>
                    <th>Pending Verify</th>
                    <th>Overdue</th>
                    <th>Completed</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {teamSummaryRows.map((row) => (
                    <tr
                      key={row.employeeCode}
                      className="is-clickable"
                      onClick={() => {
                        setEmployeeFilter(row.employeeCode)
                        setViewTab('all_tasks')
                      }}
                    >
                      <td>
                        <div className="tm-task-title">{row.employeeName}</div>
                        <div className="tm-task-meta">{row.employeeCode}</div>
                      </td>
                      <td>{row.department}</td>
                      <td>{row.branch}</td>
                      <td>{row.pending}</td>
                      <td>{row.inProgress}</td>
                      <td>{row.onHold}</td>
                      <td>{row.pendingVerify}</td>
                      <td style={{ fontWeight: 800, color: row.overdue > 0 ? '#b91c1c' : undefined }}>
                        {row.overdue}
                      </td>
                      <td style={{ fontWeight: 700, color: '#166534' }}>{row.completed}</td>
                      <td>
                        <button
                          type="button"
                          className="btn btn--ghost btn--xs"
                          onClick={(e) => {
                            e.stopPropagation()
                            setEmployeeFilter(row.employeeCode)
                            setViewTab('all_tasks')
                          }}
                        >
                          View Tasks
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      ) : (
        <div className="tm-card">
          <div className="tm-table-wrap">
            {filteredTasks.length === 0 ? (
              <div className="tm-empty">No tasks found for the selected view and filters.</div>
            ) : (
              <table className="tm-table">
                <thead>
                  <tr>
                    <th>Task No</th>
                    <th>Title & Details</th>
                    <th>Assigned To</th>
                    <th>Priority</th>
                    <th>Status</th>
                    <th>Proof</th>
                    <th>Due Date</th>
                    <th>Assigned By</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredTasks.map((task) => {
                    const overdue = isTaskOverdue(task)
                    return (
                      <tr
                        key={task.id}
                        className="is-clickable"
                        onClick={() => void openTaskDetail(task)}
                      >
                        <td className="tm-task-no">{task.task_no}</td>
                        <td>
                          <div className="tm-task-title">{task.title}</div>
                          <div className="tm-task-meta">
                            {[
                              task.department,
                              task.branch,
                              task.linked_reg_number ? `Reg: ${task.linked_reg_number}` : null,
                              task.linked_job_card_no ? `JC: ${task.linked_job_card_no}` : null,
                            ]
                              .filter(Boolean)
                              .join(' · ') || 'General task'}
                          </div>
                        </td>
                        <td>
                          <div style={{ fontWeight: 700 }}>{task.assigned_to_name}</div>
                          <div className="tm-task-meta">{task.assigned_to_employee_code}</div>
                        </td>
                        <td>
                          <span className={`tm-pill tm-prio--${task.priority}`}>
                            {TASK_PRIORITY_LABELS[task.priority]}
                          </span>
                        </td>
                        <td>
                          <span className={`tm-pill tm-pill--${task.status}`}>
                            {TASK_STATUS_LABELS[task.status]}
                          </span>
                          {overdue && <span className="tm-overdue-tag">Overdue</span>}
                        </td>
                        <td>
                          {task.proof_attachment_path ? (
                            <span className="tm-proof-tag tm-proof-tag--uploaded">Uploaded</span>
                          ) : task.require_proof ? (
                            <span className="tm-proof-tag tm-proof-tag--required">Required</span>
                          ) : (
                            <span className="tm-proof-tag tm-proof-tag--optional">Optional</span>
                          )}
                        </td>
                        <td style={{ whiteSpace: 'nowrap', color: overdue ? '#b91c1c' : undefined, fontWeight: overdue ? 700 : 400 }}>
                          {fmtTs(task.due_at)}
                        </td>
                        <td>{task.assigned_by_name}</td>
                        <td>
                          <button
                            type="button"
                            className="btn btn--ghost btn--xs"
                            onClick={(e) => {
                              e.stopPropagation()
                              void openTaskDetail(task)
                            }}
                          >
                            Open
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* Create Task Modal */}
      {createOpen && (
        <div className="tm-overlay" onClick={() => setCreateOpen(false)}>
          <div className="tm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="tm-modal__head">
              <h2 className="tm-modal__title">Create & Assign New Task</h2>
              <button type="button" className="btn btn--ghost btn--xs" onClick={() => setCreateOpen(false)}>
                Close
              </button>
            </div>
            <form onSubmit={(e) => void handleCreateSubmit(e)}>
              <div className="tm-modal__body">
                <div className="tm-form-grid">
                  <div className="tm-field-full">
                    <label className="tm-field-label">Task Title *</label>
                    <input
                      className="inp"
                      required
                      placeholder="e.g. Follow up DO letter for RJ26CB7116"
                      value={formTitle}
                      onChange={(e) => setFormTitle(e.target.value)}
                    />
                  </div>
                  <div className="tm-field-full">
                    <label className="tm-field-label">Instructions / Description</label>
                    <textarea
                      className="inp"
                      rows={3}
                      placeholder="Add clear instructions, steps, or expected outcome..."
                      value={formDesc}
                      onChange={(e) => setFormDesc(e.target.value)}
                    />
                  </div>
                  <div className="tm-field-full">
                    <label className="tm-field-label">Assign To Employee / Admin *</label>
                    <EmployeeSearchPicker
                      employees={employees}
                      value={formAssigneeCode}
                      onChange={handleAssigneePicked}
                      placeholder="Select Employee or Admin..."
                      fullWidth
                      inlineMenu
                    />
                  </div>
                  <div>
                    <label className="tm-field-label">Priority</label>
                    <select
                      className="sel"
                      value={formPriority}
                      onChange={(e) => setFormPriority(e.target.value as TaskPriority)}
                    >
                      <option value="low">Low</option>
                      <option value="medium">Medium</option>
                      <option value="high">High</option>
                      <option value="urgent">Urgent</option>
                    </select>
                  </div>
                  <div>
                    <label className="tm-field-label">Due Date & Time</label>
                    <input
                      type="datetime-local"
                      className="inp"
                      value={formDueAt}
                      onChange={(e) => setFormDueAt(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="tm-field-label">Branch</label>
                    <input
                      className="inp"
                      placeholder="e.g. Sitapura"
                      value={formBranch}
                      onChange={(e) => setFormBranch(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="tm-field-label">Department</label>
                    <input
                      className="inp"
                      placeholder="e.g. Body Shop / Accounts"
                      value={formDept}
                      onChange={(e) => setFormDept(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="tm-field-label">Vehicle Reg No (Optional)</label>
                    <input
                      className="inp"
                      placeholder="e.g. RJ26CB7116"
                      value={formRegNo}
                      onChange={(e) => setFormRegNo(e.target.value.toUpperCase())}
                    />
                  </div>
                  <div>
                    <label className="tm-field-label">Job Card No (Optional)</label>
                    <input
                      className="inp"
                      placeholder="e.g. JC-MBTPLT-..."
                      value={formJcNo}
                      onChange={(e) => setFormJcNo(e.target.value.toUpperCase())}
                    />
                  </div>
                  <div className="tm-field-full">
                    <label className="tm-check-box">
                      <input
                        type="checkbox"
                        checked={formRequireProof}
                        onChange={(e) => setFormRequireProof(e.target.checked)}
                      />
                      <div>
                        <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--ink)' }}>
                          Completion Proof Required (Photo or PDF)
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                          When checked, staff cannot mark this task Done until they upload proof.
                        </div>
                      </div>
                    </label>
                  </div>
                </div>
              </div>
              <div className="tm-modal__foot">
                <button type="button" className="btn btn--ghost" onClick={() => setCreateOpen(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn--primary" disabled={saving}>
                  {saving ? 'Creating...' : 'Create Task'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Task Detail Modal */}
      {selectedTask && ctx && (() => {
        const task = selectedTask
        const overdue = isTaskOverdue(task)
        const isAssignee = isMyAssignedTask(task, ctx)
        const canActAsWorker = isAssignee || canManage
        const proofMissing = task.require_proof && !task.proof_attachment_path

        return (
          <div className="tm-overlay" onClick={() => setSelectedTask(null)}>
            <div className="tm-modal tm-modal--wide" onClick={(e) => e.stopPropagation()}>
              <div className="tm-modal__head">
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span className="tm-task-no">{task.task_no}</span>
                    <span className={`tm-pill tm-pill--${task.status}`}>{TASK_STATUS_LABELS[task.status]}</span>
                    <span className={`tm-pill tm-prio--${task.priority}`}>{TASK_PRIORITY_LABELS[task.priority]}</span>
                    {overdue && <span className="tm-overdue-tag">Overdue</span>}
                  </div>
                  <h2 className="tm-modal__title" style={{ marginTop: 6 }}>{task.title}</h2>
                </div>
                <button type="button" className="btn btn--ghost btn--xs" onClick={() => setSelectedTask(null)}>
                  Close
                </button>
              </div>

              <div className="tm-modal__body">
                {task.description && (
                  <div className="tm-section">
                    <div className="tm-section__title">Description</div>
                    <div style={{ fontSize: 13.5, color: 'var(--ink-2)', whiteSpace: 'pre-wrap' }}>
                      {task.description}
                    </div>
                  </div>
                )}

                <div className="tm-detail-grid">
                  <div className="tm-kv">
                    <div className="tm-kv__k">Assigned To</div>
                    <div className="tm-kv__v">{task.assigned_to_name} ({task.assigned_to_employee_code})</div>
                  </div>
                  <div className="tm-kv">
                    <div className="tm-kv__k">Assigned By</div>
                    <div className="tm-kv__v">{task.assigned_by_name}</div>
                  </div>
                  <div className="tm-kv">
                    <div className="tm-kv__k">Branch / Dept</div>
                    <div className="tm-kv__v">{[task.branch, task.department].filter(Boolean).join(' · ') || '—'}</div>
                  </div>
                  <div className="tm-kv">
                    <div className="tm-kv__k">Due Date</div>
                    <div className="tm-kv__v" style={{ color: overdue ? '#b91c1c' : undefined }}>{fmtTs(task.due_at)}</div>
                  </div>
                  <div className="tm-kv">
                    <div className="tm-kv__k">Started / Done</div>
                    <div className="tm-kv__v">{fmtTs(task.started_at)} / {fmtTs(task.done_at)}</div>
                  </div>
                  <div className="tm-kv">
                    <div className="tm-kv__k">Closed By / At</div>
                    <div className="tm-kv__v">{task.closed_by ? `${task.closed_by} (${fmtTs(task.closed_at)})` : '—'}</div>
                  </div>
                  {(task.linked_reg_number || task.linked_job_card_no) && (
                    <div className="tm-kv" style={{ gridColumn: '1 / -1' }}>
                      <div className="tm-kv__k">Linked Vehicle</div>
                      <div className="tm-kv__v">
                        {[
                          task.linked_reg_number ? `Reg: ${task.linked_reg_number}` : null,
                          task.linked_job_card_no ? `Job Card: ${task.linked_job_card_no}` : null,
                        ].filter(Boolean).join(' · ')}
                      </div>
                    </div>
                  )}
                  {task.status === 'on_hold' && task.hold_reason && (
                    <div className="tm-kv" style={{ gridColumn: '1 / -1', borderColor: '#fed7aa', background: '#fff7ed' }}>
                      <div className="tm-kv__k" style={{ color: '#9a3412' }}>Hold Reason</div>
                      <div className="tm-kv__v" style={{ color: '#9a3412' }}>{task.hold_reason}</div>
                    </div>
                  )}
                </div>

                {/* Completion Proof Section */}
                <div className="tm-section">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <div className="tm-section__title">
                      Completion Proof ({task.require_proof ? 'Required' : 'Optional'})
                    </div>
                    {task.proof_attachment_path ? (
                      <span className="tm-proof-tag tm-proof-tag--uploaded">Uploaded</span>
                    ) : task.require_proof ? (
                      <span className="tm-proof-tag tm-proof-tag--required">Upload Required Before Done</span>
                    ) : (
                      <span className="tm-proof-tag tm-proof-tag--optional">Optional</span>
                    )}
                  </div>
                  <div className="tm-actions-row">
                    {task.proof_attachment_path ? (
                      <>
                        <span style={{ fontSize: 12.5, color: 'var(--ink-2)', fontWeight: 600 }}>
                          {task.proof_attachment_name || 'Uploaded proof'}
                          {task.proof_uploaded_at ? ` · ${fmtTs(task.proof_uploaded_at)}` : ''}
                        </span>
                        <button
                          type="button"
                          className="btn btn--ghost btn--xs"
                          onClick={() => void handleOpenProof(task.proof_attachment_path)}
                        >
                          View Proof
                        </button>
                      </>
                    ) : (
                      <span style={{ fontSize: 12.5, color: 'var(--muted)' }}>
                        No proof uploaded yet.
                      </span>
                    )}
                    {canActAsWorker && task.status !== 'completed' && task.status !== 'cancelled' && (
                      <>
                        <input
                          ref={proofInputRef}
                          type="file"
                          accept="image/*,application/pdf"
                          style={{ display: 'none' }}
                          onChange={(e) => void handleProofFilePicked(e.target.files)}
                        />
                        <button
                          type="button"
                          className="btn btn--soft btn--xs"
                          disabled={uploadingProof}
                          onClick={() => proofInputRef.current?.click()}
                        >
                          {uploadingProof ? 'Uploading...' : task.proof_attachment_path ? 'Replace Proof' : 'Upload Proof (Photo / PDF)'}
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Status & Management Actions */}
                {task.status !== 'cancelled' && (
                  <div className="tm-section">
                    <div className="tm-section__title">Actions</div>
                    <div className="tm-actions-row">
                      {canActAsWorker && (task.status === 'pending' || task.status === 'on_hold') && (
                        <button
                          type="button"
                          className="btn btn--primary btn--sm"
                          disabled={saving}
                          onClick={() => void handleStatusTransition('in_progress', task.status === 'on_hold' ? 'Resumed work' : 'Started work')}
                        >
                          {task.status === 'on_hold' ? 'Resume Work' : 'Start Work'}
                        </button>
                      )}
                      {canActAsWorker && (task.status === 'pending' || task.status === 'in_progress') && (
                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          disabled={saving}
                          onClick={() => { setInlineMode(inlineMode === 'hold' ? null : 'hold'); setActionReason('') }}
                        >
                          Put On Hold
                        </button>
                      )}
                      {canActAsWorker && (task.status === 'pending' || task.status === 'in_progress') && (
                        <button
                          type="button"
                          className="btn btn--primary btn--sm"
                          disabled={saving || proofMissing}
                          title={proofMissing ? 'Upload proof first before marking Done' : 'Submit task for manager verification'}
                          onClick={() => void handleStatusTransition('done_pending_verify', 'Marked done for verification')}
                        >
                          Mark Done (Send for Verify)
                        </button>
                      )}
                      {canManage && (task.status === 'done_pending_verify' || task.status === 'in_progress' || task.status === 'pending') && (
                        <button
                          type="button"
                          className="btn btn--primary btn--sm"
                          disabled={saving || proofMissing}
                          title={proofMissing ? 'Proof is required before closing this task' : 'Approve and close task'}
                          onClick={() => void handleStatusTransition('completed', 'Verified and closed')}
                        >
                          Approve & Close
                        </button>
                      )}
                      {canManage && (task.status === 'done_pending_verify' || task.status === 'completed') && (
                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          disabled={saving}
                          onClick={() => { setInlineMode(inlineMode === 'reopen' ? null : 'reopen'); setActionReason('') }}
                        >
                          Reopen
                        </button>
                      )}
                      {canManage && task.status !== 'completed' && (
                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          disabled={saving}
                          onClick={() => {
                            setInlineMode(inlineMode === 'reassign' ? null : 'reassign')
                            setActionReason('')
                            setReassignCode(task.assigned_to_employee_code)
                          }}
                        >
                          Reassign
                        </button>
                      )}
                      {canManage && task.status !== 'completed' && (
                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          style={{ color: '#b91c1c' }}
                          disabled={saving}
                          onClick={() => void handleStatusTransition('cancelled', 'Cancelled by manager')}
                        >
                          Cancel Task
                        </button>
                      )}
                    </div>

                    {proofMissing && task.status !== 'completed' && (
                      <div style={{ fontSize: 12, color: '#b91c1c', fontWeight: 600 }}>
                        Proof is mandatory for this task. Upload a Photo or PDF above to enable Mark Done / Close.
                      </div>
                    )}

                    {inlineMode === 'hold' && (
                      <div className="tm-inline-box">
                        <label className="tm-field-label">Hold Reason (Mandatory) *</label>
                        <input
                          className="inp"
                          placeholder="Why is this task on hold?"
                          value={actionReason}
                          onChange={(e) => setActionReason(e.target.value)}
                        />
                        <div className="tm-actions-row">
                          <button
                            type="button"
                            className="btn btn--primary btn--xs"
                            disabled={saving || !actionReason.trim()}
                            onClick={() => void handleStatusTransition('on_hold', actionReason)}
                          >
                            Confirm Hold
                          </button>
                          <button type="button" className="btn btn--ghost btn--xs" onClick={() => setInlineMode(null)}>
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}

                    {inlineMode === 'reopen' && (
                      <div className="tm-inline-box">
                        <label className="tm-field-label">Reopen Reason (Mandatory) *</label>
                        <input
                          className="inp"
                          placeholder="What is still pending or needs correction?"
                          value={actionReason}
                          onChange={(e) => setActionReason(e.target.value)}
                        />
                        <div className="tm-actions-row">
                          <button
                            type="button"
                            className="btn btn--primary btn--xs"
                            disabled={saving || !actionReason.trim()}
                            onClick={() => void handleStatusTransition('in_progress', actionReason)}
                          >
                            Confirm Reopen
                          </button>
                          <button type="button" className="btn btn--ghost btn--xs" onClick={() => setInlineMode(null)}>
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}

                    {inlineMode === 'reassign' && (
                      <div className="tm-inline-box">
                        <label className="tm-field-label">Reassign To Employee / Admin *</label>
                        <EmployeeSearchPicker
                          employees={employees}
                          value={reassignCode}
                          onChange={setReassignCode}
                          placeholder="Select Employee or Admin..."
                          fullWidth
                          inlineMenu
                        />
                        <input
                          className="inp"
                          placeholder="Optional remark for reassignment"
                          value={actionReason}
                          onChange={(e) => setActionReason(e.target.value)}
                        />
                        <div className="tm-actions-row">
                          <button
                            type="button"
                            className="btn btn--primary btn--xs"
                            disabled={saving}
                            onClick={() => void handleReassignSubmit()}
                          >
                            Save Reassignment
                          </button>
                          <button type="button" className="btn btn--ghost btn--xs" onClick={() => setInlineMode(null)}>
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Activity & Remarks */}
                <div className="tm-section">
                  <div className="tm-section__title">Activity & Remarks ({taskLogs.length})</div>
                  <form
                    onSubmit={(e) => void handleAddRemarkSubmit(e)}
                    style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}
                  >
                    <input
                      className="inp"
                      style={{ flex: '1 1 240px', height: 36 }}
                      placeholder="Add a follow-up update or remark..."
                      value={remarkDraft}
                      onChange={(e) => setRemarkDraft(e.target.value)}
                    />
                    <button
                      type="submit"
                      className="btn btn--primary btn--sm"
                      disabled={saving || !remarkDraft.trim()}
                    >
                      Add Remark
                    </button>
                  </form>

                  {loadingLogs ? (
                    <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>Loading timeline...</div>
                  ) : taskLogs.length === 0 ? (
                    <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>No activity logged yet.</div>
                  ) : (
                    <div className="tm-timeline">
                      {taskLogs.map((log) => (
                        <div key={log.id} className="tm-log">
                          <div className="tm-log__top">
                            <span>
                              <span className="tm-log__actor">{log.actor_name}</span>
                              {' · '}
                              <span>{formatLogActionLabel(log)}</span>
                            </span>
                            <span className="tm-log__time">{fmtTs(log.created_at)}</span>
                          </div>
                          {log.remark && <div className="tm-log__body">{log.remark}</div>}
                          {log.attachment_path && (
                            <div style={{ marginTop: 6 }}>
                              <button
                                type="button"
                                className="btn btn--ghost btn--xs"
                                onClick={() => void handleOpenProof(log.attachment_path)}
                              >
                                View Attachment ({log.attachment_name || 'File'})
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )
      })()}
    </div>
  )
}
