/**
 * Repair Tracker (9 steps) in the app: list and car screen logic.
 * Pure functions only (unit-tested in trackerApp.test.ts). Wording and rules follow the web
 * tracker in src/lib/bodyshopSteps (board.ts, steps.ts) so both show the same thing.
 */
import { INSURANCE_ONLY_STEPS, formatWorkingMinutes, type PaymentType, type StepStatus } from './appSteps'

export const STEP_SHORT: Record<number, string> = {
  1: 'Receive',
  2: 'Estimate',
  3: 'Insurer',
  4: 'Survey',
  5: 'Floor',
  6: 'Re-inspection',
  7: 'Invoice',
  8: 'DO',
  9: 'Deliver',
}

/** Steps this car goes through (cash / FOC skip 3, 4, 6 and 8; unknown counts as insurance, like the database). */
export function stepsFor(paymentType: PaymentType | null | undefined): number[] {
  const all = [1, 2, 3, 4, 5, 6, 7, 8, 9]
  return paymentType === 'cash' || paymentType === 'foc' ? all.filter((s) => !INSURANCE_ONLY_STEPS.includes(s)) : all
}

/** "Step 5 of 9" counts only the steps this car goes through. */
export function stepPosition(step: number, paymentType: PaymentType | null | undefined): { index: number; total: number } {
  const list = stepsFor(paymentType)
  const i = list.indexOf(step)
  return { index: i >= 0 ? i + 1 : step, total: list.length }
}

/** Previous step for this payment type; null at the first one. */
export function previousStep(step: number, paymentType: PaymentType | null | undefined): number | null {
  const list = stepsFor(paymentType).filter((s) => s < step)
  return list.length ? list[list.length - 1] : null
}

/** "RJ60KA2140" → "RJ60 KA 2140"; BH series and odd values stay as typed (upper-case). */
export function formatRegNumber(reg: string | null | undefined): string {
  const raw = String(reg ?? '').trim().toUpperCase()
  const r = raw.replace(/[^A-Z0-9]/g, '')
  if (!r) return '—'
  const m = /^([A-Z]{2})(\d{1,2})([A-Z]{0,3})(\d{1,4})$/.exec(r)
  if (!m) return raw
  return [m[1] + m[2], m[3], m[4]].filter(Boolean).join(' ')
}

/** "JC-MBTPLT-JP1-2627-011077" → "JC 011077". No real job card yet (reg no. as placeholder) → null. */
export function shortJobCard(jc: string | null | undefined, reg?: string | null): string | null {
  const v = String(jc ?? '').trim().toUpperCase()
  if (!v) return null
  const compact = v.replace(/[^A-Z0-9]/g, '')
  const regCompact = String(reg ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (regCompact && compact === regCompact) return null
  if (v === 'PENDING' || v === 'NA' || v === 'N/A') return null
  const m = /-(\d{6})$/.exec(v)
  return m ? `JC ${m[1]}` : v
}

// ── holds ───────────────────────────────────────────────────────────────────
export type HoldCode = 'parts' | 'insurance_approval' | 'customer_approval' | 'surveyor' | 'payment' | 'paint_booth' | 'colour_mismatch' | 'other'

/** Same codes the database accepts (bodyshop_repair_cards_hold_reason_code_chk). */
export const HOLD_OPTIONS: { value: HoldCode; label: string }[] = [
  { value: 'parts', label: 'Waiting for parts' },
  { value: 'insurance_approval', label: 'Waiting for insurance approval' },
  { value: 'customer_approval', label: 'Waiting for customer approval' },
  { value: 'surveyor', label: 'Waiting for surveyor' },
  { value: 'payment', label: 'Waiting for payment' },
  { value: 'paint_booth', label: 'Paint booth not free' },
  { value: 'colour_mismatch', label: 'Colour not matching' },
  { value: 'other', label: 'Other' },
]

/** "Parts (bracket L)" — short hold reason for a chip line. */
export function holdText(code: string | null | undefined, note?: string | null): string | null {
  if (!code) return null
  const opt = HOLD_OPTIONS.find((o) => o.value === code)
  const base = (opt?.label ?? code).replace(/^Waiting for /, '')
  const label = base.charAt(0).toUpperCase() + base.slice(1)
  const n = String(note ?? '').trim()
  return n ? `${label} (${n})` : label
}

// ── cards on the list ──────────────────────────────────────────────────────
export type MissingLabel = { key: string; label: string }

export type TrackerCard = {
  id: number
  regNumber: string | null
  jobCardNo: string | null
  customerName: string | null
  saName: string | null
  saCode: string | null
  step: number
  paymentType: PaymentType | null
  /** null when the step board is not known (9-step update not installed). */
  status: StepStatus | null
  usedMinutes: number | null
  limitMinutes: number | null
  missing: MissingLabel[] | null
  holdCode: string | null
  holdNote: string | null
  floor: string | null
  promisedAt: string | null
}

export type ChipTone = 'late' | 'warn' | 'ok' | 'info' | 'muted'

/** On hold wins (its clock is paused), then overdue / due soon, then on time. */
export function trackerChip(c: Pick<TrackerCard, 'status' | 'holdCode' | 'missing'>): { label: string; tone: ChipTone } {
  if (c.holdCode) return { label: 'On hold', tone: 'muted' }
  if (c.status === 'overdue') return { label: 'Overdue', tone: 'late' }
  if (c.status === 'due_soon') return { label: 'Due soon', tone: 'warn' }
  if (c.missing && c.missing.length === 0) return { label: 'Ready to move', tone: 'info' }
  return { label: 'On time', tone: 'ok' }
}

function lc(label: string): string {
  return /^[A-Z]{2,}/.test(label) ? label : label.charAt(0).toLowerCase() + label.slice(1)
}

/** One plain line under the step: hold reason, or what is next / missing (same wording as the web board). */
export function nextLine(c: Pick<TrackerCard, 'step' | 'missing' | 'holdCode' | 'holdNote' | 'floor'>): string {
  const hold = holdText(c.holdCode, c.holdNote)
  if (hold) return `On hold: ${hold}`
  const prefix = c.step === 5 && c.floor ? `${c.floor} · ` : ''
  if (c.missing === null) return prefix.replace(/ · $/, '')
  if (c.missing.length === 0) return `${prefix}Ready to move on`
  if (c.missing.length === 1) return `${prefix}Next: ${lc(c.missing[0].label)}`
  const shown = c.missing.slice(0, 2).map((m) => lc(m.label)).join(', ')
  const more = c.missing.length > 2 ? ` +${c.missing.length - 2} more` : ''
  return `${prefix}Missing: ${shown}${more}`
}

/** "3h 10m of 4h" on the step clock; null when unknown. */
export function clockText(used: number | null | undefined, limit: number | null | undefined, dayMinutes = 600): string | null {
  if (used == null || limit == null) return null
  return `${formatWorkingMinutes(used, dayMinutes)} of ${formatWorkingMinutes(limit, dayMinutes)}`
}

export type TrackerView = 'mine' | 'overdue' | 'hold' | 'all'

export type TrackerFilter = {
  view: TrackerView
  /** null = all steps */
  step: number | null
  query: string
  /** employee codes linked to the signed-in user (sa_employee_code on the card) */
  myCodes: ReadonlySet<string>
}

function norm(s: string | null | undefined): string {
  return String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
}

export function isMine(c: Pick<TrackerCard, 'saCode'>, myCodes: ReadonlySet<string>): boolean {
  const code = String(c.saCode ?? '').trim().toUpperCase()
  return !!code && myCodes.has(code)
}

function matchesQuery(c: TrackerCard, q: string): boolean {
  const t = q.trim()
  if (!t) return true
  const n = norm(t)
  if (n && (norm(c.regNumber).includes(n) || norm(c.jobCardNo).includes(n))) return true
  const words = t.toLowerCase()
  return [c.customerName, c.saName].some((v) => String(v ?? '').toLowerCase().includes(words))
}

/** Everything except the step filter (the step chips show counts for this set). */
export function filterByView(cards: TrackerCard[], f: Omit<TrackerFilter, 'step'>): TrackerCard[] {
  return cards.filter((c) => {
    if (!matchesQuery(c, f.query)) return false
    if (f.view === 'mine') return isMine(c, f.myCodes)
    if (f.view === 'overdue') return c.status === 'overdue' && !c.holdCode
    if (f.view === 'hold') return !!c.holdCode
    return true
  })
}

const RANK: Record<StepStatus, number> = { overdue: 0, due_soon: 1, on_time: 2 }

/** Overdue first, then due soon, then on time, holds last; inside each, most time used first. */
export function compareTrackerCards(a: TrackerCard, b: TrackerCard): number {
  const ra = a.holdCode ? 4 : a.status ? RANK[a.status] : 3
  const rb = b.holdCode ? 4 : b.status ? RANK[b.status] : 3
  if (ra !== rb) return ra - rb
  return (b.usedMinutes ?? 0) - (a.usedMinutes ?? 0)
}

export function applyTrackerFilter(cards: TrackerCard[], f: TrackerFilter): TrackerCard[] {
  return filterByView(cards, f)
    .filter((c) => f.step == null || c.step === f.step)
    .sort(compareTrackerCards)
}

export function viewCounts(cards: TrackerCard[], myCodes: ReadonlySet<string>): Record<TrackerView, number> {
  return {
    mine: cards.filter((c) => isMine(c, myCodes)).length,
    overdue: cards.filter((c) => c.status === 'overdue' && !c.holdCode).length,
    hold: cards.filter((c) => !!c.holdCode).length,
    all: cards.length,
  }
}

export function stepCounts(cards: TrackerCard[]): Record<number, number> {
  const out: Record<number, number> = {}
  for (const c of cards) out[c.step] = (out[c.step] ?? 0) + 1
  return out
}

// ── car screen ──────────────────────────────────────────────────────────────
export type ChecklistLike = { key: string; label: string; done: boolean; auto: boolean }

/** Items left; a car can move on when this is empty (the database checks again on move). */
export function itemsLeft<T extends ChecklistLike>(items: T[]): T[] {
  return items.filter((i) => !i.done)
}

/** "Left: customer approval, estimate uploaded" for the footer. */
export function leftLine(items: ChecklistLike[]): string {
  const left = itemsLeft(items)
  if (!left.length) return 'Everything is done. You can move the car on.'
  return `Left: ${left.map((i) => lc(i.label)).join(', ')}`
}

export type StepMoveLike = {
  from_step: number | null
  to_step: number
  direction: 'forward' | 'back' | 'initial'
  reason: string | null
  source: string
}

const SOURCE_LABEL: Record<string, string> = { app: 'app', web: 'web', automation: 'automatic', system: 'system', migration: 'setup' }

/** "Step 2 → 3 · app" / "Back to step 4: survey redone · web" — one history line. */
export function moveLine(m: StepMoveLike): string {
  const src = SOURCE_LABEL[m.source] ?? m.source
  if (m.direction === 'initial' || m.from_step == null) return `Started at step ${m.to_step} · ${src}`
  if (m.direction === 'back') {
    const why = String(m.reason ?? '').trim()
    return `Back to step ${m.to_step}${why ? `: ${why}` : ''} · ${src}`
  }
  return `Step ${m.from_step} → ${m.to_step} (${STEP_SHORT[m.to_step] ?? ''}) · ${src}`
}

/** Labels for floor work photo groups. */
export const FLOOR_ROLE_LABEL: Record<string, string> = {
  DENTOR: 'Denting',
  DENTOR_HELPER: 'Denting',
  PAINTER: 'Painting',
  PAINTER_HELPER: 'Painting',
  TECHNICIAN: 'Fitting',
  FITTING_HELPER: 'Fitting',
  ELECTRICIAN: 'Electrical',
  RUBBING: 'Rubbing',
  DET: 'Detailing',
}

export function photoStageLabel(kind: 'receive' | 'floor', floorRole?: string | null): string {
  if (kind === 'receive') return 'Receive'
  const r = String(floorRole ?? '').trim().toUpperCase()
  return FLOOR_ROLE_LABEL[r] ?? 'Floor'
}

/** Back needs a real reason (the database stores it on the move). */
export function backReasonOk(reason: string): boolean {
  return reason.trim().length >= 5
}
