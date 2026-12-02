import type { DateRange } from '../../components/DateRangeFilter'
import { supabase } from '../supabase'

export interface StaffTaskDailyPoint {
  day: string
  label: string
  completed: number
  submitted: number
  created: number
}

export interface StaffTaskEmployeeStat {
  employee_code: string
  employee_name: string
  completed: number
  avg_hours_to_close: number
  avg_hours_to_done: number
  open_tasks: number
}

export interface StaffTaskRecentCompletion {
  task_no: string
  title: string
  employee_name: string
  employee_code: string
  hours_to_done: number
  hours_to_close: number | null
  completed_at: string | null
  done_at: string | null
}

export interface StaffTaskAnalyticsReport {
  from: string
  to: string
  summary: {
    completed: number
    submitted_for_verify: number
    created: number
    avg_hours_to_done: number
    avg_hours_to_close: number
  }
  daily: StaffTaskDailyPoint[]
  by_employee: StaffTaskEmployeeStat[]
  recent: StaffTaskRecentCompletion[]
}

function toIso(v: Date): string {
  return v.toISOString()
}

export function defaultTaskAnalyticsRange(): { from: Date; to: Date } {
  const to = new Date()
  const from = new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000)
  return { from, to }
}

function toIstDateInput(d: Date): string {
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
}

/** Map list Period filter to report RPC dates (defaults when range is open-ended or All). */
export function taskAnalyticsDatesFromRange(range?: DateRange | null): { from: string; to: string } {
  const def = defaultTaskAnalyticsRange()
  const fallbackFrom = toIstDateInput(def.from)
  const fallbackTo = toIstDateInput(def.to)
  if (!range || (!range.from && !range.to)) {
    return { from: fallbackFrom, to: fallbackTo }
  }
  return {
    from: range.from || fallbackFrom,
    to: range.to || fallbackTo,
  }
}

export async function fetchStaffTaskAnalyticsReport(
  from?: Date | null,
  to?: Date | null,
): Promise<StaffTaskAnalyticsReport> {
  const range = defaultTaskAnalyticsRange()
  const { data, error } = await supabase.rpc('staff_task_analytics_report', {
    p_from: toIso(from ?? range.from),
    p_to: toIso(to ?? range.to),
  })
  if (error) throw new Error(error.message)

  const payload = (data ?? {}) as Record<string, unknown>
  const summary = (payload.summary ?? {}) as Record<string, unknown>

  return {
    from: String(payload.from ?? ''),
    to: String(payload.to ?? ''),
    summary: {
      completed: Number(summary.completed ?? 0),
      submitted_for_verify: Number(summary.submitted_for_verify ?? 0),
      created: Number(summary.created ?? 0),
      avg_hours_to_done: Number(summary.avg_hours_to_done ?? 0),
      avg_hours_to_close: Number(summary.avg_hours_to_close ?? 0),
    },
    daily: Array.isArray(payload.daily) ? (payload.daily as StaffTaskDailyPoint[]) : [],
    by_employee: Array.isArray(payload.by_employee) ? (payload.by_employee as StaffTaskEmployeeStat[]) : [],
    recent: Array.isArray(payload.recent) ? (payload.recent as StaffTaskRecentCompletion[]) : [],
  }
}