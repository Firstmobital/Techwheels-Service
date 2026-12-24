import { supabase } from './supabase'

export type AppliedAutoOpsBucket = {
  count: number
  amount_inr: number
}

export type AppliedAutoOpsNine = {
  evidence_received: AppliedAutoOpsBucket
  newly_applied: AppliedAutoOpsBucket
  previously_applied: AppliedAutoOpsBucket
  revised: AppliedAutoOpsBucket
  historical_backlog: AppliedAutoOpsBucket
  duplicate: AppliedAutoOpsBucket
  unmatched: AppliedAutoOpsBucket
  blocked: AppliedAutoOpsBucket
  eligible_unapplied: AppliedAutoOpsBucket
  financial_update: AppliedAutoOpsBucket
}

export type AppliedAutoOpsDetailRow = {
  bucket: string
  lane: string
  match_key: string | null
  repair_card_id: number | null
  job_card_no: string | null
  reg_number: string | null
  claim_norm: string | null
  insurer: string | null
  amount_inr: number | null
  status: string | null
  confidence: number | null
  source_event_id: string | null
  email_subject: string | null
  gmail_references: string | null
}

export type AppliedAutoOperationsReport = {
  hours: number
  window_from: string
  window_from_ist: string
  audited_at_ist: string
  tracking_since: string
  cumulative_kpi: { do_cards: number; advice_cards: number; invoice_cards: number }
  ingest: { operational_events: number; distinct_emails: number }
  do: AppliedAutoOpsNine
  advice: AppliedAutoOpsNine
  verification: {
    deferred_queue_pending: number
    post_missing_eligible: number
    do_capture_missing: number
    sync_revision: string
  }
  details: AppliedAutoOpsDetailRow[]
}

export type AppliedAutoOpsHours = 5 | 24 | 48

export const APPLIED_AUTO_OPS_METRICS: { id: keyof AppliedAutoOpsNine; label: string }[] = [
  { id: 'evidence_received', label: 'Evidence received' },
  { id: 'newly_applied', label: 'Newly applied (first KPI, verified)' },
  { id: 'previously_applied', label: 'Previously applied' },
  { id: 'revised', label: 'Revised' },
  { id: 'historical_backlog', label: 'Historical backlog processed' },
  { id: 'duplicate', label: 'Duplicate (blocked)' },
  { id: 'unmatched', label: 'Unmatched (null key)' },
  { id: 'blocked', label: 'Blocked (identity / contradiction)' },
  { id: 'eligible_unapplied', label: 'Eligible — awaiting auto-reconcile' },
]

/** Detail-only bucket from ops RPC (not a nine-metric KPI row). */
export const APPLIED_AUTO_OPS_DETAIL_ONLY_BUCKETS = ['already_aligned'] as const

function num(v: unknown): number {
  if (v == null) return 0
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

function bucket(raw: unknown): AppliedAutoOpsBucket {
  const o = (raw ?? {}) as Record<string, unknown>
  return { count: Math.round(num(o.count)), amount_inr: num(o.amount_inr) }
}

function nineLane(raw: unknown): AppliedAutoOpsNine {
  const o = (raw ?? {}) as Record<string, unknown>
  const pick = (k: keyof AppliedAutoOpsNine) => bucket(o[k])
  return {
    evidence_received: pick('evidence_received'),
    newly_applied: pick('newly_applied'),
    previously_applied: pick('previously_applied'),
    revised: pick('revised'),
    historical_backlog: pick('historical_backlog'),
    duplicate: pick('duplicate'),
    unmatched: pick('unmatched'),
    blocked: pick('blocked'),
    eligible_unapplied: pick('eligible_unapplied'),
    financial_update: pick('financial_update'),
  }
}

function formatSupabaseRpcError(error: unknown): string {
  if (error && typeof error === 'object') {
    const e = error as { message?: string; code?: string; details?: string; hint?: string }
    const parts = [e.message, e.details, e.hint, e.code].filter(
      (p) => typeof p === 'string' && p.trim().length > 0,
    )
    if (parts.length > 0) return parts.join(' — ')
  }
  return error instanceof Error ? error.message : String(error)
}

export async function fetchAppliedAutoOperations(
  hours: AppliedAutoOpsHours,
): Promise<AppliedAutoOperationsReport> {
  const { data, error } = await supabase.rpc('list_bodyshop_applied_auto_operations', {
    p_hours: hours,
  })
  if (error) {
    const msg = formatSupabaseRpcError(error)
    if (msg.toLowerCase().includes('permission denied')) {
      throw new Error('Admin access required for Applied Auto operations drill-down.')
    }
    throw new Error(msg)
  }
  const r = data as Record<string, unknown>
  const ck = (r.cumulative_kpi ?? {}) as Record<string, unknown>
  const ing = (r.ingest ?? {}) as Record<string, unknown>
  const ver = (r.verification ?? {}) as Record<string, unknown>
  return {
    hours: Math.round(num(r.hours)) || hours,
    window_from: String(r.window_from ?? ''),
    window_from_ist: String(r.window_from_ist ?? ''),
    audited_at_ist: String(r.audited_at_ist ?? ''),
    tracking_since: String(r.tracking_since ?? '2026-12-07'),
    cumulative_kpi: {
      do_cards: Math.round(num(ck.do_cards)),
      advice_cards: Math.round(num(ck.advice_cards)),
      invoice_cards: Math.round(num(ck.invoice_cards)),
    },
    ingest: {
      operational_events: Math.round(num(ing.operational_events)),
      distinct_emails: Math.round(num(ing.distinct_emails)),
    },
    do: nineLane(r.do),
    advice: nineLane(r.advice),
    verification: {
      deferred_queue_pending: Math.round(num(ver.deferred_queue_pending)),
      post_missing_eligible: Math.round(num(ver.post_missing_eligible)),
      do_capture_missing: Math.round(num(ver.do_capture_missing)),
      sync_revision: String(ver.sync_revision ?? ''),
    },
    details: Array.isArray(r.details) ? (r.details as AppliedAutoOpsDetailRow[]) : [],
  }
}

export function inr(n: number, compact = false): string {
  if (!Number.isFinite(n)) return '—'
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: compact ? 0 : 2,
  }).format(n)
}