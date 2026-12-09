import type { FloorActivityEpisode, Visit } from '../types'

export function getCutoffIso(reportingDate: string): string {
  return `${reportingDate}T18:30:00+05:30`
}

export function reportingDateFromCutoff(cutoffIso: string): string {
  return cutoffIso.slice(0, 10)
}

function hoursBetween(startIso: string, endIso: string): number {
  return Math.round(((new Date(endIso).getTime() - new Date(startIso).getTime()) / 3_600_000) * 10) / 10
}

export function workshopAgeHrs(visit: Visit, cutoffIso: string): number {
  const end = visit.physicalPresent ? cutoffIso : (visit.deliveredAt ?? cutoffIso)
  return hoursBetween(visit.receivedAt, end)
}

export function activityAgeHrs(ep: FloorActivityEpisode, cutoffIso: string): number {
  const end = ep.endAt ?? cutoffIso
  return hoursBetween(ep.startAt, end)
}

export function isActivityOverdue(ep: FloorActivityEpisode, cutoffIso: string): boolean {
  if (ep.status === 'completed') return false
  return activityAgeHrs(ep, cutoffIso) > ep.targetHours
}

export function todayIstYmd(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
}

/** Calendar date in Asia/Kolkata for an ISO timestamp or `YYYY-MM-DD`. */
export function istYmd(iso: string | null | undefined): string {
  if (!iso) return ''
  const s = String(iso)
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  const t = Date.parse(s)
  if (!Number.isFinite(t)) return ''
  return new Date(t).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
}