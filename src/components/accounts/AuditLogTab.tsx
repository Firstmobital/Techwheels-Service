import { useCallback, useEffect, useState } from 'react'
import './accountsDesk.css'
import { accountsRangeBounds } from '../../lib/api/accountsDesk'
import {
  auditActionLabel,
  CLEANUP_REPORT_COLUMNS,
  fetchCleanupReport,
  istToday,
  listAuditLog,
  type AuditRow,
} from '../../lib/api/accountsProcess'
import { convertToCSV, downloadCSV } from '../../lib/exportUtils'

const PAGE = 50

const ENTITY_OPTIONS = [
  { value: '', label: 'Everything' },
  { value: 'payment_line', label: 'Payments' },
  { value: 'invoice', label: 'No charge' },
  { value: 'credit_request', label: 'Credit' },
  { value: 'credit_followup', label: 'Follow-ups' },
  { value: 'gatepass', label: 'Gatepasses' },
  { value: 'credit_limit', label: 'Credit limits' },
  { value: 'customer', label: 'Customers' },
  { value: 'settings', label: 'Settings' },
]

function when(iso: string): string {
  return new Date(iso).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  })
}

const money = (v: unknown) => (typeof v === 'number' || (typeof v === 'string' && v !== '' && !Number.isNaN(Number(v))) ? `₹${Number(v).toLocaleString('en-IN')}` : String(v))

/** One line describing what changed, from the old / new values. */
function describe(r: AuditRow): string {
  const n = r.new_value ?? {}
  const o = r.old_value ?? {}
  const parts: string[] = []
  if ('amount' in n) parts.push(money(n.amount))
  if ('payment_mode' in n) parts.push(String(n.payment_mode).toUpperCase())
  if (n.reference) parts.push(`ref ${String(n.reference)}`)
  if (n.override_reason) parts.push(`override: ${String(n.override_reason)}`)
  if (n.void_reason) parts.push(`reason: ${String(n.void_reason)}`)
  if (r.entity === 'invoice' && 'no_charge_reason' in n) parts.push(`${String(o.no_charge_reason ?? '—')} → ${String(n.no_charge_reason ?? '—')}`)
  if (n.expected_date) parts.push(`by ${String(n.expected_date)}`)
  if (n.decision_note) parts.push(String(n.decision_note))
  if (n.revoke_reason) parts.push(String(n.revoke_reason))
  if (n.note && r.entity !== 'credit_request') parts.push(String(n.note))
  if (n.gp_number) parts.push(String(n.gp_number))
  if (n.copy_no) parts.push(`copy ${String(n.copy_no)}`)
  if (n.cancel_reason) parts.push(String(n.cancel_reason))
  if (r.entity === 'credit_limit') parts.push(`${money(o.limit_amount ?? '—')} → ${money(n.limit_amount ?? 'no limit')}`)
  if (r.entity === 'settings') {
    for (const k of ['round_off_pct', 'round_off_cap', 'followup_every_days', 'escalate_after_days']) {
      if (String(o[k]) !== String(n[k])) parts.push(`${k.replace(/_/g, ' ')} ${String(o[k])} → ${String(n[k])}`)
    }
  }
  if (r.action === 'backfill_mode') parts.push(`${String(o.payment_mode ?? '')} → ${String(n.payment_mode ?? '')}`)
  return parts.join(' · ')
}

/** Audit log: global (with filters) or for one job card. */
export default function AuditLogTab({ receptionEntryId }: { receptionEntryId?: number }) {
  const [entity, setEntity] = useState('')
  const [actor, setActor] = useState('')
  const [debouncedActor, setDebouncedActor] = useState('')
  const [range, setRange] = useState({ from: '', to: '' })
  const [page, setPage] = useState(0)
  const [rows, setRows] = useState<AuditRow[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const perJc = receptionEntryId != null

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedActor(actor.trim()), 300)
    return () => window.clearTimeout(t)
  }, [actor])

  const load = useCallback(() => {
    setLoading(true)
    setError(null)
    // Either date may be left empty: From alone = on or after, To alone = on or before.
    const b = accountsRangeBounds({ from: range.from || range.to, to: range.to || range.from })
    const p_from = range.from ? b.p_from : null
    const p_to = range.to ? b.p_to : null
    listAuditLog({ receptionEntryId: receptionEntryId ?? null, entity: entity || null, actor: debouncedActor || null, from: p_from, to: p_to }, page, PAGE)
      .then((d) => {
        setRows(d.rows)
        setTotal(d.total)
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Failed to load'))
      .finally(() => setLoading(false))
  }, [receptionEntryId, entity, debouncedActor, range, page])

  useEffect(load, [load])

  const [cleanupBusy, setCleanupBusy] = useState(false)
  const [cleanupMsg, setCleanupMsg] = useState<string | null>(null)
  const downloadCleanup = async () => {
    setCleanupBusy(true)
    setCleanupMsg(null)
    try {
      const rows = await fetchCleanupReport()
      if (rows.length === 0) {
        setCleanupMsg('Nothing to clean up.')
        return
      }
      // BOM so Excel reads ₹ and other UTF-8 text correctly
      downloadCSV('\ufeff' + convertToCSV(rows, [...CLEANUP_REPORT_COLUMNS]), `accounts-cleanup-${istToday()}.csv`)
      setCleanupMsg(`Downloaded ${rows.length} rows.`)
    } catch (e) {
      setCleanupMsg(e instanceof Error ? e.message : String(e))
    } finally {
      setCleanupBusy(false)
    }
  }

  return (
    <div>
      {!perJc && (
        <div className="adk-chips-row">
          <button type="button" className="btn" disabled={cleanupBusy} onClick={() => void downloadCleanup()}
            title="Job cards and payment lines that don't fit the new rules: over-billed, no invoice number, ₹0 without a reason, gap above the round-off limit, legacy lines, missing references">
            {cleanupBusy ? 'Building report…' : 'Clean-up report (CSV)'}
          </button>
          {cleanupMsg && <span className="adk-muted">{cleanupMsg}</span>}
        </div>
      )}
      {!perJc && (
        <div className="adk-chips-row">
          {ENTITY_OPTIONS.map((o) => (
            <button
              key={o.value}
              type="button"
              className={`adk-fchip ${entity === o.value ? 'is-active' : ''}`}
              onClick={() => {
                setEntity(o.value)
                setPage(0)
              }}
            >
              {o.label}
            </button>
          ))}
          <input className="inp" style={{ width: 180 }} value={actor} placeholder="Who (name / email)" onChange={(e) => { setActor(e.target.value); setPage(0) }} />
          <input className="inp" type="date" value={range.from} aria-label="From" onChange={(e) => { setRange((r) => ({ ...r, from: e.target.value })); setPage(0) }} />
          <input className="inp" type="date" value={range.to} aria-label="To" onChange={(e) => { setRange((r) => ({ ...r, to: e.target.value })); setPage(0) }} />
        </div>
      )}
      <div className={perJc ? undefined : 'brx-panel acct-table-panel'}>
        {error && <div className="brx-settle-banner is-error">{error}</div>}
        {loading && rows.length === 0 ? (
          <div className="brx-settle-status">Loading audit log…</div>
        ) : rows.length === 0 ? (
          <div className="brx-settle-status">No entries.</div>
        ) : (
          <div className="acct-table-scroll">
            <table className="brx-settle-table">
              <thead>
                <tr>
                  <th>When (IST)</th>
                  <th>Who</th>
                  {!perJc && <th>JC / VRN</th>}
                  <th>What</th>
                  <th>Details</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td style={{ whiteSpace: 'nowrap' }}>{when(r.at)}</td>
                    <td>{r.actor_name || '—'}</td>
                    {!perJc && (
                      <td>
                        {r.jc_number ? (
                          <>
                            <div>{r.jc_number}</div>
                            <div className="adk-muted">{r.reg_number || ''}</div>
                          </>
                        ) : (
                          <span className="adk-muted">—</span>
                        )}
                      </td>
                    )}
                    <td>{auditActionLabel(r.entity, r.action)}</td>
                    <td className="adk-json">{describe(r)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {total > PAGE && (
          <div className="acct-pager" style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', padding: '10px 4px' }}>
            <span className="cft__label">
              {page * PAGE + 1}–{Math.min(total, (page + 1) * PAGE)} of {total}
            </span>
            <button type="button" className="btn" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
              ‹ Prev
            </button>
            <button type="button" className="btn" disabled={(page + 1) * PAGE >= total} onClick={() => setPage((p) => p + 1)}>
              Next ›
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
