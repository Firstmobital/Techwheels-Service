import type { StaffTask } from './api/tasks'

export type TaskPeriodField = 'created_at' | 'updated_at' | 'due_at' | 'closed_at'

export type TaskDateRangePreset = 'all' | 'this-month' | 'last-month' | 'last-7' | 'last-30' | 'custom'

export const TASK_PERIOD_FIELD_LABELS: Record<TaskPeriodField, string> = {
  created_at: 'Created',
  updated_at: 'Activity',
  due_at: 'Due',
  closed_at: 'Closed',
}

function toIstDay(d: Date): string {
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
}

export function taskPeriodRangeFromPreset(
  preset: TaskDateRangePreset,
  customFrom: string,
  customTo: string,
): { from: string; to: string } {
  const now = new Date()
  const today = toIstDay(now)
  if (preset === 'all') return { from: '', to: '' }
  if (preset === 'custom') return { from: customFrom.trim(), to: customTo.trim() }
  if (preset === 'this-month') {
    const y = today.slice(0, 4)
    const m = today.slice(5, 7)
    const lastDay = new Date(Number(y), Number(m), 0).getDate()
    return { from: `${y}-${m}-01`, to: `${y}-${m}-${String(lastDay).padStart(2, '0')}` }
  }
  if (preset === 'last-month') {
    const d = new Date(now.getFullYear(), now.getMonth() - 1, 1)
    const y = toIstDay(d).slice(0, 4)
    const mo = toIstDay(d).slice(5, 7)
    const lastDay = new Date(Number(y), Number(mo), 0).getDate()
    return { from: `${y}-${mo}-01`, to: `${y}-${mo}-${String(lastDay).padStart(2, '0')}` }
  }
  if (preset === 'last-7') {
    const d = new Date(now)
    d.setDate(d.getDate() - 6)
    return { from: toIstDay(d), to: today }
  }
  const d = new Date(now)
  d.setDate(d.getDate() - 29)
  return { from: toIstDay(d), to: today }
}

function taskIstDay(iso: string | null | undefined): string | null {
  if (!iso) return null
  const ms = new Date(iso).getTime()
  if (!Number.isFinite(ms)) return null
  return new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
}

export function taskMatchesPeriod(
  task: Pick<StaffTask, TaskPeriodField>,
  range: { from: string; to: string },
  field: TaskPeriodField,
): boolean {
  if (!range.from && !range.to) return true
  const day = taskIstDay(task[field])
  if (!day) return false
  if (range.from && day < range.from) return false
  if (range.to && day > range.to) return false
  return true
}