import type { DrillDownPayload } from '../types'
import { useDashboard } from '../useAccidentalDashboard'

type Props = {
  label: string
  value: string | number
  sub?: string
  tone?: 'green' | 'amber' | 'red' | 'blue' | 'grey'
  payload: DrillDownPayload | (() => DrillDownPayload)
}

export function ClickableMetric({ label, value, sub, tone = 'blue', payload }: Props) {
  const { openDrill } = useDashboard()
  return (
    <button
      type="button"
      className={`ad-metric ad-metric--${tone}`}
      onClick={() => openDrill(typeof payload === 'function' ? payload() : payload)}
    >
      <div className="ad-metric__val">{value}</div>
      <div className="ad-metric__label">{label}</div>
      {sub ? <div className="ad-metric__sub">{sub}</div> : null}
    </button>
  )
}