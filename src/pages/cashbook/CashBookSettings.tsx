import { useEffect, useState } from 'react'
import * as XLSX from 'xlsx'
import {
  importTallyLedger,
  runAutoReceiptBackfill,
  saveCashBookBranch,
  saveCashBookHead,
  saveReceiptSource,
  saveVoucherSeries,
  VOUCHER_TYPE_LABEL,
  type BackfillResult,
  type CashBookBranch,
  type CashBookContext,
  type CashBookHead,
  type CashReceiptSource,
  type TallyImportSummary,
  type VoucherType,
} from '../../lib/api/cashBook'
import { formatDate, formatInr, money, parseTallyCashLedger, tallyRunningClosing, type TallyParseResult } from '../../lib/cashBook/core'

type Props = { ctx: CashBookContext; branch: CashBookBranch | null; onSaved: (msg: string) => void }

function useAsync() {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    setErr(null)
    try {
      await fn()
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Request failed')
    } finally {
      setBusy(false)
    }
  }
  return { busy, err, run, setErr }
}

function Section({ title, sub, children }: { title: string; sub?: string; children: React.ReactNode }) {
  return (
    <section className="card cb-set-card">
      <div className="card__head"><div><h3>{title}</h3>{sub ? <div className="sub">{sub}</div> : null}</div></div>
      <div className="card__body">{children}</div>
    </section>
  )
}

function BranchSettings({ branch, onSaved, isNew, onCancelNew }: { branch: CashBookBranch | null; onSaved: (m: string) => void; isNew: boolean; onCancelNew: () => void }) {
  const [name, setName] = useState(branch?.branch ?? '')
  const [opening, setOpening] = useState(String(branch?.opening_balance ?? '0'))
  const [openingDate, setOpeningDate] = useState(branch?.opening_date ?? '')
  const [autoFrom, setAutoFrom] = useState(branch?.auto_post_from ?? '')
  const [limit, setLimit] = useState(String(branch?.holding_limit ?? '150000'))
  const [bank, setBank] = useState(branch?.default_bank_account ?? 'STATE BANK OF INDIA-760445')
  const [active, setActive] = useState(branch?.is_active ?? true)
  const { busy, err, run } = useAsync()
  useEffect(() => {
    if (isNew) return
    setName(branch?.branch ?? '')
    setOpening(String(branch?.opening_balance ?? '0'))
    setOpeningDate(branch?.opening_date ?? '')
    setAutoFrom(branch?.auto_post_from ?? '')
    setLimit(String(branch?.holding_limit ?? '150000'))
    setBank(branch?.default_bank_account ?? 'STATE BANK OF INDIA-760445')
    setActive(branch?.is_active ?? true)
  }, [branch, isNew])
  const save = () => run(async () => {
    await saveCashBookBranch({
      branch: name.trim(), openingBalance: money(opening), openingDate, autoPostFrom: autoFrom,
      holdingLimit: money(limit), defaultBankAccount: bank.trim(), isActive: active,
    })
    onSaved(isNew ? `Branch ${name.trim()} added with its own RCPT / PYMT / CNTR series.` : `Branch ${name.trim()} saved.`)
  })
  return (
    <Section
      title={isNew ? 'New cash book branch' : `Branch: ${branch?.branch ?? ''}`}
      sub="Opening balance and dates lock once the branch has entries. Receipts from Accounts post automatically from the auto-post date."
    >
      <div className="cb-grid-3">
        {isNew ? (
          <label className="field"><span className="label">Branch name (as on employee location)</span>
            <input className="inp" value={name} placeholder="e.g. AJMER ROAD" onChange={(e) => setName(e.target.value)} /></label>
        ) : null}
        <label className="field"><span className="label">Opening cash (₹)</span>
          <input className="inp" type="number" step="0.01" value={opening} onChange={(e) => setOpening(e.target.value)} /></label>
        <label className="field"><span className="label">Opening date</span>
          <input className="inp" type="date" value={openingDate} onChange={(e) => setOpeningDate(e.target.value)} /></label>
        <label className="field"><span className="label">Auto receipts from</span>
          <input className="inp" type="date" value={autoFrom} onChange={(e) => setAutoFrom(e.target.value)} /></label>
        <label className="field"><span className="label">Holding limit (₹)</span>
          <input className="inp" type="number" step="1" value={limit} onChange={(e) => setLimit(e.target.value)} /></label>
        <label className="field"><span className="label">Default bank for deposits</span>
          <input className="inp" value={bank} onChange={(e) => setBank(e.target.value)} /></label>
        <label className="cb-check cb-check--field">
          <input type="checkbox" className="cbx" checked={active} onChange={(e) => setActive(e.target.checked)} /> Active
        </label>
      </div>
      {err ? <div className="brx-settle-banner is-error">{err}</div> : null}
      <div className="cb-actions">
        {isNew ? <button type="button" className="btn btn--ghost" onClick={onCancelNew}>Cancel</button> : null}
        <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save branch'}</button>
      </div>
    </Section>
  )
}

function formatPreview(prefix: string, n: number, pad: number): string {
  return `${prefix}${pad > 0 ? String(n).padStart(pad, '0') : String(n)}`
}

function VoucherSeriesSettings({ branch, onSaved }: { branch: CashBookBranch; onSaved: (m: string) => void }) {
  const [rows, setRows] = useState(() => (branch.voucher_series ?? []).map((s) => ({ ...s, nextStr: String(s.next_no), padStr: String(s.pad_width) })))
  useEffect(() => {
    setRows((branch.voucher_series ?? []).map((s) => ({ ...s, nextStr: String(s.next_no), padStr: String(s.pad_width) })))
  }, [branch])
  const { busy, err, run } = useAsync()
  const save = (t: VoucherType) => run(async () => {
    const r = rows.find((x) => x.voucher_type === t)
    if (!r) return
    const saved = await saveVoucherSeries({ branch: branch.branch, voucherType: t, prefix: r.prefix, nextNo: Number(r.nextStr), padWidth: Number(r.padStr) || 0 })
    onSaved(`${VOUCHER_TYPE_LABEL[t]} series saved. Next voucher ${saved.next_voucher}.`)
  })
  return (
    <Section title={`Voucher numbers: ${branch.branch}`} sub="Each branch has its own sequence per voucher type. The next number must be above the highest one already used.">
      <div className="tbl-wrap">
        <table className="tbl cb-tbl">
          <thead><tr><th>Type</th><th>Prefix</th><th>Next no.</th><th>Zero pad</th><th>Next voucher</th><th>Highest used</th><th /></tr></thead>
          <tbody>
            {rows.map((r, i) => {
              const set = (patch: Partial<typeof r>) => setRows(rows.map((x, j) => (j === i ? { ...x, ...patch } : x)))
              const next = Number(r.nextStr) || 0
              return (
                <tr key={r.voucher_type}>
                  <td>{VOUCHER_TYPE_LABEL[r.voucher_type]}</td>
                  <td><input className="inp inp--compact cb-w-prefix" value={r.prefix} onChange={(e) => set({ prefix: e.target.value })} /></td>
                  <td><input className="inp inp--compact cb-w-num" type="number" min={1} value={r.nextStr} onChange={(e) => set({ nextStr: e.target.value })} /></td>
                  <td><input className="inp inp--compact cb-w-pad" type="number" min={0} max={8} value={r.padStr} onChange={(e) => set({ padStr: e.target.value })} /></td>
                  <td className="mono">{formatPreview(r.prefix, next, Number(r.padStr) || 0)}</td>
                  <td className={`num ${next <= r.max_used ? 'cb-neg' : ''}`}>{r.max_used || '—'}</td>
                  <td><button type="button" className="btn btn--sm btn--soft" disabled={busy} onClick={() => void save(r.voucher_type)}>Save</button></td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {err ? <div className="brx-settle-banner is-error">{err}</div> : null}
    </Section>
  )
}

function HeadsSettings({ heads, onSaved }: { heads: CashBookHead[]; onSaved: (m: string) => void }) {
  const [rows, setRows] = useState(heads)
  useEffect(() => setRows(heads), [heads])
  const [nw, setNw] = useState({ name: '', kind: 'expense', veh: false })
  const { busy, err, run } = useAsync()
  const save = (h: CashBookHead) => run(async () => {
    await saveCashBookHead({ id: h.id, name: h.name, kind: h.kind, isVehicleRelated: h.is_vehicle_related, isActive: h.is_active, sortOrder: h.sort_order })
    onSaved(`Head ${h.name} saved.`)
  })
  const add = () => run(async () => {
    await saveCashBookHead({ id: null, name: nw.name, kind: nw.kind, isVehicleRelated: nw.veh, isActive: true })
    setNw({ name: '', kind: 'expense', veh: false })
    onSaved(`Head ${nw.name} added.`)
  })
  return (
    <Section title="Expense heads" sub="Vehicle-related heads always need a registration number. The salary head is fixed.">
      <div className="tbl-wrap">
        <table className="tbl cb-tbl">
          <thead><tr><th>Name</th><th>Kind</th><th className="ctr">Vehicle</th><th className="ctr">Active</th><th>Order</th><th /></tr></thead>
          <tbody>
            {rows.map((h, i) => {
              const set = (patch: Partial<CashBookHead>) => setRows(rows.map((x, j) => (j === i ? { ...x, ...patch } : x)))
              const fixed = h.kind === 'salary'
              return (
                <tr key={h.id}>
                  <td><input className="inp inp--compact" value={h.name} onChange={(e) => set({ name: e.target.value })} /></td>
                  <td>
                    {fixed ? 'salary' : (
                      <select className="sel inp--compact" value={h.kind} onChange={(e) => set({ kind: e.target.value as CashBookHead['kind'] })}>
                        <option value="expense">expense</option><option value="vendor">vendor</option>
                      </select>
                    )}
                  </td>
                  <td className="ctr"><input type="checkbox" className="cbx" checked={h.is_vehicle_related} disabled={fixed} onChange={(e) => set({ is_vehicle_related: e.target.checked })} /></td>
                  <td className="ctr"><input type="checkbox" className="cbx" checked={h.is_active} disabled={fixed} onChange={(e) => set({ is_active: e.target.checked })} /></td>
                  <td><input className="inp inp--compact cb-w-pad" type="number" value={h.sort_order} onChange={(e) => set({ sort_order: Number(e.target.value) })} /></td>
                  <td><button type="button" className="btn btn--sm btn--soft" disabled={busy} onClick={() => void save(h)}>Save</button></td>
                </tr>
              )
            })}
            <tr>
              <td><input className="inp inp--compact" placeholder="New head" value={nw.name} onChange={(e) => setNw({ ...nw, name: e.target.value })} /></td>
              <td>
                <select className="sel inp--compact" value={nw.kind} onChange={(e) => setNw({ ...nw, kind: e.target.value })}>
                  <option value="expense">expense</option><option value="vendor">vendor</option>
                </select>
              </td>
              <td className="ctr"><input type="checkbox" className="cbx" checked={nw.veh} onChange={(e) => setNw({ ...nw, veh: e.target.checked })} /></td>
              <td /><td />
              <td><button type="button" className="btn btn--sm btn--primary" disabled={busy || !nw.name.trim()} onClick={() => void add()}>Add</button></td>
            </tr>
          </tbody>
        </table>
      </div>
      {err ? <div className="brx-settle-banner is-error">{err}</div> : null}
    </Section>
  )
}

function SourcesSettings({ sources, onSaved }: { sources: CashReceiptSource[]; onSaved: (m: string) => void }) {
  const [rows, setRows] = useState(sources)
  useEffect(() => setRows(sources), [sources])
  const [nw, setNw] = useState({ name: '', veh: false, staff: false })
  const { busy, err, run } = useAsync()
  const save = (s: CashReceiptSource) => run(async () => {
    await saveReceiptSource({ id: s.id, name: s.name, needsVehicle: s.needs_vehicle, needsStaff: s.needs_staff, isActive: s.is_active, sortOrder: s.sort_order })
    onSaved(`Source ${s.name} saved.`)
  })
  const add = () => run(async () => {
    await saveReceiptSource({ id: null, name: nw.name, needsVehicle: nw.veh, needsStaff: nw.staff, isActive: true })
    setNw({ name: '', veh: false, staff: false })
    onSaved(`Source ${nw.name} added.`)
  })
  return (
    <Section title="Other receipt sources" sub="Only one source can be the staff advance return; it reduces the staff member's outstanding advance.">
      <div className="tbl-wrap">
        <table className="tbl cb-tbl">
          <thead><tr><th>Name</th><th className="ctr">Needs vehicle</th><th className="ctr">Staff advance return</th><th className="ctr">Active</th><th>Order</th><th /></tr></thead>
          <tbody>
            {rows.map((s, i) => {
              const set = (patch: Partial<CashReceiptSource>) => setRows(rows.map((x, j) => (j === i ? { ...x, ...patch } : x)))
              return (
                <tr key={s.id}>
                  <td><input className="inp inp--compact" value={s.name} onChange={(e) => set({ name: e.target.value })} /></td>
                  <td className="ctr"><input type="checkbox" className="cbx" checked={s.needs_vehicle} onChange={(e) => set({ needs_vehicle: e.target.checked })} /></td>
                  <td className="ctr"><input type="checkbox" className="cbx" checked={s.needs_staff} onChange={(e) => set({ needs_staff: e.target.checked })} /></td>
                  <td className="ctr"><input type="checkbox" className="cbx" checked={s.is_active} onChange={(e) => set({ is_active: e.target.checked })} /></td>
                  <td><input className="inp inp--compact cb-w-pad" type="number" value={s.sort_order} onChange={(e) => set({ sort_order: Number(e.target.value) })} /></td>
                  <td><button type="button" className="btn btn--sm btn--soft" disabled={busy} onClick={() => void save(s)}>Save</button></td>
                </tr>
              )
            })}
            <tr>
              <td><input className="inp inp--compact" placeholder="New source" value={nw.name} onChange={(e) => setNw({ ...nw, name: e.target.value })} /></td>
              <td className="ctr"><input type="checkbox" className="cbx" checked={nw.veh} onChange={(e) => setNw({ ...nw, veh: e.target.checked })} /></td>
              <td className="ctr"><input type="checkbox" className="cbx" checked={nw.staff} onChange={(e) => setNw({ ...nw, staff: e.target.checked })} /></td>
              <td /><td />
              <td><button type="button" className="btn btn--sm btn--primary" disabled={busy || !nw.name.trim()} onClick={() => void add()}>Add</button></td>
            </tr>
          </tbody>
        </table>
      </div>
      {err ? <div className="brx-settle-banner is-error">{err}</div> : null}
    </Section>
  )
}

function BackfillPanel({ branch, onSaved }: { branch: CashBookBranch; onSaved: (m: string) => void }) {
  const [from, setFrom] = useState(branch.auto_post_from)
  const [res, setRes] = useState<BackfillResult | null>(null)
  const { busy, err, run } = useAsync()
  useEffect(() => { setFrom(branch.auto_post_from); setRes(null) }, [branch])
  const go = (dry: boolean) => run(async () => {
    const r = await runAutoReceiptBackfill(branch.branch, from, dry)
    setRes(r)
    if (!dry) onSaved(`Backfill posted ${r.to_post_count} receipt(s) for ${formatInr(r.to_post_amount)}.`)
  })
  return (
    <Section title="Auto receipts backfill" sub="Posts cash receipts already in Accounts (mechanical + bodyshop) from this date. Safe to run again: posted lines are skipped. Run the check first.">
      <div className="toolbar">
        <label className="cb-inline">From <input className="inp inp--compact" type="date" min={branch.auto_post_from} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <button type="button" className="btn btn--sm btn--ghost" disabled={busy} onClick={() => void go(true)}>Check (dry run)</button>
        <button type="button" className="btn btn--sm btn--primary" disabled={busy || !res || !res.dry_run || res.to_post_count === 0} onClick={() => void go(false)}>Post {res?.dry_run ? res.to_post_count : ''} receipts</button>
      </div>
      {res ? (
        <div className="acct-modal-summary cb-sum-4">
          <div><span>Mechanical cash</span><strong>{res.mechanical_count} · {formatInr(res.mechanical_amount)}</strong></div>
          <div><span>Bodyshop cash</span><strong>{res.bodyshop_count} · {formatInr(res.bodyshop_amount)}</strong></div>
          <div><span>Already posted</span><strong>{res.already_posted_count}</strong></div>
          <div><span>{res.dry_run ? 'To post' : 'Posted'}</span><strong>{res.to_post_count} · {formatInr(res.to_post_amount)}</strong></div>
        </div>
      ) : null}
      {err ? <div className="brx-settle-banner is-error">{err}</div> : null}
    </Section>
  )
}

function TallyImportPanel({ branch, onSaved }: { branch: CashBookBranch; onSaved: (m: string) => void }) {
  const [file, setFile] = useState<string>('')
  const [parsed, setParsed] = useState<TallyParseResult | null>(null)
  const [closing, setClosing] = useState('')
  const [res, setRes] = useState<TallyImportSummary | null>(null)
  const { busy, err, run, setErr } = useAsync()

  const onFile = async (f: File | undefined) => {
    setParsed(null); setRes(null); setErr(null)
    if (!f) return
    try {
      const wb = XLSX.read(await f.arrayBuffer(), { cellDates: false })
      const sheet = wb.Sheets[wb.SheetNames[0]]
      const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: '' })
      const p = parseTallyCashLedger(rows)
      setFile(f.name)
      setParsed(p)
      if (p.closingBalance != null) setClosing(String(p.closingBalance))
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not read the file')
    }
  }

  const go = (dry: boolean) => run(async () => {
    if (!parsed) return
    const r = await importTallyLedger({ branch: branch.branch, fileName: file, rows: parsed.rows, expectedClosing: closing ? money(closing) : null, dryRun: dry })
    setRes(r)
    if (!dry) onSaved(`Imported ${r.imported ?? 0} Tally vouchers. Closing ${formatInr(r.closing_after)}.`)
  })

  const local = parsed && parsed.openingBalance != null ? tallyRunningClosing(parsed.openingBalance, parsed.rows) : null
  return (
    <Section
      title="Tally cash ledger import"
      sub={`For history before ${formatDate(branch.auto_post_from)}. Excel columns: Date, Type, Vch/Bill No, Account, Debit, Credit, Short Narration (continuation rows are joined). Check first; the import only runs when every row is valid and the closing matches.`}
    >
      <div className="toolbar">
        <input type="file" accept=".xlsx,.xls,.csv" onChange={(e) => void onFile(e.target.files?.[0])} />
        <label className="cb-inline">Tally closing (₹) <input className="inp inp--compact cb-w-num" type="number" step="0.01" value={closing} onChange={(e) => setClosing(e.target.value)} /></label>
        <button type="button" className="btn btn--sm btn--ghost" disabled={busy || !parsed} onClick={() => void go(true)}>Check</button>
        <button
          type="button"
          className="btn btn--sm btn--primary"
          disabled={busy || !res || !res.dry_run || res.closing_matches === false || res.errors.some((e) => e.error !== 'already imported') || res.valid_rows === 0}
          onClick={() => void go(false)}
        >
          Import {res?.dry_run ? res.valid_rows : ''} vouchers
        </button>
      </div>
      {parsed ? (
        <p className="cb-muted cb-small">
          {file}: {parsed.rows.length} vouchers read
          {parsed.openingBalance != null ? ` · Tally opening ${formatInr(parsed.openingBalance)}` : ''}
          {parsed.closingBalance != null ? ` · Tally closing ${formatInr(parsed.closingBalance)}` : ''}
          {local != null ? ` · opening + debits − credits = ${formatInr(local)}` : ''}
          {parsed.skipped.length ? ` · ${parsed.skipped.length} line(s) skipped` : ''}
        </p>
      ) : null}
      {res ? (
        <>
          <div className="acct-modal-summary cb-sum-4">
            <div><span>Period</span><strong>{formatDate(res.from)} – {formatDate(res.to)}</strong></div>
            <div><span>Valid / rows</span><strong>{res.valid_rows} / {res.rows}{res.already_imported ? ` (${res.already_imported} already in)` : ''}</strong></div>
            <div><span>Receipts · Payments · Deposits</span><strong>{formatInr(res.receipts)} · {formatInr(res.payments)} · {formatInr(res.deposits)}</strong></div>
            <div>
              <span>Opening → closing after import</span>
              <strong className={res.closing_matches === false ? 'cb-neg' : ''}>
                {formatInr(res.opening_before)} → {formatInr(res.closing_after)}{res.closing_matches ? ' ✓ matches Tally' : res.closing_matches === false ? ' ✗ does not match' : ''}
              </strong>
            </div>
          </div>
          {res.unmatched_payment_accounts.length ? (
            <p className="cb-small">
              Payments with no matching head (imported under their Tally account name):{' '}
              {res.unmatched_payment_accounts.map((u) => `${u.account} (${u.count}, ${formatInr(u.amount)})`).join('; ')}
            </p>
          ) : null}
          {res.errors.length ? (
            <div className="tbl-wrap cb-err-list">
              <table className="tbl cb-tbl">
                <thead><tr><th>Row</th><th>Voucher</th><th>Problem</th></tr></thead>
                <tbody>
                  {res.errors.slice(0, 200).map((e) => (
                    <tr key={`${e.row}-${e.voucher_no}`}>
                      <td>{parsed?.rows[e.row - 1]?.sheet_row ?? e.row}</td><td className="mono">{e.voucher_no}</td><td>{e.error}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </>
      ) : null}
      {err ? <div className="brx-settle-banner is-error">{err}</div> : null}
    </Section>
  )
}

export function SettingsView({ ctx, branch, onSaved }: Props) {
  const [adding, setAdding] = useState(false)
  return (
    <div className="cb-settings">
      <div className="cb-actions cb-actions--left">
        {!adding ? <button type="button" className="btn btn--sm btn--ghost" onClick={() => setAdding(true)}>+ Add branch</button> : null}
      </div>
      {adding ? (
        <BranchSettings branch={null} isNew onCancelNew={() => setAdding(false)} onSaved={(m) => { setAdding(false); onSaved(m) }} />
      ) : null}
      {branch ? (
        <>
          <BranchSettings branch={branch} isNew={false} onCancelNew={() => undefined} onSaved={onSaved} />
          <VoucherSeriesSettings branch={branch} onSaved={onSaved} />
          <TallyImportPanel branch={branch} onSaved={onSaved} />
          <BackfillPanel branch={branch} onSaved={onSaved} />
        </>
      ) : null}
      <HeadsSettings heads={ctx.heads} onSaved={onSaved} />
      <SourcesSettings sources={ctx.sources} onSaved={onSaved} />
    </div>
  )
}
