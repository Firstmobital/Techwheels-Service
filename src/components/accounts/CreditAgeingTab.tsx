import { useCallback, useEffect, useMemo, useState } from 'react'
import './accountsDesk.css'
import {
  CREDIT_REASON_OPTIONS,
  CUSTOMER_TYPE_LABEL,
  istAddDays,
  istToday,
  listCreditAgeing,
  logFollowup,
  type AccountsPermissions,
  type AgeingBucket,
  type AgeingList,
  type AgeingRow,
} from '../../lib/api/accountsProcess'
import { inr } from './format'
import Portal from './Portal'

const PAGE = 50

function day(ymd: string | null | undefined): string {
  if (!ymd) return '—'
  return new Date(`${ymd.slice(0, 10)}T12:00:00+05:30`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', timeZone: 'Asia/Kolkata' })
}
function when(iso: string | null | undefined): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })
}

export default function CreditAgeingTab({
  perms,
  flash,
  reloadKey,
  onCapture,
}: {
  perms: AccountsPermissions | null
  flash: (msg: string, ok?: boolean) => void
  reloadKey: number
  onCapture: (receptionEntryId: number, jcNumber: string) => void
}) {
  const [bucket, setBucket] = useState<AgeingBucket | null>(null)
  const [dueOnly, setDueOnly] = useState(false)
  const [page, setPage] = useState(0)
  const [data, setData] = useState<AgeingList | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [target, setTarget] = useState<AgeingRow | null>(null)

  const load = useCallback(() => {
    setLoading(true)
    setError(null)
    // past_expected is its own server filter; the age buckets are the others
    listCreditAgeing(bucket === 'past_expected' ? null : bucket, bucket === 'past_expected', page, PAGE)
      .then(setData)
      .catch((e) => setError(e instanceof Error ? e.message : 'Failed to load'))
      .finally(() => setLoading(false))
  }, [bucket, page])

  useEffect(load, [load, reloadKey])

  const rows = useMemo(() => (data?.rows ?? []).filter((r) => !dueOnly || r.followup_due), [data, dueOnly])
  const b = data?.buckets
  const escalate = data?.escalate_after_days ?? 30
  const canModify = Boolean(perms?.modify || perms?.admin)

  const tiles: { key: AgeingBucket; label: string; bad?: boolean }[] = [
    { key: '0_7', label: '0–7 days' },
    { key: '8_30', label: `8–${escalate} days` },
    { key: '30_plus', label: `${escalate}+ days`, bad: true },
    { key: 'past_expected', label: 'Past expected date', bad: true },
  ]

  return (
    <div>
      <div className="adk-tiles">
        {tiles.map((t) => (
          <button
            key={t.key}
            type="button"
            className={`adk-tile ${bucket === t.key ? 'is-active' : ''} ${t.bad && (b?.[t.key].count ?? 0) > 0 ? 'adk-tile--bad' : ''}`}
            onClick={() => {
              setBucket((prev) => (prev === t.key ? null : t.key))
              setPage(0)
            }}
          >
            <span>{t.label}</span>
            <strong>{b ? inr(b[t.key].amount) : '—'}</strong>
            <small>{b ? `${b[t.key].count} job card${b[t.key].count === 1 ? '' : 's'}` : ''}</small>
          </button>
        ))}
      </div>

      <div className="adk-chips-row">
        <button type="button" className={`adk-fchip ${bucket == null ? 'is-active' : ''}`} onClick={() => { setBucket(null); setPage(0) }}>
          All on credit{b ? ` (${b.all.count} · ${inr(b.all.amount)})` : ''}
        </button>
        <button type="button" className={`adk-fchip ${dueOnly ? 'is-active' : ''}`} onClick={() => setDueOnly((v) => !v)}>
          Follow-up due
        </button>
        <span className="adk-muted">
          Age counts from the gatepass date (approval date until a gatepass is issued). Follow up every {data?.followup_every_days ?? 3} days.
        </span>
      </div>

      <div className="brx-panel acct-table-panel">
        {error && <div className="brx-settle-banner is-error">{error}</div>}
        {loading && !data ? (
          <div className="brx-settle-status">Loading credit ageing…</div>
        ) : rows.length === 0 ? (
          <div className="brx-settle-status">Nothing on credit in this view.</div>
        ) : (
          <div className="acct-table-scroll">
            <table className="brx-settle-table">
              <thead>
                <tr>
                  <th>JC / VRN</th>
                  <th>Customer</th>
                  <th>SA</th>
                  <th>Outstanding</th>
                  <th>Expected by</th>
                  <th>Age</th>
                  <th>Last follow-up</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <div>{r.jc_number}</div>
                      <div className="adk-muted">
                        {r.reg_number || '—'}
                        {r.gp_number ? ` · ${r.gp_number}` : ' · no gatepass yet'}
                      </div>
                    </td>
                    <td>
                      <div>{r.owner_name || '—'}</div>
                      <div className="adk-muted">
                        {r.owner_phone || ''}
                        {r.customer_type ? ` · ${CUSTOMER_TYPE_LABEL[r.customer_type]}` : ''}
                      </div>
                    </td>
                    <td>{r.sa_name || '—'}</td>
                    <td>
                      <strong>{inr(r.outstanding)}</strong>
                      <div className="adk-muted">of {inr(r.amount)} credit · {CREDIT_REASON_OPTIONS.find((o) => o.value === r.reason_code)?.label}</div>
                    </td>
                    <td className={r.past_expected ? 'adk-overdue' : undefined}>
                      {day(r.expected_date)}
                      {r.past_expected && <div className="adk-muted">overdue</div>}
                    </td>
                    <td>
                      {r.age_days} d
                      <div className="adk-muted">{day(r.gatepass_at ?? r.approved_at)}</div>
                    </td>
                    <td style={{ maxWidth: 240 }}>
                      {r.last_followup_at ? (
                        <>
                          <div>
                            {when(r.last_followup_at)} · {r.last_followup_by || '—'}
                          </div>
                          <div className="adk-muted">{r.last_followup_note}</div>
                        </>
                      ) : (
                        <span className="adk-muted">None yet</span>
                      )}
                      {r.next_followup_date && <div className="adk-muted">Next: {day(r.next_followup_date)}</div>}
                      {r.followup_due && <div className="adk-overdue" style={{ fontSize: 12 }}>Follow-up due</div>}
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button type="button" className="btn btn--sm btn--primary" disabled={!canModify} onClick={() => onCapture(r.reception_entry_id, r.jc_number)}>
                          Capture
                        </button>
                        <button type="button" className="btn btn--sm" disabled={!canModify} onClick={() => setTarget(r)}>
                          Log follow-up
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {(data?.total ?? 0) > PAGE && (
          <div className="acct-pager" style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', padding: '10px 4px' }}>
            <button type="button" className="btn" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
              ‹ Prev
            </button>
            <button type="button" className="btn" disabled={(page + 1) * PAGE >= (data?.total ?? 0)} onClick={() => setPage((p) => p + 1)}>
              Next ›
            </button>
          </div>
        )}
      </div>

      {target && (
        <FollowupModal
          row={target}
          everyDays={data?.followup_every_days ?? 3}
          onClose={() => setTarget(null)}
          onSaved={() => {
            setTarget(null)
            flash('Follow-up logged')
            load()
          }}
          flash={flash}
        />
      )}
    </div>
  )
}

function FollowupModal({
  row,
  everyDays,
  onClose,
  onSaved,
  flash,
}: {
  row: AgeingRow
  everyDays: number
  onClose: () => void
  onSaved: () => void
  flash: (m: string, ok?: boolean) => void
}) {
  const [note, setNote] = useState('')
  const [next, setNext] = useState(istAddDays(istToday(), everyDays))
  const [saving, setSaving] = useState(false)

  async function save() {
    if (!note.trim()) return
    setSaving(true)
    try {
      await logFollowup(row.id, note.trim(), next || null)
      onSaved()
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Save failed', false)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Portal>
    <div className="modal-back" role="presentation" onClick={() => !saving && onClose()}>
      <div className="modal modal--sm" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <div className="modal__head">
          <h3>Log follow-up · {row.jc_number}</h3>
          <button type="button" className="modal__x" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="modal__body">
          <p className="adk-muted" style={{ marginTop: 0 }}>
            {row.owner_name || 'Customer'} {row.owner_phone ? `· ${row.owner_phone}` : ''} · outstanding {inr(row.outstanding)}
          </p>
          <label className="brx-field">
            <span className="brx-field-label">What did the customer say?</span>
            <textarea className="inp" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Called, will pay by NEFT on Friday" />
          </label>
          <label className="brx-field">
            <span className="brx-field-label">Next follow-up</span>
            <input className="inp" type="date" min={istToday()} value={next} onChange={(e) => setNext(e.target.value)} />
          </label>
        </div>
        <div className="modal__foot" style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" className="btn" disabled={saving} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn--primary" disabled={saving || !note.trim()} onClick={() => void save()}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
    </Portal>
  )
}
