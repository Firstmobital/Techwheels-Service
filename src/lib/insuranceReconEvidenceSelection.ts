function isInsuranceReconSmokeSourceId(sourceEventId: string | null | undefined): boolean {
  const id = String(sourceEventId ?? '').trim().toLowerCase()
  if (!id) return false
  if (id.startsWith('w1-smoke')) return true
  if (id.startsWith('w2-edge-smoke')) return true
  if (id.startsWith('mcp-smoke')) return true
  if (id.includes('-smoke-') || id.includes('smoke-test')) return true
  return false
}

export type InsuranceReconEvidencePickRow = {
  event_type: string | null
  excluded_from_post: boolean
  ingested_at: string | null
  source_event_id?: string | null
}

function insuranceReconDisplayEventRank(
  e: Pick<InsuranceReconEvidencePickRow, 'event_type' | 'excluded_from_post'>,
): number {
  const t = String(e.event_type ?? '')
  if (!e.excluded_from_post) {
    if (t === 'payment_advisory') return 40
    if (t === 'insurance_do') return 30
    return 10
  }
  if (t === 'payment_advisory') return 8
  if (t === 'exception') return 1
  return 5
}

/** Prefer eligible insurer advice over newer excluded bank/batch/exception rows for mailbox metadata. */
export function pickInsuranceReconDisplayEvent(
  prev: InsuranceReconEvidencePickRow,
  next: InsuranceReconEvidencePickRow,
): boolean {
  const prevExcluded = Boolean(prev.excluded_from_post)
  const nextExcluded = Boolean(next.excluded_from_post)
  if (prevExcluded !== nextExcluded) return prevExcluded && !nextExcluded
  const prevRank = insuranceReconDisplayEventRank(prev)
  const nextRank = insuranceReconDisplayEventRank(next)
  if (prevRank !== nextRank) return nextRank > prevRank
  return String(next.ingested_at ?? '') > String(prev.ingested_at ?? '')
}

/**
 * Excluded fund-transfer / deferred-GST payment mail — not DO, not exception duplicates.
 */
export function insuranceReconExcludedUnvalidatedPaymentMailEvent(
  e: Pick<InsuranceReconEvidencePickRow, 'event_type' | 'excluded_from_post' | 'source_event_id'>,
): boolean {
  if (!e.excluded_from_post) return false
  if (isInsuranceReconSmokeSourceId(e.source_event_id ?? null)) return false
  const t = String(e.event_type ?? '')
  if (t === 'insurance_do' || t === 'exception') return false
  return t === 'payment_advisory'
}