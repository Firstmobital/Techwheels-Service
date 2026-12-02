import type { DateRange } from '../components/DateRangeFilter'
import type { TaskPeriodField } from './taskPeriodFilter'

const STORAGE_KEY = 'tw.task_management.ui.v1'

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

const PERIOD_FIELDS = new Set<TaskPeriodField>(['created_at', 'updated_at', 'due_at', 'closed_at'])

export type TaskManagementUiSnapshot = {
  dateRange: DateRange
  periodField: TaskPeriodField
}

function normDate(v: unknown): string {
  const s = String(v ?? '').trim()
  return ISO_DATE.test(s) ? s : ''
}

function normRange(raw: unknown): DateRange | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as { from?: unknown; to?: unknown }
  const from = normDate(o.from)
  const to = normDate(o.to)
  if (!from && !to) return { from: '', to: '' }
  if (from && to && from > to) return { from: to, to: from }
  return { from, to }
}

export function loadTaskManagementUiSnapshot(): Partial<TaskManagementUiSnapshot> | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (parsed.v !== 1) return null

    const out: Partial<TaskManagementUiSnapshot> = {}
    const dateRange = normRange(parsed.dateRange)
    if (dateRange) out.dateRange = dateRange
    const field = String(parsed.periodField ?? '').trim() as TaskPeriodField
    if (PERIOD_FIELDS.has(field)) out.periodField = field
    return out
  } catch {
    return null
  }
}

export function saveTaskManagementUiSnapshot(snapshot: TaskManagementUiSnapshot): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        v: 1,
        dateRange: snapshot.dateRange,
        periodField: snapshot.periodField,
      }),
    )
  } catch {
    // ignore quota / private mode
  }
}