import { useEffect, useMemo, useState } from 'react'
import {
  allocate, autoConfirmExactUtr, classifyTxn, fetchLedger, fetchLedgerByIds, fetchSettings, fetchTxns, suggestForTxn,
  type BankTxn, type IraSettings, type LedgerRow, type Suggestion,
} from '../../lib/api/insuranceRenewalAccounts'
import { Empty, NON_INSURANCE_KINDS, ReconPill, addDays, errText, fmtDate, inr, todayYmd, type ViewProps } from './shared'

interface Line { renewal: LedgerRow; amount: string; score: number | null; reasons: string[]; claim_id: number | null }

export function ReconciliationView({ notify, refresh, refreshKey, openCase }: ViewProps) {
  const [txns, setTxns] = useState<BankTxn[]>([])
  const [from, setFrom] = useState(addDays(todayYmd(), -60))
  const [search, setSearch] = useState('')
  const [sel, setSel] = useState<BankTxn | null>(null)
  const [sugg, setSugg] = useState<Array<Suggestion & { renewal?: LedgerRow }>>([])
  const [lines, setLines] = useState<Line[]>([])
  const [find, setFind] = useState('')
  const [found, setFound] = useState<LedgerRow[]>([])
  const [busy, setBusy] = useState(false)
  const [settings, setSettings] = useState<IraSettings | null>(null)

  useEffect(() => { void fetchSettings().then(setSettings).catch(() => null) }, [])
  useEffect(() => {
    const t = setTimeout(() => {
      fetchTxns({ category: 'open', from, search: search || undefined })
        .then((r) => setTxns(r.filter((x) => x.credit > 0 && x.unallocated > 0)))
        .catch((e) => notify(errText(e, 'Could not load bank credits'), false))
    }, 250)
    return () => clearTimeout(t)
  }, [from, search, refreshKey, notify])

  useEffect(() => {
    setLines([]); setSugg([])
    if (!sel) return
    let live = true
    suggestForTxn(sel.id, 5).then(async (s) => {
      const ledger = await fetchLedgerByIds(s.map((x) => x.renewal_id)).catch(() => [] as LedgerRow[])
      const byId = new Map(ledger.map((r) => [r.id, r]))
      if (live) setSugg(s.map((x) => ({ ...x, renewal: byId.get(x.renewal_id) })))
    }).catch((e) => notify(errText(e, 'Could not get suggestions'), false))
    return () => { live = false }
  }, [sel, notify])

  useEffect(() => {
    if (find.trim().length < 3) { setFound([]); return }
    const t = setTimeout(() => { void fetchLedger({ search: find, status: 'open', limit: 20 }).then(setFound).catch(() => setFound([])) }, 300)
    return () => clearTimeout(t)
  }, [find])

  const total = lines.reduce((a, l) => a + (Number(l.amount) || 0), 0)
  const left = sel ? Math.round((sel.unallocated - total) * 100) / 100 : 0

  const addLine = (r: LedgerRow, s?: Suggestion) => {
    if (!sel) return
    if (lines.some((l) => l.renewal.id === r.id)) return
    const remaining = sel.unallocated - total
    const amt = Math.max(0, Math.min(remaining, r.outstanding > 0 ? r.outstanding : remaining))
    setLines((ls) => [...ls, { renewal: r, amount: String(Math.round(amt * 100) / 100), score: s?.score ?? null, reasons: s?.reasons ?? ['Chosen by search'], claim_id: s?.claim_id ?? null }])
  }

  const confirm = async () => {
    if (!sel || !lines.length) return
    if (left < -0.001) { notify('Total is more than the unallocated amount of this credit', false); return }
    const over = lines.filter((l) => Number(l.amount) > l.renewal.outstanding + 0.001 && l.renewal.outstanding > 0)
    if (over.length && !window.confirm(`${over.map((l) => l.renewal.renewal_no).join(', ')}: amount is more than the balance — the extra becomes excess (refundable). Continue?`)) return
    setBusy(true)
    try {
      await allocate(sel.id, lines.map((l) => ({ renewal_id: l.renewal.id, amount: Number(l.amount), score: l.score, reasons: l.reasons, claim_id: l.claim_id })))
      refresh(`${inr(total, 2)} confirmed against ${lines.length} case${lines.length > 1 ? 's' : ''}`)
      setSel(null)
    } catch (e) { notify(errText(e, 'Could not confirm'), false) } finally { setBusy(false) }
  }

  const classify = async (category: 'non_insurance' | 'unidentified', kind: string | null) => {
    if (!sel) return
    const note = category === 'non_insurance' ? window.prompt('Note (optional)') ?? '' : window.prompt('Why is it unidentified? (optional)') ?? ''
    setBusy(true)
    try { await classifyTxn(sel.id, category, kind, note || null); refresh(category === 'non_insurance' ? 'Marked as not insurance' : 'Kept as unidentified'); setSel(null) }
    catch (e) { notify(errText(e, 'Failed'), false) } finally { setBusy(false) }
  }

  const totalOpen = useMemo(() => txns.reduce((a, t) => a + t.unallocated, 0), [txns])

  return (
    <div>
      <div className="ira-bar">
        <label className="ira-muted">Credits since <input className="inp inp--compact" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <input className="inp ira-bar__grow" placeholder="Search narration, UTR, payer" value={search} onChange={(e) => setSearch(e.target.value)} />
        {settings?.auto_confirm_exact_utr ? (
          <button type="button" className="btn btn--sm btn--soft" disabled={busy} onClick={() => { setBusy(true); autoConfirmExactUtr().then((n) => refresh(`${n} exact-UTR matches confirmed`)).catch((e) => notify(errText(e, 'Failed'), false)).finally(() => setBusy(false)) }}>Auto-confirm exact UTR</button>
        ) : <span className="ira-muted" title="Admin can switch it on in settings">Auto-confirm is off</span>}
      </div>
      <div className="ira-split">
        <div className="ira-pane">
          <div className="ira-pane__head"><span>Unmatched bank credits</span><span className="num">{txns.length} · {inr(totalOpen)}</span></div>
          <div className="ira-pane__body">
            {txns.length ? (
              <table className="tbl ira-tbl">
                <thead><tr><th>Date</th><th>Payer / narration</th><th>UTR</th><th className="num">Open ₹</th></tr></thead>
                <tbody>
                  {txns.map((t) => (
                    <tr key={t.id} className={`ira-click ${sel?.id === t.id ? 'is-sel' : ''}`} onClick={() => setSel(t)}>
                      <td>{fmtDate(t.txn_date)}<span className="ira-sub">{t.age_days}d</span></td>
                      <td>{t.payer_name ?? '—'}<span className="ira-sub">{t.narration?.slice(0, 60)}{t.source === 'payment_inbox' ? ' · Payment Inbox' : ''}</span></td>
                      <td>{t.utr ?? '—'}</td>
                      <td className="num">{inr(t.unallocated, 2)}{t.unallocated < t.credit ? <span className="ira-sub">of {inr(t.credit)}</span> : null}{t.category === 'unidentified' ? <span className="ira-sub">unidentified</span> : null}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <Empty>No unmatched credits. Upload a statement or sync the Payment Inbox.</Empty>}
          </div>
        </div>

        <div className="ira-pane">
          <div className="ira-pane__head">
            <span>{sel ? `${fmtDate(sel.txn_date)} · ${inr(sel.unallocated, 2)} · ${sel.payer_name ?? ''}` : 'Choose a credit on the left'}</span>
            {sel ? <span className={left < 0 ? 'ira-bad' : 'ira-muted'} style={{ margin: 0, padding: '0 6px' }}>Left {inr(left, 2)}</span> : null}
          </div>
          <div className="ira-pane__body">
            {sel ? (
              <>
                <p className="ira-note">{sel.narration}</p>
                <h4 style={{ margin: '4px 0 6px' }}>Suggested cases</h4>
                {sugg.length ? sugg.map((s, i) => (
                  <div key={s.renewal_id} className={`ira-sugg ${i === 0 ? 'is-top' : ''}`}>
                    <div className="ira-actions" style={{ justifyContent: 'space-between' }}>
                      <div>
                        <span className="ira-score">{s.score}</span>{' '}
                        <button type="button" className="ira-link" onClick={() => openCase(s.renewal_id)}>{s.renewal?.renewal_no ?? `#${s.renewal_id}`}</button>{' '}
                        {s.renewal?.customer_name} · {s.renewal?.policy_no} · balance {inr(s.outstanding)}
                        {s.renewal ? <> <ReconPill status={s.renewal.recon_status} /></> : null}
                      </div>
                      <button type="button" className="btn btn--sm btn--soft" disabled={!s.renewal || lines.some((l) => l.renewal.id === s.renewal_id)} onClick={() => s.renewal && addLine(s.renewal, s)}>Use</button>
                    </div>
                    <ul className="ira-reasons">{s.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
                  </div>
                )) : <p className="ira-muted">No case scores high enough. Search below.</p>}

                <h4 style={{ margin: '10px 0 6px' }}>Search a case (split across several if needed)</h4>
                <input className="inp" placeholder="Customer, policy, reg. no., mobile" value={find} onChange={(e) => setFind(e.target.value)} />
                {found.map((r) => (
                  <div key={r.id} className="ira-actions" style={{ justifyContent: 'space-between', borderBottom: '1px solid var(--border)', padding: '6px 0' }}>
                    <span>{r.renewal_no} · {r.customer_name} · {r.policy_no} · balance {inr(r.outstanding)}</span>
                    <button type="button" className="btn btn--sm btn--ghost" disabled={lines.some((l) => l.renewal.id === r.id)} onClick={() => addLine(r)}>Add</button>
                  </div>
                ))}

                {lines.length ? (
                  <div className="ira-section" style={{ marginTop: 10 }}>
                    <h4>To confirm</h4>
                    {lines.map((l) => (
                      <div key={l.renewal.id} className="ira-actions" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                        <span>{l.renewal.renewal_no} · {l.renewal.customer_name} (balance {inr(l.renewal.outstanding)})</span>
                        <span className="ira-actions">
                          <input className="inp inp--compact" style={{ width: 110 }} inputMode="decimal" value={l.amount} onChange={(e) => setLines((ls) => ls.map((x) => x.renewal.id === l.renewal.id ? { ...x, amount: e.target.value } : x))} />
                          <button type="button" className="btn btn--sm btn--ghost" onClick={() => setLines((ls) => ls.filter((x) => x.renewal.id !== l.renewal.id))}>×</button>
                        </span>
                      </div>
                    ))}
                    <button type="button" className="btn btn--primary" disabled={busy || left < -0.001 || total <= 0} onClick={() => void confirm()}>Confirm {inr(total, 2)}</button>
                  </div>
                ) : null}

                <div className="ira-section" style={{ marginTop: 10 }}>
                  <h4>Not an insurance renewal payment?</h4>
                  <div className="ira-actions" style={{ justifyContent: 'flex-start' }}>
                    <select className="inp inp--compact" defaultValue="" onChange={(e) => { if (e.target.value) void classify('non_insurance', e.target.value); e.target.value = '' }} aria-label="Non-insurance kind">
                      <option value="">Mark as non-insurance…</option>{NON_INSURANCE_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
                    </select>
                    <button type="button" className="btn btn--sm btn--ghost" disabled={busy} onClick={() => void classify('unidentified', null)}>Keep unidentified</button>
                  </div>
                </div>
              </>
            ) : <Empty>Suggestions use UTR first, then amount and date, then payer name and earlier verified payers.</Empty>}
          </div>
        </div>
      </div>
    </div>
  )
}
