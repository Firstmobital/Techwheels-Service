import { supabase } from './supabase'
import { claimNormFromMatchKey } from './bodyshopRecoveryPreviewAppliedAutoProvenance'
import {
  fmtMailboxReceivedLabel,
  resolveMailboxEmailTouch,
} from './insuranceReconEmailReceived'

export type AppliedAutoAdviceHistoryEntry = {
  event_id: number
  source_event_id: string
  net_inr: number | null
  gst_inr: number | null
  tds_inr: number | null
  utr: string | null
  mail_label: string
  mail_unverified: boolean
  apply_label: string | null
  apply_unverified: boolean
}

export type AppliedAutoAdviceHistoryBundle = {
  match_key: string
  entries: AppliedAutoAdviceHistoryEntry[]
  ledger_note: string | null
}

type ReconEventRow = {
  id: number
  source_event_id: string
  net_inr: number | null
  gst_inr: number | null
  tds_inr: number | null
  utr: string | null
  source_email_received_at: string | null
  email_received_precision: string | null
  email_date_ist: string | null
  ingested_at: string | null
}

type LedgerRow = {
  created_at: string
  amount: number
  line_type: string
  import_row_token: string | null
  remarks: string | null
  is_reversed: boolean
}

function fmtApplyIso(iso: string): string {
  return new Date(iso).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  })
}

function mailLabelFromEvent(e: ReconEventRow): { label: string; unverified: boolean } {
  const touch = resolveMailboxEmailTouch({
    received_at: e.source_email_received_at,
    precision: e.email_received_precision,
    received_date_ist: e.email_date_ist,
  })
  if (touch.received_at || touch.received_date_ist) {
    return { label: fmtMailboxReceivedLabel(touch), unverified: false }
  }
  return { label: 'Unverified', unverified: true }
}

function claimInImportToken(token: string | null | undefined, claimNorm: string | null): boolean {
  if (!token || !claimNorm) return false
  const t = token.toUpperCase().replace(/[^0-9A-Z]/g, '')
  const c = claimNorm.toUpperCase().replace(/[^0-9A-Z]/g, '')
  return t.includes(c)
}

function groupLedgerBatches(lines: LedgerRow[]): { created_at: string; total: number; lines: LedgerRow[] }[] {
  const byTs = new Map<string, LedgerRow[]>()
  for (const l of lines) {
    if (l.is_reversed || l.line_type === 'reversal') continue
    if (!l.import_row_token?.includes('ins-recon')) continue
    const key = l.created_at
    const arr = byTs.get(key) ?? []
    arr.push(l)
    byTs.set(key, arr)
  }
  return [...byTs.entries()]
    .map(([created_at, batch]) => ({
      created_at,
      lines: batch,
      total: batch.reduce((s, x) => s + (Number(x.amount) || 0), 0),
    }))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
}

function round2(n: number) {
  return Math.round(n * 100) / 100
}

/** Ledger apply time only when claim token + amount fingerprint matches one advisory (deterministic). */
function linkApplyToEvent(
  event: ReconEventRow,
  batches: { created_at: string; total: number; lines: LedgerRow[] }[],
  claimNorm: string | null,
): { label: string | null; unverified: boolean } {
  const target = round2(Number(event.net_inr) || 0)
  if (target <= 0) return { label: null, unverified: true }
  const matches = batches.filter((b) => {
    if (!b.lines.every((l) => claimInImportToken(l.import_row_token, claimNorm))) return false
    return Math.abs(b.total - target) < 0.02
  })
  if (matches.length === 1) {
    return { label: `${fmtApplyIso(matches[0]!.created_at)} IST`, unverified: false }
  }
  return { label: null, unverified: true }
}

export async function fetchAppliedAutoAdviceHistory(
  repairCardId: number,
  matchKey: string,
): Promise<AppliedAutoAdviceHistoryBundle | null> {
  if (!matchKey.trim()) return null
  const claimNorm = claimNormFromMatchKey(matchKey)

  const { data: evData, error: evErr } = await supabase
    .from('insurance_recon_events')
    .select(
      'id, source_event_id, net_inr, gst_inr, tds_inr, utr, source_email_received_at, email_received_precision, email_date_ist, ingested_at',
    )
    .eq('match_key', matchKey)
    .eq('event_type', 'payment_advisory')
    .eq('excluded_from_post', false)
    .eq('effective_status', 'active')
    .order('ingested_at', { ascending: true })
  if (evErr) throw evErr

  const { data: lineData, error: lineErr } = await supabase
    .from('bodyshop_settlement_lines')
    .select('created_at, amount, line_type, import_row_token, remarks, is_reversed')
    .eq('repair_card_id', repairCardId)
    .eq('party', 'insurance')
  if (lineErr) throw lineErr

  const events = (evData ?? []) as ReconEventRow[]
  const batches = groupLedgerBatches((lineData ?? []) as LedgerRow[])

  const entries: AppliedAutoAdviceHistoryEntry[] = events.map((e) => {
    const mail = mailLabelFromEvent(e)
    const apply = linkApplyToEvent(e, batches, claimNorm)
    return {
      event_id: e.id,
      source_event_id: e.source_event_id,
      net_inr: e.net_inr != null ? Number(e.net_inr) : null,
      gst_inr: e.gst_inr != null ? Number(e.gst_inr) : null,
      tds_inr: e.tds_inr != null ? Number(e.tds_inr) : null,
      utr: e.utr,
      mail_label: mail.label,
      mail_unverified: mail.unverified,
      apply_label: apply.label,
      apply_unverified: apply.unverified,
    }
  })

  let ledger_note: string | null = null
  if (entries.length > 1 && entries.some((e) => e.apply_unverified)) {
    ledger_note =
      'Multiple advisories on this claim. Apply times shown only where a single ledger batch matches that advisory net amount and claim token.'
  }

  return { match_key: matchKey, entries, ledger_note }
}