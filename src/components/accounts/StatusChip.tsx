import './accountsDesk.css'
import { DESK_STATUS_LABEL, type DeskStatus } from '../../lib/api/accountsProcess'

function fmtShortDate(ymd: string | null | undefined): string {
  if (!ymd) return ''
  return new Date(`${ymd}T12:00:00+05:30`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'Asia/Kolkata' })
}

/** Desk status chip. On credit shows the expected payment date. */
export default function StatusChip({
  status,
  creditExpectedDate,
}: {
  status: DeskStatus | string | null | undefined
  creditExpectedDate?: string | null
}) {
  const s = (status || 'awaiting_payment') as DeskStatus
  const label = DESK_STATUS_LABEL[s] ?? String(status)
  return (
    <span className={`adk-chip adk-chip--${s}`} title={s === 'settled_round_off' ? 'Settled with round-off' : undefined}>
      {label}
      {s === 'on_credit' && creditExpectedDate && <small>due {fmtShortDate(creditExpectedDate)}</small>}
      {s === 'settled_round_off' && <small>with round-off</small>}
    </span>
  )
}
