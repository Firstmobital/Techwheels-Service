import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  addStaffTaskRemark,
  buildEmployeeSummaryRows,
  buildStaffTaskGroupSummaries,
  createStaffTask,
  createStaffTaskGroup,
  getStaffTaskProofSignedUrl,
  listStaffTaskGroups,
  taskGroupLabel,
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
  uploadStaffTaskProof,
  type AssignableEmployee,
  type StaffTask,
  type StaffTaskGroup,
  type StaffTaskLog,
  type TaskAccessContext,
  type TaskPriority,
  type TaskStatus,
} from '../lib/api/tasks'
import DateRangeFilter, { currentMonthRange, type DateRange } from '../components/DateRangeFilter'
import {
  loadTaskManagementUiSnapshot,
  saveTaskManagementUiSnapshot,
} from '../lib/taskManagementUiStorage'
import {
  TASK_PERIOD_FIELD_LABELS,
  taskMatchesPeriod,
  type TaskPeriodField,
} from '../lib/taskPeriodFilter'
import { TaskManagementAnalytics } from './TaskManagementAnalytics'
import { StaffTaskWhatsAppPanel } from '../components/tasks/StaffTaskWhatsAppPanel'
import './TaskManagementPage.css'

type ViewTab =
  | 'for_me_to_do'
  | 'my_tasks'
  | 'assigned_by_me'
  | 'team_board'
  | 'all_tasks'
  | 'task_groups'
  | 'reports'
type CreateMode = 'single' | 'group'

type GroupTaskRowDraft = {
  key: string
  title: string
  assigneeCode: string
  priority: TaskPriority
}

function newGroupTaskRow(): GroupTaskRowDraft {
  const key =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `row-${Date.now()}-${Math.random()}`
  return { key, title: '', assigneeCode: '', priority: 'medium' }
}
type InlineActionMode = null | 'hold' | 'reopen' | 'reassign' | 'cancel' | 'edit'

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

function toDueInputStr(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function defaultDueInputValue(): string {
  return toDueInputStr(new Date(Date.now() + 4 * 60 * 60 * 1000))
}

function duePresetValue(preset: '2h' | 'today6' | 'tmrw12' | 'tmrw6' | '3d'): string {
  const now = new Date()
  if (preset === '2h') return toDueInputStr(new Date(Date.now() + 2 * 60 * 60 * 1000))
  if (preset === 'today6') {
    const d = new Date(now)
    d.setHours(18, 0, 0, 0)
    if (d.getTime() < Date.now()) d.setDate(d.getDate() + 1)
    return toDueInputStr(d)
  }
  if (preset === 'tmrw12') {
    const d = new Date(now)
    d.setDate(d.getDate() + 1)
    d.setHours(12, 0, 0, 0)
    return toDueInputStr(d)
  }
  if (preset === 'tmrw6') {
    const d = new Date(now)
    d.setDate(d.getDate() + 1)
    d.setHours(18, 0, 0, 0)
    return toDueInputStr(d)
  }
  const d = new Date(now)
  d.setDate(d.getDate() + 3)
  d.setHours(18, 0, 0, 0)
  return toDueInputStr(d)
}

function formatRelativeDue(dueAt: string | null | undefined, status: TaskStatus): { label: string; tone: 'overdue' | 'soon' | 'normal' } | null {
  if (!dueAt || status === 'completed' || status === 'cancelled') return null
  const ms = new Date(dueAt).getTime()
  if (!Number.isFinite(ms)) return null
  const diffMin = Math.round((ms - Date.now()) / 60000)
  if (diffMin < 0) {
    const absMin = Math.abs(diffMin)
    if (absMin < 60) return { label: `Overdue ${absMin}m`, tone: 'overdue' }
    const hrs = Math.round(absMin / 60)
    if (hrs < 48) return { label: `Overdue ${hrs}h`, tone: 'overdue' }
    return { label: `Overdue ${Math.round(hrs / 24)}d`, tone: 'overdue' }
  }
  if (diffMin <= 180) {
    return diffMin < 60 ? { label: `Due in ${diffMin}m`, tone: 'soon' } : { label: `Due in ${Math.round(diffMin / 60)}h`, tone: 'soon' }
  }
  const hrs = Math.round(diffMin / 60)
  if (hrs < 48) return { label: `Due in ${hrs}h`, tone: 'normal' }
  return { label: `Due in ${Math.round(hrs / 24)}d`, tone: 'normal' }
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
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocMouseDown)
    document.addEventListener('keydown', onKeyDown)
    window.setTimeout(() => inputRef.current?.focus(), 0)
    return () => {
      document.removeEventListener('mousedown', onDocMouseDown)
      document.removeEventListener('keydown', onKeyDown)
    }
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
              <span>Showing {filtered.length} of {employees.length}</span>
              {allowAll && value !== 'all' && (
                <button
                  type="button"
                  className="btn btn--ghost btn--xs"
                  onClick={() => {
                    onChange('all')
                    setOpen(false)
                  }}
                >
                  Reset
                </button>
              )}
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

function TaskWorkflowStepper({ status }: { status: TaskStatus }) {
  if (status === 'cancelled') {
    return (
      <div className="tm-stepper">
        <div className="tm-step is-cancelled" style={{ gridColumn: '1 / -1' }}>
          <span className="tm-step__num">Workflow Ended</span>
          <span className="tm-step__label">Task Cancelled</span>
        </div>
      </div>
    )
  }
  const activeStep =
    status === 'pending' ? 1
      : status === 'in_progress' || status === 'on_hold' ? 2
        : status === 'done_pending_verify' ? 3
          : 4

  const steps = [
    { num: 1, title: 'Step 1', label: 'Assigned' },
    { num: 2, title: 'Step 2', label: status === 'on_hold' ? 'On Hold' : 'In Progress' },
    { num: 3, title: 'Step 3', label: 'Pending Verify' },
    { num: 4, title: 'Step 4', label: 'Approved & Closed' },
  ]

  return (
    <div className="tm-stepper" aria-label="Task workflow progress">
      {steps.map((s) => {
        const cls =
          s.num === activeStep
            ? (status === 'on_hold' && s.num === 2 ? 'is-hold' : 'is-current')
            : s.num < activeStep
              ? 'is-done'
              : ''
        return (
          <div key={s.num} className={`tm-step ${cls}`}>
            <span className="tm-step__num">{s.num < activeStep ? `${s.title} · Done` : s.num === activeStep ? `${s.title} · Current` : s.title}</span>
            <span className="tm-step__label">{s.label}</span>
          </div>
        )
      })}
    </div>
  )
}

function initialTaskManagementUi() {
  const stored = loadTaskManagementUiSnapshot()
  return {
    dateRange: stored?.dateRange ?? currentMonthRange(),
    periodField: stored?.periodField ?? ('created_at' as TaskPeriodField),
  }
}

export default function TaskManagementPage() {
  const boot = useMemo(() => initialTaskManagementUi(), [])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null)

  const [ctx, setCtx] = useState<TaskAccessContext | null>(null)
  const [tasks, setTasks] = useState<StaffTask[]>([])
  const [taskGroups, setTaskGroups] = useState<StaffTaskGroup[]>([])
  const [employees, setEmployees] = useState<AssignableEmployee[]>([])

  const [viewTab, setViewTab] = useState<ViewTab>('for_me_to_do')
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<string>('all')
  const [priorityFilter, setPriorityFilter] = useState<string>('all')
  const [branchFilter, setBranchFilter] = useState<string>('all')
  const [deptFilter, setDeptFilter] = useState<string>('all')
  const [employeeFilter, setEmployeeFilter] = useState<string>('all')
  const [overdueOnly, setOverdueOnly] = useState(false)
  const [proofRequiredOnly, setProofRequiredOnly] = useState(false)
  const [showZeroTaskStaff, setShowZeroTaskStaff] = useState(false)
  const [dateRange, setDateRange] = useState<DateRange>(() => boot.dateRange)
  const [periodField, setPeriodField] = useState<TaskPeriodField>(() => boot.periodField)

  // Create modal state
  const [createOpen, setCreateOpen] = useState(false)
  const [createMode, setCreateMode] = useState<CreateMode>('single')
  const [groupName, setGroupName] = useState('')
  const [groupDesc, setGroupDesc] = useState('')
  const [groupRows, setGroupRows] = useState<GroupTaskRowDraft[]>(() => [
    newGroupTaskRow(),
    newGroupTaskRow(),
  ])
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
  const [editTitle, setEditTitle] = useState('')
  const [editPriority, setEditPriority] = useState<TaskPriority>('medium')
  const [editDueAt, setEditDueAt] = useState('')
  const proofInputRef = useRef<HTMLInputElement | null>(null)
  const taskBoardReadyRef = useRef(false)

  const notify = useCallback((msg: string, ok = true) => {
    setToast({ msg, ok })
    window.setTimeout(() => {
      setToast((prev) => (prev?.msg === msg ? null : prev))
    }, 3600)
  }, [])

  const loadAll = useCallback(async (keepTab = false) => {
    setLoading(true)
    try {
      const [access, taskRows] = await Promise.all([
        loadTaskAccessContext(),
        listStaffTasks({ from: dateRange.from, to: dateRange.to, field: periodField }),
      ])
      setCtx(access)
      setTasks(taskRows)
      if (!keepTab) {
        setViewTab('for_me_to_do')
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to load tasks', false)
    } finally {
      setLoading(false)
    }
    void listAssignableEmployees()
      .then(setEmployees)
      .catch(() => setEmployees([]))
    void listStaffTaskGroups()
      .then(setTaskGroups)
      .catch(() => setTaskGroups([]))
  }, [notify, dateRange.from, dateRange.to, periodField])

  useEffect(() => {
    const keepTab = taskBoardReadyRef.current
    taskBoardReadyRef.current = true
    void loadAll(keepTab)
  }, [loadAll])

  useEffect(() => {
    saveTaskManagementUiSnapshot({ dateRange, periodField })
  }, [dateRange, periodField])

  useEffect(() => {
    if (!createOpen && !selectedTask) return
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        if (createOpen) setCreateOpen(false)
        else if (selectedTask) setSelectedTask(null)
      }
    }
    window.addEventListener('keydown', handleEsc)
    return () => window.removeEventListener('keydown', handleEsc)
  }, [createOpen, selectedTask])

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
    if (viewTab === 'for_me_to_do') {
      return tasks.filter((t) => isTaskForMeToDo(t, ctx))
    }
    if (viewTab === 'my_tasks') {
      return tasks.filter((t) => isMyAssignedTask(t, ctx))
    }
    if (viewTab === 'assigned_by_me') {
      return tasks.filter((t) => ctx.userId && t.assigned_by_user_id === ctx.userId)
    }
    return tasks
  }, [tasks, viewTab, ctx])

  const periodScopedTasks = useMemo(
    () => tabScopedTasks.filter((t) => taskMatchesPeriod(t, dateRange, periodField)),
    [tabScopedTasks, dateRange, periodField],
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
    periodScopedTasks,
    search,
    statusFilter,
    priorityFilter,
    branchFilter,
    deptFilter,
    employeeFilter,
    overdueOnly,
    proofRequiredOnly,
  ])

  const groupSummaries = useMemo(
    () => buildStaffTaskGroupSummaries(periodScopedTasks, taskGroups),
    [periodScopedTasks, taskGroups],
  )

  const teamSummaryRows = useMemo(() => {
    const rows = buildEmployeeSummaryRows(filteredTasks)
    if (!showZeroTaskStaff || viewTab !== 'team_board') return rows
    const seen = new Set(rows.map((r) => r.employeeCode.toUpperCase()))
    const q = search.trim().toLowerCase()
    const extra = employees
      .filter((emp) => {
        if (seen.has(emp.employee_code.toUpperCase())) return false
        if (employeeFilter !== 'all' && emp.employee_code !== employeeFilter) return false
        if (branchFilter !== 'all' && String(emp.location ?? '').trim() !== branchFilter) return false
        if (deptFilter !== 'all' && String(emp.department ?? '').trim() !== deptFilter) return false
        if (q) {
          const hay = `${emp.employee_name} ${emp.employee_code} ${emp.department ?? ''} ${emp.location ?? ''} ${emp.is_admin ? 'admin' : ''}`.toLowerCase()
          if (!hay.includes(q)) return false
        }
        return true
      })
      .map((emp) => ({
        employeeCode: emp.employee_code,
        employeeName: `${emp.employee_name}${emp.is_admin ? ' [Admin]' : ''}`,
        department: emp.department || '—',
        branch: emp.location || '—',
        total: 0,
        pending: 0,
        inProgress: 0,
        onHold: 0,
        pendingVerify: 0,
        overdue: 0,
        completed: 0,
      }))
    return [...rows, ...extra]
  }, [filteredTasks, showZeroTaskStaff, viewTab, employees, employeeFilter, branchFilter, deptFilter, search])

  const hasActiveFilters = Boolean(
    search.trim()
    || statusFilter !== 'all'
    || priorityFilter !== 'all'
    || branchFilter !== 'all'
    || deptFilter !== 'all'
    || employeeFilter !== 'all'
    || overdueOnly
    || proofRequiredOnly,
  )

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

  function openCreateModal(mode: CreateMode = 'single') {
    setCreateMode(mode)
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
    setGroupName('')
    setGroupDesc('')
    setGroupRows([newGroupTaskRow(), newGroupTaskRow()])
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
      const wa = await notifyStaffTaskWhatsApp(created.id)
      const waLine = staffTaskWhatsAppToast(wa)
      notify(`Created ${created.task_no} for ${created.assigned_to_name}${waLine ? ` · ${waLine}` : ''}`)
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to create task', false)
    } finally {
      setSaving(false)
    }
  }

  async function handleGroupCreateSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!ctx) return
    const groupTitle = groupName.trim()
    if (!groupTitle) {
      notify('Enter a group name (e.g. Month-end closing)', false)
      return
    }
    const items = groupRows
      .map((row, index) => {
        const emp = employees.find((item) => item.employee_code === row.assigneeCode)
        const title = row.title.trim() || `${groupTitle} — Task ${index + 1}`
        return { row, emp, title }
      })
      .filter((x) => x.emp)

    if (items.length < 2) {
      notify('Add at least 2 rows with assignees', false)
      return
    }
    const missingAssignee = groupRows.find((row) => !row.assigneeCode)
    if (missingAssignee) {
      notify('Every row needs an assignee', false)
      return
    }

    setSaving(true)
    try {
      const result = await createStaffTaskGroup({
        groupName: groupTitle,
        groupDescription: groupDesc,
        dealerCode: ctx.dealerCode,
        actorName: ctx.actorName,
        sharedDueAt: formDueAt || null,
        sharedBranch: formBranch || null,
        sharedDepartment: formDept || null,
        sharedRequireProof: formRequireProof,
        sharedJobCardNo: formJcNo || null,
        sharedRegNumber: formRegNo || null,
        items: items.map(({ row, emp, title }) => ({
          title,
          priority: row.priority,
          assignedToEmployeeCode: emp!.employee_code,
          assignedToName: emp!.employee_name,
          assignedToUserId: emp!.user_id ?? null,
          branch: formBranch || emp!.location,
          department: formDept || emp!.department,
        })),
      })
      setTaskGroups((prev) => [result.group, ...prev.filter((g) => g.id !== result.group.id)])
      setTasks((prev) => [...result.tasks, ...prev])
      setCreateOpen(false)
      let waSent = 0
      for (const t of result.tasks) {
        const wa = await notifyStaffTaskWhatsApp(t.id)
        if (wa.ok) waSent += 1
      }
      notify(
        `Created ${result.group.group_no} with ${result.tasks.length} tasks${waSent > 0 ? ` · ${waSent} WhatsApp sent` : ''}`,
      )
      setViewTab('task_groups')
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to create task group', false)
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
        dueAt: editDueAt || null,
        actorName: ctx.actorName,
      })
      setSelectedTask(updated)
      setTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)))
      setInlineMode(null)
      await refreshSelectedLogs(updated.id)
      notify('Task details updated')
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to update task', false)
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
      const wa = await notifyStaffTaskWhatsApp(updated.id)
      const waLine = staffTaskWhatsAppToast(wa)
      notify(`Reassigned ${updated.task_no} to ${updated.assigned_to_name}${waLine ? ` · ${waLine}` : ''}`)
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
        <div className="tm-header__left">
          <div className="tm-header__eyebrow">
            <span className={`tm-role-badge ${canManage ? 'tm-role-badge--accent' : ''}`}>
              {ctx?.isAdmin ? 'Admin Mode' : canManage ? 'Manager Mode' : 'Staff Mode'}
            </span>
            <span className="tm-role-badge">
              {kpis.overdue > 0 ? `${kpis.overdue} Overdue` : 'On Schedule'}
            </span>
            {employees.length > 0 && canManage && (
              <span className="tm-role-badge">{employees.length} Team Members</span>
            )}
          </div>
          <h1 className="tm-title">Task Management</h1>
          <p className="tm-sub">
            Assign work to any employee or admin, enforce completion proof when required, and verify closure cleanly.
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
            <>
              <button type="button" className="btn btn--ghost" onClick={() => openCreateModal('group')}>
                + Task Group
              </button>
              <button type="button" className="btn btn--primary" onClick={() => openCreateModal('single')}>
                + Assign New Task
              </button>
            </>
          )}
        </div>
      </div>

      {toast && (
        <div className={`tm-toast ${toast.ok ? '' : 'tm-toast--err'}`} role="status" aria-live="polite">
          {toast.msg}
        </div>
      )}

      {canManage && (
        <StaffTaskWhatsAppPanel
          canManage={canManage}
          tasks={tasks}
          onMessage={(msg, ok) => notify(msg, ok)}
        />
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
          <span className="tm-kpi__hint">Active view scope</span>
        </button>
        <button
          type="button"
          className={`tm-kpi tm-kpi--pending ${statusFilter === 'pending' && !overdueOnly ? 'is-active' : ''}`}
          onClick={() => { setStatusFilter('pending'); setOverdueOnly(false) }}
        >
          <span className="tm-kpi__label">Pending</span>
          <span className="tm-kpi__val">{kpis.pending}</span>
          <span className="tm-kpi__hint">Not started yet</span>
        </button>
        <button
          type="button"
          className={`tm-kpi tm-kpi--progress ${statusFilter === 'in_progress' && !overdueOnly ? 'is-active' : ''}`}
          onClick={() => { setStatusFilter('in_progress'); setOverdueOnly(false) }}
        >
          <span className="tm-kpi__label">In Progress</span>
          <span className="tm-kpi__val">{kpis.inProgress}</span>
          <span className="tm-kpi__hint">Work underway</span>
        </button>
        <button
          type="button"
          className={`tm-kpi tm-kpi--hold ${statusFilter === 'on_hold' && !overdueOnly ? 'is-active' : ''}`}
          onClick={() => { setStatusFilter('on_hold'); setOverdueOnly(false) }}
        >
          <span className="tm-kpi__label">On Hold</span>
          <span className="tm-kpi__val">{kpis.onHold}</span>
          <span className="tm-kpi__hint">Blocked / waiting</span>
        </button>
        <button
          type="button"
          className={`tm-kpi tm-kpi--verify ${statusFilter === 'done_pending_verify' && !overdueOnly ? 'is-active' : ''}`}
          onClick={() => { setStatusFilter('done_pending_verify'); setOverdueOnly(false) }}
        >
          <span className="tm-kpi__label">Pending Verify</span>
          <span className="tm-kpi__val">{kpis.pendingVerify}</span>
          <span className="tm-kpi__hint">Needs manager check</span>
        </button>
        <button
          type="button"
          className={`tm-kpi tm-kpi--danger ${overdueOnly ? 'is-active' : ''}`}
          onClick={() => { setStatusFilter('all'); setOverdueOnly((prev) => !prev) }}
        >
          <span className="tm-kpi__label">Overdue</span>
          <span className="tm-kpi__val">{kpis.overdue}</span>
          <span className="tm-kpi__hint">Past due deadline</span>
        </button>
        <button
          type="button"
          className={`tm-kpi tm-kpi--completed ${statusFilter === 'completed' && !overdueOnly ? 'is-active' : ''}`}
          onClick={() => { setStatusFilter('completed'); setOverdueOnly(false) }}
        >
          <span className="tm-kpi__label">Completed</span>
          <span className="tm-kpi__val">{kpis.completed}</span>
          <span className="tm-kpi__hint">Verified & closed</span>
        </button>
      </div>

      {/* View Tabs */}
      <div className="tm-tabs-bar">
        <div className="tm-tabs">
          <button
            type="button"
            className={`tm-tab ${viewTab === 'for_me_to_do' ? 'is-active' : ''}`}
            onClick={() => setViewTab('for_me_to_do')}
          >
            <span>For Me To Do</span>
            <span className="tm-tab__count">{ctx ? countTasksForMeToDo(tasks, ctx) : 0}</span>
          </button>
          {canManage && (
            <button
              type="button"
              className={`tm-tab ${viewTab === 'all_tasks' ? 'is-active' : ''}`}
              onClick={() => setViewTab('all_tasks')}
            >
              <span>All Tasks</span>
              <span className="tm-tab__count">{tasks.length}</span>
            </button>
          )}
          <button
            type="button"
            className={`tm-tab ${viewTab === 'my_tasks' ? 'is-active' : ''}`}
            onClick={() => setViewTab('my_tasks')}
          >
            <span>All My Tasks</span>
            <span className="tm-tab__count">{ctx ? tasks.filter((t) => isMyAssignedTask(t, ctx)).length : 0}</span>
          </button>
          <button
            type="button"
            className={`tm-tab ${viewTab === 'assigned_by_me' ? 'is-active' : ''}`}
            onClick={() => setViewTab('assigned_by_me')}
          >
            <span>Assigned By Me</span>
            <span className="tm-tab__count">{ctx?.userId ? tasks.filter((t) => t.assigned_by_user_id === ctx.userId).length : 0}</span>
          </button>
          {canManage && (
            <button
              type="button"
              className={`tm-tab ${viewTab === 'team_board' ? 'is-active' : ''}`}
              onClick={() => setViewTab('team_board')}
            >
              <span>Team Board</span>
              <span className="tm-tab__count">{teamSummaryRows.length}</span>
            </button>
          )}
          {canManage && (
            <button
              type="button"
              className={`tm-tab ${viewTab === 'task_groups' ? 'is-active' : ''}`}
              onClick={() => setViewTab('task_groups')}
            >
              <span>Task Groups</span>
              <span className="tm-tab__count">{groupSummaries.length}</span>
            </button>
          )}
          <button
            type="button"
            className={`tm-tab ${viewTab === 'reports' ? 'is-active' : ''}`}
            onClick={() => setViewTab('reports')}
          >
            <span>Reports & Graphs</span>
          </button>
        </div>
        <div className="tm-results-meta">
          {viewTab === 'reports'
            ? 'Completion trends · time taken · per employee'
            : viewTab === 'task_groups'
              ? 'Batch groups · who did how many · what each person still has open'
            : viewTab === 'team_board'
              ? `${teamSummaryRows.length} staff shown`
              : `Showing ${filteredTasks.length} of ${periodScopedTasks.length} tasks · ${TASK_PERIOD_FIELD_LABELS[periodField]}`}
        </div>
      </div>

      <div className="tm-filters-wrap tm-filters-wrap--period">
        <div className="tm-period-bar">
          <DateRangeFilter
            range={dateRange}
            onChange={setDateRange}
            label="Period:"
            customTextEdit
            includeAll
          />
          <label className="tm-period-field">
            <span className="tm-period-field__label">By</span>
            <select
              className="sel"
              value={periodField}
              onChange={(e) => setPeriodField(e.target.value as TaskPeriodField)}
            >
              {(Object.keys(TASK_PERIOD_FIELD_LABELS) as TaskPeriodField[]).map((key) => (
                <option key={key} value={key}>
                  {TASK_PERIOD_FIELD_LABELS[key]}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {viewTab === 'reports' ? (
        <TaskManagementAnalytics dateRange={dateRange} />
      ) : null}

      {/* Filters Bar */}
      {viewTab !== 'reports' && viewTab !== 'task_groups' ? (
      <div className="tm-filters-wrap">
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
          {viewTab === 'team_board' && canManage && (
            <button
              type="button"
              className={`tm-toggle-pill tm-toggle-pill--info ${showZeroTaskStaff ? 'is-on' : ''}`}
              onClick={() => setShowZeroTaskStaff((v) => !v)}
            >
              Show 0-Task Staff
            </button>
          )}
          {hasActiveFilters && (
            <button type="button" className="btn btn--ghost btn--sm" onClick={clearFilters}>
              Clear All
            </button>
          )}
        </div>

        {hasActiveFilters && (
          <div className="tm-active-chips">
            <span className="tm-active-chips__label">Active Filters:</span>
            {search.trim() && (
              <button type="button" className="tm-chip-clear" onClick={() => setSearch('')}>
                Search: &ldquo;{search.trim()}&rdquo; ×
              </button>
            )}
            {statusFilter !== 'all' && (
              <button type="button" className="tm-chip-clear" onClick={() => setStatusFilter('all')}>
                Status: {TASK_STATUS_LABELS[statusFilter as TaskStatus] ?? statusFilter} ×
              </button>
            )}
            {priorityFilter !== 'all' && (
              <button type="button" className="tm-chip-clear" onClick={() => setPriorityFilter('all')}>
                Priority: {TASK_PRIORITY_LABELS[priorityFilter as TaskPriority] ?? priorityFilter} ×
              </button>
            )}
            {branchFilter !== 'all' && (
              <button type="button" className="tm-chip-clear" onClick={() => setBranchFilter('all')}>
                Branch: {branchFilter} ×
              </button>
            )}
            {deptFilter !== 'all' && (
              <button type="button" className="tm-chip-clear" onClick={() => setDeptFilter('all')}>
                Dept: {deptFilter} ×
              </button>
            )}
            {employeeFilter !== 'all' && (
              <button type="button" className="tm-chip-clear" onClick={() => setEmployeeFilter('all')}>
                Employee: {employeeFilter} ×
              </button>
            )}
            {overdueOnly && (
              <button type="button" className="tm-chip-clear" onClick={() => setOverdueOnly(false)}>
                Overdue Only ×
              </button>
            )}
            {proofRequiredOnly && (
              <button type="button" className="tm-chip-clear" onClick={() => setProofRequiredOnly(false)}>
                Proof Required ×
              </button>
            )}
          </div>
        )}
      </div>
      ) : null}

      {/* Main Content */}
      {viewTab === 'reports' ? null : loading ? (
        <div className="tm-card">
          <div className="tm-empty">
            <div className="tm-empty__title">Loading tasks...</div>
            <div className="tm-empty__sub">Fetching assigned tasks, team roster, and verification status.</div>
          </div>
        </div>
      ) : viewTab === 'task_groups' && canManage ? (
        <div className="tm-group-grid">
          {groupSummaries.length === 0 ? (
            <div className="tm-card">
              <div className="tm-empty">
                <div className="tm-empty__title">No task groups in this period</div>
                <div className="tm-empty__sub">
                  Use <strong>+ Task Group</strong> to assign Task 1, Task 2, … to different people in one shot.
                </div>
                <button type="button" className="btn btn--primary btn--sm" onClick={() => openCreateModal('group')}>
                  Create task group
                </button>
              </div>
            </div>
          ) : (
            groupSummaries.map((g) => (
              <div key={g.group.id} className="tm-card tm-group-card">
                <div className="tm-group-card__head">
                  <div>
                    <span className="tm-group-card__no">{g.group.group_no}</span>
                    <h3 className="tm-group-card__name">{g.group.name}</h3>
                    {g.group.description ? (
                      <p className="tm-group-card__desc">{g.group.description}</p>
                    ) : null}
                  </div>
                  <div className="tm-group-card__stats">
                    <span className="tm-group-card__pct">{g.percentDone}%</span>
                    <span className="tm-group-card__meta">
                      {g.completed}/{g.total - g.cancelled} done · {g.open} open
                    </span>
                  </div>
                </div>
                <div className="tm-group-card__bar" aria-hidden>
                  <div className="tm-group-card__bar-fill" style={{ width: `${g.percentDone}%` }} />
                </div>
                <table className="tm-table tm-table--compact">
                  <thead>
                    <tr>
                      <th>Person</th>
                      <th>Tasks</th>
                      <th>Done</th>
                      <th>Open</th>
                      <th>Still to do</th>
                    </tr>
                  </thead>
                  <tbody>
                    {g.byAssignee.map((row) => (
                      <tr key={row.employeeCode}>
                        <td>
                          <strong>{row.employeeName}</strong>
                          <div className="tm-muted-xs">{row.employeeCode}</div>
                        </td>
                        <td>{row.total}</td>
                        <td className="tm-text-ok">{row.completed}</td>
                        <td>{row.total - row.completed}</td>
                        <td>
                          {row.openTitles.length === 0 ? (
                            <span className="tm-muted-xs">—</span>
                          ) : (
                            <ul className="tm-group-open-list">
                              {row.openTitles.slice(0, 3).map((title) => (
                                <li key={title}>{title}</li>
                              ))}
                              {row.openTitles.length > 3 ? (
                                <li className="tm-muted-xs">+{row.openTitles.length - 3} more</li>
                              ) : null}
                            </ul>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="tm-group-card__tasks">
                  {g.tasks.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className="tm-group-task-chip"
                      onClick={() => {
                        setSelectedTask(t)
                        void refreshSelectedLogs(t.id)
                      }}
                    >
                      <span className="tm-group-task-chip__no">#{t.group_item_no}</span>
                      <span className="tm-group-task-chip__title">{t.title}</span>
                      <span className={`tm-pill tm-pill--${t.status}`}>{TASK_STATUS_LABELS[t.status]}</span>
                      <span className="tm-muted-xs">{t.assigned_to_name}</span>
                    </button>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      ) : viewTab === 'team_board' ? (
        <div className="tm-card">
          <div className="tm-table-wrap">
            {teamSummaryRows.length === 0 ? (
              <div className="tm-empty">
                <div className="tm-empty__title">No employee records match the current filters</div>
                <div className="tm-empty__sub">
                  {hasActiveFilters
                    ? 'Try clearing active filters or toggle Show 0-Task Staff to inspect everyone.'
                    : 'Assign tasks to team members or enable Show 0-Task Staff to view the full team.'}
                </div>
              </div>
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
                    <th>Completion</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {teamSummaryRows.map((row) => {
                    const pct = row.total > 0 ? Math.round((row.completed / row.total) * 100) : 0
                    return (
                      <tr
                        key={row.employeeCode}
                        className={`is-clickable ${row.overdue > 0 ? 'tm-row--overdue' : ''}`}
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
                          <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--ink-2)' }}>
                            {row.total > 0 ? `${pct}% (${row.completed}/${row.total})` : 'No tasks'}
                          </div>
                          {row.total > 0 && (
                            <div className="tm-progress-track">
                              <div className="tm-progress-fill" style={{ width: `${pct}%` }} />
                            </div>
                          )}
                        </td>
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
                    )
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      ) : (
        <div className="tm-card">
          <div className="tm-table-wrap">
            {filteredTasks.length === 0 ? (
              <div className="tm-empty">
                <div className="tm-empty__title">No tasks found</div>
                <div className="tm-empty__sub">
                  {hasActiveFilters
                    ? 'No tasks match your active search or filters.'
                    : viewTab === 'for_me_to_do'
                      ? 'No pending work — everything is clear or in the verify queue.'
                      : viewTab === 'my_tasks'
                        ? 'You have no assigned tasks right now.'
                        : 'No tasks have been created yet.'}
                </div>
                {hasActiveFilters ? (
                  <button type="button" className="btn btn--ghost btn--sm" onClick={clearFilters}>
                    Reset Filters
                  </button>
                ) : canManage ? (
                  <button type="button" className="btn btn--primary btn--sm" onClick={() => openCreateModal('single')}>
                    + Assign First Task
                  </button>
                ) : null}
              </div>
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
                    const relDue = formatRelativeDue(task.due_at, task.status)
                    const rowClass = overdue ? 'tm-row--overdue' : `tm-row--${task.status}`
                    return (
                      <tr
                        key={task.id}
                        className={`is-clickable ${rowClass}`}
                        onClick={() => void openTaskDetail(task)}
                      >
                        <td className="tm-task-no">
                          {task.task_no}
                          {taskGroupLabel(task) ? (
                            <div className="tm-group-tag">{taskGroupLabel(task)}</div>
                          ) : null}
                        </td>
                        <td>
                          <div className="tm-task-title">
                            {task.title}
                            {ctx && isTaskForMeToDo(task, ctx) ? (
                              <span className="tm-mine-tag">My task</span>
                            ) : null}
                          </div>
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
                        <td style={{ whiteSpace: 'nowrap' }}>
                          <div style={{ color: overdue ? '#b91c1c' : undefined, fontWeight: overdue ? 700 : 500 }}>
                            {fmtTs(task.due_at)}
                          </div>
                          {relDue && (
                            <div className={`tm-due-rel tm-due-rel--${relDue.tone}`}>
                              {relDue.label}
                            </div>
                          )}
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
        <div className="tm-overlay" role="dialog" aria-modal="true" aria-label="Create and assign new task" onClick={() => setCreateOpen(false)}>
          <div className="tm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="tm-modal__head">
              <div>
                <h2 className="tm-modal__title">
                  {createMode === 'group' ? 'Create Task Group' : 'Create & Assign New Task'}
                </h2>
                <p className="tm-modal__sub">
                  {createMode === 'group'
                    ? 'One group name — add Task 1, Task 2, … each with its own assignee. Shared deadline and JC/Reg apply to all.'
                    : 'Select any employee or admin, set deadline, and optionally enforce proof.'}
                </p>
              </div>
              <button type="button" className="btn btn--ghost btn--xs" onClick={() => setCreateOpen(false)}>
                Close (Esc)
              </button>
            </div>
            <div className="tm-create-mode-tabs">
              <button
                type="button"
                className={`tm-create-mode-tab ${createMode === 'single' ? 'is-active' : ''}`}
                onClick={() => setCreateMode('single')}
              >
                Single task
              </button>
              <button
                type="button"
                className={`tm-create-mode-tab ${createMode === 'group' ? 'is-active' : ''}`}
                onClick={() => setCreateMode('group')}
              >
                Task group
              </button>
            </div>
            <form
              onSubmit={(e) =>
                void (createMode === 'group' ? handleGroupCreateSubmit(e) : handleCreateSubmit(e))
              }
            >
              <div className="tm-modal__body">
                {createMode === 'group' ? (
                  <div className="tm-form-grid">
                    <div className="tm-field-full">
                      <label className="tm-field-label">Group Name *</label>
                      <input
                        className="inp"
                        required
                        placeholder="e.g. Saturday stock audit"
                        value={groupName}
                        onChange={(e) => setGroupName(e.target.value)}
                      />
                    </div>
                    <div className="tm-field-full">
                      <label className="tm-field-label">Group notes (optional)</label>
                      <textarea
                        className="inp"
                        rows={2}
                        value={groupDesc}
                        onChange={(e) => setGroupDesc(e.target.value)}
                        placeholder="Shared context for everyone in this batch..."
                      />
                    </div>
                    <div className="tm-field-full">
                      <div className="tm-group-rows-head">
                        <span className="tm-field-label" style={{ margin: 0 }}>
                          Tasks in group *
                        </span>
                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          onClick={() => setGroupRows((rows) => [...rows, newGroupTaskRow()])}
                        >
                          + Add task row
                        </button>
                      </div>
                      <div className="tm-group-rows">
                        {groupRows.map((row, idx) => (
                          <div key={row.key} className="tm-group-row">
                            <span className="tm-group-row__seq">{idx + 1}</span>
                            <input
                              className="inp"
                              placeholder={`Task ${idx + 1} title`}
                              value={row.title}
                              onChange={(e) =>
                                setGroupRows((rows) =>
                                  rows.map((r) =>
                                    r.key === row.key ? { ...r, title: e.target.value } : r
                                  )
                                )
                              }
                            />
                            <EmployeeSearchPicker
                              employees={employees}
                              value={row.assigneeCode}
                              onChange={(code) =>
                                setGroupRows((rows) =>
                                  rows.map((r) =>
                                    r.key === row.key ? { ...r, assigneeCode: code } : r
                                  )
                                )
                              }
                              placeholder="Assign to…"
                              fullWidth
                              inlineMenu
                            />
                            <select
                              className="sel"
                              value={row.priority}
                              onChange={(e) =>
                                setGroupRows((rows) =>
                                  rows.map((r) =>
                                    r.key === row.key
                                      ? { ...r, priority: e.target.value as TaskPriority }
                                      : r
                                  )
                                )
                              }
                            >
                              {(Object.keys(TASK_PRIORITY_LABELS) as TaskPriority[]).map((p) => (
                                <option key={p} value={p}>
                                  {TASK_PRIORITY_LABELS[p]}
                                </option>
                              ))}
                            </select>
                            {groupRows.length > 2 ? (
                              <button
                                type="button"
                                className="btn btn--ghost btn--xs"
                                aria-label="Remove row"
                                onClick={() =>
                                  setGroupRows((rows) => rows.filter((r) => r.key !== row.key))
                                }
                              >
                                ×
                              </button>
                            ) : (
                              <span style={{ width: 28 }} />
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                    <div className="tm-field-full">
                      <label className="tm-field-label">Shared due date & time</label>
                    <div className="tm-preset-row">
                      <button type="button" className="tm-preset-btn" onClick={() => setFormDueAt(duePresetValue('2h'))}>In 2 hrs</button>
                      <button type="button" className="tm-preset-btn" onClick={() => setFormDueAt(duePresetValue('today6'))}>Today 6 PM</button>
                      <button type="button" className="tm-preset-btn" onClick={() => setFormDueAt(duePresetValue('tmrw12'))}>Tomorrow 12 PM</button>
                      <button type="button" className="tm-preset-btn" onClick={() => setFormDueAt(duePresetValue('tmrw6'))}>Tomorrow 6 PM</button>
                      <button type="button" className="tm-preset-btn" onClick={() => setFormDueAt(duePresetValue('3d'))}>In 3 Days</button>
                    </div>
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
                    <label className={`tm-check-box ${formRequireProof ? 'is-checked' : ''}`}>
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
                ) : (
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
                  <div className="tm-field-full">
                    <label className="tm-field-label">Priority</label>
                    <div className="tm-prio-group">
                      {(['low', 'medium', 'high', 'urgent'] as TaskPriority[]).map((p) => (
                        <button
                          key={p}
                          type="button"
                          className={`tm-prio-btn ${formPriority === p ? `is-active--${p}` : ''}`}
                          onClick={() => setFormPriority(p)}
                        >
                          {TASK_PRIORITY_LABELS[p]}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="tm-field-full">
                    <label className="tm-field-label">Due Date & Time</label>
                    <div className="tm-preset-row">
                      <button type="button" className="tm-preset-btn" onClick={() => setFormDueAt(duePresetValue('2h'))}>In 2 hrs</button>
                      <button type="button" className="tm-preset-btn" onClick={() => setFormDueAt(duePresetValue('today6'))}>Today 6 PM</button>
                      <button type="button" className="tm-preset-btn" onClick={() => setFormDueAt(duePresetValue('tmrw12'))}>Tomorrow 12 PM</button>
                      <button type="button" className="tm-preset-btn" onClick={() => setFormDueAt(duePresetValue('tmrw6'))}>Tomorrow 6 PM</button>
                      <button type="button" className="tm-preset-btn" onClick={() => setFormDueAt(duePresetValue('3d'))}>In 3 Days</button>
                    </div>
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
                    <label className={`tm-check-box ${formRequireProof ? 'is-checked' : ''}`}>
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
                )}
              </div>
              <div className="tm-modal__foot">
                <button type="button" className="btn btn--ghost" onClick={() => setCreateOpen(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn--primary" disabled={saving}>
                  {saving
                    ? 'Creating...'
                    : createMode === 'group'
                      ? 'Create task group'
                      : 'Create Task'}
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
          <div className="tm-overlay" role="dialog" aria-modal="true" aria-label={`Task details ${task.task_no}`} onClick={() => setSelectedTask(null)}>
            <div className="tm-modal tm-modal--wide" onClick={(e) => e.stopPropagation()}>
              <div className="tm-modal__head">
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span className="tm-task-no">{task.task_no}</span>
                    {taskGroupLabel(task) ? (
                      <span className="tm-group-tag tm-group-tag--inline">{taskGroupLabel(task)}</span>
                    ) : null}
                    <span className={`tm-pill tm-pill--${task.status}`}>{TASK_STATUS_LABELS[task.status]}</span>
                    <span className={`tm-pill tm-prio--${task.priority}`}>{TASK_PRIORITY_LABELS[task.priority]}</span>
                    {overdue && <span className="tm-overdue-tag">Overdue</span>}
                  </div>
                  <h2 className="tm-modal__title" style={{ marginTop: 6 }}>{task.title}</h2>
                </div>
                <button type="button" className="btn btn--ghost btn--xs" onClick={() => setSelectedTask(null)}>
                  Close (Esc)
                </button>
              </div>

              <div className="tm-modal__body">
                <TaskWorkflowStepper status={task.status} />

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
                <div className={`tm-section tm-section--proof ${proofMissing && task.status !== 'completed' && task.status !== 'cancelled' ? 'tm-section--proof-missing' : ''}`}>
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
                      {canManage && task.status === 'done_pending_verify' && (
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
                      {canManage && task.status !== 'completed' && (
                        <button
                          type="button"
                          className="btn btn--ghost btn--sm"
                          disabled={saving}
                          onClick={() => {
                            setEditTitle(task.title)
                            setEditPriority(task.priority)
                            setEditDueAt(task.due_at ? toDueInputStr(new Date(task.due_at)) : defaultDueInputValue())
                            setInlineMode(inlineMode === 'edit' ? null : 'edit')
                          }}
                        >
                          Edit Details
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
                          onClick={() => { setInlineMode(inlineMode === 'cancel' ? null : 'cancel'); setActionReason('') }}
                        >
                          Cancel Task
                        </button>
                      )}
                    </div>

                    {proofMissing && task.status !== 'completed' && (
                      <div className="tm-alert-banner">
                        Proof is mandatory for this task. Upload a Photo or PDF above to enable Mark Done / Close.
                      </div>
                    )}

                    {inlineMode === 'edit' && (
                      <div className="tm-inline-box">
                        <div className="tm-field-label">Update Task (Manager)</div>
                        <label className="tm-field-label">Title</label>
                        <input className="inp" value={editTitle} onChange={(e) => setEditTitle(e.target.value)} />
                        <label className="tm-field-label">Priority</label>
                        <div className="tm-actions-row">
                          {(['low', 'medium', 'high', 'urgent'] as TaskPriority[]).map((p) => (
                            <button
                              key={p}
                              type="button"
                              className={`tm-prio-btn ${editPriority === p ? 'is-active' : ''}`}
                              onClick={() => setEditPriority(p)}
                            >
                              {TASK_PRIORITY_LABELS[p]}
                            </button>
                          ))}
                        </div>
                        <label className="tm-field-label">Due Date</label>
                        <input
                          type="datetime-local"
                          className="inp"
                          value={editDueAt}
                          onChange={(e) => setEditDueAt(e.target.value)}
                        />
                        <div className="tm-actions-row" style={{ marginTop: 8 }}>
                          <button type="button" className="btn btn--primary btn--sm" disabled={saving} onClick={() => void handleSaveTaskEdits()}>
                            Save Changes
                          </button>
                          <button type="button" className="btn btn--ghost btn--sm" onClick={() => setInlineMode(null)}>
                            Cancel
                          </button>
                        </div>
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

                    {inlineMode === 'cancel' && (
                      <div className="tm-inline-box tm-inline-box--danger">
                        <label className="tm-field-label" style={{ color: '#991b1b' }}>
                          Confirm Cancel Task (Optional Reason)
                        </label>
                        <input
                          className="inp"
                          placeholder="Reason for cancelling this task..."
                          value={actionReason}
                          onChange={(e) => setActionReason(e.target.value)}
                        />
                        <div className="tm-actions-row">
                          <button
                            type="button"
                            className="btn btn--primary btn--xs"
                            style={{ background: '#dc2626', borderColor: '#dc2626' }}
                            disabled={saving}
                            onClick={() => void handleStatusTransition('cancelled', actionReason.trim() || 'Cancelled by manager')}
                          >
                            Confirm Cancel Task
                          </button>
                          <button type="button" className="btn btn--ghost btn--xs" onClick={() => setInlineMode(null)}>
                            Keep Task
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
