import { useEffect, useState } from 'react'
import {
  fetchBankAccounts, fetchImportBatches, fetchTxns, importBankRows, sha256Hex, syncPaymentInbox, upsertBankAccount,
  type BankAccount, type BankTxn, type ImportSummary,
} from '../../lib/api/insuranceRenewalAccounts'
import { parseBankStatement, readGrid, type BankParse } from '../../lib/ira/parsers'
import { BRANCHES, Empty, Field, addDays, errText, fmtDate, fmtDateTime, inr, todayYmd, type ViewProps } from './shared'

type Sub = 'upload' | 'inbox' | 'ledger' | 'accounts'

export function BankStatementView(props: ViewProps) {
  const [sub, setSub] = useState<Sub>('upload')
  const [accounts, setAccounts] = useState<BankAccount[]>([])
  useEffect(() => { void fetchBankAccounts().then(setAccounts).catch(() => setAccounts([])) }, [props.refreshKey])
  return (
    <div>
      <div className="ira-bar">
        <div className="tabs" role="tablist">
          <button type="button" className={`tab ${sub === 'upload' ? 'is-active' : ''}`} onClick={() => setSub('upload')}>Upload statement</button>
          <button type="button" className={`tab ${sub === 'inbox' ? 'is-active' : ''}`} onClick={() => setSub('inbox')}>Payment Inbox</button>
          <button type="button" className={`tab ${sub === 'ledger' ? 'is-active' : ''}`} onClick={() => setSub('ledger')}>Bank ledger</button>
          <button type="button" className={`tab ${sub === 'accounts' ? 'is-active' : ''}`} onClick={() => setSub('accounts')}>Our bank accounts</button>
        </div>
      </div>
      {sub === 'upload' ? <Upload {...props} accounts={accounts} /> : null}
      {sub === 'inbox' ? <Inbox {...props} /> : null}
      {sub === 'ledger' ? <Ledger {...props} accounts={accounts} /> : null}
      {sub === 'accounts' ? <Accounts {...props} accounts={accounts} /> : null}
    </div>
  )
}

function Upload({ notify, refresh, accounts }: ViewProps & { accounts: BankAccount[] }) {
  const [acct, setAcct] = useState<number | ''>('')
  const [file, setFile] = useState<File | null>(null)
  const [parsed, setParsed] = useState<BankParse | null>(null)
  const [preview, setPreview] = useState<ImportSummary<{ i: number; status: string }> | null>(null)
  const [done, setDone] = useState<ImportSummary<{ i: number; status: string }> | null>(null)
  const [busy, setBusy] = useState(false)
  const [batches, setBatches] = useState<Awaited<ReturnType<typeof fetchImportBatches>>>([])
  useEffect(() => { void fetchImportBatches('bank_statement').then(setBatches).catch(() => setBatches([])) }, [done])

  const onFile = async (f: File | undefined) => {
    if (!f) return
    if (!acct) { notify('Choose the bank account first', false); return }
    if (/\.pdf$/i.test(f.name)) { notify('PDF statements: download the Excel/CSV version from net banking instead (PDF tables cannot be read reliably).', false); return }
    setBusy(true); setPreview(null); setDone(null)
    try {
      const p = parseBankStatement(await readGrid(f), `acct${acct}`)
      setFile(f); setParsed(p)
      setPreview(await importBankRows(Number(acct), f.name, await sha256Hex(f), p.rows, false))
    } catch (e) { notify(errText(e, 'Could not read the statement'), false); setParsed(null) } finally { setBusy(false) }
  }
  const commit = async () => {
    if (!parsed || !file || !acct) return
    setBusy(true)
    try {
      const r = await importBankRows(Number(acct), file.name, await sha256Hex(file), parsed.rows, true)
      setDone(r); setPreview(null)
      refresh(`${r.new} new bank lines saved · ${r.duplicate ?? 0} already present`)
    } catch (e) { notify(errText(e, 'Import failed'), false) } finally { setBusy(false) }
  }
  const status = new Map((preview ?? done)?.results.map((r) => [r.i, r.status]) ?? [])
  const shown = preview ?? done

  return (
    <div>
      <div className="ira-grid-3" style={{ alignItems: 'end' }}>
        <Field label="Bank account *">
          <select className="inp" value={acct} onChange={(e) => { setAcct(e.target.value ? Number(e.target.value) : ''); setParsed(null); setPreview(null) }}>
            <option value="">Choose…</option>
            {accounts.filter((a) => a.is_active).map((a) => <option key={a.id} value={a.id}>{a.label}{a.account_last4 ? ` ••${a.account_last4}` : ''}</option>)}
          </select>
        </Field>
        <Field label="Statement file (XLSX / XLS / CSV)">
          <input className="inp" type="file" accept=".xlsx,.xls,.csv,.pdf" disabled={busy || !acct} onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = '' }} />
        </Field>
        <div className="ira-field">{busy ? <span className="ira-muted">Working…</span> : null}</div>
      </div>
      {!accounts.length ? <div className="ira-warn">Add your receiving bank accounts first (tab “Our bank accounts”, accounts manager).</div> : null}
      {parsed && shown ? (
        <>
          <p className="ira-note">Columns found: {Object.entries(parsed.columns).map(([k, v]) => `${k} = “${v}”`).join(' · ')}. {parsed.skipped ? `${parsed.skipped} non-transaction lines ignored.` : ''}</p>
          <div className="ira-cards">
            <div className="ira-card ira-card--ok"><span>New lines</span><strong>{shown.new}</strong></div>
            <div className="ira-card"><span>Already imported</span><strong>{shown.duplicate ?? 0}</strong></div>
            <div className="ira-card ira-card--bad"><span>Invalid</span><strong>{shown.invalid}</strong></div>
            <div className="ira-card"><span>Credits in file</span><strong className="num">{inr(shown.credit_total)}</strong></div>
            <div className="ira-card"><span>Debits in file</span><strong className="num">{inr(shown.debit_total)}</strong></div>
          </div>
          {done ? <div className="ira-ok">Saved. Uploading the same or an overlapping statement again adds only lines not already present.</div> : (
            <button type="button" className="btn btn--primary" disabled={busy || !preview?.new} onClick={() => void commit()}>Save {preview?.new ?? 0} new lines</button>
          )}
          <div className="tbl-wrap" style={{ marginTop: 10 }}>
            <table className="tbl ira-tbl">
              <thead><tr><th>Date</th><th>Narration</th><th>UTR / ref.</th><th>Payer</th><th className="num">Credit</th><th className="num">Debit</th><th>Status</th></tr></thead>
              <tbody>
                {parsed.rows.slice(0, 400).map((r) => (
                  <tr key={r.i}>
                    <td>{fmtDate(r.txn_date)}</td><td>{r.narration?.slice(0, 70)}</td><td>{r.utr ?? r.reference ?? '—'}</td><td>{r.payer_name ?? '—'}</td>
                    <td className="num">{r.credit ? inr(r.credit, 2) : ''}</td><td className="num">{r.debit ? inr(r.debit, 2) : ''}</td>
                    <td><span className={`pill ${status.get(r.i) === 'new' ? 'g' : status.get(r.i) === 'invalid' ? 'r' : ''}`}>{status.get(r.i) ?? ''}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : <Empty>Choose the account, then the statement downloaded from net banking. You see a preview first; nothing is saved until you confirm.</Empty>}
      {batches.length ? (
        <div className="ira-section" style={{ marginTop: 12 }}>
          <h4>Recent statement uploads</h4>
          <table className="tbl ira-tbl"><tbody>
            {batches.slice(0, 10).map((b) => <tr key={b.id}><td>{fmtDateTime(b.created_at)}</td><td>{b.file_name}</td><td>{b.counts.new ?? 0} new · {b.counts.duplicate ?? 0} dup</td><td>{b.created_by_employee_code ?? ''}</td></tr>)}
          </tbody></table>
        </div>
      ) : null}
    </div>
  )
}

function Inbox({ notify, refresh, refreshKey }: ViewProps) {
  const [since, setSince] = useState(addDays(todayYmd(), -30))
  const [busy, setBusy] = useState(false)
  const [last, setLast] = useState<Record<string, unknown> | null>(null)
  const [rows, setRows] = useState<BankTxn[]>([])
  useEffect(() => { void fetchTxns({ source: 'payment_inbox' }).then(setRows).catch(() => setRows([])) }, [refreshKey, last])
  return (
    <div>
      <p className="ira-note">Brings credits from the Payment Inbox (Ops Billing) into this ledger: entries tagged Insurance Renewal and entries still unlinked there. Read-only — nothing is changed in the Payment Inbox. Then match them on Payment Reconciliation.</p>
      <div className="ira-bar">
        <label className="ira-muted">Received since <input className="inp inp--compact" type="date" value={since} onChange={(e) => setSince(e.target.value)} /></label>
        <button type="button" className="btn btn--primary btn--sm" disabled={busy} onClick={() => {
          setBusy(true)
          syncPaymentInbox(since).then((r) => { setLast(r); refresh(`Payment Inbox: ${r.fetched} read · ${r.new} new · ${r.duplicate} already here`) })
            .catch((e) => notify(errText(e, 'Sync failed'), false)).finally(() => setBusy(false))
        }}>{busy ? 'Syncing…' : 'Sync now'}</button>
      </div>
      {last ? <div className="ira-ok">Last sync: {String(last.fetched)} read, {String(last.new)} new, {String(last.duplicate)} already present, {String(last.status_updated ?? 0)} status changes.</div> : null}
      {rows.length ? (
        <div className="tbl-wrap">
          <table className="tbl ira-tbl">
            <thead><tr><th>Received</th><th>Payer</th><th>Reference</th><th>Via</th><th>Inbox status</th><th className="num">Amount</th><th className="num">Unmatched</th><th>Here</th></tr></thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.id}>
                  <td>{fmtDate(t.txn_date)} {t.txn_time ?? ''}</td><td>{t.payer_name ?? '—'}<span className="ira-sub">{t.payer_vpa ?? ''}</span></td><td>{t.utr ?? '—'}</td>
                  <td>{t.narration}</td><td>{t.inbox_status ?? '—'}</td><td className="num">{inr(t.credit, 2)}</td><td className="num">{inr(t.unallocated, 2)}</td>
                  <td><span className={`pill ${t.category === 'insurance' ? 'g' : t.category === 'non_insurance' ? '' : 'w'}`}>{t.category.replace('_', ' ')}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <Empty>No Payment Inbox entries synced yet.</Empty>}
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
