import type { StaffOption } from '../api/cashBook'
import { formatInr } from './core'

export function normalizeStaffCode(code: string): string {
  return code.trim().toUpperCase()
}

export function staffOptionLabel(o: StaffOption): string {
  const bits = [`${o.employee_name} · ${o.employee_code}`]
  if (!o.same_branch) bits.push(o.location ?? 'other branch')
  if (o.outstanding > 0) bits.push(`advance ${formatInr(o.outstanding)}`)
  return bits.join(' · ')
}

/** Search by employee name or code (case-insensitive). */
export function filterStaffOptions(options: StaffOption[], query: string, limit = 30): StaffOption[] {
  const s = query.trim().toLowerCase()
  const list = s
    ? options.filter((o) => `${o.employee_name} ${o.employee_code}`.toLowerCase().includes(s))
    : options
  return list.slice(0, limit)
}

export function findStaffOption(options: StaffOption[], code: string): StaffOption | undefined {
  const want = normalizeStaffCode(code)
  if (!want) return undefined
  return options.find((o) => normalizeStaffCode(o.employee_code) === want)
}