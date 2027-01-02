// "Receive the car" (Repair Tracker step 1): one form for the car, the accident, the driver, the odometer and the signed
// claim form (DBL-0392, DBL-0395). Answers save by themselves; the database says what is left, and only then the car can move on.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { RepairCard } from '../../lib/api/bodyshopRepair'
import { setPaymentTypeAndGroup } from '../../lib/api/bodyshopSteps'
import { decideCardDocument, SavedButNotFinished, saveJobCardAndKm, uploadCardDocument, type FlagDocKey } from '../../lib/api/bodyshopCarEdits'
import { fileViewUrl, type CardDocumentRow } from '../../lib/api/bodyshopCarDetail'
import { fetchCarDetails, getReceive, printReceiveForm, readPaper, ReceiveNotInstalled, saveReceive } from '../../lib/api/bodyshopReceive'
import { listActiveInsuranceCompanies, type InsuranceCompanyOption } from '../../lib/bodyshopInsurerIdentity'
import { formatRegNumber, type CustomerGroup, type PaymentType } from '../../lib/bodyshopSteps'
import {
  ACCIDENT_FIELDS, answerPatch, CAR_DOCS, cleanAnswer, CUSTOMER_FIELDS, differText, DRIVER_FIELDS, FORM_FIELDS, INDIAN_STATES, isReadPaper, leftBeforePrint, leftOf, listShort, makeSaver,
  ODOMETER_FIELDS, OTHER_DOCS, paperAnswers, RC_FIELDS, RECEIVE_PARTS, shownDocs, showDate, shownFields, wrongText,
  type PaperResult, type ReceiveDetails, type ReceiveDoc, type ReceiveField, type ReceiveInfo, type ReceivePart, type ReceivePolicy, type SaverState,
} from '../../lib/bodyshopSteps/receiveCar'
import { fmtDateTime } from './carFormat'
import { ClaimIntimationBox } from './ClaimIntimation'
import { VoiceTextButton } from './VoiceTextButton'

/** Reading a licence or PAN card photo: under way, failed, or what came out. */
type PaperState = 'reading' | { error: string } | PaperResult

type Props = {
  card: RepairCard
  documents: CardDocumentRow[]
  paymentType: PaymentType | null
  group: CustomerGroup | null
  onHold: boolean
  moving: boolean
  nextName: string
  onReload: () => void
  onMove: () => void
  onPromised: () => void
  /** the database update is not there yet */
  onNotInstalled: () => void
}

const text = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v))
const todayIst = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)

export function ReceiveCarForm(p: Props) {
  const { card, onNotInstalled } = p
  const insurance = p.paymentType !== 'cash' && p.paymentType !== 'foc'
  const [info, setInfo] = useState<ReceiveInfo | null>(null)
  const [answers, setAnswers] = useState<ReceiveDetails>({})
  const [saver, setSaver] = useState<SaverState>({ saving: false, error: null })
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ at: string; ok: boolean; text: string } | null>(null)
  const [papers, setPapers] = useState<Record<string, PaperState>>({})
  const latest = useRef({ answers, info })
  useEffect(() => { latest.current = { answers, info } }, [answers, info])
  const [loadError, setLoadError] = useState<string | null>(null)

  const save = useMemo(() => makeSaver({
    send: (details) => saveReceive(card.id, { details }),
    onSaved: (r, waiting) => { setInfo(r); setAnswers({ ...r.details, ...waiting }) },
    onState: setSaver,
  }), [card.id])

  const load = useCallback(async () => {
    try {
      const r = await getReceive(card.id)
      setInfo(r)
      setAnswers({ ...r.details, ...save.waiting() })
      setLoadError(null)
    } catch (e) {
      if (e instanceof ReceiveNotInstalled) onNotInstalled()
      else setLoadError(e instanceof Error ? e.message : 'Could not load the car.')
    }
  }, [card.id, save, onNotInstalled])

  // again after every change of the car (papers, payment type, promised date)
  useEffect(() => {
    const t = window.setTimeout(() => { void load() }, 0)
    return () => window.clearTimeout(t)
  }, [load, card])

  // leaving the page: save what is still waiting, and warn while something could not be saved
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (Object.keys(save.waiting()).length) { void save.flush(); e.preventDefault() } }
    window.addEventListener('beforeunload', warn)
    return () => { window.removeEventListener('beforeunload', warn); void save.flush() }
  }, [save])

  const act = async (at: string, fn: () => Promise<unknown>, ok: string, reload = true) => {
    setBusy(at)
    setMsg(null)
    try {
      await fn()
      setMsg({ at, ok: true, text: ok })
      if (reload) p.onReload()
      return true
    } catch (e) {
      setMsg({ at, ok: false, text: e instanceof Error ? e.message : 'Could not save.' })
      if (e instanceof SavedButNotFinished) p.onReload()
      return false
    } finally {
      setBusy(null)
    }
  }
  const fill = (patch: ReceiveDetails) => {
    if (!Object.keys(patch).length) return
    setAnswers((a) => ({ ...a, ...patch }))
    save.edit(patch)
  }
  /** The details on a licence or PAN card photo go into the form; the advisor may go on typing meanwhile. */
  const read = async (key: string) => {
    setPapers((x) => ({ ...x, [key]: 'reading' }))
    let next: PaperState
    try {
      const found = await readPaper(card.id, key)
      next = paperAnswers(key, found, latest.current.answers, text(latest.current.info?.rc.owner_name))
      fill(next.fill)
    } catch (e) {
      next = { error: e instanceof Error ? e.message : 'The photo could not be read.' }
    }
    setPapers((x) => ({ ...x, [key]: next }))
  }
  const change = (f: ReceiveField, raw: string | string[]) => {
    fill(answerPatch(f, typeof raw === 'string' ? cleanAnswer(f, raw) : raw, answers))
  }

  if (loadError) return <section id="now" className="rtc-card"><p className="rtc-late" role="alert">{loadError}</p><button type="button" className="rtc-btn rtc-selfstart" onClick={() => void load()}>Try again</button></section>
  if (!info) return <section id="now" className="rtc-card" role="status" aria-label="Loading"><div className="rt-skeleton" style={{ height: 420 }} /></section>

  const parts = RECEIVE_PARTS.filter((x) => insurance || !x.insuranceOnly)
  const isLeft = new Set(info.left.map((l) => l.key))
  const note = (at: string) => (msg?.at === at ? <span className={msg.ok ? 'rtc-ok' : 'rtc-late'} role={msg.ok ? 'status' : 'alert'}>{msg.text}</span> : null)
  const fields = (list: ReceiveField[], beside?: (f: ReceiveField) => ReactNode) => (
    <div className="rrc-grid">
      {shownFields(list, answers).map((f) => (
        <FieldInput key={f.key} field={f} value={answers[f.key]} left={isLeft.has(f.key)} seen={answers[f.key] === info.details[f.key]} onChange={(v) => change(f, v)} onLeave={() => void save.flush()} beside={beside?.(f)} />
      ))}
    </div>
  )
  const docs = (list: ReceiveDoc[]) => (
    <ul className="rrc-docs">
      {shownDocs(list, insurance, p.group === 'firm', answers).map((d) => (
        <DocRow key={d.key} card={card} doc={d} file={p.documents.find((x) => x.doc_key === d.key) ?? null} busy={busy !== null} uploading={busy === d.key} note={note(d.key)} act={act}
          paper={papers[d.key]} onRead={isReadPaper(d.key, insurance, p.group === 'firm') ? () => void read(d.key) : undefined}
          onUse={(patch) => { fill(patch); setPapers((x) => { const s = x[d.key]; return s && s !== 'reading' && 'differ' in s ? { ...x, [d.key]: { ...s, differ: {}, text: 'Changed to what the photo says.' } } : x }) }} />
      ))}
    </ul>
  )
  const beforePrint = leftBeforePrint(info.left)
  const print = () => {
    // opened by the click itself, so the browser does not block it
    const win = window.open('', '_blank')
    void act('print', async () => {
      try {
        if (!(await save.flush())) throw new Error('The last change is not saved yet. Try again.')
        const url = await printReceiveForm(info)
        if (win) win.location.href = url
        else window.location.href = url
      } catch (e) {
        win?.close()
        throw e
      }
    }, 'Claim form opened in a new tab. Print it and take the signature.')
  }
  const partHead = (id: ReceivePart, title: string) => {
    const n = leftOf(info.left, id).length
    return (
      <div className="rtc-card__head">
        <h2><span className="rrc-no">{parts.findIndex((x) => x.id === id) + 1}</span> {title}</h2>
        {n ? <span className="rrc-left">Left: {n}</span> : <span className="rtc-ok">✓ Done</span>}
      </div>
    )
  }

  return (
    <div className="rrc" id="now">
      <div className="rrc-main">
        <div className="rrc-saved" role="status">
          {saver.error
            ? <span className="rtc-late">Not saved: {saver.error} <button type="button" className="rtc-linklike" onClick={() => void save.flush()}>Save again</button></span>
            : <span className="rtc-muted">{saver.saving ? 'Saving…' : 'Saved by itself as you type.'} Fields with <Star /> are needed.</span>}
        </div>

        <section className="rtc-card" id="receive-car">
          {partHead('car', 'Car')}
          <div className="rrc-fetch">
            <div className="rtc-fact">Car number<b className="rrc-reg">{formatRegNumber(card.reg_number) || '—'}</b></div>
            <button type="button" className="rtc-btn rtc-btn--primary" disabled={busy !== null || !card.reg_number}
              onClick={() => void act('fetch', async () => {
                if (!(await save.flush())) throw new Error('The last change is not saved yet. Try again.')
                setInfo(await fetchCarDetails(card.id, card.reg_number ?? '', info.policy, Boolean(info.rc_fetched_at)))
              }, 'Details fetched. Check them.')}>
              {busy === 'fetch' ? 'Fetching…' : info.rc_fetched_at ? 'Fetch again' : 'Fetch details'}
            </button>
            {note('fetch')}
          </div>
          <CarDetailsBox key={JSON.stringify([info.rc, info.policy])} info={info} insurance={insurance} isLeft={isLeft} busy={busy !== null}
            onSave={(rc, policy) => act('correct', async () => { setInfo(await saveReceive(card.id, { rc: { data: rc }, policy })) }, 'Saved.')} note={note('correct')} />
          <div className="rrc-grid">
            <JobCardField card={card} busy={busy !== null} left={isLeft.has('job_card_no')} note={note('jc')} onSave={(jc) => act('jc', () => saveJobCardAndKm(card, { jobCardNo: jc }), 'Saved.')} />
            <Choice label="Who pays?" left={isLeft.has('payment_type')} value={p.paymentType ?? ''} disabled={busy !== null} note={note('pay')}
              options={[{ value: 'insurance', label: 'Insurance' }, { value: 'cash', label: 'Cash' }, { value: 'foc', label: 'FOC' }]}
              onPick={(v) => void act('pay', async () => { await save.flush(); await setPaymentTypeAndGroup(card.id, v as PaymentType, p.group) }, 'Saved.')} />
            <Choice label="Customer" left={isLeft.has('customer_group')} value={p.group ?? ''} disabled={busy !== null} note={note('group')}
              options={[{ value: 'individual', label: 'Individual' }, { value: 'firm', label: 'Firm' }]}
              onPick={(v) => void act('group', async () => { await save.flush(); await setPaymentTypeAndGroup(card.id, p.paymentType, v as CustomerGroup) }, 'Saved.')} />
          </div>
          <h3 className="rrc-sub">Papers</h3>
          {docs(CAR_DOCS)}
          <p className="rtc-muted">Papers without * can also be added in Step 2. Aadhaar and PAN are needed before the car goes to the floor.</p>
          <h3 className="rrc-sub">Ask the customer</h3>
          {fields(CUSTOMER_FIELDS)}
          {insurance && (
            <Choice label="Policy type" left={isLeft.has('insurance_type')} value={info.policy.type ?? ''} disabled={busy !== null} note={note('ptype')}
              options={[{ value: 'TMI', label: 'TMI (Tata Motors Insurance)' }, { value: 'Non-TMI', label: 'Non-TMI' }]}
              onPick={(v) => void act('ptype', async () => { setInfo(await saveReceive(card.id, { policy: { type: v } })) }, 'Saved.')} />
          )}
          <p className="rtc-muted">Workshop: {card.branch || '—'} · Advisor: {card.sa_name || '—'}</p>
        </section>

        {insurance && (
          <section className="rtc-card" id="receive-accident">
            {partHead('accident', 'Accident')}
            {fields(ACCIDENT_FIELDS, (f) => f.key === 'cause_of_loss' && (
              <VoiceTextButton parts={[]} place={text(answers.accident_place)} onText={(t) => change(f, t)} />
            ))}
          </section>
        )}

        {insurance && (
          <section className="rtc-card" id="receive-driver">
            {partHead('driver', 'Driver')}
            {fields(DRIVER_FIELDS)}
            <h3 className="rrc-sub">For the insurance company's form</h3>
            {fields(FORM_FIELDS)}
          </section>
        )}

        <section className="rtc-card" id="receive-odometer">
          {partHead('odometer', 'Odometer')}
          {fields(ODOMETER_FIELDS)}
          <p className="rtc-muted">Car photos are not needed here. They come from the estimate (Step 2). Towing bill and other papers are asked in Step 2 too.</p>
        </section>

        <section className="rtc-card" id="receive-finish">
          {partHead('finish', 'Finish')}
          {insurance && (
            <>
              <h3 className="rrc-sub">Claim form</h3>
              <div className="rrc-step">
                <b>1. Print {info.policy.company ? `the ${info.policy.company} form` : "the insurance company's form"}, filled</b>
                <button type="button" className="rtc-btn rtc-btn--primary" disabled={busy !== null || beforePrint.length > 0} onClick={print}>
                  {busy === 'print' ? 'Making the form…' : info.pdf_at ? 'Print again' : 'Print claim form'}
                </button>
                {beforePrint.length > 0
                  ? <span className="rtc-muted">Fill in first: {listShort(beforePrint.map((l) => l.label))}</span>
                  : info.pdf_at && !note('print') && <span className="rtc-muted">Printed {fmtDateTime(info.pdf_at)}. Print again if you changed something.</span>}
                {note('print')}
              </div>
              <div className="rrc-step"><b>2. The customer signs it. Take a photo or upload it.</b></div>
              {docs([{ key: 'doc_claim_form', label: 'Signed claim form', when: 'always', needed: 'always' }])}
              {card.insurance_type === 'Non-TMI' && (
                <>
                  <div className="rrc-step"><b>3. Send the claim mail to {info.policy.company || 'the insurance company'}</b> <span className="rtc-muted">(not needed to move the car on; it can also be sent later)</span></div>
                  <ClaimIntimationBox card={card} onSaved={p.onReload} before={save.flush} />
                </>
              )}
            </>
          )}
          <div className="rrc-step">
            <span>Promised delivery<Star /> <b>{card.promised_delivery_at ? fmtDateTime(card.promised_delivery_at) : 'Not set'}</b></span>
            <button type="button" className="rtc-btn" disabled={busy !== null} onClick={p.onPromised}>{card.promised_delivery_at ? 'Change' : 'Set date'}</button>
          </div>
        </section>
      </div>

      <aside className="rtc-card rrc-side" aria-label="What is left">
        <h2>{info.left.length ? `What is left: ${info.left.length}` : 'Everything is filled'}</h2>
        <ul>
          {parts.map((x) => {
            const l = leftOf(info.left, x.id)
            return (
              <li key={x.id}>
                <a href={`#receive-${x.id}`} onClick={(e) => { e.preventDefault(); document.getElementById(`receive-${x.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }}>{x.name}</a>
                {l.length ? <span className="rrc-side__what">{listShort(l.map((y) => y.label))}</span> : <span className="rtc-ok"> ✓</span>}
              </li>
            )
          })}
        </ul>
        <button type="button" className="rtc-btn rtc-btn--primary rtc-btn--big" disabled={info.left.length > 0 || p.onHold || p.moving || busy !== null || saver.saving}
          onClick={() => void save.flush().then((ok) => { if (ok) p.onMove() })}>
          {p.moving ? 'Moving…' : `Move to ${p.nextName} →`}
        </button>
        {p.onHold && <span className="rtc-muted">End the hold first.</span>}
      </aside>
    </div>
  )
}

/** Step 2: Aadhaar, PAN and the other papers. Nothing here stops the estimate. */
export function OtherPapers({ card, documents, insurance, firm, onReload }: { card: RepairCard; documents: CardDocumentRow[]; insurance: boolean; firm: boolean; onReload: () => void }) {
  const [info, setInfo] = useState<ReceiveInfo | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ at: string; ok: boolean; text: string } | null>(null)
  const [papers, setPapers] = useState<Record<string, PaperState>>({})
  useEffect(() => {
    let off = false
    void getReceive(card.id).then((r) => { if (!off) setInfo(r) }).catch(() => undefined)
    return () => { off = true }
  }, [card.id])
  const act = async (at: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(at)
    setMsg(null)
    try {
      await fn()
      setMsg({ at, ok: true, text: ok })
      onReload()
      return true
    } catch (e) {
      setMsg({ at, ok: false, text: e instanceof Error ? e.message : 'Could not save.' })
      return false
    } finally {
      setBusy(null)
    }
  }
  /** The PAN number on the photo is saved with the claim details. */
  const read = async (key: string, use?: ReceiveDetails) => {
    setPapers((x) => ({ ...x, [key]: 'reading' }))
    let next: PaperState
    try {
      const now = await getReceive(card.id)
      const got = use ? { fill: use, differ: {}, text: 'Changed to what the photo says.', warn: null } : paperAnswers(key, await readPaper(card.id, key), now.details, text(now.rc.owner_name))
      if (Object.keys(got.fill).length) await saveReceive(card.id, { details: got.fill })
      next = got
    } catch (e) {
      next = { error: e instanceof Error ? e.message : 'The photo could not be read.' }
    }
    setPapers((x) => ({ ...x, [key]: next }))
  }
  return (
    <div className="rrc-other" id="other-papers">
      <h3>Other papers <span className="rtc-muted">(Aadhaar and PAN are needed before the car goes to the floor)</span></h3>
      <ul className="rrc-docs">
        {shownDocs(OTHER_DOCS, insurance, firm, info?.details ?? {}).map((d) => (
          <DocRow key={d.key} card={card} doc={d} file={documents.find((x) => x.doc_key === d.key) ?? null} busy={busy !== null} uploading={busy === d.key} act={act}
            note={msg?.at === d.key && <span className={msg.ok ? 'rtc-ok' : 'rtc-late'} role={msg.ok ? 'status' : 'alert'}>{msg.text}</span>}
            paper={papers[d.key]} onRead={isReadPaper(d.key, insurance, firm) ? () => void read(d.key) : undefined} onUse={(patch) => void read(d.key, patch)} />
        ))}
      </ul>
    </div>
  )
}

function Star() {
  return <span className="rtc-late"> *<span className="rtc-sr"> (needed)</span></span>
}

function Choice({ label, options, value, left, optional, disabled, note, onPick, many }: {
  label: string; options: readonly { value: string; label: string }[]; value: string | string[]; left?: boolean; optional?: boolean; disabled?: boolean
  note?: ReactNode; onPick: (v: string) => void; many?: boolean
}) {
  return (
    <div className="rtc-field" role="group" aria-label={label}>
      <span>{label}{!optional && <Star />}</span>
      <div className={`rrc-chips${left ? ' rrc-chips--left' : ''}`}>
        {options.map((o) => {
          const on = Array.isArray(value) ? value.includes(o.value) : value === o.value
          return <button key={o.value} type="button" className="rrc-chip" aria-pressed={on} disabled={disabled} onClick={() => { if (many || !on) onPick(o.value) }}>{o.label}</button>
        })}
      </div>
      {note}
    </div>
  )
}

function FieldInput({ field: f, value, left, seen, onChange, onLeave, beside }: {
  field: ReceiveField; value: string | string[] | undefined; left: boolean; seen: boolean; onChange: (v: string | string[]) => void; onLeave: () => void; beside?: ReactNode
}) {
  const v = text(Array.isArray(value) ? '' : value)
  const wide = f.wide ? ' rrc-wide' : ''
  if (f.kind === 'choice') {
    return <div className={wide.trim()}><Choice label={f.label} options={f.options ?? []} value={v} left={left} optional={f.optional} onPick={onChange} /></div>
  }
  if (f.kind === 'many') {
    const list = Array.isArray(value) ? value : []
    return (
      <div className={wide.trim()}>
        <Choice many label={f.label} options={f.options ?? []} value={list} left={left} note={f.hint && <span className="rtc-muted">{f.hint}</span>} onPick={(x) => onChange(list.includes(x) ? list.filter((y) => y !== x) : [...list, x])} />
      </div>
    )
  }
  const id = `rrc-${f.key}`
  const bad = left && seen && v !== '' // told only once the database has seen the answer
  const shared = {
    id, className: 'rtc-in', value: v, 'aria-invalid': bad || undefined, onBlur: onLeave,
    onChange: (e: { target: { value: string } }) => onChange(e.target.value),
  }
  const isDate = f.kind === 'date' || f.kind === 'past_date'
  return (
    <div className={`rtc-field${wide}`}>
      <span className="rrc-labelrow"><label htmlFor={id}>{f.label}{f.optional ? <span className="rtc-muted"> (if known)</span> : <Star />}</label>{beside}</span>
      {f.kind === 'area' ? <textarea {...shared} rows={4} placeholder="Press Speak, or type here in English" />
        : f.key === 'accident_state' ? (
          <select {...shared}><option value="">Choose…</option>{INDIAN_STATES.map((s) => <option key={s}>{s}</option>)}</select>
        ) : (
          <input {...shared} type={isDate ? 'date' : f.kind === 'time' ? 'time' : f.kind === 'email' ? 'email' : 'text'}
            max={f.kind === 'past_date' ? todayIst() : undefined}
            inputMode={f.kind === 'mobile' || f.kind === 'digits' ? 'numeric' : undefined} autoComplete="off" />
        )}
      {bad ? <span className="rtc-late">{wrongText(f)}</span> : f.hint ? <span className="rtc-muted">{f.hint}</span> : null}
    </div>
  )
}

function JobCardField({ card, busy, left, note, onSave }: { card: RepairCard; busy: boolean; left: boolean; note: ReactNode; onSave: (jc: string) => Promise<unknown> }) {
  const [jc, setJc] = useState(card.job_card_no ?? '')
  const changed = jc.trim().toUpperCase() !== (card.job_card_no ?? '').toUpperCase()
  return (
    <div className="rtc-field">
      <label htmlFor="rrc-jc">Job card no.<Star /></label>
      <div className="rrc-inrow">
        <input id="rrc-jc" className="rtc-in" value={jc} autoComplete="off" onChange={(e) => setJc(e.target.value)} />
        {changed && <button type="button" className="rtc-btn" disabled={busy || !jc.trim()} onClick={() => void onSave(jc)}>Save</button>}
      </div>
      {note ?? (left && jc && !changed ? <span className="rtc-late">Write the full number from DMS (25 letters or more).</span> : null)}
    </div>
  )
}

function CarDetailsBox({ info, insurance, isLeft, busy, onSave, note }: {
  info: ReceiveInfo; insurance: boolean; isLeft: Set<string>; busy: boolean; note: ReactNode
  onSave: (rc: Record<string, string>, policy: ReceivePolicy) => Promise<unknown>
}) {
  const [open, setOpen] = useState(false)
  const [rc, setRc] = useState<Record<string, string>>(() => Object.fromEntries(RC_FIELDS.map((f) => [f.key, text(info.rc[f.key])])))
  const [policy, setPolicy] = useState({ company: info.policy.company ?? '', no: info.policy.no ?? '', valid_till: (info.policy.valid_till ?? '').slice(0, 10) })
  const [insurers, setInsurers] = useState<InsuranceCompanyOption[]>([])
  useEffect(() => {
    if (!open || !insurance) return
    let off = false
    void listActiveInsuranceCompanies().then((r) => { if (!off) setInsurers(r) }).catch(() => undefined)
    return () => { off = true }
  }, [open, insurance])
  const missing = ['rc_details', 'insurance_company', 'insurance_policy_no', 'insurance_valid_date'].some((k) => isLeft.has(k))
  const has = RC_FIELDS.some((f) => text(info.rc[f.key])) || info.policy.company
  if (!has && !open) {
    return <p className="rtc-muted">Press Fetch details: owner, car and policy come by themselves. If it does not work, <button type="button" className="rtc-linklike" onClick={() => setOpen(true)}>type them</button>.</p>
  }
  return (
    <div className={`rrc-car${missing ? ' rrc-car--left' : ''}`}>
      <div className="rtc-row rtc-row--between">
        <b>Details of the car</b>
        {!open && <button type="button" className="rtc-btn rtc-btn--small" disabled={busy} onClick={() => setOpen(true)}>Correct</button>}
      </div>
      {!open ? (
        <>
          <dl>
            {RC_FIELDS.map((f) => (
              <div key={f.key}><dt>{f.label}</dt><dd>{(f.key === 'reg_date' ? showDate(info.rc[f.key]) : text(info.rc[f.key])) || (f.needed && insurance ? <span className="rtc-late">Missing</span> : '—')}</dd></div>
            ))}
            {insurance && (
              <>
                <div><dt>Insurance company</dt><dd>{info.policy.company || <span className="rtc-late">Missing</span>}</dd></div>
                <div><dt>Policy no.</dt><dd>{info.policy.no || <span className="rtc-late">Missing</span>}</dd></div>
                <div><dt>Policy valid till</dt><dd>{info.policy.valid_till ? showDate(info.policy.valid_till) : <span className="rtc-late">Missing</span>}</dd></div>
              </>
            )}
          </dl>
          {note}
        </>
      ) : (
        <>
          <div className="rrc-grid">
            {RC_FIELDS.map((f) => (
              <label key={f.key} className="rtc-field"><span>{f.label}{f.needed && insurance && <Star />}</span>
                <input className="rtc-in" value={rc[f.key]} onChange={(e) => setRc((x) => ({ ...x, [f.key]: f.upper ? e.target.value.toUpperCase() : e.target.value }))} />
              </label>
            ))}
            {insurance && (
              <>
                <label className="rtc-field"><span>Insurance company<Star /></span>
                  <select className="rtc-in" value={policy.company} onChange={(e) => setPolicy((x) => ({ ...x, company: e.target.value }))}>
                    <option value="">Choose…</option>
                    {policy.company && !insurers.some((i) => i.display_name === policy.company) && <option>{policy.company}</option>}
                    {insurers.map((i) => <option key={i.display_name}>{i.display_name}</option>)}
                  </select>
                </label>
                <label className="rtc-field"><span>Policy no.<Star /></span><input className="rtc-in" value={policy.no} onChange={(e) => setPolicy((x) => ({ ...x, no: e.target.value }))} /></label>
                <label className="rtc-field"><span>Policy valid till<Star /></span><input className="rtc-in" type="date" value={policy.valid_till} onChange={(e) => setPolicy((x) => ({ ...x, valid_till: e.target.value }))} /></label>
              </>
            )}
          </div>
          <div className="rtc-row">
            <button type="button" className="rtc-btn rtc-btn--primary" disabled={busy}
              onClick={() => void onSave(Object.fromEntries(Object.entries(rc).map(([k, v]) => [k, v.trim()])), insurance ? policy : {})}>Save details</button>
            <button type="button" className="rtc-btn" disabled={busy} onClick={() => setOpen(false)}>Close</button>
            {note}
          </div>
        </>
      )}
    </div>
  )
}

function DocRow({ card, doc, file, busy, uploading, note, act, paper, onRead, onUse }: {
  card: RepairCard; doc: ReceiveDoc; file: CardDocumentRow | null; busy: boolean; uploading: boolean; note: ReactNode
  act: (at: string, fn: () => Promise<unknown>, ok: string) => Promise<boolean>
  paper?: PaperState; onRead?: () => void; onUse: (patch: ReceiveDetails) => void
}) {
  const photo = useRef<HTMLInputElement>(null)
  const upload = useRef<HTMLInputElement>(null)
  const [changing, setChanging] = useState(false)
  const key = doc.key as FlagDocKey
  const ok = Boolean((card as unknown as Record<string, unknown>)[key])
  const saved = ok || file
  const pick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    void act(key, async () => {
      const after = await uploadCardDocument(card, key, f)
      // the advisor has just looked at the paper: a new file over an old one needs no second check
      if (!(after as unknown as Record<string, unknown>)[key]) await decideCardDocument(after, key, true)
      setChanging(false)
    }, 'Saved.').then((done) => { if (done) onRead?.() })
  }
  return (
    <li className="rrc-doc" id={`doc-${key}`}>
      <span className="rrc-doc__name">{doc.label}{doc.needed && <Star />}</span>
      <span className="rtc-row">
        {uploading ? <span className="rtc-muted" role="status">Uploading…</span> : saved && !changing ? (
          <>
            {ok ? <span className="rtc-ok">✓ Saved</span> : (
              <button type="button" className="rtc-btn rtc-btn--small rtc-btn--primary" disabled={busy} onClick={() => void act(key, () => decideCardDocument(card, key, true), 'Approved.')}>Approve the file</button>
            )}
            {file && <button type="button" className="rtc-linklike" onClick={() => void fileViewUrl(file).then((u) => u && window.open(u, '_blank', 'noopener,noreferrer'))}>View</button>}
            {file && onRead && <button type="button" className="rtc-linklike" disabled={busy || paper === 'reading'} onClick={onRead} aria-label={`Fill in the details from ${doc.label}`}>Read</button>}
            <button type="button" className="rtc-linklike" disabled={busy} onClick={() => setChanging(true)}>Change</button>
          </>
        ) : (
          <>
            <button type="button" className="rtc-btn rtc-btn--small" disabled={busy} aria-label={`Photo of ${doc.label}`} onClick={() => photo.current?.click()}>Photo</button>
            <button type="button" className="rtc-btn rtc-btn--small" disabled={busy} aria-label={`Upload ${doc.label}`} onClick={() => upload.current?.click()}>Upload</button>
          </>
        )}
        {note}
      </span>
      {onRead && paper && (
        <span className="rrc-doc__read" role="status">
          {paper === 'reading' ? <span className="rtc-muted">Reading the photo…</span> : 'error' in paper ? <span className="rtc-late">{paper.error}</span> : (
            <>
              {paper.text && <span>{paper.text}</span>}
              {paper.warn && <span className="rtc-late">{paper.warn}</span>}
              {Object.keys(paper.differ).length > 0 && (
                <span>The photo says something else: {differText(paper.differ)}. <button type="button" className="rtc-linklike" onClick={() => onUse(paper.differ)}>Use this</button></span>
              )}
            </>
          )}
        </span>
      )}
      <input ref={photo} type="file" accept="image/*" capture="environment" hidden onChange={pick} />
      <input ref={upload} type="file" accept="image/*,application/pdf" hidden onChange={pick} />
    </li>
  )
}
