// Car screen of the 9-step Repair Tracker (redesign phase 3). Visual source: mockup-reference/CarDetail.dc.html.
// Step actions (tick, move on, move back, hold, promised date, customer told share, payment type) run here,
// and every edit of the car has a form on this page (floor work itself is done on the Floor page).
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { adminRestoreCancelledRepair, adminWaivePreBillingStages, cancelRepairCard, STAGE_LABELS, updateRepairCard, type RepairCard } from '../../lib/api/bodyshopRepair'
import {
  clearHold,
  changePromisedDelivery,
  adminSendBack,
  moveStep,
  setCustomerToldShare,
  setHold,
  setPaymentTypeAndGroup,
  tickStepItem,
  type StepChecklistItem,
  type StepRpcResult,
} from '../../lib/api/bodyshopSteps'
import {
  CUSTOMER_GROUP_LABEL,
  formatLimitLabel,
  formatRegNumber,
  formatWorkingDuration,
  HOLD_REASONS,
  neighbourStep,
  PAYMENT_TYPE_LABEL,
  splitLegacyCustomerType,
  stepApplies,
  STEP_STATUS_LABEL,
  STEPS,
  stepForOldStage,
  workingMinutes,
  type CustomerGroup,
  type HoldReason,
  type PaymentType,
  type StepDef,
} from '../../lib/bodyshopSteps'
import { SavedButNotFinished, syncCarDocsToDrive } from '../../lib/api/bodyshopCarEdits'
import { hasBillingAmountOnCard, isBillingRecordedForWaiver } from '../../lib/bodyshopBillingStage'
import { CarDialog } from './CarDialog'
import { QuickAction } from './CarQuickActions'
import { hasQuickAction } from './carQuickKeys'
import { DAMAGE_TONES, damageTone, fmtDate, fmtDateTime, fmtRelativeDay, fromIstInput, inr, titleCase, toIstInput } from './carFormat'
import { CarSections } from './CarSections'
import { CaseRecoveryReplies } from '../../components/BodyshopRecoveryReplies'
import { OtherPapers, ReceiveCarForm } from './ReceiveCarForm'
import { useCarDetail, type CarDetail } from './useCarDetail'
import { useTrackerAccess } from './useTrackerAccess'
import './repairTracker.css'

type DialogKind = null | 'back' | 'hold' | 'promised' | 'told' | 'cancel'

const SECTIONS: { id: string; label: string }[] = [
  { id: 'now', label: 'Now' },
  { id: 'photos', label: 'Photos' },
  { id: 'intake', label: 'Job card & documents' },
  { id: 'survey', label: 'Survey & parts' },
  { id: 'floor', label: 'Floor team' },
  { id: 'qc', label: 'QC & re-inspection' },
  { id: 'money', label: 'Invoice, DO & short payment' },
  { id: 'payments', label: 'Payments' },
  { id: 'details', label: 'Parts & details' },
  { id: 'messages', label: 'Customer messages' },
  { id: 'history', label: 'History' },
]

const DAMAGE_LABEL: Record<string, string> = {
  minor: 'Minor (1–2 panels)',
  medium: 'Medium (3–5 panels)',
  major: 'Major (6+ panels)',
  total_loss: 'Total loss',
}

/** Where each item is done: a form further down this page, or another screen (floor work, gate pass). */
type ItemAction = { label: string; href: string; route?: boolean }
/** The database allows the pre-billing waiver for this one account only (bodyshop_admin_waive_pre_billing_stages). */
const PRE_BILLING_WAIVE_EMAIL = 'admin@firstmobital.com'

function itemAction(key: string, cardId: number): ItemAction | null {
  const floor = `/bodyshop-floor/car/${cardId}`
  const map: Record<string, ItemAction> = {
    receive_photos: { href: '#add-photos', label: 'Add car photos' },
    claim_form: { href: '#doc-doc_claim_form', label: 'Upload the claim form' },
    job_card_no: { href: '#bf-jobcard', label: 'Fix the job card number' },
    estimate: { href: '#bf-estimate', label: 'Enter the estimate' },
    claim_intimation_no: { href: '#bf-claim', label: 'Enter the claim intimation no.' },
    doc_rc: { href: '#doc-doc_rc', label: 'Upload / check the RC' },
    doc_dl: { href: '#doc-doc_dl', label: 'Upload / check the DL' },
    doc_policy: { href: '#doc-doc_insurance', label: 'Upload / check the policy' },
    survey_date: { href: '#sf-date', label: 'Enter the survey date' },
    surveyor: { href: '#sf-surveyor', label: 'Enter the surveyor' },
    approval_copy: { href: '#sf-approval', label: 'Upload the approval copy' },
    approved_amount: { href: '#sf-amount', label: 'Enter the approved amount' },
    approved_parts: { href: '#sf-parts', label: 'Enter the approved parts' },
    floor_team: { href: floor, label: 'Assign floor and team', route: true },
    floor_roles_done: { href: floor, label: 'Open on the Floor page', route: true },
    parts_received: { href: '#details', label: 'Mark parts received' },
    extra_approvals_closed: { href: '#extra-approvals', label: 'Decide extra approvals' },
    qc_passed: { href: floor, label: 'Record QC on the Floor page', route: true },
    reinspection: { href: '#ri-form', label: 'Record re-inspection' },
    reinspection_email: { href: '#reinspection-email', label: 'Send the email' },
    parts_entry_done: { href: '#ri-form', label: 'Mark parts entry done' },
    final_labour_amount: { href: '#ri-form', label: 'Enter the final labour amount' },
    invoice: { href: '#money', label: 'Save the invoice' },
    invoice_copy: { href: '#invoice-copy', label: 'Upload the invoice copy' },
    paint_consumables: { href: '#money', label: 'Enter paint & consumables' },
    matches_dms: { href: '#money', label: 'Check the invoice against DMS' },
    do_amount: { href: '#money', label: 'Enter the DO amount' },
    customer_payment: { href: '#payments', label: 'Record customer payment' },
    gate_pass: { href: '/accounts', label: 'Issue the gate pass in Accounts', route: true },
  }
  return map[key] ?? null
}

function cardPaymentType(card: RepairCard): PaymentType | null {
  return (card.payment_type ?? splitLegacyCustomerType(card.customer_type).paymentType) as PaymentType | null
}
function cardGroup(card: RepairCard): CustomerGroup | null {
  return (card.customer_group ?? splitLegacyCustomerType(card.customer_type).customerGroup) as CustomerGroup | null
}

function mergeSteps(d: CarDetail): StepDef[] {
  if (!d.settings?.length) return [...STEPS]
  const by = new Map(d.settings.map((s) => [s.step, s]))
  return STEPS.map((x) => {
    const s = by.get(x.step)
    return s ? { ...x, name: s.label || x.name, owner: s.owner_label || x.owner, limitMinutes: s.limit_minutes, appliesTo: s.applies_to?.length ? s.applies_to : x.appliesTo, waitingOnInsurer: s.waiting_on_insurer } : x
  })
}

type RailStep = { def: StepDef; state: 'done' | 'current' | 'todo' | 'skipped'; meta: string }

function buildRail(d: CarDetail, steps: StepDef[], current: number, pt: PaymentType | null): RailStep[] {
  const asc = [...d.moves].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id)
  // Made from a DMS invoice (DBL-0309): the card started at DO or payment, so earlier steps were never done here.
  const first = asc[0]
  const dmsStart = first?.direction === 'initial' && first.source === 'system' && first.reason?.startsWith('Made from DMS') ? first.to_step : 0
  return steps.map((def) => {
    if (!stepApplies(def.step, pt, steps)) {
      return { def, state: 'skipped', meta: `Not needed for ${pt ? PAYMENT_TYPE_LABEL[pt] : 'this car'}` }
    }
    if (def.step === current) {
      const t = d.timing
      const meta = t && t.status
        ? `Now · ${formatWorkingDuration(t.used_minutes, d.calendar)} of ${formatWorkingDuration(t.limit_minutes, d.calendar)}`
        : 'Now'
      return { def, state: 'current', meta }
    }
    if (def.step < current && def.step < dmsStart && !asc.some((m) => m.to_step === def.step)) {
      return { def, state: 'skipped', meta: 'Skipped · made from DMS' }
    }
    if (def.step < current) {
      let enter: string | null = null
      let exit: string | null = null
      for (const m of asc) {
        if (m.to_step === def.step) { enter = m.created_at; exit = null }
        else if (m.from_step === def.step && m.direction === 'forward' && enter) exit = m.created_at
      }
      if (enter && exit) return { def, state: 'done', meta: `Done ${fmtDate(exit)} · ${formatWorkingDuration(workingMinutes(enter, exit, d.calendar), d.calendar)}` }
      return { def, state: 'done', meta: 'Done' }
    }
    return { def, state: 'todo', meta: `Limit ${formatLimitLabel(def.limitMinutes, d.calendar)}` }
  })
}

export default function CarDetailPage() {
  const { id } = useParams()
  const cardId = Number(id)
  const navigate = useNavigate()
  const access = useTrackerAccess()
  const { loading, error, data, reload } = useCarDetail(Number.isFinite(cardId) && cardId > 0 ? cardId : null)

  const [dialog, setDialog] = useState<DialogKind>(null)
  const [ptypeOpen, setPtypeOpen] = useState(false)
  const openPaymentType = () => {
    setPtypeOpen(true)
    requestAnimationFrame(() => document.getElementById('ptype-editor')?.scrollIntoView({ behavior: 'smooth', block: 'center' }))
  }
  const [busy, setBusy] = useState<string | null>(null)
  const [flash, setFlash] = useState<{ ok: boolean; msg: string } | null>(null)
  const [backReason, setBackReason] = useState('')
  const [backTo, setBackTo] = useState<number | null>(null)
  const [holdReason, setHoldReason] = useState<HoldReason>('parts')
  const [holdNote, setHoldNote] = useState('')
  const [promisedAt, setPromisedAt] = useState('')
  const [promisedReason, setPromisedReason] = useState('')
  const [toldAmount, setToldAmount] = useState('')
  // step 1 is one form (DBL-0392); without that database update the earlier list stays
  const [oldStep1, setOldStep1] = useState(false)
  const noReceiveForm = useCallback(() => setOldStep1(true), [])
  const [moreOpen, setMoreOpen] = useState(false)

  const run = async (key: string, fn: () => Promise<StepRpcResult | void>, okMsg: string) => {
    setBusy(key)
    setFlash(null)
    try {
      const r = await fn()
      if (r && r.ok === false) {
        const miss = r.missing?.length ? ` Still missing: ${r.missing.map((m) => m.label).join(', ')}.` : ''
        setFlash({ ok: false, msg: `${r.error ?? 'Not allowed.'}${miss}` })
        return false
      }
      setFlash({ ok: true, msg: okMsg })
      setDialog(null)
      reload()
      return true
    } catch (e) {
      setFlash({ ok: false, msg: e instanceof Error ? e.message : 'Could not save.' })
      if (e instanceof SavedButNotFinished) reload()
      return false
    } finally {
      setBusy(null)
    }
  }

  const [activeSection, setActiveSection] = useState('now')
  const hasData = Boolean(data)
  const sectionsReady = data?.sectionsReady ?? false
  useEffect(() => {
    if (!hasData || typeof IntersectionObserver === 'undefined') return
    const els = SECTIONS.map((s) => document.getElementById(s.id)).filter((e): e is HTMLElement => !!e)
    const obs = new IntersectionObserver(
      (entries) => {
        const top = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0]
        if (top) setActiveSection(top.target.id)
      },
      { rootMargin: '-80px 0px -60% 0px' },
    )
    els.forEach((e) => obs.observe(e))
    return () => obs.disconnect()
  }, [hasData, sectionsReady])

  // Copy this car's files that are not on Google Drive yet (the classic page did this when a car was opened).
  const docsForDrive = data?.documents
  const regForDrive = data?.card.reg_number ?? null
  useEffect(() => {
    if (!docsForDrive?.length) return
    syncCarDocsToDrive(docsForDrive.map((d) => ({ ...d, file_size_bytes: d.file_size_bytes ?? null, reg_number: regForDrive })), regForDrive)
    // once per car: documents change after every save, the sync only needs the first list
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardId, Boolean(docsForDrive)])

  // Phone: the step strip scrolls sideways; start it at the current step.
  useEffect(() => {
    if (!hasData || window.innerWidth > 640) return
    const cur = document.querySelector<HTMLElement>('.rtc-rail__step--current')
    const list = cur?.parentElement
    if (cur && list) list.scrollLeft = cur.offsetLeft - list.clientWidth / 2 + cur.clientWidth / 2
  }, [hasData, data?.card.step])

  const view = useMemo(() => {
    if (!data) return null
    const card = data.card
    const pt = cardPaymentType(card)
    const steps = mergeSteps(data)
    const current = (data.checklist?.step ?? card.step ?? stepForOldStage(card.operational_stage ?? card.current_stage, pt)) as number
    const def = steps.find((s) => s.step === current) ?? steps[0]
    const next = neighbourStep(current, pt, 1, steps)
    const prev = neighbourStep(current, pt, -1, steps)
    return { card, pt, group: cardGroup(card), steps, current, def, next, prev, rail: buildRail(data, steps, current, pt) }
  }, [data])

  if (loading && !data) {
    return (
      <div className="rt">
        <header className="rt-bar"><Link className="rtc-back" to="/bodyshop-repair/board">← Repair Tracker</Link></header>
        <main className="rt-main"><div className="rt-skeleton" style={{ height: 160 }} /><div className="rt-skeleton" style={{ height: 320 }} /></main>
      </div>
    )
  }
  if (!data || !view) {
    return (
      <div className="rt">
        <header className="rt-bar"><Link className="rtc-back" to="/bodyshop-repair/board">← Repair Tracker</Link></header>
        <main className="rt-main"><div className="rt-banner rt-banner--err" role="alert">{error ?? 'Repair card not found.'}</div></main>
      </div>
    )
  }

  const { card, pt, group, steps, current, def, next, prev, rail } = view
  const backStep = (access.isAdmin && backTo) || prev || 1
  const active = card.overall_status === 'active'
  const onHold = Boolean(card.hold_reason_code)
  const holdLabel = HOLD_REASONS.find((h) => h.value === card.hold_reason_code)?.label ?? titleCase(card.hold_reason_code)
  const items: StepChecklistItem[] = data.checklist?.items ?? []
  const left = items.filter((i) => !i.done).length
  const t = data.timing
  const nextDef = next ? steps.find((s) => s.step === next) : null
  const lastPromised = data.promisedChanges[0]
  const receiving = current === 1 && active && data.stepsInstalled && !oldStep1
  const statusClass = onHold ? 'hold' : t?.status ?? 'none'

  return (
    <div className="rt">
      <header className="rt-bar">
        <Link className="rtc-back" to="/bodyshop-repair/board">← Repair Tracker</Link>
        <div className="rt-bar__actions">
          {active && data.stepsInstalled && (
            <button type="button" className="rt-btn-dark" disabled={!prev || busy !== null} onClick={() => { setBackReason(''); setBackTo(prev); setDialog('back') }}>
              {access.isAdmin ? '← Send back to a step' : '← Move back a step'}
            </button>
          )}
          {active && data.stepsInstalled && (onHold ? (
            <button type="button" className="rt-btn-dark" disabled={busy !== null} onClick={() => void run('hold', () => clearHold(card.id), 'Hold ended. The step clock runs again.')}>
              End hold
            </button>
          ) : (
            <button type="button" className="rt-btn-dark" disabled={busy !== null} onClick={() => { setHoldReason('parts'); setHoldNote(''); setDialog('hold') }}>
              Put on hold
            </button>
          ))}
          {active && (
            <button type="button" className="rt-btn-dark rtc-danger-text" disabled={busy !== null} onClick={() => setDialog('cancel')}>Cancel repair</button>
          )}
        </div>
      </header>

      <main className="rt-main">
        {!data.stepsInstalled && (
          <div className="rt-banner" role="status">
            The 9-step database update isn't installed yet. The step is worked out from the old stage; checklists, time limits,
            holds and step moves start once it is. The forms below still save.
          </div>
        )}
        {flash && <div className={flash.ok ? 'rt-banner rtc-banner--ok' : 'rt-banner rt-banner--err'} role={flash.ok ? 'status' : 'alert'}>{flash.msg}</div>}
        {card.overall_status !== 'active' && (
          <div className="rt-banner" role="status">
            This repair is {card.overall_status === 'delivered' ? `delivered${card.delivered_at ? ` (${fmtDate(card.delivered_at)})` : ''}` : 'cancelled'}.
            {card.auto_delivered_paid_at
              ? card.auto_delivered_reason === 'do_received_customer_paid'
                ? ' Closed automatically: customer paid and DO confirmed (insurer payment is followed up by Accounts).'
                : ' Closed automatically: fully paid (DO received, customer paid, nothing left to collect).'
              : card.closed_by_migration_at ? ' Closed automatically when the 9-step tracker started (old stage 17/18 card).' : ''}
            {card.overall_status === 'cancelled' && access.isAdmin && (
              <> <button type="button" className="rtc-linklike" disabled={busy !== null}
                onClick={() => void run('restore', async () => { await adminRestoreCancelledRepair(card.id) }, 'Repair restored.')}>
                Restore this repair (admin)</button></>
            )}
          </div>
        )}

        {card.overall_status === 'active' && (access.email ?? '').toLowerCase() === PRE_BILLING_WAIVE_EMAIL
          && !card.pre_billing_stages_waived_at && (isBillingRecordedForWaiver(card) || hasBillingAmountOnCard(card))
          && Number(card.operational_stage ?? 0) <= 14 && (
          <div className="rt-banner" role="status">
            Billing is recorded but old stages 1–14 are still open on this car (old stage {card.operational_stage ?? '—'}).{' '}
            <button type="button" className="rtc-linklike" disabled={busy !== null}
              onClick={() => {
                if (!window.confirm(`Close old stages 1–14 for ${card.job_card_no ?? card.reg_number}? Billing and documents are unchanged. This is for cards billed before the intake or survey steps were filled in.`)) return
                void run('waive', async () => {
                  const r = await adminWaivePreBillingStages(card.id)
                  if (!r.ok) throw new Error(r.error ?? 'Waiver refused.')
                }, 'Old stages 1–14 closed.')
              }}>Close old stages 1–14 (admin waiver)</button>
          </div>
        )}

        <section className="rtc-head">
          <div className="rtc-head__who">
            <div className="rtc-head__title">
              <h1>{formatRegNumber(card.reg_number) || 'No car number'}</h1>
              <span className="rtc-chip">{pt ? PAYMENT_TYPE_LABEL[pt] : 'Payment type not set'}</span>
              {card.overall_status === 'active' && data.stepsInstalled && !ptypeOpen && !receiving && (
                <button type="button" className="rtc-linklike" onClick={openPaymentType}>Change</button>
              )}
              {pt !== 'cash' && pt !== 'foc' && <span className="rtc-chip">{group ? CUSTOMER_GROUP_LABEL[group] : 'Group not set'}</span>}
            </div>
            <div className="rtc-head__line">
              {card.job_card_no || 'No job card'} · {card.customer_name || 'No name'}
              {card.customer_phone && <> · <a href={`tel:${card.customer_phone}`}>{card.customer_phone}</a></>}
            </div>
            <div className="rtc-head__line">
              Model: <b>{data.vehicle.model || 'not known'}</b> · Fuel: <b>{data.vehicle.fuel || 'not known'}</b>
            </div>
            <div className="rtc-head__line rtc-head__line--small">
              Advisor: {card.sa_name || '—'}
              {pt === 'insurance' && <> · Insurer: {card.insurance_company || '—'}</>}
              {' '}· Promised delivery: {card.promised_delivery_at ? fmtDateTime(card.promised_delivery_at) : 'not set'}
            </div>
          </div>
          <div className={`rtc-status rtc-status--${statusClass}`}>
            <div className="rtc-status__eyebrow">
              STEP {current}{onHold ? ' · ON HOLD' : t?.status ? ` · ${STEP_STATUS_LABEL[t.status].toUpperCase()}` : ''}
            </div>
            <div className="rtc-status__big">
              {t ? `${formatWorkingDuration(t.used_minutes, data.calendar)} used of ${formatLimitLabel(t.limit_minutes, data.calendar)}` : def.name}
            </div>
            <div className="rtc-status__small">
              {onHold
                ? `${holdLabel}${card.hold_note ? ` (${card.hold_note})` : ''} · step clock paused since ${fmtRelativeDay(card.hold_started_at)}`
                : t?.status === 'overdue'
                  ? `Overdue since ${fmtRelativeDay(t.due_at)} · Alert sent to the whole team`
                  : t?.due_at
                    ? `Overdue ${fmtRelativeDay(t.due_at)} · Alert goes to the whole team`
                    : data.stepsInstalled ? 'No time limit running' : 'Time limits start with the 9-step update'}
            </div>
          </div>
        </section>

        {(!receiving || moreOpen) && <nav className="rtc-nav" aria-label="Sections">
          {SECTIONS.map((s) => (
            <a key={s.id} href={`#${s.id}`} aria-current={activeSection === s.id ? 'true' : undefined}
              onClick={(e) => { e.preventDefault(); document.getElementById(s.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }}>
              {s.label}
            </a>
          ))}
        </nav>}

        <div className="rtc-layout">
          <aside className="rtc-rail" aria-label="9 steps">
            <div className="rtc-rail__title">9 STEPS</div>
            <ol>
              {rail.map((r) => (
                <li key={r.def.step} className={`rtc-rail__step rtc-rail__step--${r.state}`} aria-current={r.state === 'current' ? 'step' : undefined}>
                  <span className="rtc-rail__dot" aria-hidden="true">{r.state === 'done' ? '✓' : r.def.step}</span>
                  <span className="rtc-rail__text">
                    <span className="rtc-rail__name">{r.def.name}</span>
                    <span className="rtc-rail__meta">{r.meta}</span>
                  </span>
                </li>
              ))}
            </ol>
          </aside>

          <div className="rtc-col">
            <CaseRecoveryReplies cardId={card.id} className="rtc-card" />
            {receiving && (
              <ReceiveCarForm
                key={card.id}
                card={card}
                documents={data.documents}
                paymentType={pt}
                group={group}
                onHold={onHold}
                moving={busy === 'forward'}
                nextName={nextDef ? `Step ${nextDef.step}` : 'the next step'}
                onReload={reload}
                onNotInstalled={noReceiveForm}
                onMove={() => void run('forward', () => moveStep(card.id, 'forward'), nextDef ? `Moved to Step ${nextDef.step} · ${nextDef.name}.` : 'Done.')}
                onPromised={() => { setPromisedAt(toIstInput(card.promised_delivery_at)); setPromisedReason(''); setDialog('promised') }}
              />
            )}
            {receiving && (
              <button type="button" className="rtc-btn rtc-selfstart" aria-expanded={moreOpen} onClick={() => setMoreOpen((o) => !o)}>
                {moreOpen ? 'Hide everything else about this car' : 'Show everything else about this car'}
              </button>
            )}
            {!receiving && <section id="now" className="rtc-card">
              <div className="rtc-card__head">
                <h2>Now: Step {current} · {def.name}</h2>
                <span className="rtc-muted">
                  {def.owner}
                  {current === 5 && card.bodyshop_floor ? ` · ${card.bodyshop_floor}` : ''}
                  {current === 5 && data.floor?.roles.find((r) => r.key === 'supervisor')?.name ? ` · Floor incharge: ${data.floor.roles.find((r) => r.key === 'supervisor')?.name}` : ''}
                </span>
              </div>
              {data.stepsInstalled ? (
                <>
                  <p className="rtc-text">
                    {nextDef ? `The car moves to ${nextDef.name} only when every item is ticked.` : 'Last step: the car is delivered when every item is ticked.'}
                  </p>
                  <ul className="rtc-checks">
                    {items.map((it) => (
                      <CheckRow
                        key={it.key}
                        it={it}
                        disabled={!active || busy !== null}
                        card={card}
                        docKeys={data.documents.map((d) => d.doc_key)}
                        runQuick={(k, fn, msg) => void run(k, async () => { await fn() }, msg)}
                        onToggle={(done) => void run(`tick:${it.key}`, () => tickStepItem(card.id, current, it.key, done), done ? `Ticked: ${it.label}` : `Unticked: ${it.label}`)}
                        onPromised={() => { setPromisedAt(toIstInput(card.promised_delivery_at)); setPromisedReason(''); setDialog('promised') }}
                        onTold={() => { setToldAmount(card.customer_told_share_amount != null ? String(card.customer_told_share_amount) : ''); setDialog('told') }}
                      />
                    ))}
                    {items.length === 0 && <li className="rtc-check rtc-muted">Nothing to tick in this step.</li>}
                  </ul>
                  {current === 2 && active && <OtherPapers key={card.id} card={card} documents={data.documents} insurance={pt !== 'cash' && pt !== 'foc'} firm={group === 'firm'} onReload={reload} />}
                  {(ptypeOpen || items.some((i) => i.key === 'payment_type' || i.key === 'customer_group') || !pt || (pt === 'insurance' && !group)) && active && (
                    <PaymentTypeEditor
                      key={`${pt}-${group}`}
                      paymentType={pt}
                      group={group}
                      busy={busy === 'ptype'}
                      onCancel={ptypeOpen ? () => setPtypeOpen(false) : undefined}
                      onSave={(p, g) => void run('ptype', async () => { await setPaymentTypeAndGroup(card.id, p, g); setPtypeOpen(false) },
                        p === 'insurance' && pt && pt !== 'insurance'
                          ? 'Changed to an insurance job. Fill in the survey, surveyor and approval in "Survey & parts".'
                          : 'Payment type and customer group saved.')}
                    />
                  )}
                  {active && (
                    <div className="rtc-row rtc-row--between">
                      {current === 5 ? (
                        <Link className="rtc-btn rtc-btn--warn" to={`/bodyshop-floor/car/${card.id}`} title="Opens this car on the Floor page">+ Report extra damage</Link>
                      ) : <span />}
                      <div className="rtc-row">
                        {left > 0 && <span className="rtc-muted">{left} {left === 1 ? 'item' : 'items'} left to tick</span>}
                        <button
                          type="button"
                          className="rtc-btn rtc-btn--primary rtc-btn--big"
                          disabled={left > 0 || onHold || busy !== null}
                          title={onHold ? 'End the hold first' : undefined}
                          onClick={() => void run('forward', () => moveStep(card.id, 'forward'), nextDef ? `Moved to Step ${nextDef.step} · ${nextDef.name}.` : 'Done.')}
                        >
                          {busy === 'forward' ? 'Moving…' : nextDef ? `Move to Step ${nextDef.step} · ${nextDef.name} →` : 'Finish: car delivered →'}
                        </button>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <p className="rtc-text">
                  Old stage: {card.operational_stage ?? card.current_stage} · {STAGE_LABELS[card.operational_stage ?? card.current_stage] ?? card.current_stage_name}
                </p>
              )}
              <div className="rtc-facts">
                {active ? (
                  <div className="rtc-fact rtc-fact--wide">
                    Damage size
                    <div className="rtc-dmg-pick" role="group" aria-label="Damage size">
                      {DAMAGE_TONES.map((t) => (
                        <button
                          key={t}
                          type="button"
                          className={`rtc-dmg-btn rtc-dmg-btn--${t}`}
                          aria-pressed={card.damage_severity === t}
                          disabled={busy !== null}
                          onClick={() => {
                            if (card.damage_severity === t) return
                            void run(`damage-${t}`, async () => { await updateRepairCard(card.id, { damage_severity: t }, { card }) }, `Damage size set to ${DAMAGE_LABEL[t]}.`)
                          }}
                        >
                          {busy === `damage-${t}` ? 'Saving…' : DAMAGE_LABEL[t]}
                        </button>
                      ))}
                    </div>
                    {card.damage_severity === 'total_loss' && <span className="rtc-muted">Now: Total loss (shown as major)</span>}
                    {!damageTone(card.damage_severity) && <span className="rtc-muted">Not set. Pick one so the board shows the right colour.</span>}
                  </div>
                ) : (
                  <Fact label="Damage size" value={card.damage_severity ? DAMAGE_LABEL[card.damage_severity] ?? titleCase(card.damage_severity) : '—'} />
                )}
                <Fact label="Panels to repair" value={card.panel_count != null ? String(card.panel_count) : '—'} />
                <Fact label="Standard hours" value={card.standard_hours != null ? `${card.standard_hours} hrs` : '—'} />
                <div className="rtc-fact">
                  Promised delivery
                  <b>
                    {card.promised_delivery_at ? fmtDateTime(card.promised_delivery_at) : 'Not set'}
                    {active && data.stepsInstalled && (
                      <> · <button type="button" className="rtc-linklike" onClick={() => { setPromisedAt(toIstInput(card.promised_delivery_at)); setPromisedReason(''); setDialog('promised') }}>Change</button></>
                    )}
                  </b>
                </div>
                <Fact label="Hold reason" value={onHold ? `${holdLabel}${card.hold_note ? ` (${card.hold_note})` : ''}` : 'None'} />
              </div>
              {lastPromised && (
                <div className="rtc-note">
                  Promised delivery changed {data.promisedChanges.length === 1 ? 'once' : `${data.promisedChanges.length} times`}. Last:{' '}
                  {lastPromised.old_at ? fmtDate(lastPromised.old_at) : 'not set'} → {fmtDate(lastPromised.new_at)} on {fmtDate(lastPromised.changed_at)}
                  {lastPromised.changed_by && data.userNames.get(lastPromised.changed_by) ? ` by ${data.userNames.get(lastPromised.changed_by)}` : ''}
                  {lastPromised.reason ? ` · Reason: ${lastPromised.reason}` : ''}. A new date needs a reason, and the customer is messaged.
                </div>
              )}
            </section>}

            {/* Mounted once their data is in: the forms take their first values from it. */}
            {receiving && !moreOpen ? null : data.sectionsReady ? (
              <CarSections data={data} paymentType={pt} currentStep={current} onSaved={reload} isAdmin={access.isAdmin}
                onChangePaymentType={card.overall_status === 'active' && data.stepsInstalled && !receiving ? openPaymentType : undefined} />
            ) : (
              <div role="status" aria-label="Loading the rest of this car">
                <div className="rt-skeleton" style={{ height: 160, marginBottom: 16 }} />
                <div className="rt-skeleton" style={{ height: 320 }} />
              </div>
            )}
          </div>
        </div>
      </main>

      {dialog === 'back' && prev && (
        <CarDialog
          title={`Move back to Step ${backStep} · ${steps.find((s) => s.step === backStep)?.name ?? ''}`}
          submitLabel="Move back"
          submitDisabled={backReason.trim().length < 3}
          busy={busy === 'back'}
          onClose={() => setDialog(null)}
          onSubmit={() => void run('back', () => (backStep === prev ? moveStep(card.id, 'back', backReason.trim()) : adminSendBack(card.id, backStep, backReason.trim())), `Moved back to Step ${backStep}.`)}
        >
          {access.isAdmin && (
            <label className="rtc-field">
              Send back to
              <select className="rtc-in" value={backStep} onChange={(e) => setBackTo(Number(e.target.value))}>
                {steps.filter((s) => s.step < current && stepApplies(s.step, pt, steps)).map((s) => (
                  <option key={s.step} value={s.step}>Step {s.step} · {s.name}</option>
                ))}
              </select>
            </label>
          )}
          <label className="rtc-field">
            Why is it going back? <span className="rtc-muted">(the whole team sees this)</span>
            <textarea className="rtc-in" rows={3} value={backReason} onChange={(e) => setBackReason(e.target.value)} />
          </label>
          <p className="rtc-muted">{access.isAdmin ? 'Papers and work already saved are kept.' : `Only one step back at a time.${access.isManager ? '' : ' Advisors and the manager can do this.'}`}</p>
        </CarDialog>
      )}

      {dialog === 'hold' && (
        <CarDialog
          title="Put on hold"
          submitLabel="Put on hold"
          submitDisabled={holdReason === 'other' && holdNote.trim().length < 3}
          busy={busy === 'hold'}
          onClose={() => setDialog(null)}
          onSubmit={() => void run('hold', () => setHold(card.id, holdReason, holdNote.trim() || undefined), 'On hold. The step clock is paused.')}
        >
          <label className="rtc-field">
            Reason
            <select className="rtc-in" value={holdReason} onChange={(e) => setHoldReason(e.target.value as HoldReason)}>
              {HOLD_REASONS.map((h) => <option key={h.value} value={h.value}>{h.label}</option>)}
            </select>
          </label>
          <label className="rtc-field">
            Note {holdReason === 'other' ? '(needed)' : '(optional)'}
            <input className="rtc-in" value={holdNote} onChange={(e) => setHoldNote(e.target.value)} placeholder="e.g. front bumper due 13 Dec" />
          </label>
          <p className="rtc-muted">The step clock pauses while the car is on hold. The hold's own time is still counted.</p>
        </CarDialog>
      )}

      {dialog === 'promised' && (
        <CarDialog
          title="Change promised delivery"
          submitLabel="Save new date"
          submitDisabled={!fromIstInput(promisedAt) || (Boolean(card.promised_delivery_at) && (data.config?.promised_change_needs_reason ?? true) && promisedReason.trim().length < 3)}
          busy={busy === 'promised'}
          onClose={() => setDialog(null)}
          onSubmit={() => {
            const iso = fromIstInput(promisedAt)
            if (iso) void run('promised', () => changePromisedDelivery(card.id, iso, promisedReason.trim() || undefined), 'Promised delivery changed. The customer will be told on WhatsApp.')
          }}
        >
          <label className="rtc-field">
            New date and time
            <input className="rtc-in" type="datetime-local" value={promisedAt} onChange={(e) => setPromisedAt(e.target.value)} />
          </label>
          {card.promised_delivery_at && (
            <label className="rtc-field">
              Reason for the change
              <input className="rtc-in" value={promisedReason} onChange={(e) => setPromisedReason(e.target.value)} placeholder="e.g. front bumper arriving late" />
            </label>
          )}
          <p className="rtc-muted">
            Now: {card.promised_delivery_at ? fmtDateTime(card.promised_delivery_at) : 'not set'}. Every change is logged and the customer gets a WhatsApp.
          </p>
        </CarDialog>
      )}

      {dialog === 'told' && (
        <CarDialog
          title="Customer told their share"
          submitLabel="Save"
          submitDisabled={!(Number(toldAmount.replace(/,/g, '')) >= 0) || toldAmount.trim() === ''}
          busy={busy === 'told'}
          onClose={() => setDialog(null)}
          onSubmit={() => void run('told', () => setCustomerToldShare(card.id, Number(toldAmount.replace(/,/g, ''))), 'Saved: customer told their share.')}
        >
          <label className="rtc-field">
            Amount the customer was told they will pay (₹)
            <input className="rtc-in" inputMode="numeric" value={toldAmount} onChange={(e) => setToldAmount(e.target.value)} />
          </label>
          <p className="rtc-muted">Estimate {inr(card.estimated_amount)} · Approved {inr(card.insurance_approved_amount)}. This is compared with the final amount at delivery.</p>
        </CarDialog>
      )}

      {dialog === 'cancel' && (
        <CarDialog
          title={`Cancel repair ${card.job_card_no}?`}
          submitLabel="Cancel repair"
          danger
          busy={busy === 'cancel'}
          onClose={() => setDialog(null)}
          onSubmit={() => void run('cancel', async () => { await cancelRepairCard(card.id) }, 'Repair cancelled.').then((ok) => { if (ok) navigate('/bodyshop-repair/board') })}
        >
          <p className="rtc-text">It leaves the active board. Delete the matching Reception entry too if this job card was created by mistake. An admin can restore it.</p>
        </CarDialog>
      )}
    </div>
  )
}

/** Scroll to a form further down and put the cursor in its first field. */
function jumpTo(e: React.MouseEvent, href: string) {
  const el = document.getElementById(href.slice(1))
  if (!el) return
  e.preventDefault()
  el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  const field = el.matches('input, select, textarea, button') ? el : el.querySelector<HTMLElement>('input:not([type=hidden]):not([hidden]), select, textarea, button')
  window.setTimeout(() => (field as HTMLElement | null)?.focus({ preventScroll: true }), 400)
}

function Fact({ label, value }: { label: string; value: string }) {
  return <div className="rtc-fact">{label}<b>{value}</b></div>
}

function CheckRow({
  it,
  disabled,
  card,
  docKeys,
  runQuick,
  onToggle,
  onPromised,
  onTold,
}: {
  it: StepChecklistItem
  disabled: boolean
  card: RepairCard
  docKeys: string[]
  runQuick: (key: string, fn: () => Promise<unknown>, okMsg: string) => void
  onToggle: (done: boolean) => void
  onPromised: () => void
  onTold: () => void
}) {
  const special = it.key === 'promised_delivery' ? onPromised : it.key === 'customer_told_share' ? onTold : null
  const action = it.key === 'payment_type' || it.key === 'customer_group' ? null : itemAction(it.key, card.id)
  const inputId = `rtc-item-${it.key}`
  return (
    <li className={`rtc-check${it.done ? ' rtc-check--done' : ''}`}>
      <input
        id={inputId}
        type="checkbox"
        checked={it.done}
        disabled={disabled || it.auto}
        onChange={(e) => onToggle(e.target.checked)}
        aria-describedby={`${inputId}-hint`}
      />
      <label htmlFor={inputId} className="rtc-check__text">
        <span className="rtc-check__label">{it.label}</span>
        <span className="rtc-check__hint" id={`${inputId}-hint`}>
          {it.hint}
          {it.auto ? (it.done ? ' · ticked automatically' : ' · ticks itself when done') : ''}
          {it.done && it.done_at && !it.auto ? ` · ${fmtDateTime(it.done_at)}` : ''}
        </span>
      </label>
      {!it.done && !disabled && (special ? (
        <button type="button" className="rtc-btn rtc-btn--small" onClick={special}>{it.key === 'promised_delivery' ? 'Set date' : 'Record'}</button>
      ) : hasQuickAction(it.key, card) ? (
        <QuickAction itemKey={it.key} card={card} docKeys={docKeys} disabled={disabled} run={runQuick} />
      ) : action ? (
        action.route
          ? <Link className="rtc-btn rtc-btn--small" to={action.href}>{action.label}</Link>
          : <a className="rtc-btn rtc-btn--small" href={action.href} onClick={(e) => jumpTo(e, action.href)}>{action.label}</a>
      ) : null)}
    </li>
  )
}

function PaymentTypeEditor({
  paymentType,
  group,
  busy,
  onSave,
  onCancel,
}: {
  paymentType: PaymentType | null
  group: CustomerGroup | null
  busy: boolean
  onSave: (p: PaymentType | null, g: CustomerGroup | null) => void
  onCancel?: () => void
}) {
  const [p, setP] = useState<PaymentType | ''>(paymentType ?? '')
  const [g, setG] = useState<CustomerGroup | ''>(group ?? '')
  const changed = p !== (paymentType ?? '') || g !== (group ?? '')
  return (
    <div className="rtc-inline" id="ptype-editor">
      <label className="rtc-field">
        Payment type
        <select className="rtc-in" value={p} onChange={(e) => setP(e.target.value as PaymentType | '')}>
          <option value="">Choose…</option>
          <option value="insurance">Insurance</option>
          <option value="cash">Cash</option>
          <option value="foc">FOC (free of cost)</option>
        </select>
      </label>
      <label className="rtc-field">
        Customer group
        <select className="rtc-in" value={g} onChange={(e) => setG(e.target.value as CustomerGroup | '')}>
          <option value="">Choose…</option>
          <option value="individual">Individual</option>
          <option value="firm">Firm</option>
        </select>
      </label>
      <button type="button" className="rtc-btn rtc-btn--primary" disabled={!changed || !p || busy} onClick={() => onSave(p || null, g || null)}>
        {busy ? 'Saving…' : 'Save'}
      </button>
      {onCancel && <button type="button" className="rtc-btn rtc-btn--small" disabled={busy} onClick={onCancel}>Cancel</button>}
      {p && p !== 'insurance' && <span className="rtc-muted">Cash and FOC skip steps 3, 4, 6 and 8.</span>}
      {p === 'insurance' && paymentType && paymentType !== 'insurance' && (
        <span className="rtc-muted">The Survey &amp; parts section opens for this car: fill in the surveyor, approval copy and approved amount there.</span>
      )}
    </div>
  )
}
