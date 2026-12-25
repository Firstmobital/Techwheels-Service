// One car on the floor — Step 5 working screen (Floor v2, phase 3).
// Visual source: mockup-reference/floor/FloorCar.dc.html. Every change goes through a database
// function (bodyshop_floor_*) that checks rights, job order and reasons; this page only asks.
// "Mark done" writes the assignment row like the classic floor page; the job-order trigger still checks it.
import { useCallback, useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import {
  floorAddExtra,
  floorAssign,
  floorRemoveExtra,
  floorClearHold,
  floorExceptionDone,
  floorMarkJobDone,
  floorQc,
  floorReportExtraDamage,
  floorSetDamageSize,
  floorSetFloor,
  floorSetHold,
  getFloorCar,
  listFloorEmployees,
  type FloorActionResult,
  type FloorCarData,
  type FloorEmployee,
} from '../../lib/api/bodyshopFloor'
import {
  currentJob,
  DAMAGE_SIZE_LABEL,
  FLOOR_HOLD_LABEL,
  jobOf,
  personName,
  shortDateTime,
  TIMING_LABEL,
  type FloorJob,
  type FloorStatus,
} from '../../lib/bodyshopFloor/board'
import {
  backToOptions,
  canChangeJob,
  canMarkJobDone,
  crewSummary,
  defaultBackTo,
  edpNamed,
  EXTRA_HELPER_JOBS,
  FLOOR_HOLD_OPTIONS,
  HISTORY_SOURCE_LABEL,
  isExtraDamageNote,
  JOB_ROLES,
  jobHasHelper,
  jobRowText,
  nowNext,
  QC_DEFECTS,
  qcClosedText,
  qcOpen,
  qcPassMissing,
  QC_NEEDS_EDP_TEXT,
  WORK_KEYS,
  type FloorWorkKey,
} from '../../lib/bodyshopFloor/car'
import { formatRegNumber } from '../../lib/bodyshopSteps/board'
import { formatStepTime } from '../../lib/bodyshopSteps/clock'
import { adminSendBack, getStepMissing, moveStep, type StepMissingItem } from '../../lib/api/bodyshopSteps'
import { CUSTOMER_GROUP_LABEL, PAYMENT_TYPE_LABEL, visibleSteps, type PaymentType } from '../../lib/bodyshopSteps'
import type { PickSlot } from '../../lib/bodyshopFloor/people'
import { PersonPicker } from './PersonPicker'
import { BodyshopFloorWorkPhotoGallery } from '../../components/BodyshopFloorWorkPhotoGallery'
import { fetchAllFloorWorkPhotosForJobCards, type FloorWorkPhotoWithLog } from '../../lib/api/bodyshopFloorRoleWorkLog'
import { useTrackerAccess } from '../bodyshopRepair/useTrackerAccess'
import { ReinspectionForm } from '../bodyshopRepair/CarIntakeForms'
import { getRepairCard } from '../../lib/api/bodyshopRepair'
import type { RepairCard } from '../../lib/api/bodyshopRepair'
import '../bodyshopRepair/repairTracker.css'
import './floorBoard.css'

type Load =
  | { kind: 'loading' }
  | { kind: 'not_installed' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; data: FloorCarData }

type Flash = { tone: 'ok' | 'err'; text: string } | null

const NOT_NEEDED = '__not_needed__'
const NO_HELPER = '__no_helper__'

export default function FloorCarPage() {
  const { id } = useParams()
  const cardId = Number(id)
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [employees, setEmployees] = useState<FloorEmployee[]>([])
  const [flash, setFlash] = useState<Flash>(null)
  const [busy, setBusy] = useState(false)
  const access = useTrackerAccess()

  const reload = useCallback(async () => {
    if (!Number.isFinite(cardId) || cardId <= 0) {
      setLoad({ kind: 'error', message: 'This link has no car number.' })
      return
    }
    try {
      const data = await getFloorCar(cardId)
      setLoad(data ? { kind: 'ready', data } : { kind: 'not_installed' })
    } catch (e) {
      setLoad({ kind: 'error', message: e instanceof Error ? e.message : 'Could not load this car.' })
    }
  }, [cardId])

  useEffect(() => { void reload() }, [reload])
  useEffect(() => {
    listFloorEmployees().then(setEmployees).catch(() => setEmployees([]))
  }, [])

  /** Runs one action, shows the result, reloads the car. Returns true when it worked. */
  const run = useCallback(async (fn: () => Promise<FloorActionResult>, okText: string): Promise<boolean> => {
    setBusy(true)
    setFlash(null)
    try {
      const r = await fn()
      if (!r.ok) {
        setFlash({ tone: 'err', text: r.error })
        return false
      }
      setFlash({ tone: 'ok', text: okText })
      await reload()
      return true
    } finally {
      setBusy(false)
    }
  }, [reload])

  const fullRecord = `/bodyshop-repair/board/car/${cardId}`

  return (
    <div className="rt">
      <header className="rt-bar">
        <div className="rt-bar__left">
          <Link className="fl-back" to="/bodyshop-floor">← Floor board</Link>
          <span className="rt-bar__eyebrow">Step 5 · Repair on the floor</span>
        </div>
        <Link className="fl-barlink" to={fullRecord}>Open full car record (all 9 steps)</Link>
      </header>
      <main className="rt-main">
        {load.kind === 'loading' && <div className="rt-skeleton" aria-busy="true" />}
        {load.kind === 'error' && <div className="rt-banner rt-banner--err" role="alert">{load.message}</div>}
        {load.kind === 'not_installed' && (
          <div className="rt-banner" role="status">
            The floor database update isn't installed yet. Use the <Link to={fullRecord}>full car record</Link> or
            the <Link to="/bodyshop-floor?classic=1">classic floor page</Link>.
          </div>
        )}
        {flash && (
          <div className={flash.tone === 'ok' ? 'rt-banner rtc-banner--ok' : 'rt-banner rt-banner--err'} role={flash.tone === 'ok' ? 'status' : 'alert'}>
            {flash.text}
          </div>
        )}
        {load.kind === 'ready' && (
          <CarScreen data={load.data} employees={employees} busy={busy} run={run} isManager={access.isManager} isAdmin={access.isAdmin} />
        )}
      </main>
    </div>
  )
}

type RunFn = (fn: () => Promise<FloorActionResult>, okText: string) => Promise<boolean>

function CarScreen({ data, employees, busy, run, isManager, isAdmin }: {
  data: FloorCarData; employees: FloorEmployee[]; busy: boolean; run: RunFn; isManager: boolean; isAdmin: boolean
}) {
  const { card, status: st, calendar: cal } = data
  const cur = currentJob(st)
  const timing = st.floor_done ? null : cur?.timing ?? st.step5?.status ?? null
  const noQc = qcPassMissing(st, card.qc_status)
  const nn = noQc
    ? { now: 'Floor closed by a manager, no quality check recorded.', next: card.payment_type === 'cash' || card.payment_type === 'foc' ? 'An admin records the quality check, then invoice (Step 7).' : 'An admin records the quality check, then re-inspection (Step 6) and invoice (Step 7).' }
    : nowNext(st, cal, card.payment_type)
  const payment = card.payment_type && card.payment_type in PAYMENT_TYPE_LABEL ? PAYMENT_TYPE_LABEL[card.payment_type as keyof typeof PAYMENT_TYPE_LABEL] : null
  const group = card.customer_group && card.customer_group in CUSTOMER_GROUP_LABEL ? CUSTOMER_GROUP_LABEL[card.customer_group as keyof typeof CUSTOMER_GROUP_LABEL] : null
  const s5 = st.step5
  const onFloor = s5?.used_minutes != null && s5.limit_minutes != null && s5.status
    ? formatStepTime({ usedMinutes: s5.used_minutes, limitMinutes: s5.limit_minutes, status: s5.status }, cal) : '—'
  // an admin can correct the car for as long as the repair is active (DBL-0267)
  const locked = card.overall_status !== 'active' || (st.floor_done && !isAdmin)

  return (
    <>
      <section className="rtc-card fl-head">
        <div className="rtc-head">
          <div className="rtc-head__who">
            <div className="rtc-head__title">
              <h1>{formatRegNumber(card.reg_number)}</h1>
              {payment && <span className="rtc-chip">{payment}</span>}
              {timing && <span className={`rt-status rt-status--${timing}`}>{TIMING_LABEL[timing]}</span>}
              {st.on_hold && <span className="rt-card__hold">On hold</span>}
            </div>
            <span className="rtc-head__line rtc-head__line--small">
              {[data.model, card.job_card_no, card.customer_name ? `${card.customer_name}${group ? ` (${group})` : ''}` : null,
                card.sa_name ? `Adv. ${card.sa_name}` : null].filter(Boolean).join(' · ')}
            </span>
            <span className="rtc-head__line rtc-head__line--small">
              <b>Now:</b> {nn.now}{nn.next && <> <b>Next:</b> {nn.next}</>}
            </span>
          </div>
          <div className="fl-facts">
            <FloorFact data={data} busy={busy || locked} run={run} />
            <InchargeFact data={data} employees={employees} busy={busy || locked} run={run} />
            <SizeFact data={data} busy={busy || locked} run={run} />
            <div className="rtc-fact">On the floor<b>{onFloor}</b></div>
            <div className="rtc-fact">Came on floor<b>{st.arrived_at ? shortDateTime(st.arrived_at) : '—'}</b></div>
          </div>
        </div>
      </section>

      <div className="fl-layout">
        <section className="rtc-card fl-jobs">
          <div className="rtc-card__head">
            <h2>Jobs on this car, in order</h2>
            <span className="rtc-muted">{crewSummary(st)}</span>
          </div>
          <div className="rtc-tablewrap">
            <table className="rtc-table fl-table">
              <thead>
                <tr>
                  <th scope="col" style={{ width: '18%' }}>Job</th>
                  <th scope="col" style={{ width: '22%' }}>Worker</th>
                  <th scope="col" style={{ width: '18%' }}>Helper</th>
                  <th scope="col" style={{ width: '18%' }}>Status</th>
                  <th scope="col" style={{ width: '14%' }}>Time</th>
                  <th scope="col" style={{ width: '10%' }}><span className="rt-sr">Action</span></th>
                </tr>
              </thead>
              <tbody>
                {WORK_KEYS.map((k) => (
                  <JobRow key={k} data={data} job={jobOf(st, k)!} employees={employees} busy={busy || locked} run={run} isAdmin={isAdmin} />
                ))}
                <EdpRow data={data} employees={employees} busy={busy || locked} run={run} isAdmin={isAdmin} />
                <QcRow st={data.status} data={data} />
              </tbody>
            </table>
          </div>
          <div className="rtc-note">
            A job starts only when the one before it is done. Workers press <b>Done</b> in the app, or the incharge
            presses <b>Mark done</b> here for the job being worked on now. "Not needed" needs a short reason, so it is
            never counted as assigned.
          </div>
        </section>

        <aside className="fl-aside">
          <HoldBox data={data} busy={busy || locked} run={run} />
          <ExtraDamageBox data={data} busy={busy || locked} run={run} />
          <QcBox data={data} busy={busy} run={run} isAdmin={isAdmin} />
          {isAdmin && card.step === 5 && card.overall_status === 'active' && <NextStepBox data={data} busy={busy} run={run} step={5} />}
          {card.step === 6 && card.overall_status === 'active' && <ReinspectionBox data={data} busy={busy} run={run} />}
          {isAdmin && card.overall_status === 'active' && (card.step ?? 1) > 1 && <SendBackBox data={data} busy={busy} run={run} />}
          {isManager && <ManagerBox data={data} busy={busy || locked || st.floor_done} run={run} />}
        </aside>
      </div>

      <FloorPhotos jobCardNo={card.job_card_no} regNumber={card.reg_number} />

      <section className="rtc-card">
        <h2>History on the floor</h2>
        {data.history.length === 0 ? (
          <span className="rtc-muted">Nothing recorded yet. Changes made from now on show here.</span>
        ) : (
          <ol className="fl-history">
            {data.history.map((h, i) => (
              <li key={`${h.at}-${i}`}>
                <span className="fl-history__at">{shortDateTime(h.at)}</span>
                <span className="fl-history__what">{h.what}</span>
                <span className="fl-history__who">
                  {HISTORY_SOURCE_LABEL[h.source] ?? h.source}
                  {h.source !== 'system' && (h.actor_name || h.actor_code) ? ` · ${personName(h.actor_name) || h.actor_code}` : ''}
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </>
  )
}

// ── work photos the team uploaded from the app ──────────────────────────────────
function FloorPhotos({ jobCardNo, regNumber }: { jobCardNo: string | null; regNumber: string | null }) {
  const [photos, setPhotos] = useState<FloorWorkPhotoWithLog[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    // same lookup as the app: the job card, plus the registration for plate-keyed logs (older visits show their date)
    const keys = [String(jobCardNo ?? '').trim(), String(regNumber ?? '').replace(/\s+/g, '').trim()].filter(Boolean)
    if (keys.length === 0) {
      setPhotos([])
      return
    }
    setPhotos(null)
    setError(null)
    void fetchAllFloorWorkPhotosForJobCards(keys).then((res) => {
      if (cancelled) return
      if (res.error) {
        setError(res.error)
        setPhotos([])
      } else {
        setPhotos(res.data ?? [])
      }
    })
    return () => {
      cancelled = true
    }
  }, [jobCardNo, regNumber])

  return (
    <section className="rtc-card">
      <h2>Work photos from the team</h2>
      {photos === null ? (
        <span className="rtc-muted">Loading photos…</span>
      ) : error ? (
        <span className="rtc-muted">Could not load photos: {error}</span>
      ) : (
        <BodyshopFloorWorkPhotoGallery photos={photos} title={`${photos.length} photo${photos.length === 1 ? '' : 's'}, oldest first`} />
      )}
    </section>
  )
}

// ── people pickers ──────────────────────────────────────────────────────────────

function InchargeFact({ data, employees, busy, run }: { data: FloorCarData; employees: FloorEmployee[]; busy: boolean; run: RunFn }) {
  const st = data.status
  const [edit, setEdit] = useState(false)
  const [pick, setPick] = useState(st.incharge?.code ?? '')
  const save = async () => {
    if (!pick) return
    const ok = await run(() => floorAssign(data.card.id, 'assign', 'worker', pick, null, data.dealerCode), 'Floor incharge saved.')
    if (ok) setEdit(false)
  }
  if (edit) {
    return (
      <div className="rtc-fact">
        <span>Floor incharge</span>
        <PersonPicker slot="incharge" employees={employees} value={pick} onChange={setPick} ariaLabel="Floor incharge" placeholder="Pick the incharge" />
        <span className="rtc-row">
          <button type="button" className="rtc-btn rtc-btn--primary rtc-btn--small" disabled={busy || !pick} onClick={() => void save()}>Save</button>
          <button type="button" className="rtc-btn rtc-btn--small" onClick={() => setEdit(false)}>Cancel</button>
        </span>
      </div>
    )
  }
  return (
    <div className="rtc-fact">
      Floor incharge
      <b>{st.incharge ? personName(st.incharge.name) || st.incharge.code : <span className="rtc-tone rtc-tone--warn">Not picked</span>}</b>
      {!busy && <button type="button" className="fl-linkbtn" onClick={() => { setPick(st.incharge?.code ?? ''); setEdit(true) }}>{st.incharge ? 'Change' : 'Pick'}</button>}
    </div>
  )
}

function FloorFact({ data, busy, run }: { data: FloorCarData; busy: boolean; run: RunFn }) {
  const raw = (data.card.bodyshop_floor ?? '').trim()
  const key = raw.toUpperCase().replace(/\s+/g, '')
  const floor = key === 'FLOOR2' || key === 'F2' ? 'Floor 2' : key === 'FLOOR3' || key === 'F3' ? 'Floor 3' : ''
  return (
    <div className="rtc-fact">
      <label htmlFor="fl-floor">Floor</label>
      <select
        id="fl-floor"
        className={`rtc-in fl-pick${floor ? '' : ' fl-pick--todo'}`}
        value={floor}
        disabled={busy}
        onChange={(e) => {
          const v = e.target.value
          if (v === 'Floor 2' || v === 'Floor 3') void run(() => floorSetFloor(data.card.id, v), `Floor set to ${v}.`)
        }}
      >
        {!floor && <option value="">{raw ? `${raw} (choose)` : 'Not set'}</option>}
        <option value="Floor 2">Floor 2</option>
        <option value="Floor 3">Floor 3</option>
      </select>
    </div>
  )
}

function SizeFact({ data, busy, run }: { data: FloorCarData; busy: boolean; run: RunFn }) {
  const st = data.status
  const panels = data.card.panel_count ? ` (${data.card.panel_count} panels)` : ''
  return (
    <div className="rtc-fact">
      <label htmlFor="fl-size">Damage size</label>
      <select
        id="fl-size"
        className={`rtc-in fl-pick${st.damage_size_missing ? ' fl-pick--todo' : ''}`}
        value={st.damage_size === 'total_loss' ? 'major' : st.damage_size ?? ''}
        disabled={busy}
        onChange={(e) => {
          const v = e.target.value
          if (v) void run(() => floorSetDamageSize(data.card.id, v), `Damage size set to ${v}.`)
        }}
      >
        {st.damage_size_missing && <option value="">Not set (medium limits used)</option>}
        {(['minor', 'medium', 'major'] as const).map((s) => <option key={s} value={s}>{DAMAGE_SIZE_LABEL[s]}{panels}</option>)}
      </select>
    </div>
  )
}

// ── jobs table rows ─────────────────────────────────────────────────────────────

function StatusCell({ st, job, data }: { st: FloorStatus; job: FloorJob; data: FloorCarData }) {
  const t = jobRowText(st, job, data.calendar, data.dueSoonPct)
  return (
    <>
      <td>
        <span className={`fl-badge fl-badge--${t.tone}`}>{t.status}</span>
        {t.sub && <div className="fl-sub">{t.sub}</div>}
      </td>
      <td>
        <div className="fl-time">{t.time}</div>
        {t.timeSub && <div className={`fl-sub${job.timing === 'overdue' ? ' rtc-tone--late' : ' rtc-tone--warn'}`}>{t.timeSub}</div>}
      </td>
    </>
  )
}

function personCell(p: FloorJob['worker']) {
  if (!p) return <span className="rtc-muted">—</span>
  return <>{personName(p.name) || p.code}</>
}

const EXTRA_NOUN: Record<FloorWorkKey, string> = { denting: 'dentor', painting: 'painter', rubbing: 'rubbing worker', fitting: 'technician' }

/** DBL-0230: extra people on one slot of a job (e.g. a second dentor), with add and remove. */
function ExtraPeople({ data, job, slot, employees, busy, run, canEdit }: {
  data: FloorCarData
  job: FloorJob
  slot: 'worker' | 'helper'
  employees: FloorEmployee[]
  busy: boolean
  run: RunFn
  canEdit: boolean
}) {
  const key = job.key as FloorWorkKey
  const role = JOB_ROLES[key][slot]
  const [adding, setAdding] = useState(false)
  const [pick, setPick] = useState('')
  const main = slot === 'worker' ? job.worker : job.helper
  const extras = (job.extra ?? []).filter((e) => (e.role ?? '').toUpperCase() === role)
  if (!role || (!extras.length && !(canEdit && main))) return null
  const noun = slot === 'helper' ? 'helper' : EXTRA_NOUN[key]
  const people = extras.length + (main ? 1 : 0)

  const add = async () => {
    if (!pick) return void run(async () => ({ ok: false, error: `Pick the extra ${noun}.` }), '')
    const name = personName(employees.find((e) => e.employee_code === pick)?.employee_name) || pick
    const ok = await run(() => floorAddExtra(data.card.id, key, slot, pick, data.dealerCode), `${name} added to ${job.label.toLowerCase()}.`)
    if (ok) { setAdding(false); setPick('') }
  }

  return (
    <div className="fl-extras">
      {extras.map((e) => (
        <div key={e.code} className="fl-extra">
          <span>+ {personName(e.name) || e.code}</span>
          {canEdit && !busy && (
            <button
              type="button" className="fl-linkbtn fl-extra__x"
              aria-label={`Remove ${personName(e.name) || e.code} from ${job.label.toLowerCase()}`}
              onClick={() => void run(() => floorRemoveExtra(data.card.id, key, slot, e.code, data.dealerCode),
                `${personName(e.name) || e.code} removed from ${job.label.toLowerCase()}.`)}
            >Remove</button>
          )}
        </div>
      ))}
      {people > 1 && <div className="fl-sub">Pay for this {slot === 'helper' ? 'helper role' : 'job'} is split {people} ways.</div>}
      {canEdit && main && (adding ? (
        <div className="fl-extra-add">
          <PersonPicker
            slot={`${key}:${slot}` as PickSlot}
            employees={employees}
            value={pick}
            onChange={setPick}
            ariaLabel={`Extra ${noun} for ${job.label.toLowerCase()}`}
            placeholder={`Pick another ${noun}`}
          />
          <div className="fl-actions">
            <button type="button" className="rtc-btn rtc-btn--primary rtc-btn--small" disabled={busy} onClick={() => void add()}>Add</button>
            <button type="button" className="rtc-btn rtc-btn--small" onClick={() => { setAdding(false); setPick('') }}>Cancel</button>
          </div>
        </div>
      ) : !busy && (
        <button type="button" className="fl-linkbtn fl-cellbtn" onClick={() => setAdding(true)}>+ Add another {noun}</button>
      ))}
    </div>
  )
}

function JobRow({ data, job, employees, busy, run, isAdmin }: { data: FloorCarData; job: FloorJob; employees: FloorEmployee[]; busy: boolean; run: RunFn; isAdmin: boolean }) {
  const st = data.status
  const key = job.key as FloorWorkKey
  const hasHelper = jobHasHelper(key, job)
  const [edit, setEdit] = useState(false)
  const [worker, setWorker] = useState('')
  const [helper, setHelper] = useState('')
  const [reason, setReason] = useState('')
  const [confirmDone, setConfirmDone] = useState(false)
  const changeable = canChangeJob(st, job, isAdmin)
  const markable = canMarkJobDone(st, job)
  const unassigned = job.status === 'not_assigned'
  const panels = data.card.panel_count && (key === 'denting' || key === 'painting') ? `${data.card.panel_count} panels` : null
  // The dentor does fitting most of the time (owner, 14 Dec 2026): suggest them, and offer to set both at once.
  const dentingWorker = jobOf(st, 'denting')?.worker ?? null
  const fittingJob = jobOf(st, 'fitting')
  const suggested = key === 'fitting' ? dentingWorker?.code ?? null : null
  const fittingOpen = key === 'denting' && !!fittingJob && fittingJob.status === 'not_assigned' && canChangeJob(st, fittingJob)
  const [alsoFitting, setAlsoFitting] = useState(true)

  const open = () => {
    setAlsoFitting(true)
    setWorker(job.status === 'not_needed' || job.worker_not_needed ? NOT_NEEDED : job.worker?.code ?? (key === 'fitting' && job.status === 'not_assigned' ? suggested ?? '' : ''))
    setHelper(job.helper?.code ?? NO_HELPER)
    setReason(job.not_needed_reason ?? '')
    setEdit(true)
  }

  const save = async () => {
    const id = data.card.id
    if (worker === NOT_NEEDED) {
      if (reason.trim().length < 3) return void run(async () => ({ ok: false, error: 'Give a short reason why this job is not needed.' }), '')
      // Only the worker is marked not needed: the helper is separate and stays as picked (owner, 15 Dec 2026).
      const want = hasHelper ? (helper === NO_HELPER ? null : helper) : null
      const workerSame = (job.worker_not_needed || job.status === 'not_needed') && reason.trim() === (job.not_needed_reason ?? '').trim()
      let ok = true
      if (!workerSame) {
        ok = await run(() => floorAssign(id, key, 'worker', null, reason.trim(), data.dealerCode),
          want ? `${job.label}: worker marked not needed. The helper still does the job.` : `${job.label} marked not needed.`)
      }
      if (ok && hasHelper && (want ?? null) !== (job.helper?.code ?? null)) {
        ok = await run(() => floorAssign(id, key, 'helper', want, null, data.dealerCode), `${job.label}: helper saved.`)
      }
      if (ok) setEdit(false)
      return
    }
    if (!worker) return void run(async () => ({ ok: false, error: `Pick who does ${job.label.toLowerCase()}.` }), '')
    let ok = true
    if (worker !== job.worker?.code || job.status === 'not_needed') {
      ok = await run(() => floorAssign(id, key, 'worker', worker, null, data.dealerCode), `${job.label}: worker saved.`)
    }
    if (ok && hasHelper) {
      const want = helper === NO_HELPER ? null : helper
      if ((want ?? null) !== (job.helper?.code ?? null)) {
        ok = await run(() => floorAssign(id, key, 'helper', want, null, data.dealerCode), `${job.label}: team saved.`)
      }
    }
    if (ok && fittingOpen && alsoFitting) {
      const name = personName(employees.find((e) => e.employee_code === worker)?.employee_name) || worker
      ok = await run(() => floorAssign(id, 'fitting', 'worker', worker, null, data.dealerCode),
        `${job.label} saved. Fitting & electrical also set to ${name}; change it there if someone else does it.`)
    }
    if (ok) setEdit(false)
  }

  const muted = job.status === 'not_needed'
  return (
    <tr className={muted ? 'fl-row--muted' : undefined}>
      <th scope="row">
        <div className="fl-jobname">
          <span>{job.n}. {job.label}</span>
          {panels && <span className="fl-sub">{panels}</span>}
        </div>
      </th>
      {edit ? (
        <>
          <td>
            <PersonPicker
              slot={`${key}:worker` as PickSlot}
              employees={employees}
              value={worker}
              onChange={setWorker}
              ariaLabel={`${job.label} worker`}
              placeholder="Pick a worker"
              suggested={suggested}
              extras={[{ value: NOT_NEEDED, label: 'Not needed (give reason)' }]}
            />
            {worker === NOT_NEEDED && (
              <input
                className="rtc-in fl-reason"
                aria-label={`Why ${job.label.toLowerCase()} is not needed`}
                placeholder="Why it is not needed"
                value={reason}
                maxLength={200}
                onChange={(e) => setReason(e.target.value)}
              />
            )}
            {fittingOpen && worker && worker !== NOT_NEEDED && (
              <label className="fl-also">
                <input type="checkbox" checked={alsoFitting} onChange={(e) => setAlsoFitting(e.target.checked)} />
                Also do fitting &amp; electrical
              </label>
            )}
          </td>
          <td>
            {hasHelper ? (
              <PersonPicker
                slot={`${key}:helper` as PickSlot}
                employees={employees}
                value={helper}
                onChange={setHelper}
                ariaLabel={`${job.label} helper`}
                placeholder="No helper"
                leading={[{ value: NO_HELPER, label: 'No helper' }]}
              />
            ) : <span className="rtc-muted">—</span>}
          </td>
          <StatusCell st={st} job={job} data={data} />
          <td>
            <div className="fl-actions">
              <button type="button" className="rtc-btn rtc-btn--primary rtc-btn--small" disabled={busy} onClick={() => void save()}>Save</button>
              <button type="button" className="rtc-btn rtc-btn--small" onClick={() => setEdit(false)}>Cancel</button>
            </div>
          </td>
        </>
      ) : (
        <>
          <td>
            {muted || job.worker_not_needed
              ? <span className="rtc-muted" title={job.not_needed_reason ?? undefined}>Not needed{!muted && job.not_needed_reason ? ` · "${job.not_needed_reason}"` : ''}</span>
              : personCell(job.worker)}
            {changeable && !unassigned && !busy && (
              <button type="button" className="fl-linkbtn fl-cellbtn" onClick={open} aria-label={`Change ${job.label.toLowerCase()} worker`}>Change</button>
            )}
            {!muted && !job.worker_not_needed && (
              <ExtraPeople data={data} job={job} slot="worker" employees={employees} busy={busy} run={run} canEdit={changeable && !unassigned} />
            )}
          </td>
          <td>
            {muted || !hasHelper ? <span className="rtc-muted">—</span> : personCell(job.helper)}
            {changeable && !unassigned && !muted && hasHelper && !busy && (
              <button type="button" className="fl-linkbtn fl-cellbtn" onClick={open} aria-label={`Change ${job.label.toLowerCase()} helper`}>{job.helper ? 'Change' : 'Add helper'}</button>
            )}
            {!muted && hasHelper && EXTRA_HELPER_JOBS.includes(key) && (
              <ExtraPeople data={data} job={job} slot="helper" employees={employees} busy={busy} run={run} canEdit={changeable && !unassigned} />
            )}
          </td>
          <StatusCell st={st} job={job} data={data} />
          <td>
            {confirmDone ? (
              <div className="fl-actions" role="group" aria-label={`Mark ${job.label.toLowerCase()} done`}>
                <span className="fl-sub">{job.helper && job.worker ? 'Worker and helper done?' : 'Done?'}</span>
                <button
                  type="button" className="rtc-btn rtc-btn--primary rtc-btn--small" disabled={busy}
                  onClick={async () => {
                    const ok = await run(() => floorMarkJobDone(st.assignment_id!, job), `${job.label} marked done.`)
                    if (ok) setConfirmDone(false)
                  }}
                >Yes, done</button>
                <button type="button" className="rtc-btn rtc-btn--small" onClick={() => setConfirmDone(false)}>Cancel</button>
              </div>
            ) : (
              <div className="fl-actions">
                {markable && (
                  <button type="button" className="rtc-btn rtc-btn--primary rtc-btn--small" disabled={busy} onClick={() => setConfirmDone(true)}>
                    Mark done
                  </button>
                )}
                {changeable && (
                  <button type="button" className={`rtc-btn rtc-btn--small${unassigned ? ' rtc-btn--primary' : ''}`} disabled={busy} onClick={open}>
                    {unassigned ? 'Assign' : 'Change'}
                  </button>
                )}
              </div>
            )}
          </td>
        </>
      )}
    </tr>
  )
}

function EdpRow({ data, employees, busy, run, isAdmin }: { data: FloorCarData; employees: FloorEmployee[]; busy: boolean; run: RunFn; isAdmin: boolean }) {
  const edp = data.status.edp
  const [edit, setEdit] = useState(false)
  const [pick, setPick] = useState('')
  const [reason, setReason] = useState('')
  const label = edp.status === 'not_needed' ? 'Skipped' : edp.status === 'done' ? 'Done' : edp.status === 'in_progress' ? 'In progress' : 'Not assigned'
  const tone = edp.status === 'not_needed' ? 'muted' : edp.status === 'done' ? 'ok' : edp.status === 'in_progress' ? 'info' : 'warn'
  const save = async () => {
    const nn = pick === NOT_NEEDED
    if (!pick) return
    const ok = await run(
      () => floorAssign(data.card.id, 'edp', 'worker', nn ? null : pick, nn ? reason.trim() : null, data.dealerCode),
      nn ? 'EDP marked not needed.' : 'EDP saved.',
    )
    if (ok) setEdit(false)
  }
  return (
    <tr className={edp.status === 'not_needed' ? 'fl-row--muted' : undefined}>
      <th scope="row"><div className="fl-jobname"><span>5. EDP (estimate update)</span><span className="fl-sub">Name needed before QC pass</span></div></th>
      {edit ? (
        <>
          <td colSpan={2}>
            <PersonPicker
              slot="edp:worker"
              employees={employees}
              value={pick}
              onChange={setPick}
              ariaLabel="EDP person"
              placeholder="Pick the EDP person"
              extras={[{ value: NOT_NEEDED, label: 'Not needed (give reason)' }]}
            />
            {pick === NOT_NEEDED && (
              <input className="rtc-in fl-reason" aria-label="Why EDP is not needed" placeholder="Why it is not needed" value={reason}
                maxLength={200} onChange={(e) => setReason(e.target.value)} />
            )}
          </td>
          <td><span className={`fl-badge fl-badge--${tone}`}>{label}</span></td>
          <td><span className="rtc-muted">—</span></td>
          <td>
            <div className="fl-actions">
              <button type="button" className="rtc-btn rtc-btn--primary rtc-btn--small" disabled={busy || !pick} onClick={() => void save()}>Save</button>
              <button type="button" className="rtc-btn rtc-btn--small" onClick={() => setEdit(false)}>Cancel</button>
            </div>
          </td>
        </>
      ) : (
        <>
          <td>{edp.status === 'not_needed' ? <span className="rtc-muted">Not needed</span> : edp.name ? personName(edp.name) : <span className="rtc-muted">—</span>}</td>
          <td><span className="rtc-muted">—</span></td>
          <td><span className={`fl-badge fl-badge--${tone}`}>{label}</span></td>
          <td><span className="rtc-muted">—</span></td>
          <td>
            {(isAdmin || (!data.status.floor_done && edp.status !== 'done')) && (
              <button type="button" className="rtc-btn rtc-btn--small" disabled={busy}
                onClick={() => { setPick(edp.status === 'not_needed' ? NOT_NEEDED : edp.code ?? ''); setReason(''); setEdit(true) }}>
                {edp.status === 'not_assigned' ? 'Assign' : 'Change'}
              </button>
            )}
          </td>
        </>
      )}
    </tr>
  )
}

function QcRow({ st, data }: { st: FloorStatus; data: FloorCarData }) {
  const qc = jobOf(st, 'qc')!
  return (
    <tr>
      <th scope="row">6. Quality check</th>
      <td>{st.incharge ? personName(st.incharge.name) || st.incharge.code : <span className="rtc-muted">Incharge not picked</span>}</td>
      <td><span className="rtc-muted">—</span></td>
      <StatusCell st={st} job={qc} data={data} />
      <td />
    </tr>
  )
}

// ── side boxes ──────────────────────────────────────────────────────────────────

function HoldBox({ data, busy, run }: { data: FloorCarData; busy: boolean; run: RunFn }) {
  const st = data.status
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const held = Boolean(st.hold_reason)
  return (
    <section className="rtc-card fl-box">
      <h2>{held ? 'On hold' : 'Put on hold'}</h2>
      {held ? (
        <>
          <span className="fl-holdnow">
            <b>{FLOOR_HOLD_LABEL[st.hold_reason ?? ''] ?? st.hold_reason}</b>
            {st.hold_note && <> — {st.hold_note}</>}
          </span>
          <button type="button" className="rtc-btn" disabled={busy} onClick={() => void run(() => floorClearHold(data.card.id), 'Hold removed. The clock runs again.')}>
            Take off hold
          </button>
          <span className="rtc-muted">The job clock is paused while the car is on hold.</span>
        </>
      ) : (
        <>
          <label className="rtc-field">
            Reason (required)
            <select className="rtc-in" value={reason} onChange={(e) => setReason(e.target.value)}>
              <option value="">Pick a reason</option>
              {FLOOR_HOLD_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </label>
          <label className="rtc-field">
            Note{reason === 'other' ? ' (required)' : ''}
            <input className="rtc-in" value={note} maxLength={300} placeholder={reason === 'parts' ? 'Which part' : 'Optional'}
              onChange={(e) => setNote(e.target.value)} />
          </label>
          <button
            type="button"
            className="rtc-btn"
            disabled={busy || !reason || (reason === 'other' && note.trim().length < 3)}
            onClick={async () => {
              const ok = await run(() => floorSetHold(data.card.id, reason, note.trim() || null), 'Car put on hold. The team is told.')
              if (ok) { setReason(''); setNote('') }
            }}
          >
            Put on hold
          </button>
          <span className="rtc-muted">The job clock pauses and the hold clock starts. The whole team is told.</span>
        </>
      )}
    </section>
  )
}

function ExtraDamageBox({ data, busy, run }: { data: FloorCarData; busy: boolean; run: RunFn }) {
  const st = data.status
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState('')
  const reported = isExtraDamageNote(st.hold_note)
  return (
    <section className="rtc-card fl-box">
      <h2>Extra damage found</h2>
      {st.waiting_extra_approval ? (
        <span className="rtc-tone rtc-tone--warn">Waiting for extra approval from the insurer or customer.</span>
      ) : reported ? (
        <span>{st.hold_note}</span>
      ) : (
        <span className="rtc-muted fl-plain">None reported on this car.</span>
      )}
      {open ? (
        <>
          <label className="rtc-field">
            What was found
            <textarea className="rtc-in" rows={3} value={note} maxLength={400} onChange={(e) => setNote(e.target.value)} />
          </label>
          <div className="rtc-row">
            <button type="button" className="rtc-btn rtc-btn--warn" disabled={busy || note.trim().length < 3}
              onClick={async () => {
                const ok = await run(() => floorReportExtraDamage(data.card.id, note.trim()), 'Extra damage reported. The car is on hold and the team is told.')
                if (ok) { setOpen(false); setNote('') }
              }}>
              Report and put on hold
            </button>
            <button type="button" className="rtc-btn" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </>
      ) : (
        <button type="button" className="rtc-btn" disabled={busy} onClick={() => setOpen(true)}>Report extra damage</button>
      )}
      <span className="rtc-muted">
        Puts the car on hold and tells the team. The advisor asks for extra approval on the{' '}
        <Link to={`/bodyshop-repair/board/car/${data.card.id}`}>full car record</Link>; the board shows "Waiting extra approval" until it is given.
      </span>
    </section>
  )
}

function QcBox({ data, busy, run, isAdmin }: { data: FloorCarData; busy: boolean; run: RunFn; isAdmin: boolean }) {
  const st = data.status
  const noQc = qcPassMissing(st, data.card.qc_status)
  const latePass = noQc && isAdmin && data.card.overall_status === 'active'
  const open = qcOpen(st)
  const needEdp = !edpNamed(st)
  const last = jobOf(st, 'qc')?.last_check
  const [failing, setFailing] = useState(false)
  const [defect, setDefect] = useState('')
  const [backTo, setBackTo] = useState<FloorWorkKey | ''>('')
  const [note, setNote] = useState('')
  const options = backToOptions(st)
  const pickDefect = (d: string) => {
    setDefect(d)
    const def = defaultBackTo(d)
    setBackTo(options.includes(def) ? def : options[options.length - 1] ?? '')
  }
  return (
    <section className="rtc-card fl-box">
      <h2>Quality check</h2>
      <span className={open ? 'fl-plain' : 'rtc-muted fl-plain'}>{open ? 'Every job is done. Check the car.' : noQc
        ? `The floor was closed without a quality check. ${latePass ? 'Check the car, then press Pass.' : 'An admin must record the pass.'}` : qcClosedText(st)}</span>
      {(open || latePass) && needEdp && <span className="rtc-tone rtc-tone--late fl-plain" role="status">{QC_NEEDS_EDP_TEXT}</span>}
      {last && (
        <span className="fl-sub">
          Last check: <b>{last.result === 'pass' ? 'Pass' : 'Fail'}</b>
          {last.defect ? ` (${QC_DEFECTS.find((d) => d.value === last.defect)?.label.toLowerCase() ?? last.defect})` : ''} · {shortDateTime(last.at)}
        </span>
      )}
      {failing && open ? (
        <>
          <label className="rtc-field">
            Defect
            <select className="rtc-in" value={defect} onChange={(e) => pickDefect(e.target.value)}>
              <option value="">Pick the defect</option>
              {QC_DEFECTS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
            </select>
          </label>
          <label className="rtc-field">
            Send back to
            <select className="rtc-in" value={backTo} onChange={(e) => setBackTo(e.target.value as FloorWorkKey)}>
              {options.map((k) => <option key={k} value={k}>{jobOf(st, k)?.label}</option>)}
            </select>
          </label>
          <label className="rtc-field">
            Note{defect === 'other' ? ' (required)' : ''}
            <input className="rtc-in" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
          </label>
          <div className="rtc-row">
            <button type="button" className="rtc-btn rtc-btn--danger" disabled={busy || !defect || !backTo || (defect === 'other' && note.trim().length < 3)}
              onClick={async () => {
                const ok = await run(() => floorQc(data.card.id, false, defect, backTo || null, note.trim() || null),
                  `QC failed. The car goes back to ${jobOf(st, backTo as FloorWorkKey)?.label.toLowerCase() ?? 'the job'}.`)
                if (ok) { setFailing(false); setDefect(''); setNote('') }
              }}>
              Fail and send back
            </button>
            <button type="button" className="rtc-btn" onClick={() => setFailing(false)}>Cancel</button>
          </div>
        </>
      ) : (
        <div className="fl-qcbtns">
          <button type="button" className="rtc-btn rtc-btn--primary" disabled={!(open || latePass) || busy || needEdp}
            title={needEdp ? QC_NEEDS_EDP_TEXT : undefined}
            onClick={() => void run(() => floorQc(data.card.id, true, null, null, null), 'QC passed. The car can go to the invoice step.')}>
            Pass
          </button>
          <button type="button" className="rtc-btn" disabled={!open || busy || options.length === 0} onClick={() => { pickDefect(''); setFailing(true) }}>
            Fail…
          </button>
        </div>
      )}
      <span className="rtc-muted">Fail asks for the defect (colour mismatch, dust, orange peel, runs, denting finish, fitting gap) and sends the car back to that job.</span>
    </section>
  )
}

/** Admin: send the car from step 5 to the next step, or see what still stops it. The database checks the list again. */
function NextStepBox({ data, busy, run, step }: { data: FloorCarData; busy: boolean; run: RunFn; step: number }) {
  const cardId = data.card.id
  const [missing, setMissing] = useState<StepMissingItem[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  // `data` is a new object after every saved change, so the list is read again
  useEffect(() => {
    let cancelled = false
    getStepMissing(cardId, step).then(
      (m) => { if (!cancelled) { setMissing(m); setError(null) } },
      (e: unknown) => { if (!cancelled) setError(e instanceof Error ? e.message : `Could not load the Step ${step} list.`) },
    )
    return () => { cancelled = true }
  }, [cardId, data, step])

  const move = async (): Promise<FloorActionResult> => {
    try {
      const r = await moveStep(cardId, 'forward')
      if (r.ok) return { ok: true }
      const left = (r.missing ?? []).map((m) => m.label).join(', ')
      return { ok: false, error: `${r.error ?? 'Could not move the car on.'}${left ? `: ${left}` : ''}` }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : 'Could not move the car on.' }
    }
  }

  return (
    <section className="rtc-card fl-box">
      <h2>Send to next step</h2>
      {error ? <span className="rtc-tone rtc-tone--late">{error}</span>
        : missing === null ? <span className="rtc-muted">Checking what is left…</span>
          : missing.length === 0 ? <span className="fl-plain">Step {step} is complete.</span>
            : <span className="fl-plain">Still needed: {missing.map((m) => m.label).join(', ')}.</span>}
      <button type="button" className="rtc-btn rtc-btn--primary" disabled={busy || missing === null || missing.length > 0}
        onClick={() => void run(move, 'The car moved on to the next step.')}>
        Send to next step
      </button>
      {step === 5 && (
        <span className="rtc-muted">
          Photos are ticked on the <Link to={`/bodyshop-repair/board/car/${cardId}`}>full car record</Link>.
        </span>
      )}
    </section>
  )
}

/**
 * Step 6 from the floor (DBL-0301): the floor incharge records the re-inspection, the parts entry and the
 * final labour amount, then sends the car on to the invoice step. The database checks the rights again.
 */
function ReinspectionBox({ data, busy, run }: { data: FloorCarData; busy: boolean; run: RunFn }) {
  const cardId = data.card.id
  const [full, setFull] = useState<RepairCard | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let cancelled = false
    getRepairCard(cardId).then(
      (c) => { if (!cancelled) { setFull(c); setError(null) } },
      (e: unknown) => { if (!cancelled) setError(e instanceof Error ? e.message : 'Could not load the re-inspection details.') },
    )
    return () => { cancelled = true }
  }, [cardId, data, tick])

  return (
    <>
      <section className="rtc-card fl-box">
        <h2>Re-inspection (Step 6)</h2>
        {error ? <span className="rtc-tone rtc-tone--late">{error}</span>
          : !full ? <span className="rtc-muted">Loading…</span>
            : <ReinspectionForm key={`ri|${full.id}|${tick}`} card={full} onSaved={() => setTick((t) => t + 1)} />}
      </section>
      <NextStepBox key={`n6|${tick}`} data={data} busy={busy} run={run} step={6} />
    </>
  )
}

/** Admin: send the car back to any earlier step it uses, with a reason (DBL-0268). */
function SendBackBox({ data, busy, run }: { data: FloorCarData; busy: boolean; run: RunFn }) {
  const { card } = data
  const steps = visibleSteps(card.payment_type as PaymentType | null).filter((s) => s.step < (card.step ?? 1))
  const [to, setTo] = useState('')
  const [reason, setReason] = useState('')
  const send = async (): Promise<FloorActionResult> => {
    try {
      const r = await adminSendBack(card.id, Number(to), reason.trim())
      return r.ok ? { ok: true } : { ok: false, error: r.error ?? 'Could not send the car back.' }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : 'Could not send the car back.' }
    }
  }
  return (
    <section className="rtc-card fl-box">
      <h2>Send back to a step</h2>
      <label className="rtc-field">
        Step
        <select className="rtc-in" value={to} onChange={(e) => setTo(e.target.value)}>
          <option value="">Pick a step</option>
          {steps.map((s) => <option key={s.step} value={s.step}>Step {s.step} · {s.name}</option>)}
        </select>
      </label>
      <label className="rtc-field">
        Reason (required)
        <input className="rtc-in" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
      </label>
      <button type="button" className="rtc-btn" disabled={busy || !to || reason.trim().length < 3}
        onClick={async () => {
          const ok = await run(send, `The car went back to Step ${to}.`)
          if (ok) { setTo(''); setReason('') }
        }}>
        Send back
      </button>
      <span className="rtc-muted">Admin only. The team is told. Papers and floor work already saved are kept.</span>
    </section>
  )
}

function ManagerBox({ data, busy, run }: { data: FloorCarData; busy: boolean; run: RunFn }) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  return (
    <section className="rtc-card fl-box">
      <h2>Manager only</h2>
      {open ? (
        <>
          <label className="rtc-field">
            Why the floor is done without all jobs
            <textarea className="rtc-in" rows={3} value={reason} maxLength={400} onChange={(e) => setReason(e.target.value)} />
          </label>
          <div className="rtc-row">
            <button type="button" className="rtc-btn rtc-btn--danger" disabled={busy || reason.trim().length < 5}
              onClick={async () => {
                const ok = await run(() => floorExceptionDone(data.card.id, reason.trim()), 'Floor marked done as an exception. It shows in Manager control.')
                if (ok) { setOpen(false); setReason('') }
              }}>
              Mark floor done
            </button>
            <button type="button" className="rtc-btn" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </>
      ) : (
        <button type="button" className="rtc-btn fl-btn-danger-outline" disabled={busy} onClick={() => setOpen(true)}>
          Mark floor done without all jobs…
        </button>
      )}
      <span className="rtc-muted">Needs a reason and is shown in Manager control.</span>
    </section>
  )
}
