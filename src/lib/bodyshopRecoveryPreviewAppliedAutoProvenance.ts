import type { InsuranceReconGapRow } from './insuranceReconAudit'
import { normalizeInsuranceClaimNoForRecon } from './insuranceReconAudit'
import type { BodyshopAutoApplyEvent } from './bodyshopRecoveryPreviewAppliedAuto'
import { resolveMailboxEmailTouch } from './insuranceReconEmailReceived'

export type AutoApplyEvidenceJson = {
  match_key?: string | null
  import_row_token?: string | null
  last_component?: string | null
}

export function parseAutoApplyEvidence(evidence: unknown): AutoApplyEvidenceJson {
  if (!evidence || typeof evidence !== 'object') return {}
  const o = evidence as Record<string, unknown>
  return {
    match_key: o.match_key != null ? String(o.match_key) : null,
    import_row_token: o.import_row_token != null ? String(o.import_row_token) : null,
    last_component: o.last_component != null ? String(o.last_component) : null,
  }
}

export function claimNormFromMatchKey(matchKey: string | null | undefined): string | null {
  if (!matchKey || !matchKey.includes('|')) return null
  const claim = matchKey.split('|').slice(1).join('|')
  const n = normalizeInsuranceClaimNoForRecon(claim)
  return n || null
}

export function displayClaimNo(
  matchKey: string | null | undefined,
  gap: InsuranceReconGapRow | undefined,
  cardClaimIntimation: string | null | undefined,
): string {
  const fromKey = claimNormFromMatchKey(matchKey)
  if (fromKey) return fromKey
  const card = normalizeInsuranceClaimNoForRecon(gap?.claim_raw ?? cardClaimIntimation)
  if (card) return card
  return '—'
}

export function gapByMatchKey(mailboxRows: InsuranceReconGapRow[]): Map<string, InsuranceReconGapRow> {
  const map = new Map<string, InsuranceReconGapRow>()
  for (const row of mailboxRows) {
    const k = row.match_key?.trim()
    if (!k) continue
    if (!map.has(k)) map.set(k, row)
  }
  return map
}

export function uniqueMatchKeysForRepairCard(
  repairCardId: number,
  mailboxRows: InsuranceReconGapRow[],
): string[] {
  const keys = new Set<string>()
  for (const row of mailboxRows) {
    if (row.repair_card_id === repairCardId && row.match_key?.trim()) {
      keys.add(row.match_key.trim())
    }
  }
  return [...keys]
}

/** Deterministic match_key only — no amount or richness fallback (DBL-0251). */
export function resolveAutoApplyMatchKey(input: {
  event: Pick<BodyshopAutoApplyEvent, 'apply_category' | 'evidence'>
  repair_card_id: number
  mailboxRows: InsuranceReconGapRow[]
}): string | null {
  const ev = parseAutoApplyEvidence(input.event.evidence)
  const explicit = ev.match_key?.trim()
  if (explicit) return explicit
  if (input.event.apply_category === 'advice') return null
  const keys = uniqueMatchKeysForRepairCard(input.repair_card_id, input.mailboxRows)
  return keys.length === 1 ? keys[0]! : null
}

export function linkedGapForAutoApply(input: {
  matchKey: string | null
  gapByKey: Map<string, InsuranceReconGapRow>
}): InsuranceReconGapRow | undefined {
  if (!input.matchKey) return undefined
  return input.gapByKey.get(input.matchKey)
}

export function mailboxTouchFromLinkedGap(gap: InsuranceReconGapRow | undefined, lane: 'do' | 'advice') {
  if (!gap) {
    return {
      mailbox_touch_at: null as string | null,
      mailbox_touch_precision: null as string | null,
      mailbox_touch_date_ist: null as string | null,
    }
  }
  const received_at = lane === 'do' ? gap.do_mail_received_at : gap.advice_mail_received_at
  const precision = lane === 'do' ? gap.do_mail_received_precision : gap.advice_mail_received_precision
  const received_date_ist =
    lane === 'do' ? gap.do_mail_received_date_ist : gap.advice_mail_received_date_ist
  const touch = resolveMailboxEmailTouch({
    received_at,
    precision,
    received_date_ist,
    operational_ingest_at: null,
  })
  return {
    mailbox_touch_at: touch.received_at,
    mailbox_touch_precision: touch.precision,
    mailbox_touch_date_ist: touch.received_date_ist,
  }
}

export const APPLIED_AUTO_MAIL_UNVERIFIED = 'Unverified'

export function fmtAppliedAutoMailOrUnverified(
  touch: ReturnType<typeof mailboxTouchFromLinkedGap>,
  fmtMailbox: (t: typeof touch) => string,
): string {
  if (touch.mailbox_touch_at || touch.mailbox_touch_date_ist) {
    return fmtMailbox(touch)
  }
  return APPLIED_AUTO_MAIL_UNVERIFIED
}