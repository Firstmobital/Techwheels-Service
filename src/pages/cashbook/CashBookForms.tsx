import { createContext, useContext, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import {
  fetchStaffContext,
  fetchStaffOptions,
  fetchVehicleHistory,
  postBankDeposit,
  postHeadOfficeTransfer,
  postCashPayment,
  postCashReceipt,
  postStaffPayment,
  reverseCashBookEntry,
  type CashBookBranch,
  type CashBookContext,
  type CashBookEntry,
  type StaffContext,
  type StaffOption,
  type VehicleHistory,
} from '../../lib/api/cashBook'
import {
  addMonths,
  buildRecoveryPlan,
  formatDate,
  formatInr,
  formatMonth,
  isValidMobile,
  isValidReg,
  money,
  monthStart,
  normalizeMobile,
  normalizeReg,
  previewFifo,
  type RecoveryInstalment,
} from '../../lib/cashBook/core'

export type EntryFormKind = 'RCPT' | 'PYMT' | 'STAFF' | 'CNTR' | 'HO'

const TITLES: Record<EntryFormKind, string> = {
  RCPT: 'Other cash receipt',
  PYMT: 'Expense / payment',
  STAFF: 'Salary / staff advance',
  CNTR: 'Deposit cash to bank',
  HO: 'Cash transferred to head office',
}

function Field({ label, req, children, hint }: { label: string; req?: boolean; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="field cb-field">
      <span className="label">
        <span>
          {label}
          {req ? <span className="req"> *</span> : null}
        </span>
      </span>
      {children}
      {hint ? <span className="cb-hint">{hint}</span> : null}
    </label>
  )
}

function Modal({ title, sub, onClose, children, wide }: { title: string; sub?: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean }) {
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
            {sub ? <div className="cb-modal-sub">{sub}</div> : null}
          </div>
          <button type="button" className="modal__x" aria-label="Close" onClick={onClose}>×</button>
        </div>
        {children}
      </div>
    </div>
  )
}

function AmountInput({ value, onChange, autoFocus }: { value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  return (
    <input
      className="inp"
      type="number"
      min="0.01"
      step="0.01"
      inputMode="decimal"
      value={value}
      autoFocus={autoFocus}
      onChange={(e) => onChange(e.target.value)}
    />
  )
}

function useStaffOptions(branch: string, enabled: boolean): StaffOption[] {
  const [rows, setRows] = useState<StaffOption[]>([])
  useEffect(() => {
    if (!enabled) return
    let live = true
    fetchStaffOptions(branch).then((r) => { if (live) setRows(r) }).catch(() => { if (live) setRows([]) })
    return () => { live = false }
  }, [branch, enabled])
  return rows
}

function StaffSelect({ options, value, onChange }: { options: StaffOption[]; value: string; onChange: (code: string) => void }) {
  const [q, setQ] = useState('')
  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase()
    const list = s ? options.filter((o) => `${o.employee_name} ${o.employee_code}`.toLowerCase().includes(s)) : options
    const selected = options.find((o) => o.employee_code === value)
    return selected && !list.includes(selected) ? [selected, ...list] : list
  }, [options, q, value])
  return (
    <div className="cb-staff-pick">
      <input className="inp" placeholder="Search name or code" value={q} onChange={(e) => setQ(e.target.value)} />
      <select className="sel" value={value} onChange={(e) => onChange(e.target.value)} size={Math.min(6, Math.max(3, filtered.length))}>
        {filtered.map((o) => (
          <option key={o.employee_code} value={o.employee_code}>
            {o.employee_name} · {o.employee_code}
            {o.same_branch ? '' : ` · ${o.location ?? 'other branch'}`}
            {o.outstanding > 0 ? ` · advance ${formatInr(o.outstanding)}` : ''}
          </option>
        ))}
      </select>
    </div>
  )
}

function Preview({ lines }: { lines: ReactNode[] }) {
  return <div className="cb-preview">{lines.map((l, i) => <div key={i}>{l}</div>)}</div>
}

function Arrow({ from, to, warn }: { from: number; to: number; warn?: boolean }) {
  return (
    <>
      <b className="num">{formatInr(from)}</b> → <b className={`num ${warn ? 'cb-neg' : ''}`}>{formatInr(to)}</b>
    </>
  )
}

/** Vehicle registration input with validation + earlier cash book payments for that vehicle. */
function VehicleField({ branch, value, onChange, req }: { branch: string; value: string; onChange: (v: string) => void; req: boolean }) {
  const reg = normalizeReg(value)
  const valid = isValidReg(reg)
  const [hist, setHist] = useState<VehicleHistory | null>(null)
  useEffect(() => {
    if (!valid) return
    let live = true
    const t = setTimeout(() => {
      fetchVehicleHistory(branch, reg).then((h) => { if (live) setHist(h) }).catch(() => { if (live) setHist(null) })
    }, 300)
    return () => { live = false; clearTimeout(t) }
  }, [branch, reg, valid])
  const shown = valid && hist?.reg === reg ? hist : null
  const spent = shown ? shown.entries.reduce((s, e) => s + e.cash_out - e.cash_in, 0) : 0
  return (
    <Field
      label="Vehicle registration no."
      req={req}
      hint={
        reg && !valid ? (
          <span className="cb-err-text">Not a valid registration (e.g. RJ60CD2307, 26BH6041F)</span>
        ) : shown ? (
          <span>
            {shown.vehicle ? `${shown.vehicle.model ?? 'Vehicle'} · ${shown.vehicle.owner_name ?? ''}` : 'Not in the vehicle master yet'}
            {' · '}
            {shown.entries.length
              ? `${shown.entries.length} earlier cash entr${shown.entries.length > 1 ? 'ies' : 'y'}, ${formatInr(spent)} net paid`
              : 'no earlier cash payments'}
            {shown.entries.slice(0, 3).map((e) => (
              <span key={e.id} className="cb-hint-line">
                {formatDate(e.entry_date)} · {e.voucher_no} · {e.account_name} · {formatInr(e.cash_out || e.cash_in)}
                {e.narration ? ` · ${e.narration}` : ''}
              </span>
            ))}
          </span>
        ) : null
      }
    >
      <input
        className="inp inp--uc"
        value={value}
        maxLength={14}
        placeholder="RJ60CD2307"
        autoComplete="off"
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  )
}

type FormProps = {
  ctx: CashBookContext
  branch: CashBookBranch
  onClose: () => void
  onPosted: (e: CashBookEntry & { advance_outstanding?: number }) => void
}

/** True when the forms are shown in the docked entry panel rather than a pop-up. */
const PanelMode = createContext(false)

function FormShell({ err, busy, onSubmit, onClose, submitLabel, tone, children }: {
  err: string | null; busy: boolean; onSubmit: () => void; onClose: () => void; submitLabel: string; tone: 'in' | 'out' | 'neutral'; children: ReactNode
}) {
  const inPanel = useContext(PanelMode)
  const submit = (e: FormEvent) => { e.preventDefault(); if (!busy) onSubmit() }
  return (
    <form onSubmit={submit} noValidate>
      <div className="modal__body">
        {children}
        {err ? <div className="brx-settle-banner is-error cb-form-err" role="alert">{err}</div> : null}
      </div>
      <div className="modal__foot">
        <button type="button" className="btn btn--ghost" onClick={onClose} disabled={busy}>{inPanel ? 'Clear' : 'Cancel'}</button>
        <button type="submit" className={`btn btn--primary cb-btn-${tone}`} disabled={busy}>{busy ? 'Posting…' : submitLabel}</button>
      </div>
    </form>
  )
}

function nextVoucher(branch: CashBookBranch, type: 'RCPT' | 'PYMT' | 'CNTR'): string {
  return branch.voucher_series?.find((s) => s.voucher_type === type)?.next_voucher ?? type
}

// ---------------------------------------------------------------------------

function ReceiptForm({ ctx, branch, onClose, onPosted }: FormProps) {
  const sources = ctx.sources.filter((s) => s.is_active)
  const [sourceId, setSourceId] = useState<number>(sources[0]?.id ?? 0)
  const src = sources.find((s) => s.id === sourceId)
  const staff = useStaffOptions(branch.branch, Boolean(src?.needs_staff))
  const [emp, setEmp] = useState('')
  const [from, setFrom] = useState('')
  const [mobile, setMobile] = useState('')
  const [purpose, setPurpose] = useState('')
  const [veh, setVeh] = useState('')
  const [ref, setRef] = useState('')
  const [amt, setAmt] = useState('')
  const [date, setDate] = useState(ctx.today)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const withAdvance = staff.filter((s) => s.outstanding > 0)
  const empRow = staff.find((s) => s.employee_code === emp)
  useEffect(() => {
    if (src?.needs_staff && empRow && !from) setFrom(empRow.employee_name)
  }, [src?.needs_staff, empRow, from])

  const a = money(amt)
  const lines: ReactNode[] = [<>Cash in hand: <Arrow from={branch.cash_in_hand} to={money(branch.cash_in_hand + a)} /></>]
  if (src?.needs_staff && empRow) {
    lines.push(<>Advance of {empRow.employee_name}: <Arrow from={empRow.outstanding} to={money(empRow.outstanding - a)} warn={a > empRow.outstanding} /></>)
  }

  const submit = async () => {
    setErr(null)
    if (!src) return setErr('Pick the source of cash.')
    if (!(a > 0)) return setErr('Enter a cash amount above zero.')
    if (src.needs_staff && !emp) return setErr('Pick the staff member returning the advance.')
    if (src.needs_staff && empRow && a > empRow.outstanding) return setErr(`${empRow.employee_name} has only ${formatInr(empRow.outstanding)} of advance outstanding.`)
    if (!from.trim()) return setErr('Enter who gave the cash.')
    if (!isValidMobile(mobile)) return setErr('Enter a 10-digit mobile number.')
    if (!purpose.trim()) return setErr('Add the purpose so accounts know what this cash is for.')
    if (src.needs_vehicle && !isValidReg(veh)) return setErr('Enter a valid vehicle registration number, e.g. RJ60CD2307.')
    if (!date || date > ctx.today || date < branch.auto_post_from) return setErr(`Date must be between ${formatDate(branch.auto_post_from)} and today.`)
    setBusy(true)
    try {
      onPosted(await postCashReceipt({
        branch: branch.branch, sourceId: src.id, receivedFrom: from.trim(), mobile: normalizeMobile(mobile), purpose: purpose.trim(),
        amount: a, entryDate: date, vehicleReg: src.needs_vehicle ? normalizeReg(veh) : null,
        employeeCode: src.needs_staff ? emp : null, reference: ref.trim() || null,
      }))
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not post the receipt')
    } finally {
      setBusy(false)
    }
  }

  return (
    <FormShell err={err} busy={busy} onSubmit={() => void submit()} onClose={onClose} submitLabel="Post receipt" tone="in">
      <Field label="Source of cash" req>
        <select className="sel" value={sourceId} onChange={(e) => setSourceId(Number(e.target.value))}>
          {sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </Field>
      {src?.needs_staff ? (
        <Field label="Staff member" req hint={withAdvance.length === 0 ? 'No staff has an outstanding advance.' : undefined}>
          <StaffSelect options={withAdvance.length ? withAdvance : staff} value={emp} onChange={setEmp} />
        </Field>
      ) : null}
      <div className="form-grid-2">
        <Field label="Received from" req>
          <input className="inp" value={from} placeholder="Name" onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="Mobile" req>
          <input className="inp" value={mobile} inputMode="tel" maxLength={13} placeholder="10 digits" onChange={(e) => setMobile(e.target.value)} />
        </Field>
      </div>
      <Field label="Purpose / details" req>
        <textarea className="inp cb-textarea" rows={2} value={purpose} placeholder="What is this cash for?" onChange={(e) => setPurpose(e.target.value)} />
      </Field>
      {src?.needs_vehicle ? <VehicleField branch={branch.branch} value={veh} onChange={setVeh} req /> : null}
      <div className="form-grid-2">
        <Field label="Reference (JC no., slip no.)">
          <input className="inp" value={ref} onChange={(e) => setRef(e.target.value)} />
        </Field>
        <Field label="Cash amount (₹)" req>
          <AmountInput value={amt} onChange={setAmt} />
        </Field>
      </div>
      <Field label="Date" req>
        <input className="inp" type="date" value={date} min={branch.auto_post_from} max={ctx.today} onChange={(e) => setDate(e.target.value)} />
      </Field>
      <Preview lines={lines} />
    </FormShell>
  )
}

// ---------------------------------------------------------------------------

function PaymentForm({ ctx, branch, onClose, onPosted }: FormProps) {
  const heads = ctx.heads.filter((h) => h.is_active && h.kind !== 'salary')
  const [headId, setHeadId] = useState<number>(heads[0]?.id ?? 0)
  const head = heads.find((h) => h.id === headId)
  const [forVehicle, setForVehicle] = useState(Boolean(heads[0]?.is_vehicle_related))
  const [veh, setVeh] = useState('')
  const [paidTo, setPaidTo] = useState('')
  const [narr, setNarr] = useState('')
  const [amt, setAmt] = useState('')
  const [ref, setRef] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const needVehicle = Boolean(head?.is_vehicle_related) || forVehicle

  const a = money(amt)
  const after = money(branch.cash_in_hand - a)

  const pickHead = (id: number) => {
    setHeadId(id)
    setForVehicle(Boolean(heads.find((h) => h.id === id)?.is_vehicle_related))
  }

  const submit = async () => {
    setErr(null)
    if (!head) return setErr('Pick an expense head.')
    if (!(a > 0)) return setErr('Enter a cash amount above zero.')
    if (a > branch.cash_in_hand) return setErr(`Not enough cash. Only ${formatInr(branch.cash_in_hand)} in hand.`)
    if (needVehicle && !isValidReg(veh)) return setErr('This is a vehicle payment. Enter its registration number, e.g. RJ60CD2307.')
    if (!paidTo.trim()) return setErr('Enter who was paid.')
    if (!narr.trim()) return setErr('Add a narration so accounts know what this was for.')
    setBusy(true)
    try {
      onPosted(await postCashPayment({
        branch: branch.branch, headId: head.id, paidTo: paidTo.trim(), narration: narr.trim(), amount: a,
        forVehicle: needVehicle, vehicleReg: needVehicle ? normalizeReg(veh) : null, reference: ref.trim() || null,
      }))
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not post the payment')
    } finally {
      setBusy(false)
    }
  }

  return (
    <FormShell err={err} busy={busy} onSubmit={() => void submit()} onClose={onClose} submitLabel="Post payment" tone="out">
      <Field label="Expense head" req>
        <select className="sel" value={headId} onChange={(e) => pickHead(Number(e.target.value))}>
          {heads.map((h) => <option key={h.id} value={h.id}>{h.name}{h.kind === 'vendor' ? ' (vendor)' : ''}</option>)}
        </select>
      </Field>
      <label className="cb-check">
        <input
          type="checkbox"
          className="cbx"
          checked={needVehicle}
          disabled={Boolean(head?.is_vehicle_related)}
          onChange={(e) => setForVehicle(e.target.checked)}
        />
        This payment is for a vehicle
        {head?.is_vehicle_related ? <span className="cb-muted"> (always for {head.name})</span> : null}
      </label>
      {needVehicle ? <VehicleField branch={branch.branch} value={veh} onChange={setVeh} req /> : null}
      <Field label="Paid to" req>
        <input className="inp" value={paidTo} placeholder="e.g. driver name, vendor" onChange={(e) => setPaidTo(e.target.value)} />
      </Field>
      <Field label="Narration" req>
        <textarea className="inp cb-textarea" rows={2} value={narr} placeholder="What was it for?" onChange={(e) => setNarr(e.target.value)} />
      </Field>
      <div className="form-grid-2">
        <Field label="Cash amount (₹)" req>
          <AmountInput value={amt} onChange={setAmt} />
        </Field>
        <Field label="Bill / ref no.">
          <input className="inp" value={ref} onChange={(e) => setRef(e.target.value)} />
        </Field>
      </div>
      <Preview lines={[
        <>Date: <b>{formatDate(ctx.today)}</b> (payments are posted for today only)</>,
        <>Cash in hand: <Arrow from={branch.cash_in_hand} to={after} warn={after < 0} /></>,
      ]} />
    </FormShell>
  )
}

// ---------------------------------------------------------------------------

function StaffForm({ ctx, branch, onClose, onPosted, staffPick }: FormProps & { staffPick?: string | null }) {
  const staff = useStaffOptions(branch.branch, true)
  const [emp, setEmp] = useState(staffPick ?? '')
  const [type, setType] = useState<'advance' | 'salary' | 'allowance'>('advance')
  const [amt, setAmt] = useState('')
  const [narr, setNarr] = useState('')
  const prevMonth = addMonths(monthStart(ctx.today), -1)
  const [salaryMonth, setSalaryMonth] = useState(prevMonth)
  const [recover, setRecover] = useState('0')
  const [months, setMonths] = useState('1')
  const [firstMonth, setFirstMonth] = useState(monthStart(ctx.today))
  const [plan, setPlan] = useState<RecoveryInstalment[]>([])
  const [sc, setSc] = useState<StaffContext | null>(null)
  const [scErr, setScErr] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [defaultsFor, setDefaultsFor] = useState('')

  useEffect(() => {
    if (!emp) return
    let live = true
    fetchStaffContext(branch.branch, emp, type === 'salary' ? salaryMonth : null)
      .then((r) => { if (live) { setSc(r); setScErr(null) } })
      .catch((e) => { if (live) { setSc(null); setScErr(e instanceof Error ? e.message : 'Could not load staff') } })
    return () => { live = false }
  }, [branch.branch, emp, type, salaryMonth])

  // Default the type to salary when the person already owes an advance (as in the sample).
  useEffect(() => {
    if (staffPick && sc && sc.employee_code === staffPick && defaultsFor === '' && sc.outstanding > 0) setType('salary')
  }, [staffPick, sc, defaultsFor])

  // Salary defaults: payroll net payable (less cash already paid) and this month's scheduled recovery.
  const key = `${emp}|${type}|${salaryMonth}`
  useEffect(() => {
    if (type !== 'salary' || !sc || sc.employee_code.toUpperCase() !== emp.toUpperCase() || sc.salary_month !== salaryMonth) return
    if (defaultsFor === key) return
    setDefaultsFor(key)
    const rec = sc.month_finalized ? 0 : Math.max(0, Math.min(sc.outstanding, sc.scheduled_this_month))
    setRecover(String(money(rec)))
    if (sc.payroll_entry && sc.payroll_entry.net_payable > 0) {
      const left = money(sc.payroll_entry.net_payable - sc.salary_cash_paid_this_month)
      if (left > 0) setAmt(String(left))
    }
  }, [type, sc, emp, salaryMonth, defaultsFor, key])

  const a = money(amt)
  useEffect(() => {
    if (type !== 'advance') return
    setPlan(buildRecoveryPlan(a, Number(months) || 1, firstMonth))
  }, [type, a, months, firstMonth])

  const outstanding = sc?.outstanding ?? 0
  const rec = type === 'salary' ? money(recover) : 0
  const planTotal = money(plan.reduce((s, p) => s + money(p.amount), 0))
  const after = money(branch.cash_in_hand - a)
  const fifo = type === 'salary' && sc ? previewFifo(sc.advances, rec) : []

  const lines: ReactNode[] = [
    <>Date: <b>{formatDate(ctx.today)}</b> · Cash in hand: <Arrow from={branch.cash_in_hand} to={after} warn={after < 0} /></>,
  ]
  if (sc) {
    const advAfter = type === 'advance' ? money(outstanding + a) : type === 'salary' ? money(outstanding - rec) : outstanding
    lines.push(<>Advance of {sc.employee_name}: <Arrow from={outstanding} to={advAfter} warn={advAfter < 0} /></>)
    if (type === 'salary') {
      lines.push(<>Salary {formatMonth(salaryMonth)} settled: <b className="num">{formatInr(a + rec)}</b> = {formatInr(a)} cash + {formatInr(rec)} recovered from advance</>)
      if (fifo.length > 1) {
        lines.push(<span className="cb-muted">Recovery is applied oldest advance first: {fifo.map((f) => `#${f.id} ${formatInr(f.take)}`).join(', ')}</span>)
      }
    }
  }

  const submit = async () => {
    setErr(null)
    if (!emp) return setErr('Pick the staff member.')
    if (!(a > 0)) return setErr('Enter a cash amount above zero.')
    if (a > branch.cash_in_hand) return setErr(`Not enough cash. Only ${formatInr(branch.cash_in_hand)} in hand.`)
    if (type === 'salary') {
      if (!salaryMonth) return setErr('Pick the salary month.')
      if (rec < 0 || rec > outstanding) return setErr(`Recovery must be between ₹0 and the advance balance of ${formatInr(outstanding)}.`)
      if (rec > 0 && sc?.month_finalized) return setErr(`Payroll for ${formatMonth(salaryMonth)} is finalized, so its advance deduction is already applied. Set recovery to 0.`)
    }
    if (type === 'allowance' && !narr.trim()) return setErr('Add a narration for the allowance (e.g. night shift on 10 Dec).')
    if (type === 'advance') {
      if (plan.length === 0) return setErr('Add a recovery plan.')
      if (planTotal !== a) return setErr(`Recovery plan totals ${formatInr(planTotal)} but the advance is ${formatInr(a)}.`)
    }
    setBusy(true)
    try {
      onPosted(await postStaffPayment({
        branch: branch.branch, employeeCode: emp, type, amount: a, narration: narr.trim() || null,
        salaryMonth: type === 'salary' ? salaryMonth : null, recoverAmount: rec,
        schedule: type === 'advance' ? plan.map((p) => ({ month: p.month, amount: money(p.amount) })) : null,
      }))
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not post the staff payment')
    } finally {
      setBusy(false)
    }
  }

  return (
    <FormShell err={err} busy={busy} onSubmit={() => void submit()} onClose={onClose} submitLabel="Post payment" tone="out">
      <Field label="Staff member" req hint={scErr ? <span className="cb-err-text">{scErr}</span> : undefined}>
        <StaffSelect options={staff} value={emp} onChange={setEmp} />
      </Field>
      <Field label="Payment type" req>
        <div className="cb-seg" role="group" aria-label="Payment type">
          {([['advance', 'Advance against salary'], ['salary', 'Salary payment'], ['allowance', 'Allowance / other']] as const).map(([v, l]) => (
            <button key={v} type="button" className={`cb-seg__btn ${type === v ? 'is-on' : ''}`} aria-pressed={type === v} onClick={() => setType(v)}>{l}</button>
          ))}
        </div>
      </Field>
      {type === 'salary' ? (
        <>
          <div className="form-grid-2">
            <Field label="Salary month" req>
              <input className="inp" type="month" value={salaryMonth.slice(0, 7)} max={ctx.today.slice(0, 7)} onChange={(e) => e.target.value && setSalaryMonth(`${e.target.value}-01`)} />
            </Field>
            <Field
              label="Recover from advance (₹)"
              hint={sc ? `Outstanding ${formatInr(outstanding)} · scheduled for ${formatMonth(salaryMonth)} ${formatInr(sc.scheduled_this_month)}${sc.recovered_this_month ? ` · already recovered ${formatInr(sc.recovered_this_month)}` : ''}` : undefined}
            >
              <AmountInput value={recover} onChange={setRecover} />
            </Field>
          </div>
          {sc?.payroll_entry ? (
            <div className="cb-note">
              Payroll {formatMonth(salaryMonth)}: net payable <b>{formatInr(sc.payroll_entry.net_payable)}</b>
              {' '}(advance deduction {formatInr(sc.payroll_entry.advance_deduction)})
              {sc.salary_cash_paid_this_month > 0 ? <> · already paid in cash {formatInr(sc.salary_cash_paid_this_month)}</> : null}
              {sc.month_finalized ? ' · month finalized' : ''}
            </div>
          ) : sc ? (
            <div className="cb-note">No payroll computed for {formatMonth(salaryMonth)} yet. Enter the cash being paid.</div>
          ) : null}
        </>
      ) : null}
      <Field label="Cash amount (₹)" req>
        <AmountInput value={amt} onChange={setAmt} />
      </Field>
      {type === 'advance' ? (
        <div className="cb-plan">
          <div className="form-grid-2">
            <Field label="Recover in (months)" req>
              <input className="inp" type="number" min={1} max={24} step={1} value={months} onChange={(e) => setMonths(e.target.value)} />
            </Field>
            <Field label="First recovery month" req>
              <input className="inp" type="month" value={firstMonth.slice(0, 7)} min={ctx.today.slice(0, 7)} onChange={(e) => e.target.value && setFirstMonth(`${e.target.value}-01`)} />
            </Field>
          </div>
          {plan.length > 0 ? (
            <table className="cb-mini-tbl">
              <thead><tr><th>Payroll month</th><th className="r">Deduct (₹)</th></tr></thead>
              <tbody>
                {plan.map((p, i) => (
                  <tr key={p.month}>
                    <td>{formatMonth(p.month)}</td>
                    <td className="r">
                      <input
                        className="inp cb-plan-inp"
                        type="number"
                        min={0}
                        step="0.01"
                        value={p.amount}
                        onChange={(e) => setPlan(plan.map((x, j) => (j === i ? { ...x, amount: Number(e.target.value) } : x)))}
                      />
                    </td>
                  </tr>
                ))}
                <tr><td><b>Total</b></td><td className={`r num ${planTotal !== a ? 'cb-neg' : ''}`}><b>{formatInr(planTotal)}</b></td></tr>
              </tbody>
            </table>
          ) : null}
          <div className="cb-muted cb-small">Payroll deducts these amounts each month. A salary paid here in cash can recover them instead; never both.</div>
        </div>
      ) : null}
      <Field label="Narration" req={type === 'allowance'}>
        <input className="inp" value={narr} placeholder={type === 'allowance' ? 'e.g. night shift 10 Dec' : 'Optional'} onChange={(e) => setNarr(e.target.value)} />
      </Field>
      <Preview lines={lines} />
    </FormShell>
  )
}

// ---------------------------------------------------------------------------

function DepositForm({ ctx, branch, onClose, onPosted }: FormProps) {
  const [bank, setBank] = useState(branch.default_bank_account)
  const [amt, setAmt] = useState('')
  const [ref, setRef] = useState('')
  const [narr, setNarr] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const a = money(amt)
  const after = money(branch.cash_in_hand - a)
  const over = money(branch.cash_in_hand - branch.holding_limit)

  const submit = async () => {
    setErr(null)
    if (!bank.trim()) return setErr('Enter the bank account.')
    if (!(a > 0)) return setErr('Enter a cash amount above zero.')
    if (a > branch.cash_in_hand) return setErr(`Not enough cash. Only ${formatInr(branch.cash_in_hand)} in hand.`)
    setBusy(true)
    try {
      onPosted(await postBankDeposit({ branch: branch.branch, amount: a, bankAccount: bank.trim(), reference: ref.trim() || null, narration: narr.trim() || null }))
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not post the deposit')
    } finally {
      setBusy(false)
    }
  }

  return (
    <FormShell err={err} busy={busy} onSubmit={() => void submit()} onClose={onClose} submitLabel="Post deposit" tone="neutral">
      <Field label="Bank account" req>
        <input className="inp" value={bank} onChange={(e) => setBank(e.target.value)} list="cb-banks" />
        <datalist id="cb-banks"><option value={branch.default_bank_account} /></datalist>
      </Field>
      <div className="form-grid-2">
        <Field label="Cash amount (₹)" req hint={over > 0 ? <button type="button" className="cb-linkbtn" onClick={() => setAmt(String(over))}>Use {formatInr(over)} (down to the holding limit)</button> : undefined}>
          <AmountInput value={amt} onChange={setAmt} />
        </Field>
        <Field label="Deposit slip / ref no.">
          <input className="inp" value={ref} onChange={(e) => setRef(e.target.value)} />
        </Field>
      </div>
      <Field label="Narration">
        <input className="inp" value={narr} placeholder="CASH DEPOSIT-CASH DEPOSIT SELF" onChange={(e) => setNarr(e.target.value)} />
      </Field>
      <Preview lines={[
        <>Date: <b>{formatDate(ctx.today)}</b></>,
        <>Cash in hand: <Arrow from={branch.cash_in_hand} to={after} warn={after < 0} /></>,
      ]} />
    </FormShell>
  )
}

// ---------------------------------------------------------------------------

function HeadOfficeForm({ ctx, branch, onClose, onPosted }: FormProps) {
  const [amt, setAmt] = useState('')
  const [handedTo, setHandedTo] = useState('')
  const [ref, setRef] = useState('')
  const [note, setNote] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const a = money(amt)
  const after = money(branch.cash_in_hand - a)
  const over = money(branch.cash_in_hand - branch.holding_limit)

  const submit = async () => {
    setErr(null)
    if (!(a > 0)) return setErr('Enter a cash amount above zero.')
    if (a > branch.cash_in_hand) return setErr(`Not enough cash. Only ${formatInr(branch.cash_in_hand)} in hand.`)
    if (!handedTo.trim()) return setErr('Enter who is carrying the cash to head office.')
    setBusy(true)
    try {
      onPosted(await postHeadOfficeTransfer({ branch: branch.branch, amount: a, handedTo, reference: ref.trim() || null, note: note.trim() || null }))
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not post the transfer')
    } finally {
      setBusy(false)
    }
  }

  return (
    <FormShell err={err} busy={busy} onSubmit={() => void submit()} onClose={onClose} submitLabel="Post transfer" tone="neutral">
      <div className="form-grid-2">
        <Field label="Cash amount (₹)" req hint={over > 0 ? <button type="button" className="cb-linkbtn" onClick={() => setAmt(String(over))}>Use {formatInr(over)} (down to the holding limit)</button> : undefined}>
          <AmountInput value={amt} onChange={setAmt} />
        </Field>
        <Field label="Handed to (carried by)" req>
          <input className="inp" value={handedTo} placeholder="Name of the person taking the cash" onChange={(e) => setHandedTo(e.target.value)} />
        </Field>
      </div>
      <div className="form-grid-2">
        <Field label="HO receipt / ref no.">
          <input className="inp" value={ref} onChange={(e) => setRef(e.target.value)} />
        </Field>
        <Field label="Note">
          <input className="inp" value={note} placeholder="e.g. bank closed (Sunday)" onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
      <Preview lines={[
        <>Date: <b>{formatDate(ctx.today)}</b> · account <b>HEAD OFFICE</b></>,
        <>Cash in hand: <Arrow from={branch.cash_in_hand} to={after} warn={after < 0} /></>,
      ]} />
    </FormShell>
  )
}

// ---------------------------------------------------------------------------

export function CashBookEntryModal(props: FormProps & { kind: EntryFormKind; staffPick?: string | null }) {
  const { kind, branch, onClose } = props
  const vtype = kind === 'STAFF' ? 'PYMT' : kind === 'HO' ? 'CNTR' : kind
  const sub = (
    <>
      {branch.branch} · next voucher {nextVoucher(branch, vtype)} · cash in hand {formatInr(branch.cash_in_hand)}
      {kind === 'RCPT' ? <><br />Cash receipts against invoices come in automatically from Accounts. Use this form only for cash from other sources.</> : null}
    </>
  )
  return (
    <Modal title={TITLES[kind]} sub={sub} onClose={onClose}>
      {kind === 'RCPT' ? <ReceiptForm {...props} /> : null}
      {kind === 'PYMT' ? <PaymentForm {...props} /> : null}
      {kind === 'STAFF' ? <StaffForm {...props} /> : null}
      {kind === 'CNTR' ? <DepositForm {...props} /> : null}
      {kind === 'HO' ? <HeadOfficeForm {...props} /> : null}
    </Modal>
  )
}

const PANEL_KINDS: Array<{ kind: EntryFormKind; label: string; tone: 'in' | 'out' | 'neutral' }> = [
  { kind: 'PYMT', label: 'Expense', tone: 'out' },
  { kind: 'STAFF', label: 'Salary / advance', tone: 'out' },
  { kind: 'RCPT', label: 'Other receipt', tone: 'in' },
  { kind: 'CNTR', label: 'Bank deposit', tone: 'neutral' },
  { kind: 'HO', label: 'To head office', tone: 'neutral' },
]

/** Entry forms docked beside the ledger: pick a type, post, and the form is ready for the next one. */
export function CashBookEntryPanel({ ctx, branch, kind, onKind, staffPick, onPosted }: {
  ctx: CashBookContext
  branch: CashBookBranch
  kind: EntryFormKind
  onKind: (k: EntryFormKind) => void
  staffPick?: string | null
  onPosted: FormProps['onPosted']
}) {
  const [round, setRound] = useState(0)
  const vtype = kind === 'STAFF' ? 'PYMT' : kind === 'HO' ? 'CNTR' : kind
  const props: FormProps & { staffPick?: string | null } = {
    ctx, branch, staffPick,
    onClose: () => setRound((r) => r + 1),
    onPosted: (e) => { setRound((r) => r + 1); onPosted(e) },
  }
  return (
    <aside className="cb-panel card" aria-label="New entry">
      <div className="cb-panel__head">
        <h3>New entry</h3>
        <span className="cb-muted cb-small">next {nextVoucher(branch, vtype)}</span>
      </div>
      <div className="cb-panel__kinds" role="group" aria-label="Entry type">
        {PANEL_KINDS.map((k) => (
          <button
            key={k.kind}
            type="button"
            className={`cb-kind cb-kind--${k.tone} ${kind === k.kind ? 'is-on' : ''}`}
            aria-pressed={kind === k.kind}
            onClick={() => onKind(k.kind)}
          >
            {k.label}
          </button>
        ))}
      </div>
      {kind === 'RCPT' ? <p className="cb-muted cb-small cb-panel__note">Cash against invoices comes in automatically from Accounts. Use this only for cash from other sources.</p> : null}
      <PanelMode.Provider value>
        <div className="cb-panel__form" key={`${kind}-${staffPick ?? ''}-${round}`}>
          {kind === 'RCPT' ? <ReceiptForm {...props} /> : null}
          {kind === 'PYMT' ? <PaymentForm {...props} /> : null}
          {kind === 'STAFF' ? <StaffForm {...props} /> : null}
          {kind === 'CNTR' ? <DepositForm {...props} /> : null}
          {kind === 'HO' ? <HeadOfficeForm {...props} /> : null}
        </div>
      </PanelMode.Provider>
    </aside>
  )
}

export function ReverseEntryModal({ entry, onClose, onDone }: { entry: CashBookEntry; onClose: () => void; onDone: (e: CashBookEntry) => void }) {
  const [reason, setReason] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const amount = entry.cash_in || entry.cash_out
  const submit = async () => {
    setErr(null)
    if (!reason.trim()) return setErr('Enter why this voucher is being reversed.')
    setBusy(true)
    try {
      onDone(await reverseCashBookEntry(entry.id, reason.trim()))
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not reverse the voucher')
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title={`Reverse ${entry.voucher_no ?? `entry #${entry.id}`}`} onClose={onClose}>
      <FormShell err={err} busy={busy} onSubmit={() => void submit()} onClose={onClose} submitLabel="Post reversal" tone="out">
        <p className="cb-muted">
          Entries are never deleted. A reversal voucher with the opposite amount ({entry.cash_in ? 'cash out' : 'cash in'} {formatInr(amount)}) is posted today
          and both stay in the ledger.
          {entry.staff_payment_type === 'advance' ? ' The payroll advance is cancelled (only if nothing has been recovered yet).' : ''}
          {entry.staff_payment_type === 'salary' && entry.advance_recovered > 0 ? ` The ${formatInr(entry.advance_recovered)} advance recovery is undone.` : ''}
          {entry.staff_payment_type === 'advance_return' ? ' The advance returned is added back to the outstanding balance.' : ''}
        </p>
        <div className="cb-note">
          {formatDate(entry.entry_date)} · {entry.account_name}{entry.party_name ? ` · ${entry.party_name}` : ''}{entry.narration ? ` · ${entry.narration}` : ''}
        </div>
        <Field label="Reason" req>
          <textarea className="inp cb-textarea" rows={2} value={reason} autoFocus onChange={(e) => setReason(e.target.value)} />
        </Field>
      </FormShell>
    </Modal>
  )
}

export { Modal, Field, FormShell }
