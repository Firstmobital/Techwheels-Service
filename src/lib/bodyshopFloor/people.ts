/**
 * Bodyshop Floor v2 — who can be picked for a job, and the picker's search.
 * Pure module (no React, no Supabase). Owner rule (14 Dec 2026): a job's list shows only staff whose
 * profile (employee_master.role) is for that job; fitting also lists dentors, who do it most of the time.
 */
import { parseBusinessRoles } from '../businessRoles'

export type PickPerson = { employee_code: string; employee_name: string; role: string | null; location?: string | null }

/** Picker keys: a job's worker / helper slot, the floor incharge, EDP. */
export type PickSlot =
  | 'incharge'
  | 'denting:worker' | 'denting:helper'
  | 'painting:worker' | 'painting:helper'
  | 'rubbing:worker'
  | 'fitting:worker' | 'fitting:helper'
  | 'edp:worker'

/** Profiles each slot lists, in the order they are shown (first = the usual one). */
export const SLOT_PROFILES: Record<PickSlot, readonly string[]> = {
  incharge: ['FLOOR_INCHARGE'],
  'denting:worker': ['DENTOR', 'DENTOR_HELPER'],
  'denting:helper': ['DENTOR_HELPER', 'DENTOR'],
  'painting:worker': ['PAINTER', 'PAINTER_HELPER'],
  'painting:helper': ['PAINTER_HELPER', 'PAINTER'],
  'rubbing:worker': ['RUBBING'],
  'fitting:worker': ['TECHNICIAN', 'ELECTRICIAN', 'DENTOR', 'DENTOR_HELPER'],
  // Denter helper on fitting & electrical; others stay under "Show all bodyshop staff"
  'fitting:helper': ['DENTOR_HELPER'],
  // DBL-0304: the floor (QC) incharge enters his own name in EDP before passing QC
  'edp:worker': ['EDP', 'FLOOR_INCHARGE'],
}

export const PROFILE_LABEL: Record<string, string> = {
  FLOOR_INCHARGE: 'Floor incharge',
  DENTOR: 'Dentor',
  DENTOR_HELPER: 'Dentor helper',
  PAINTER: 'Painter',
  PAINTER_HELPER: 'Painter helper',
  RUBBING: 'Rubbing',
  TECHNICIAN: 'Technician',
  ELECTRICIAN: 'Electrician',
  EDP: 'EDP',
}

export type PickGroup<P extends PickPerson> = { label: string; people: P[] }

const byName = <P extends PickPerson>(a: P, b: P) => a.employee_name.localeCompare(b.employee_name)

/**
 * The slot's list, grouped by profile in SLOT_PROFILES order; each person appears once, in the first
 * group their profile matches. `first` (e.g. the denting worker, for fitting) goes on top as "Suggested".
 */
export function pickGroups<P extends PickPerson>(people: readonly P[], slot: PickSlot, first?: string | null): PickGroup<P>[] {
  const profiles = SLOT_PROFILES[slot]
  const seen = new Set<string>()
  const groups: PickGroup<P>[] = []
  const firstCode = (first ?? '').trim().toUpperCase()
  if (firstCode) {
    const p = people.find((e) => e.employee_code.trim().toUpperCase() === firstCode)
    if (p) { groups.push({ label: 'Suggested', people: [p] }); seen.add(p.employee_code) }
  }
  for (const profile of profiles) {
    const list = people
      .filter((e) => !seen.has(e.employee_code) && parseBusinessRoles(e.role).includes(profile))
      .sort(byName)
    list.forEach((e) => seen.add(e.employee_code))
    if (list.length) groups.push({ label: PROFILE_LABEL[profile] ?? profile, people: list })
  }
  return groups
}

/** Everyone else (the "Show all bodyshop staff" fallback), by name. */
export function otherPeople<P extends PickPerson>(people: readonly P[], slot: PickSlot, first?: string | null): P[] {
  const inList = new Set(pickGroups(people, slot, first).flatMap((g) => g.people.map((p) => p.employee_code)))
  return people.filter((e) => !inList.has(e.employee_code)).sort(byName)
}

/** Lower case, letters and digits only: "Bhag Chand" → "bhagchand". */
export function searchKey(text: string | null | undefined): string {
  return String(text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '')
}

/**
 * Search: every typed word must appear in the name (spaces ignored, so "bhagchan" finds "Bhag Chand"),
 * or the text matches the employee code. Empty query matches everyone.
 */
export function matchesPerson(p: PickPerson, query: string): boolean {
  const words = String(query ?? '').toLowerCase().split(/\s+/).map(searchKey).filter(Boolean)
  if (!words.length) return true
  const name = searchKey(p.employee_name)
  const code = searchKey(p.employee_code)
  const whole = words.join('')
  return words.every((w) => name.includes(w)) || name.includes(whole) || code.includes(whole)
}

export function filterGroups<P extends PickPerson>(groups: PickGroup<P>[], query: string): PickGroup<P>[] {
  return groups
    .map((g) => ({ label: g.label, people: g.people.filter((p) => matchesPerson(p, query)) }))
    .filter((g) => g.people.length > 0)
}
