import { useEffect, useMemo, useState } from 'react'
import { classifyTxn, fetchTxns, type BankTxn } from '../../lib/api/insuranceRenewalAccounts'
import { Empty, NON_INSURANCE_KINDS, errText, exportXlsx, fmtDate, inr, todayYmd, type ViewProps } from './shared'

const AGE = [{ l: '0–3 days', a: 0, b: 3 }, { l: '4–7 days', a: 4, b: 7 }, { l: '8–15 days', a: 8, b: 15 }, { l: '16–30 days', a: 16, b: 30 }, { l: 'Over 30 days', a: 31, b: 1e9 }]

export function UnidentifiedView({ notify, refresh, refreshKey }: ViewProps) {
  const [rows, setRows] = useState<BankTxn[]>([])
  const [show, setShow] = useState<'open' | 'non_insurance'>('open')
  useEffect(() => {
    fetchTxns(show === 'open' ? { category: 'open' } : { category: 'non_insurance' })
      .then((r) => setRows(r.filter((t) => t.credit > 0 && (show !== 'open' || t.unallocated > 0))))
      .catch((e) => notify(errText(e, 'Could not load'), false))
  }, [show, refreshKey, notify])
  const ageing = useMemo(() => AGE.map((g) => { const l = rows.filter((t) => t.age_days >= g.a && t.age_days <= g.b); return { ...g, n: l.length, amt: l.reduce((x, t) => x + t.unallocated, 0) } }), [rows])
  const act = (t: BankTxn, cat: 'non_insurance' | 'unidentified' | 'unclassified', kind: string | null) => {
    classifyTxn(t.id, cat, kind, null).then(() => refresh(cat === 'unclassified' ? 'Moved back to matching' : 'Saved')).catch((e) => notify(errText(e, 'Failed'), false))
  }
  return (
    <div>
      <div className="ira-bar">
        <div className="tabs">
          <button type="button" className={`tab ${show === 'open' ? 'is-active' : ''}`} onClick={() => setShow('open')}>Unmatched / unidentified</button>
          <button type="button" className={`tab ${show === 'non_insurance' ? 'is-active' : ''}`} onClick={() => setShow('non_insurance')}>Marked non-insurance</button>
        </div>
        <span className="ira-bar__grow" />
        <button type="button" className="btn btn--sm btn--ghost" disabled={!rows.length} onClick={() => exportXlsx(`ira-unidentified-${todayYmd()}`, [{ name: 'Credits', rows: rows.map((t) => ({ Date: t.txn_date, Narration: t.narration, UTR: t.utr, Payer: t.payer_name, VPA: t.payer_vpa, Credit: t.credit, Unmatched: t.unallocated, 'Age days': t.age_days, Category: t.category, Kind: t.non_insurance_kind, Note: t.category_note, Source: t.source })) }])}>Excel</button>
      </div>
      {show === 'open' ? (
        <div className="ira-cards">
          {ageing.map((g) => <div key={g.l} className={`ira-card ${g.a > 15 ? 'ira-card--bad' : g.a > 3 ? 'ira-card--warn' : ''}`}><span>{g.l}</span><strong>{g.n}</strong><em>{inr(g.amt)}</em></div>)}
        </div>
      ) : null}
      {rows.length ? (
        <div className="tbl-wrap">
          <table className="tbl ira-tbl">
            <thead><tr><th>Date</th><th>Payer</th><th>Narration</th><th>UTR</th><th className="num">Unmatched</th><th>Status</th><th /></tr></thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.id}>
                  <td>{fmtDate(t.txn_date)}<span className="ira-sub">{t.age_days} days</span></td><td>{t.payer_name ?? '—'}<span className="ira-sub">{t.payer_vpa ?? ''}</span></td>
                  <td>{t.narration?.slice(0, 80)}</td><td>{t.utr ?? '—'}</td><td className="num">{inr(show === 'open' ? t.unallocated : t.credit, 2)}</td>
                  <td>{t.category.replace('_', ' ')}{t.non_insurance_kind ? <span className="ira-sub">{t.non_insurance_kind}</span> : null}{t.category_note ? <span className="ira-sub">{t.category_note}</span> : null}</td>
                  <td className="ira-actions">
                    {show === 'open' ? (
                      <>
                        {t.category !== 'unidentified' ? <button type="button" className="btn btn--sm btn--ghost" onClick={() => act(t, 'unidentified', null)}>Unidentified</button> : null}
                        <select className="inp inp--compact" defaultValue="" onChange={(e) => { if (e.target.value) act(t, 'non_insurance', e.target.value) }} aria-label="Non-insurance">
                          <option value="">Not insurance…</option>{NON_INSURANCE_KINDS.map((k) => <option key={k}>{k}</option>)}
                        </select>
                      </>
                    ) : <button type="button" className="btn btn--sm btn--ghost" onClick={() => act(t, 'unclassified', null)}>Back to matching</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <Empty>Nothing here.</Empty>}
      <p className="ira-note">Match a credit to a case on Payment Reconciliation. Unidentified money is followed up with salespersons; nothing is written off automatically.</p>
    </div>
  )
}
