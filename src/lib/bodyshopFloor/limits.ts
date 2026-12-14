// DBL-0228: floor car limits (most active cars a worker can hold at once). The database enforces them.
import type { FloorWorkLimits } from '../api/bodyshopFloor'
import type { TeamRole } from './team'

/** Text box value → limit: '' = no limit, 1–20 = a limit, anything else = invalid (undefined). */
export function parseLimit(text: string): number | null | undefined {
  const t = text.trim()
  if (!t) return null
  const n = Number(t)
  return Number.isInteger(n) && n >= 1 && n <= 20 ? n : undefined
}

/** The limit that applies to a worker on this job: their own number, else the job's number. */
export function limitFor(limits: FloorWorkLimits | null, code: string, role: TeamRole): { max: number; own: boolean } | null {
  if (!limits) return null
  const own = limits.people[code.toUpperCase()]
  if (own != null) return { max: own, own: true }
  const r = limits.roles[role]
  return r != null ? { max: r, own: false } : null
}
