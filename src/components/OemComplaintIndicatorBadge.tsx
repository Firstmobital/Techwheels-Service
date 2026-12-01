import type { OemComplaintIndicatorTier } from '../lib/api/oemComplaint'
import { oemComplaintBadgeLabel, oemComplaintTierClass } from '../lib/oemComplaintUi'

type OemComplaintIndicatorBadgeProps = {
  tier: OemComplaintIndicatorTier
  /** Used for tooltip / accessibility when count is shown elsewhere */
  totalCount?: number
  className?: string
  title?: string
}

export default function OemComplaintIndicatorBadge({
  tier,
  totalCount,
  className,
  title,
}: OemComplaintIndicatorBadgeProps) {
  if (tier <= 0) return null

  const tierClass = oemComplaintTierClass(tier)
  const label = oemComplaintBadgeLabel(tier)
  const defaultTitle =
    totalCount != null && totalCount > 0
      ? `${label}: ${totalCount} Tata OEM record${totalCount === 1 ? '' : 's'}`
      : label

  return (
    <span
      className={['pill', tierClass, className].filter(Boolean).join(' ').trim()}
      title={title ?? defaultTitle}
    >
      {label}
    </span>
  )
}