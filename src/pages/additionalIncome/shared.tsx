/* eslint-disable react-refresh/only-export-components -- small helpers shared by the Additional Income views */
import { useEffect, type ReactNode } from 'react'

export function formatInr(n: number | null | undefined, digits = 0): string {
  const v = Number(n ?? 0)
  return `₹${v.toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`
}

export function formatQty(n: number | null | undefined): string {
  return Number(n ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })
}

export function monthLabel(ymd: string): string {
  const d = new Date(`${ymd.slice(0, 10)}T00:00:00`)
  return d.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' })
}

export function formatDate(ymd: string | null | undefined): string {
  if (!ymd) return '—'
  const d = new Date(`${ymd.slice(0, 10)}T00:00:00`)
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
}

/** 'YYYY-MM' → first day 'YYYY-MM-01'. */
export function monthStart(ym: string): string {
  return `${ym.slice(0, 7)}-01`
}

export function todayYmd(): string {
  const d = new Date()
  const off = d.getTimezoneOffset()
  return new Date(d.getTime() - off * 60_000).toISOString().slice(0, 10)
}

export function shiftMonth(ym: string, delta: number): string {
  const [y, m] = ym.split('-').map(Number)
  const d = new Date(y, m - 1 + delta, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

export function errText(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message : fallback
}

export function Modal({ title, sub, onClose, children, wide }: {
  title: string; sub?: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="modal-back" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className={`modal ${wide ? 'modal--xl' : 'modal--md'}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal__head">
          <div>
            <h3>{title}</h3>
            {sub ? <div className="ai-modal-sub">{sub}</div> : null}
          </div>
          <button type="button" className="modal__x" aria-label="Close" onClick={onClose}>×</button>
        </div>
        {children}
      </div>
    </div>
  )
}

export function StatusPill({ status }: { status: string | null }) {
  if (!status) return <span className="pill w">Not invoiced</span>
  if (status === 'received') return <span className="pill g">Received</span>
  if (status === 'cancelled') return <span className="pill">Cancelled</span>
  return <span className="pill b">Invoiced</span>
}
