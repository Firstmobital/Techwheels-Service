import { useEffect, useState } from 'react'
import { fetchBankAccounts, fetchTxns, upsertBankAccount, type BankAccount, type BankTxn } from '../../lib/api/insuranceRenewalAccounts'
import { PaymentInboxView } from './PaymentInboxView'
import { BRANCHES, Field, addDays, errText, fmtDate, inr, todayYmd, type ViewProps } from './shared'

type Sub = 'payments' | 'ledger' | 'accounts'

export function BankStatementView(props: ViewProps) {
  const [sub, setSub] = useState<Sub>('payments')
  const [accounts, setAccounts] = useState<BankAccount[]>([])
  useEffect(() => { void fetchBankAccounts().then(setAccounts).catch(() => setAccounts([])) }, [props.refreshKey])
  return (
    <div>
      <div className="ira-bar">
        <div className="tabs" role="tablist">
          <button type="button" className={`tab ${sub === 'payments' ? 'is-active' : ''}`} onClick={() => setSub('payments')}>Payments</button>
          <button type="button" className={`tab ${sub === 'ledger' ? 'is-active' : ''}`} onClick={() => setSub('ledger')}>Bank ledger</button>
          <button type="button" className={`tab ${sub === 'accounts' ? 'is-active' : ''}`} onClick={() => setSub('accounts')}>Our bank accounts</button>
        </div>
      </div>
      {sub === 'payments' ? <PaymentInboxView {...props} /> : null}
      {sub === 'ledger' ? <Ledger {...props} accounts={accounts} /> : null}
      {sub === 'accounts' ? <Accounts {...props} accounts={accounts} /> : null}
    </div>
  )
}

function Ledger({ notify, refreshKey, accounts }: ViewProps & { accounts: BankAccount[] }) {
  const [acct, setAcct] = useState<number | ''>('')
  const [from, setFrom] = useState(addDays(todayYmd(), -30))
  const [to, setTo] = useState(todayYmd())
  const [kind, setKind] = useState<'credit' | 'debit' | ''>('credit')
  const [search, setSearch] = useState('')
  const [rows, setRows] = useState<BankTxn[]>([])
  useEffect(() => {
    const t = setTimeout(() => {
      fetchTxns({ bankAccountId: acct || null, from, to, creditsOnly: kind === 'credit', debitsOnly: kind === 'debit', search: search || undefined })
        .then(setRows).catch((e) => notify(errText(e, 'Could not load'), false))
    }, 300)
    return () => clearTimeout(t)
  }, [acct, from, to, kind, search, refreshKey, notify])
  return (
    <div>
      <div className="ira-bar">
        <select className="inp inp--compact" value={acct} onChange={(e) => setAcct(e.target.value ? Number(e.target.value) : '')} aria-label="Account">
          <option value="">All accounts + Payment Inbox</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
        </select>
        <input className="inp inp--compact" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" />
        <input className="inp inp--compact" type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" />
        <select className="inp inp--compact" value={kind} onChange={(e) => setKind(e.target.value as 'credit' | 'debit' | '')} aria-label="Type">
          <option value="credit">Credits</option><option value="debit">Debits</option><option value="">Both</option>
        </select>
        <input className="inp ira-bar__grow" placeholder="Search narration, UTR, payer" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <div className="tbl-wrap">
        <table className="tbl ira-tbl">
          <thead><tr><th>Date</th><th>Narration</th><th>UTR</th><th>Payer</th><th className="num">Credit</th><th className="num">Debit</th><th className="num">Matched</th><th>Category</th></tr></thead>
          <tbody>
            {rows.map((t) => (
              <tr key={t.id}>
                <td>{fmtDate(t.txn_date)}</td><td>{t.narration?.slice(0, 70)}{t.source === 'payment_inbox' ? <span className="ira-sub">Payment Inbox</span> : null}</td><td>{t.utr ?? '—'}</td><td>{t.payer_name ?? '—'}</td>
                <td className="num">{t.credit ? inr(t.credit, 2) : ''}</td><td className="num">{t.debit ? inr(t.debit, 2) : ''}</td><td className="num">{t.credit ? inr(t.allocated, 2) : ''}</td>
                <td>{t.category.replace('_', ' ')}{t.non_insurance_kind ? <span className="ira-sub">{t.non_insurance_kind}</span> : null}</td>
              </tr>
            ))}
            {!rows.length ? <tr><td colSpan={8} className="ira-muted">No lines.</td></tr> : null}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function Accounts({ roles, notify, refresh, accounts }: ViewProps & { accounts: BankAccount[] }) {
  const [v, setV] = useState({ label: '', bank_name: '', last4: '', branch: '' })
  return (
    <div>
      <table className="tbl ira-tbl">
        <thead><tr><th>Label</th><th>Bank</th><th>Last 4</th><th>Branch</th><th>Active</th><th /></tr></thead>
        <tbody>
          {accounts.map((a) => (
            <tr key={a.id}>
              <td>{a.label}</td><td>{a.bank_name ?? '—'}</td><td>{a.account_last4 ?? '—'}</td><td>{a.branch ?? '—'}</td><td>{a.is_active ? 'Yes' : 'No'}</td>
              <td>{roles.isAccountsManager ? <button type="button" className="btn btn--sm btn--ghost" onClick={() => void upsertBankAccount({ id: a.id, label: a.label, bank_name: a.bank_name ?? '', last4: a.account_last4 ?? '', branch: a.branch ?? '', active: !a.is_active }).then(() => refresh('Saved')).catch((e) => notify(errText(e, 'Failed'), false))}>{a.is_active ? 'Deactivate' : 'Activate'}</button> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {roles.isAccountsManager ? (
        <div className="ira-grid-4" style={{ alignItems: 'end', marginTop: 12 }}>
          <Field label="Label *"><input className="inp" value={v.label} onChange={(e) => setV({ ...v, label: e.target.value })} placeholder="HDFC Current Sitapura" /></Field>
          <Field label="Bank"><input className="inp" value={v.bank_name} onChange={(e) => setV({ ...v, bank_name: e.target.value })} /></Field>
          <Field label="Last 4 digits"><input className="inp" maxLength={4} inputMode="numeric" value={v.last4} onChange={(e) => setV({ ...v, last4: e.target.value.replace(/\D/g, '') })} /></Field>
          <Field label="Branch">
            <select className="inp" value={v.branch} onChange={(e) => setV({ ...v, branch: e.target.value })}><option value="">—</option>{BRANCHES.map((b) => <option key={b}>{b}</option>)}</select>
          </Field>
          <div className="ira-field"><button type="button" className="btn btn--primary btn--sm" disabled={!v.label.trim()} onClick={() => void upsertBankAccount(v).then(() => { setV({ label: '', bank_name: '', last4: '', branch: '' }); refresh('Bank account added') }).catch((e) => notify(errText(e, 'Failed'), false))}>Add account</button></div>
        </div>
      ) : <p className="ira-note">Only the accounts manager can add bank accounts.</p>}
    </div>
  )
}
