import type {
  OemComplaintIndicatorTier,
  ReceptionOemComplaintContext,
} from './api/oemComplaint'

export function oemComplaintBadgeLabel(tier: OemComplaintIndicatorTier): string {
  if (tier >= 3) return 'Open complaint'
  if (tier >= 2) return 'Complaint — attention'
  return 'Complaint history'
}

export function oemComplaintTierClass(tier: OemComplaintIndicatorTier): 'oc1' | 'oc2' | 'oc3' {
  if (tier >= 3) return 'oc3'
  if (tier >= 2) return 'oc2'
  return 'oc1'
}

export function formatOemComplaintSubtitle(
  ctx: Pick<
    ReceptionOemComplaintContext,
    'total_count' | 'open_count' | 'service_request_count' | 'pre_or_dissat_count'
  >,
): string {
  const parts: string[] = []
  const total = ctx.total_count ?? 0
  if (total > 0) {
    parts.push(`${total} record${total === 1 ? '' : 's'}`)
  }
  const open = ctx.open_count ?? 0
  if (open > 0) {
    parts.push(`${open} open`)
  }
  const preOrDissat = ctx.pre_or_dissat_count ?? 0
  if (preOrDissat > 0 && open === 0) {
    parts.push(`${preOrDissat} pre-closure / dissatisfaction`)
  }
  const sr = ctx.service_request_count ?? 0
  if (sr > 0) {
    parts.push(`${sr} SR`)
  }
  return parts.length > 0 ? parts.join(' · ') : 'Tata OEM records on file'
}

export function oemComplaintNoticeClass(tier: OemComplaintIndicatorTier): string {
  if (tier >= 3) return 'oem-complaint-notice oem-complaint-notice--3'
  if (tier >= 2) return 'oem-complaint-notice oem-complaint-notice--2'
  return 'oem-complaint-notice oem-complaint-notice--1'
}