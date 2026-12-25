import { useEffect, useState } from 'react'
import { inr } from '../accounts/format'
import { istAddDays } from '../../lib/api/accountsProcess'
import { fetchOutstanding, logDeskFollowup, type DeskBill, type OutstandingBucket, type OutstandingList, type OutstandingRow } from '../../lib/api/branchDesk'
import { CREDIT_LABEL, count, errorText, fmtDay, fmtWhen } from './format'
import { BillStatusChip, BillWho, Modal, Pager } from './parts'
import { useDebounced } from './useDebounced'

const PAGE = 50

/** Every unpaid bill: how much, since when, on approved credit or not, and the last call. */
export default function OutstandingTab({ branch, today, canModify, reloadKey, onChanged, onOpen, onCredit }: {
  branch: string; today: string; canModify: boolean; reloadKey: number; onChanged: (msg: string) => void; onOpen: (billId: number) => void; onCredit: (b: DeskBill) => void
}) {
  const [bucket, setBucket] = useState<OutstandingBucket | null>(null)
  const [search, setSearch] = useState('')
  const q = useDebounced(search)
  const [page, setPage] = useState(0)
  const [data, setData] = useState<OutstandingList | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [target, setTarget] = useState<OutstandingRow | null>(null)

  useEffect(() => {
    let live = true
    fetchOutstanding(branch, bucket, q, PAGE, page * PAGE)
      .then((d) => { if (live) { setData(d); setError(null) } })
      .catch((e) => { if (live) setError(errorText(e)) })
    return () => { live = false }
  }, [branch, bucket, q, page, reloadKey])

  const b = data?.buckets
  const esc = data?.escalate_after_days ?? 30
  const pick = (k: OutstandingBucket | null) => { setBucket(k); setPage(0) }
  const tiles: [OutstandingBucket, string, boolean][] = [['0_7', '0–7 days', false], ['8_30', `8–${esc} days`, false], ['30_plus', `${esc}+ days`, true], ['past_expected', 'Credit past its date', true]]

  const excel = async () => {
    const rows: OutstandingRow[] = []
    for (;;) {
      const d = await fetchOutstanding(branch, bucket, q, 2000, rows.length)
      rows.push(...d.rows)
      if (d.rows.length === 0 || rows.length >= d.total) break
    }
    const XLSX = await import('xlsx')
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows.map((r) => ({
      Vehicle: r.reg_number, Customer: r.customer_name, Mobile: r.customer_mobile, 'Invoice no.': r.invoice_number, 'Invoice date': r.invoice_date, 'Job card': r.job_card_number, Days: r.age_days,
      Bill: r.amount, Received: r.received, Outstanding: r.due, Credit: r.credit ? CREDIT_LABEL[r.credit.status] : 'No credit', 'Pays by': r.credit?.status === 'approved' ? r.credit.expected_date : '',
      'Last follow-up': r.last_followup_note, 'Next follow-up': r.next_followup_date,
    }))), 'Outstanding')
    XLSX.writeFile(book, `Ajmer-Road-outstanding-${today}.xlsx`)
  }

  return (
    <>
      <div className="adk-tiles bdk-tiles--4">
        {tiles.map(([k, label, bad]) => (
          <button key={k} type="button" className={`adk-tile ${bucket === k ? 'is-active' : ''} ${bad && b?.[k].count ? 'adk-tile--bad' : ''}`} onClick={() => pick(bucket === k ? null : k)}>
            <span>{label}</span><strong>{inr(b?.[k].amount)}</strong><small>{count(b?.[k].count, 'bill')}</small>
          </button>
        ))}
      </div>
      <div className="adk-chips-row">
        {([[null, 'All unpaid', b?.all], ['no_credit', 'Without approved credit', b?.no_credit], ['followup_due', 'Follow-up due', b?.followup_due]] as const).map(([k, label, n]) => (
          <button key={label} type="button" aria-pressed={bucket === k} className={`adk-fchip ${bucket === k ? 'is-active' : ''}`} onClick={() => pick(k)}>{label}{n ? ` (${n.count} · ${inr(n.amount)})` : ''}</button>
        ))}
        <span className="adk-muted">Days count from the bill date.</span>
        <input className="inp bdk-search" value={search} aria-label="Search unpaid bills" placeholder="Vehicle, invoice, name, phone" onChange={(e) => { setSearch(e.target.value); setPage(0) }} />
        <button type="button" className="btn btn--sm" disabled={!data?.total} onClick={() => { excel().catch((e) => setError(errorText(e))) }}>Excel</button>
      </div>
      {error && <div className="adk-banner adk-banner--bad">{error}</div>}
      <div className="brx-panel acct-table-panel">
        {!data ? <div className="brx-settle-status">{error ? 'The list did not load.' : 'Loading unpaid bills…'}</div>
          : data.rows.length === 0 ? <div className="brx-settle-status">Nothing is owed in this view.</div>
          : (
            <div className="acct-table-scroll">
              <table className="brx-settle-table">
                <thead><tr><th>Customer / bill</th><th>Owed</th><th>Days</th><th>Status</th><th>Follow-up</th><th>Actions</th></tr></thead>
                <tbody>
                  {data.rows.map((r) => (
                    <tr key={r.id}>
                      <td><BillWho b={r} /></td>
                      <td><strong>{inr(r.due)}</strong>{r.received > 0 && <div className="adk-muted">of {inr(r.amount)}</div>}</td>
                      <td className={r.age_days > esc ? 'adk-overdue' : undefined}>{r.age_days}</td>
                      <td><BillStatusChip bill={r} />{r.past_expected && <div className="adk-overdue bdk-note">Promised date passed</div>}</td>
                      <td style={{ maxWidth: 240 }}>
                        {r.last_followup_at ? <><div>{r.last_followup_note}</div><div className="adk-muted">{fmtWhen(r.last_followup_at)} · {r.last_followup_by}</div></> : <span className="adk-muted">None yet</span>}
                        <div className={r.followup_due ? 'adk-overdue bdk-note' : 'adk-muted bdk-note'}>{r.followup_due ? 'Call due' : 'Next'} {fmtDay(r.next_followup_date)}</div>
                      </td>
                      <td>
                        <div className="bdk-actions">
                          <button type="button" className={`btn btn--sm ${canModify ? 'btn--primary' : ''}`} onClick={() => onOpen(r.id)}>{canModify ? 'Capture' : 'Open'}</button>
                          {canModify && <button type="button" className="btn btn--sm" onClick={() => setTarget(r)}>Log follow-up</button>}
                          {canModify && r.credit?.status !== 'approved' && r.credit?.status !== 'requested' && <button type="button" className="btn btn--sm" onClick={() => onCredit(r)}>Request credit</button>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </div>
      <Pager page={page} size={PAGE} total={data?.total ?? 0} onPage={setPage} />
      {target && <FollowupModal branch={branch} row={target} today={today} every={data?.followup_every_days ?? 3} onClose={() => setTarget(null)} onSaved={() => { setTarget(null); onChanged(`Follow-up saved for ${target.reg_number || target.invoice_number}.`) }} />}
    </>
  )
}

function FollowupModal({ branch, row, today, every, onSaved, onClose }: { branch: string; row: OutstandingRow; today: string; every: number; onSaved: () => void; onClose: () => void }) {
  const [note, setNote] = useState('')
  const [next, setNext] = useState(istAddDays(today, every))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      await logDeskFollowup(branch, row.id, note.trim(), next)
      onSaved()
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }
  return (
    <Modal title={`Follow-up · ${row.invoice_number}`} size="sm" busy={busy} onClose={onClose}
      foot={<>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn--primary" disabled={busy || !note.trim() || !next || next < today} onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</button>
      </>}>
      <BillWho b={row} />
      <p>Owed <strong>{inr(row.due)}</strong> for {count(row.age_days, 'day')}</p>
      <label className="brx-field"><span className="brx-field-label">What did the customer say?</span>
        <textarea className="inp" rows={3} autoFocus value={note} placeholder="e.g. Will pay by UPI on Friday" onChange={(e) => setNote(e.target.value)} /></label>
      <label className="brx-field"><span className="brx-field-label">Next follow-up</span>
        <input className="inp" type="date" min={today} value={next} onChange={(e) => setNext(e.target.value)} /></label>
      {error && <div className="adk-banner adk-banner--bad">{error}</div>}
    </Modal>
  )
}
