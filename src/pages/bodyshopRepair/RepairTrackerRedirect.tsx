// /bodyshop-repair used to be the classic (18-stage) Repair Tracker. It now sends every visit to the 9-step
// tracker: ?card=<id> opens that car, ?q= and ?new=1 carry over to the board.
import { Navigate, useSearchParams } from 'react-router-dom'

export default function RepairTrackerRedirect() {
  const [params] = useSearchParams()
  const card = Number(params.get('card'))
  if (Number.isFinite(card) && card > 0) return <Navigate to={`/bodyshop-repair/board/car/${card}`} replace />
  const keep = new URLSearchParams()
  for (const k of ['q', 'new', 'tab']) {
    const v = params.get(k)
    if (v) keep.set(k, v)
  }
  const qs = keep.toString()
  return <Navigate to={`/bodyshop-repair/board${qs ? `?${qs}` : ''}`} replace />
}
