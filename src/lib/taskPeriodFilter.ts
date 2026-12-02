import type { DateRange } from '../components/DateRangeFilter'
import type { StaffTask } from './api/tasks'

export type TaskPeriodField = 'created_at' | 'updated_at' | 'due_at' | 'closed_at'

export const TASK_PERIOD_FIELD_LABELS: Record<TaskPeriodField, string> = {
  created_at: 'Created',
  updated_at: 'Last activity',
  due_at: 'Due date',
  closed_at: 'Closed',
}

function taskIstDay(iso: string | null | undefined): string | null {
  if (!iso) return null
  const ms = new Date(iso).getTime()
  if (!Number.isFinite(ms)) return null
  return new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
}

export function taskMatchesPeriod(
  task: Pick<StaffTask, TaskPeriodField>,
  range: DateRange,
  field: TaskPeriodField,
): boolean {
  if (!range.from && !range.to) return true
  const day = taskIstDay(task[field])
  if (!day) return false
  if (range.from && day < range.from) return false
  if (range.to && day > range.to) return false
  return true
}

export function formatTaskPeriodLabel(range: DateRange): string {
  if (!range.from && !range.to) return 'All dates'
  if (range.from && range.to) return `${range.from} → ${range.to}`
  if (range.from) return `From ${range.from}`
  return `Until ${range.to}`
}