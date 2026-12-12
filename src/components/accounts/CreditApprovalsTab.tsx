import { useCallback, useEffect, useState } from 'react'
import './accountsDesk.css'
import {
  CREDIT_REASON_OPTIONS,
  CUSTOMER_TYPE_LABEL,
  SENIOR_REASON_LABEL,
  decideCredit,
  listCreditLimits,
  listCreditRequests,
  revokeCredit,
  setCreditLimit,
  updateAccountsSettings,
  type AccountsPermissions,
  type CreditLimit,
  type CreditRequestList,
  type CreditRequestRow,
  type CreditStatus,
} from '../../lib/api/accountsProcess'
import { inr } from './format'
import Portal from './Portal'

const PAGE = 50
const STATUS_TABS: { value: CreditStatus | 'all'; label: string }[] = [
  { value: 'requested', label: 'Waiting' },
  { value: 'approved', label: 'Approved' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'revoked', label: 'Revoked' },
  { value: 'closed', label: 'Closed' },
  { value: 'all', label: 'All' },
]

function when(iso: string | null | undefined): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })
}
function day(ymd: string | null | undefined): string {
  if (!ymd) return '—'
  return new Date(`${ymd}T12:00:00+05:30`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })
}
const reasonLabel = (r: string) => CREDIT_REASON_OPTIONS.find((o) => o.value === r)?.label ?? r

type Decision = { row: CreditRequestRow; kind: 'approve' | 'reject' | 'revoke' }

export default function CreditApprovalsTab({
  perms,
  flash,
  onChanged,
}: {
  perms: AccountsPermissions | null
  flash: (msg: string, ok?: boolean) => void
  onChanged: () => void
}) {
  const [status, setStatus] = useState<CreditStatus | 'all'>('requested')
  const [page, setPage] = useState(0)
  const [data, setData] = useState<CreditRequestList | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [decision, setDecision] = useState<Decision | null>(null)
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)

  const load = useCallback(() => {
    setLoading(true)
    setError(null)
    listCreditRequests(status, page, PAGE)
      .then(setData)
      .catch((e) => setError(e instanceof Error ? e.message : 'Failed to load'))
      .finally(() => setLoading(false))
  }, [status, page])

  useEffect(load, [load])

  async function submitDecision() {
    if (!decision) return
    const text = note.trim()
    if ((decision.kind === 'reject' || decision.kind === 'revoke') && !text) return
    setSaving(true)
    try {
      if (decision.kind === 'revoke') await revokeCredit(decision.row.id, text)
      else await decideCredit(decision.row.id, decision.kind === 'approve', text || null)
      flash(
        decision.kind === 'approve'
          ? `Credit approved for ${decision.row.jc_number}`
          : decision.kind === 'reject'
            ? `Credit rejected. The SA has a task to follow up.`
            : 'Credit revoked',
      )
      setDecision(null)
      setNote('')
      load()
      onChanged()
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Save failed', false)
    } finally {
      setSaving(false)
    }
  }

  const rows = data?.rows ?? []
  const total = data?.total ?? 0
  const canManage = Boolean(perms?.credit_senior || perms?.admin)

  return (
    <div>
      <div className="adk-chips-row">
        {STATUS_TABS.map((t) => (
          <button
            key={t.value}
            type="button"
            className={`adk-fchip ${status === t.value ? 'is-active' : ''}`}
            onClick={() => {
              setStatus(t.value)
              setPage(0)
            }}
          >
            {t.label}
            {t.value !== 'all' && data ? ` (${data.counts[t.value]})` : ''}
          </button>
        ))}
        {data && !data.can_approve && <span className="adk-muted">You can view requests. Approving needs the Accounts Credit Approve permission.</span>}
      </div>

      <div className="brx-panel acct-table-panel">
        {error && <div className="brx-settle-banner is-error">{error}</div>}
        {loading && !data ? (
          <div className="brx-settle-status">Loading credit requests…</div>
        ) : rows.length === 0 ? (
          <div className="brx-settle-status">{status === 'requested' ? 'Nothing waiting for approval.' : 'No requests here.'}</div>
        ) : (
          <div className="acct-table-scroll">
            <table className="brx-settle-table">
              <thead>
                <tr>
                  <th>Requested</th>
                  <th>JC / VRN</th>
                  <th>SA</th>
                  <th>Billed · owed</th>
                  <th>Credit</th>
                  <th>Reason</th>
                  <th>Limit check</th>
                  <th>{status === 'requested' ? 'Decide' : 'Decision'}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const chk = r.limit_check_now
                  return (
                    <tr key={r.id}>
                      <td>
                        <div>{when(r.requested_at)}</div>
                        <div className="adk-muted">{r.requested_by_name || '—'}</div>
                        {r.is_legacy && <div className="adk-muted">migrated</div>}
                      </td>
                      <td>
                        <div>{r.jc_number}</div>
                        <div className="adk-muted">
                          {r.reg_number || '—'} · {r.owner_name || '—'}
                        </div>
                        {r.customer_type && <div className="adk-muted">{CUSTOMER_TYPE_LABEL[r.customer_type]}</div>}
                      </td>
                      <td>{r.sa_name || '—'}</td>
                      <td>
                        <div>{inr(r.billed_amount)}</div>
                        <div className="adk-muted">owed {inr(r.gap)}</div>
                      </td>
                      <td>
                        <strong>{inr(r.amount)}</strong>
                        <div className="adk-muted">by {day(r.expected_date)}</div>
                      </td>
                      <td style={{ maxWidth: 240 }}>
                        <div>{reasonLabel(r.reason_code)}</div>
                        <div className="adk-muted">{r.note}</div>
                      </td>
                      <td>
                        {chk ? (
                          <>
                            <div className="adk-muted">
                              {chk.limit_amount == null ? 'No limit set' : `Limit ${inr(chk.limit_amount)}`} · after {inr(chk.after_request)}
                            </div>
                            {chk.needs_senior ? (
                              <span className="adk-senior" title={chk.senior_reasons.map((x) => SENIOR_REASON_LABEL[x] ?? x).join('; ')}>
                                Needs senior manager
                              </span>
                            ) : (
                              <span className="adk-muted" style={{ color: '#166534' }}>
                                Within limit
                              </span>
                            )}
                          </>
                        ) : r.needs_senior ? (
                          <span className="adk-senior">Needed senior manager</span>
                        ) : (
                          <span className="adk-muted">—</span>
                        )}
                      </td>
                      <td>
                        {r.status === 'requested' ? (
                          r.can_decide ? (
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                              <button type="button" className="btn btn--sm btn--primary" onClick={() => setDecision({ row: r, kind: 'approve' })}>
                                Approve
                              </button>
                              <button type="button" className="btn btn--sm" onClick={() => setDecision({ row: r, kind: 'reject' })}>
                                Reject
                              </button>
                            </div>
                          ) : (
                            <span className="adk-muted">Can’t decide: {r.cannot_decide_reason || '—'}</span>
                          )
                        ) : (
                          <>
                            <div>
                              <strong style={{ textTransform: 'capitalize' }}>{r.status}</strong>
                              {r.decided_by_name && <span className="adk-muted"> · {r.decided_by_name}</span>}
                            </div>
                            {r.decision_note && <div className="adk-muted">{r.decision_note}</div>}
                            {r.revoke_reason && <div className="adk-muted">Revoked: {r.revoke_reason}</div>}
                            {r.closed_reason && <div className="adk-muted">{r.closed_reason}</div>}
                            {r.status === 'approved' && data?.can_approve && (
                              <button type="button" className="linkbtn linkbtn--sm linkbtn--danger" onClick={() => setDecision({ row: r, kind: 'revoke' })}>
                                Revoke
                              </button>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  )
                })}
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

      {canManage && <CreditSettingsCard perms={perms} flash={flash} />}

      {decision && (
        <Portal>
        <div className="modal-back" role="presentation" onClick={() => !saving && setDecision(null)}>
          <div className="modal modal--sm" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <div className="modal__head">
              <h3>
                {decision.kind === 'approve' ? 'Approve credit' : decision.kind === 'reject' ? 'Reject credit' : 'Revoke credit'} · {decision.row.jc_number}
              </h3>
              <button type="button" className="modal__x" aria-label="Close" onClick={() => setDecision(null)}>
                ×
              </button>
            </div>
            <div className="modal__body">
              <p style={{ marginTop: 0 }}>
                {inr(decision.row.amount)} for {decision.row.owner_name || 'the customer'}, to be paid by {day(decision.row.expected_date)}.
                {decision.kind === 'approve' && ' The vehicle can then get a gatepass.'}
                {decision.kind === 'reject' && ' The SA gets a high-priority task to collect payment.'}
                {decision.kind === 'revoke' && ' The gatepass is blocked again until it is paid (an issued gatepass stays issued).'}
              </p>
              <label className="brx-field">
                <span className="brx-field-label">{decision.kind === 'approve' ? 'Note (optional)' : 'Reason (required)'}</span>
                <textarea className="inp" rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
              </label>
            </div>
            <div className="modal__foot" style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button type="button" className="btn" disabled={saving} onClick={() => setDecision(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn--primary"
                disabled={saving || (decision.kind !== 'approve' && !note.trim())}
                onClick={() => void submitDecision()}
              >
                {saving ? 'Saving…' : decision.kind === 'approve' ? 'Approve' : decision.kind === 'reject' ? 'Reject' : 'Revoke'}
              </button>
            </div>
          </div>
        </div>
        </Portal>
      )}
    </div>
  )
}

/** Manager-only: credit limits per customer type, and (admin) the round-off / follow-up settings. */
function CreditSettingsCard({ perms, flash }: { perms: AccountsPermissions | null; flash: (m: string, ok?: boolean) => void }) {
  const [limits, setLimits] = useState<CreditLimit[]>([])
  const [drafts, setDrafts] = useState<Record<string, { limit: string; days: string }>>({})
  const [savingType, setSavingType] = useState<string | null>(null)
  const s = perms?.settings
  const [set, setSet] = useState({ pct: '', cap: '', every: '', escalate: '' })
  const [savingSettings, setSavingSettings] = useState(false)

  const loadLimits = useCallback(() => {
    listCreditLimits()
      .then((rows) => {
        setLimits(rows)
        setDrafts(Object.fromEntries(rows.map((r) => [r.customer_type, { limit: r.limit_amount == null ? '' : String(r.limit_amount), days: r.max_days == null ? '' : String(r.max_days) }])))
      })
      .catch((e) => flash(e instanceof Error ? e.message : 'Failed to load limits', false))
  }, [flash])

  useEffect(loadLimits, [loadLimits])
  useEffect(() => {
    if (s) setSet({ pct: String(s.round_off_pct), cap: String(s.round_off_cap), every: String(s.followup_every_days), escalate: String(s.escalate_after_days) })
  }, [s])

  async function saveLimit(type: CreditLimit['customer_type']) {
    const d = drafts[type]
    setSavingType(type)
    try {
      await setCreditLimit(type, d.limit.trim() === '' ? null : Number(d.limit), d.days.trim() === '' ? null : Number(d.days))
      flash(`${CUSTOMER_TYPE_LABEL[type]} limit saved`)
      loadLimits()
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Save failed', false)
    } finally {
      setSavingType(null)
    }
  }

  async function saveSettings() {
    setSavingSettings(true)
    try {
      await updateAccountsSettings({
        round_off_pct: Number(set.pct),
        round_off_cap: Number(set.cap),
        followup_every_days: Number(set.every),
        escalate_after_days: Number(set.escalate),
      })
      flash('Settings saved. Every job card status was recalculated.')
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Save failed', false)
    } finally {
      setSavingSettings(false)
    }
  }

  return (
    <div className="brx-panel adk-settings-card">
      <div className="brx-panel-h">Credit limits (managers only)</div>
      <div style={{ padding: 12 }}>
        <p className="adk-muted" style={{ marginTop: 0 }}>
          Empty limit = no limit set: every request for that customer type needs a senior manager.
        </p>
        <table>
          <thead>
            <tr>
              <th>Customer type</th>
              <th>Limit (₹)</th>
              <th>Max days</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {limits.map((l) => {
              const d = drafts[l.customer_type] ?? { limit: '', days: '' }
              return (
                <tr key={l.customer_type}>
                  <td>{CUSTOMER_TYPE_LABEL[l.customer_type]}</td>
                  <td>
                    <input
                      className="inp"
                      type="number"
                      min="0"
                      value={d.limit}
                      placeholder="No limit"
                      onChange={(e) => setDrafts((p) => ({ ...p, [l.customer_type]: { ...d, limit: e.target.value } }))}
                    />
                  </td>
                  <td>
                    <input
                      className="inp"
                      type="number"
                      min="1"
                      value={d.days}
                      placeholder="—"
                      onChange={(e) => setDrafts((p) => ({ ...p, [l.customer_type]: { ...d, days: e.target.value } }))}
                    />
                  </td>
                  <td>
                    <button type="button" className="btn btn--sm" disabled={savingType === l.customer_type} onClick={() => void saveLimit(l.customer_type)}>
                      {savingType === l.customer_type ? 'Saving…' : 'Save'}
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>

        {perms?.admin && (
          <>
            <p className="acct-modal-kicker" style={{ marginTop: 18 }}>
              Desk settings (admin)
            </p>
            <div className="brx-form-grid-2">
              <label className="brx-field">
                <span className="brx-field-label">Round-off % of bill</span>
                <input className="inp" type="number" step="0.01" value={set.pct} onChange={(e) => setSet({ ...set, pct: e.target.value })} />
              </label>
              <label className="brx-field">
                <span className="brx-field-label">Round-off cap (₹)</span>
                <input className="inp" type="number" value={set.cap} onChange={(e) => setSet({ ...set, cap: e.target.value })} />
              </label>
              <label className="brx-field">
                <span className="brx-field-label">Follow up every (days)</span>
                <input className="inp" type="number" value={set.every} onChange={(e) => setSet({ ...set, every: e.target.value })} />
              </label>
              <label className="brx-field">
                <span className="brx-field-label">Escalate after (days)</span>
                <input className="inp" type="number" value={set.escalate} onChange={(e) => setSet({ ...set, escalate: e.target.value })} />
              </label>
            </div>
            <button type="button" className="btn btn--primary" style={{ marginTop: 10 }} disabled={savingSettings} onClick={() => void saveSettings()}>
              {savingSettings ? 'Saving…' : 'Save settings'}
            </button>
          </>
        )}
      </div>
    </div>
  )
}
