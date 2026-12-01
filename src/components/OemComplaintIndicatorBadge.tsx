import type { OemComplaintIndicatorTier } from '../lib/api/oemComplaint'

type OemComplaintIndicatorBadgeProps = {
  tier: OemComplaintIndicatorTier
  totalCount: number
  className?: string
}

export default function OemComplaintIndicatorBadge({
  tier,
  totalCount,
  className,
}: OemComplaintIndicatorBadgeProps) {
  if (tier <= 0 || totalCount <= 0) return null

  const tierClass = tier >= 3 ? 'oc3' : tier >= 2 ? 'oc2' : 'oc1'

  return (
    <span className={['pill', tierClass, className].filter(Boolean).join(' ').trim()}>
      Complaint ({totalCount})
    </span>
  )
}