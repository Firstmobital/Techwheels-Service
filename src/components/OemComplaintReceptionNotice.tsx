import OemComplaintIndicatorBadge from './OemComplaintIndicatorBadge'
import type { ReceptionOemComplaintContext } from '../lib/api/oemComplaint'
import {
  formatOemComplaintSubtitle,
  oemComplaintNoticeClass,
} from '../lib/oemComplaintUi'

type OemComplaintReceptionNoticeProps = {
  context: ReceptionOemComplaintContext
  onViewHistory: () => void
}

export default function OemComplaintReceptionNotice({
  context,
  onViewHistory,
}: OemComplaintReceptionNoticeProps) {
  if (!context.has_oem_complaint_history || (context.total_count ?? 0) <= 0) {
    return null
  }

  const tier = (context.indicator_tier ?? 1) as 1 | 2 | 3
  const subtitle = formatOemComplaintSubtitle(context)

  return (
    <div className={oemComplaintNoticeClass(tier)}>
      <div className="oem-complaint-notice__row">
        <OemComplaintIndicatorBadge tier={tier} totalCount={context.total_count ?? 0} />
        <span className="oem-complaint-notice__subtitle">{subtitle}</span>
      </div>
      <button
        type="button"
        className="btn btn--ghost oem-complaint-notice__link"
        onClick={onViewHistory}
      >
        View complaint history
      </button>
    </div>
  )
}