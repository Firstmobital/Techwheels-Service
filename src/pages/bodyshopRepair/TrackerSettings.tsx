/**
 * Settings tab (phase 5), after mockup-reference/Settings.dc.html.
 * Only the workshop manager sees it; the database refuses changes from anyone else
 * (bodyshop_update_step_settings / bodyshop_update_step_config) and logs every change.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  isStepsNotInstalledError,
  listSettingsLog,
  listStepSettings,
  updateStepConfig,
  updateStepSettings,
  type CustomerMessageSettings,
  type SettingsLogRow,
  type StepConfigPatch,
  type StepConfigRow,
  type StepSettingsRow,
} from '../../lib/api/bodyshopSteps'
import { lookupUserNames } from '../../lib/api/bodyshopCarDetail'
import { formatWorkingDuration, type WorkCalendar } from '../../lib/bodyshopSteps/clock'
import { PAYMENT_TYPE_LABEL, type PaymentType } from '../../lib/bodyshopSteps/steps'
import { fmtDateTime } from './carFormat'
import WhatsAppSending from './WhatsAppSending'
import WorkshopSettings from './WorkshopSettings'
import FloorLimitsSettings from '../bodyshopFloor/FloorLimitsSettings'
import { floorUpdateSettings } from '../../lib/api/bodyshopFloor'

const CORE_STEPS = new Set([1, 2, 5, 7, 9])
const PAYMENT_TYPES: PaymentType[] = ['insurance', 'cash', 'foc']

const DEFAULT_MESSAGES: CustomerMessageSettings = {
  received: true, estimate: true, approved: true, work_started: true, promised_changed: true, ready: true,
  estimate_started: true, insurer_informed: true, survey: true, reinspection: true, invoice_started: true, invoice_done: true, do_received: true, delivered: true,
}
const MESSAGE_ROWS: { key: keyof CustomerMessageSettings; when: string; text: string }[] = [
  { key: 'received', when: 'Car received (new card)', text: 'Car received, with job card no., advisor’s name and number' },
  { key: 'estimate_started', when: 'Step 2 reached', text: 'Car checked, estimate being made' },
  { key: 'estimate', when: 'Estimate saved (cash)', text: 'Estimate amount, asking the customer to approve' },
  { key: 'insurer_informed', when: 'Step 3 reached (insurance)', text: 'Insurance company told about the claim, waiting for the surveyor' },
  { key: 'survey', when: 'Step 4 reached (insurance)', text: 'Survey and insurance approval in progress' },
  { key: 'approved', when: 'Step 4 done (insurance approved)', text: 'Insurance approved, with the customer’s share' },
  { key: 'work_started', when: 'First floor job started', text: 'Repair has started, with the promised date' },
  { key: 'promised_changed', when: 'Promised date changed', text: 'New date and the reason' },
  { key: 'reinspection', when: 'Step 6 reached (insurance)', text: 'Repair done, re-inspection' },
  { key: 'invoice_started', when: 'Step 7 reached', text: 'Repair done, invoice being made' },
  { key: 'invoice_done', when: 'Step 8 reached (insurance)', text: 'Invoice done with the amount, waiting for the DO from the insurance company' },
  { key: 'do_received', when: 'Step 9 reached (insurance)', text: 'DO received, customer’s share to pay, collect your car, bring the original RC' },
  { key: 'ready', when: 'Step 9 reached (cash / FOC)', text: 'Car ready: contact the advisor for payment, bring the original RC' },
  { key: 'delivered', when: 'Delivered by staff', text: 'Car delivered, thank you' },
]

const DATA_CHECKS: { check: string; rule: string; result: string }[] = [
  { check: 'Job card no.', rule: 'Looks like JC-MBTPLT-JP1-2627-001234', result: 'Warns while typing; listed in Data problems' },
  { check: 'Registration no.', rule: 'Indian format, including BH series (e.g. RJ14CC1234, 22BH1234AA)', result: 'Warns; listed in Data problems' },
  { check: 'Same car twice', rule: 'Registration already on another active card', result: 'Warns before saving' },
  { check: 'Customer name', rule: 'No junk names (“test”, “abc”, single letters); firms need a firm name', result: 'Warns; listed in Data problems' },
  { check: 'Claim no.', rule: 'Must match the claim in the VISOF import', result: 'Listed in Data problems for the insurance coordinator' },
  { check: 'Invoice amount', rule: 'Must match the DMS invoice (within ₹1)', result: 'Needs a reason to save; listed in Data problems' },
]

/** "4 hours" / "3 days" ↔ working minutes. */
function splitLimit(minutes: number, perDay: number): { value: string; unit: 'hours' | 'days' } {
  if (minutes >= perDay && minutes % perDay === 0) return { value: String(minutes / perDay), unit: 'days' }
  return { value: String(Math.round((minutes / 60) * 100) / 100), unit: 'hours' }
}
function joinLimit(value: string, unit: 'hours' | 'days', perDay: number): number | null {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return null
  return Math.round(unit === 'days' ? n * perDay : n * 60)
}
const minuteToTime = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
const timeToMinute = (t: string) => {
  const [h, m] = t.split(':').map(Number)
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null
}

const LOG_LABELS: Record<string, string> = {
  limit_minutes: 'time limit', applies_to: 'applies to', required_items: 'checklist', owner_roles: 'owners',
  open_minute: 'shop opens', close_minute: 'shop closes', work_days: 'working days', working_hours_only: 'working hours only',
  due_soon_pct: 'due soon at', pause_on_hold: 'pause on hold', gates_enforced: 'block until checklist done',
  owner_check: 'only the owner can move on', advisor_move_back: 'advisor can move back', promised_change_needs_reason: 'promised change needs reason',
  alerts_app: 'app alerts', alerts_whatsapp: 'WhatsApp alerts', alert_repeat_minutes: 'repeat alert', alert_recipients: 'alert goes to',
  min_receive_photos: 'photos at receiving', customer_messages: 'customer messages', do_email: 'DO from email', morning_summary: 'morning summary',
}
const IGNORE_LOG_KEYS = new Set(['updated_at', 'updated_by'])

function describeChange(r: SettingsLogRow, cal: WorkCalendar): string {
  const o = r.old_value ?? {}
  const n = r.new_value ?? {}
  const keys = Object.keys(n).filter((k) => !IGNORE_LOG_KEYS.has(k) && JSON.stringify(o[k]) !== JSON.stringify(n[k]))
  const where = r.table_name === 'bodyshop_step_settings' ? `Step ${r.row_key}: ` : ''
  const parts = keys.map((k) => {
    const label = LOG_LABELS[k] ?? k.replace(/_/g, ' ')
    if (k === 'limit_minutes') return `${label} ${formatWorkingDuration(Number(o[k]), cal)} → ${formatWorkingDuration(Number(n[k]), cal)}`
    const v = n[k]
    if (typeof v === 'boolean') return `${label} ${v ? 'on' : 'off'}`
    if (typeof v === 'number' || typeof v === 'string') return `${label} ${String(o[k] ?? '—')} → ${v}`
    return `${label} changed`
  })
  return where + (parts.join('; ') || 'saved, nothing changed')
}

type Item = StepSettingsRow['required_items'][number] & { off?: boolean }
type RowDraft = { value: string; unit: 'hours' | 'days'; appliesTo: PaymentType[] }

function Switch({ id, label, hint, checked, onChange, disabled, busy }: {
  id: string; label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; busy?: boolean
}) {
  return (
    <label className="rts-switch" htmlFor={id}>
      <input id={id} type="checkbox" role="switch" checked={checked} disabled={busy || disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="rts-switch__text">
        <span className="rts-switch__label">{label}</span>
        {hint && <span className="rtc-muted">{hint}</span>}
      </span>
    </label>
  )
}

export type MorningCounts = { active: number; overdue: number; dueSoon: number; onHold: number; dataProblems: number | null }

export default function TrackerSettings({ calendar, counts }: { calendar: WorkCalendar; counts?: MorningCounts }) {
  const [settings, setSettings] = useState<StepSettingsRow[] | null>(null)
  const [config, setConfig] = useState<StepConfigRow | null>(null)
  const [log, setLog] = useState<SettingsLogRow[]>([])
  const [names, setNames] = useState<Map<string, string>>(new Map())
  const [drafts, setDrafts] = useState<Record<number, RowDraft>>({})
  const [items, setItems] = useState<Record<number, Item[]>>({})
  const [newItem, setNewItem] = useState<Record<number, string>>({})
  const [saving, setSaving] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [notInstalled, setNotInstalled] = useState(false)
  const [mailbox, setMailbox] = useState('')
  const [sendAt, setSendAt] = useState('09:00')

  const perDay = config ? config.close_minute - config.open_minute : calendar.closeMinute - calendar.openMinute
  const cal: WorkCalendar = useMemo(
    () => (config ? { ...calendar, openMinute: config.open_minute, closeMinute: config.close_minute } : calendar),
    [calendar, config],
  )

  const load = useCallback(async () => {
    try {
      const [{ settings: s, config: c }, l] = await Promise.all([listStepSettings(), listSettingsLog(30).catch(() => [] as SettingsLogRow[])])
      setSettings(s)
      setConfig(c)
      setLog(l)
      const pd = c ? c.close_minute - c.open_minute : 600
      setDrafts(Object.fromEntries(s.map((r) => [r.step, { ...splitLimit(r.limit_minutes, pd), appliesTo: [...r.applies_to] }])))
      setItems(Object.fromEntries(s.map((r) => [r.step, r.required_items.map((i) => ({ ...i }))])))
      setMailbox(c?.do_email?.mailbox ?? '')
      setSendAt(c?.morning_summary?.send_at ?? '09:00')
      setNames(await lookupUserNames(l.map((x) => x.changed_by)))
    } catch (e) {
      if (isStepsNotInstalledError(e as { message?: string })) setNotInstalled(true)
      else setMsg({ kind: 'err', text: e instanceof Error ? e.message : 'Could not load Settings.' })
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function run(key: string, fn: () => Promise<{ ok: boolean; error?: string }>, done: string) {
    setSaving(key)
    setMsg(null)
    try {
      const r = await fn()
      if (!r.ok) throw new Error(r.error ?? 'Could not save.')
      setMsg({ kind: 'ok', text: done })
      await load()
    } catch (e) {
      setMsg({ kind: 'err', text: e instanceof Error ? e.message : 'Could not save.' })
    } finally {
      setSaving(null)
    }
  }
  const saveConfig = (key: string, patch: StepConfigPatch, done = 'Saved.') => run(key, () => updateStepConfig(patch), done)

  if (notInstalled) {
    return (
      <section className="rt-panel">
        <h2>Settings</h2>
        <p>The 9-step database update (DBL-0204) isn't installed yet, so there is nothing to set.</p>
      </section>
    )
  }
  if (!settings || !config) {
    return msg ? <div className="rt-banner rt-banner--err" role="alert">{msg.text}</div> : <div className="rt-skeleton" aria-label="Loading" />
  }

  const messages = { ...DEFAULT_MESSAGES, ...(config.customer_messages ?? {}) }
  const doEmail = config.do_email ?? { mailbox: null, attach_by_claim: true, read_amount: true, unmatched_to_problems: true }
  const morning = config.morning_summary ?? { enabled: true, send_at: '09:00', send_to: 'bodyshop_team' }
  const jsonbReady = config.customer_messages !== undefined
  // Floor v2 (DBL-0210) adds floor_limits / floor_load to the config row; hide the card until then.
  const floorRaw = config as unknown as { floor_limits?: unknown; floor_load?: unknown }
  const floorReady = floorRaw.floor_limits !== undefined
  const busy = saving !== null

  return (
    <div className="rtm">
      <div className="rtm-head">
        <h2>Settings</h2>
      </div>
      <div className="rtc-note">
        Only the workshop manager can change these. Every change is saved in the history at the bottom of this page with who
        changed it and when. Changes apply to all cars straight away.
      </div>
      {msg && <div className={`rt-banner${msg.kind === 'err' ? ' rt-banner--err' : ''}`} role={msg.kind === 'err' ? 'alert' : 'status'}>{msg.text}</div>}

      <section className="rtc-card" aria-labelledby="rts-steps">
        <h2 id="rts-steps">Steps and time limits</h2>
        <div className="rtc-tablewrap">
          <table className="rtc-table rts-steps">
            <thead>
              <tr><th>Step</th><th>Owner</th><th>Time limit</th><th>Due soon at {config.due_soon_pct}%</th><th>Overdue alert goes to</th><th>Applies to</th><th><span className="rt-sr">Save</span></th></tr>
            </thead>
            <tbody>
              {settings.map((s) => {
                const d = drafts[s.step] ?? { ...splitLimit(s.limit_minutes, perDay), appliesTo: [...s.applies_to] }
                const mins = joinLimit(d.value, d.unit, perDay)
                const dirty = (mins !== s.limit_minutes || [...d.appliesTo].sort().join() !== [...s.applies_to].sort().join())
                return (
                  <tr key={s.step}>
                    <th scope="row">{s.step}. {s.label}</th>
                    <td>{s.owner_label}</td>
                    <td>
                      <div className="rts-limit">
                        <input
                          className="rtc-in" type="number" min="0.25" step="0.25" inputMode="decimal" aria-label={`Step ${s.step} time limit`}
                          value={d.value} onChange={(e) => setDrafts({ ...drafts, [s.step]: { ...d, value: e.target.value } })}
                        />
                        <select className="rtc-in" aria-label={`Step ${s.step} limit unit`} value={d.unit}
                          onChange={(e) => setDrafts({ ...drafts, [s.step]: { ...d, unit: e.target.value as 'hours' | 'days' } })}>
                          <option value="hours">hours</option>
                          <option value="days">days</option>
                        </select>
                      </div>
                      {mins == null && <div className="rtc-tone rtc-tone--late">Enter a number</div>}
                    </td>
                    <td>{mins ? formatWorkingDuration(Math.round((mins * config.due_soon_pct) / 100), cal) : '—'}</td>
                    <td>{config.alert_recipients === 'bodyshop_team' ? 'Whole bodyshop team' : config.alert_recipients}</td>
                    <td>
                      <div className="rts-types">
                        {PAYMENT_TYPES.map((pt) => (
                          <label key={pt} className="rtc-check-inline">
                            <input
                              type="checkbox" checked={d.appliesTo.includes(pt)} disabled={CORE_STEPS.has(s.step)}
                              onChange={(e) => setDrafts({
                                ...drafts,
                                [s.step]: { ...d, appliesTo: e.target.checked ? [...d.appliesTo, pt] : d.appliesTo.filter((x) => x !== pt) },
                              })}
                            />{' '}{PAYMENT_TYPE_LABEL[pt]}
                          </label>
                        ))}
                      </div>
                    </td>
                    <td>
                      <button
                        type="button" className="rtc-btn rtc-btn--small rtc-btn--primary" disabled={!dirty || mins == null || busy || !d.appliesTo.length}
                        onClick={() => void run(`step-${s.step}`, () => updateStepSettings(s.step, {
                          limitMinutes: mins ?? undefined,
                          appliesTo: CORE_STEPS.has(s.step) ? undefined : d.appliesTo,
                        }), `Step ${s.step} saved.`)}
                      >
                        {saving === `step-${s.step}` ? 'Saving…' : 'Save'}
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <p className="rtc-muted">
          One day = {Math.round((perDay / 60) * 10) / 10} hours of shop time ({minuteToTime(config.open_minute)}–{minuteToTime(config.close_minute)}).
          Steps 1, 2, 5, 7 and 9 apply to every car.
        </p>
      </section>

      <section className="rtc-card" aria-labelledby="rts-rules">
        <h2 id="rts-rules">Clock and alerts</h2>
        <div className="rts-switches">
          <Switch busy={busy} id="s-hours" label="Count working hours only" hint={`${minuteToTime(config.open_minute)} to ${minuteToTime(config.close_minute)}, all 7 days`}
            checked={config.working_hours_only} onChange={(v) => void saveConfig('hours', { working_hours_only: v })} />
          <Switch busy={busy} id="s-hold" label="Pause the clock while a car is on hold" checked={config.pause_on_hold}
            onChange={(v) => void saveConfig('hold', { pause_on_hold: v })} />
          <Switch busy={busy} id="s-app" label="Overdue alert in the app" checked={config.alerts_app} onChange={(v) => void saveConfig('app', { alerts_app: v })} />
          <Switch busy={busy} id="s-wa" label="Overdue alert on WhatsApp" checked={config.alerts_whatsapp} onChange={(v) => void saveConfig('wa', { alerts_whatsapp: v })} />
          <Switch busy={busy} id="s-back" label="Advisor can move a car back one step" hint="A reason is always needed" checked={config.advisor_move_back}
            onChange={(v) => void saveConfig('back', { advisor_move_back: v })} />
          <Switch busy={busy} id="s-prom" label="Changing the promised date needs a reason" hint="The customer gets a WhatsApp with the new date"
            checked={config.promised_change_needs_reason} onChange={(v) => void saveConfig('prom', { promised_change_needs_reason: v })} />
          <Switch busy={busy} id="s-owner" label="Only the step owner can move a car on" hint="Managers can always" checked={config.owner_check}
            onChange={(v) => void saveConfig('owner', { owner_check: v })} />
          <Switch busy={busy} id="s-gates" label="Block moving on until the checklist is done"
            hint="Switch on when the team starts using the new screens. Until then cars still move with the old stages."
            checked={config.gates_enforced} onChange={(v) => void saveConfig('gates', { gates_enforced: v }, v ? 'Checklists are now enforced.' : 'Checklists are no longer enforced.')} />
        </div>
        <div className="rtc-formgrid">
          <label className="rtc-field">Shop opens
            <input className="rtc-in" type="time" defaultValue={minuteToTime(config.open_minute)} disabled={busy}
              onBlur={(e) => { const m = timeToMinute(e.target.value); if (m != null && m !== config.open_minute) void saveConfig('open', { open_minute: m }) }} />
          </label>
          <label className="rtc-field">Shop closes
            <input className="rtc-in" type="time" defaultValue={minuteToTime(config.close_minute)} disabled={busy}
              onBlur={(e) => { const m = timeToMinute(e.target.value); if (m != null && m !== config.close_minute) void saveConfig('close', { close_minute: m }) }} />
          </label>
          <label className="rtc-field">Due soon at
            <select className="rtc-in" value={config.due_soon_pct} disabled={busy} onChange={(e) => void saveConfig('pct', { due_soon_pct: Number(e.target.value) })}>
              {[50, 60, 70, 75, 80, 90].map((p) => <option key={p} value={p}>{p}% of the limit</option>)}
            </select>
          </label>
          <label className="rtc-field">Repeat overdue alert every
            <select className="rtc-in" value={config.alert_repeat_minutes} disabled={busy} onChange={(e) => void saveConfig('repeat', { alert_repeat_minutes: Number(e.target.value) })}>
              {[60, 120, 240, 480].map((m) => <option key={m} value={m}>{m / 60} hours</option>)}
            </select>
          </label>
          <label className="rtc-field">Photos needed at receiving
            <select className="rtc-in" value={config.min_receive_photos} disabled={busy} onChange={(e) => void saveConfig('photos', { min_receive_photos: Number(e.target.value) })}>
              {[0, 4, 6, 8, 10, 12].map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </label>
        </div>
      </section>

      <section className="rtc-card" aria-labelledby="rts-gates">
        <h2 id="rts-gates">What must be done before a car can leave each step</h2>
        <p className="rtc-muted">Most items tick themselves from what is filled in on the car. Switch an item off to stop asking for it; it can be switched back on. Items you add are ticked by hand.</p>
        <div className="rts-gates">
          {settings.map((s) => {
            const list = items[s.step] ?? []
            const dirty = JSON.stringify(list) !== JSON.stringify(s.required_items)
            const add = (newItem[s.step] ?? '').trim()
            return (
              <div key={s.step} className="rtc-box">
                <div className="rtc-row rtc-row--between">
                  <strong className="rtc-boxtitle">{s.step}. {s.label}</strong>
                  <span className="rtc-muted">{s.owner_label}</span>
                </div>
                <ul className="rtc-checks">
                  {list.map((it, idx) => (
                    <li key={it.key} className={`rtc-check${it.off ? ' rts-off' : ''}`}>
                      <input
                        type="checkbox" id={`gi-${s.step}-${it.key}`} checked={!it.off} disabled={busy}
                        onChange={(e) => setItems({ ...items, [s.step]: list.map((x, i) => (i === idx ? { ...x, off: !e.target.checked || undefined } : x)) })}
                      />
                      <label className="rtc-check__text" htmlFor={`gi-${s.step}-${it.key}`}>
                        <span className="rtc-check__label">{it.label}</span>
                        <span className="rtc-check__hint">
                          {[it.applies_to ? `${it.applies_to.map((p) => PAYMENT_TYPE_LABEL[p]).join(', ')} only` : '', it.hint ?? ''].filter(Boolean).join(' · ')}
                        </span>
                      </label>
                      {it.key.startsWith('custom_') && (
                        <button type="button" className="rtc-btn rtc-btn--small" disabled={busy}
                          onClick={() => setItems({ ...items, [s.step]: list.filter((_, i) => i !== idx) })}>Remove</button>
                      )}
                    </li>
                  ))}
                </ul>
                <div className="rtc-row">
                  <input
                    className="rtc-in rts-additem" placeholder="Add an item, e.g. Wheel alignment report" aria-label={`New item for step ${s.step}`}
                    value={newItem[s.step] ?? ''} onChange={(e) => setNewItem({ ...newItem, [s.step]: e.target.value })}
                  />
                  <button
                    type="button" className="rtc-btn rtc-btn--small" disabled={!add || busy}
                    onClick={() => {
                      const slug = add.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'item'
                      let key = `custom_${slug}`
                      for (let n = 2; list.some((x) => x.key === key); n++) key = `custom_${slug}_${n}`
                      setItems({ ...items, [s.step]: [...list, { key, label: add, hint: 'Ticked by hand' }] })
                      setNewItem({ ...newItem, [s.step]: '' })
                    }}
                  >Add</button>
                  {dirty && (
                    <button type="button" className="rtc-btn rtc-btn--small rtc-btn--primary" disabled={busy}
                      onClick={() => void run(`items-${s.step}`, () => updateStepSettings(s.step, { requiredItems: list }), `Step ${s.step} checklist saved.`)}>
                      {saving === `items-${s.step}` ? 'Saving…' : 'Save checklist'}
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </section>

      <section className="rtc-card" aria-labelledby="rts-checks">
        <h2 id="rts-checks">Data checks when saving</h2>
        <div className="rtc-tablewrap">
          <table className="rtc-table">
            <thead><tr><th>Check</th><th>Rule</th><th>What happens</th></tr></thead>
            <tbody>
              {DATA_CHECKS.map((c) => <tr key={c.check}><th scope="row">{c.check}</th><td>{c.rule}</td><td>{c.result}</td></tr>)}
            </tbody>
          </table>
        </div>
      </section>

      {!jsonbReady && (
        <div className="rt-banner" role="status">Customer messages, DO email and morning summary settings need the latest database update.</div>
      )}

      <div className="rtm-grid">
        <section className="rtc-card" aria-labelledby="rts-wa">
          <h2 id="rts-wa">Customer messages (app + WhatsApp)</h2>
          <p className="rtc-muted">Once per car, when the car moves forward. The customer app gets a notification straight away; WhatsApp goes from the workshop’s existing number when “Send bodyshop WhatsApps” is on (below) and the message is approved by Meta.</p>
          <div className="rts-switches rts-switches--one">
            {MESSAGE_ROWS.map((m) => (
              <Switch busy={busy} key={m.key} id={`wa-${m.key}`} label={m.when} hint={m.text} checked={messages[m.key] ?? true} disabled={!jsonbReady}
                onChange={(v) => void saveConfig(`wa-${m.key}`, { customer_messages: { [m.key]: v } })} />
            ))}
          </div>
        </section>

        <div className="rtm-stack">
          <section className="rtc-card" aria-labelledby="rts-do">
            <h2 id="rts-do">Delivery orders from email</h2>
            <p className="rtc-muted">DO emails come in through the insurance mailbox feed Recovery already uses, and are matched to cars by claim no.</p>
            <label className="rtc-field">Mailbox the insurers send DOs to (for reference)
              <div className="rtc-row">
                <input className="rtc-in rts-additem" type="email" placeholder="accounts@yourworkshop.in" value={mailbox} disabled={!jsonbReady || busy}
                  onChange={(e) => setMailbox(e.target.value)} />
                <button type="button" className="rtc-btn rtc-btn--small" disabled={!jsonbReady || busy || mailbox.trim() === (doEmail.mailbox ?? '')}
                  onClick={() => void saveConfig('mailbox', { do_email: { mailbox: mailbox.trim() || null } }, 'Mailbox saved.')}>Save</button>
              </div>
            </label>
            <div className="rts-switches rts-switches--one">
              <Switch busy={busy} id="do-attach" label="Attach the DO to the car by claim no." checked={doEmail.attach_by_claim} disabled={!jsonbReady}
                onChange={(v) => void saveConfig('do-attach', { do_email: { attach_by_claim: v } })} />
              <Switch busy={busy} id="do-read" label="Offer the DO amount from the email" hint="Shown on the car screen; Accounts presses Use to save it" checked={doEmail.read_amount} disabled={!jsonbReady}
                onChange={(v) => void saveConfig('do-read', { do_email: { read_amount: v } })} />
              <Switch busy={busy} id="do-unmatched" label="DOs that match no car go to Data problems" checked={doEmail.unmatched_to_problems} disabled={!jsonbReady}
                onChange={(v) => void saveConfig('do-unmatched', { do_email: { unmatched_to_problems: v } })} />
            </div>
          </section>

          <section className="rtc-card" aria-labelledby="rts-morning">
            <h2 id="rts-morning">Morning summary on WhatsApp</h2>
            <Switch busy={busy} id="ms-on" label="Send the morning summary" checked={morning.enabled} disabled={!jsonbReady}
              onChange={(v) => void saveConfig('ms-on', { morning_summary: { enabled: v } })} />
            <div className="rtc-formgrid">
              <label className="rtc-field">Send at
                <div className="rtc-row">
                  <input className="rtc-in rts-time" type="time" value={sendAt} disabled={!jsonbReady || busy} onChange={(e) => setSendAt(e.target.value)} />
                  <button type="button" className="rtc-btn rtc-btn--small" disabled={!jsonbReady || busy || sendAt === morning.send_at}
                    onClick={() => void saveConfig('ms-at', { morning_summary: { send_at: sendAt } }, 'Time saved.')}>Save</button>
                </div>
              </label>
              <div className="rtc-field">Send to<b className="rts-static">Whole bodyshop team</b></div>
            </div>
            <div className="rts-preview" aria-label="Preview">
              <div className="rtc-muted">Preview{counts ? ' (today’s numbers)' : ''}</div>
              <p>
                <b>Bodyshop, {morning.send_at}</b><br />
                {counts ? counts.active : 'N'} cars in the workshop<br />
                🔴 {counts ? counts.overdue : 'N'} overdue · 🟠 {counts ? counts.dueSoon : 'N'} due soon · ⏸ {counts ? counts.onHold : 'N'} on hold<br />
                {counts?.dataProblems != null ? `${counts.dataProblems} cars with data problems` : 'N cars with data problems'}<br />
                Open the Repair Tracker for the list.
              </p>
            </div>
          </section>
        </div>
      </div>

      {floorReady && (
        <FloorLimitsSettings rawLimits={floorRaw.floor_limits} rawLoad={floorRaw.floor_load} busy={busy} saving={saving === 'floor'}
          onSave={(l, ld) => void run('floor', () => floorUpdateSettings(l, ld), 'Floor limits saved.')} />
      )}

      <WorkshopSettings />

      <WhatsAppSending />

      <section className="rtc-card" aria-labelledby="rts-log">
        <h2 id="rts-log">Change history</h2>
        {log.length ? (
          <div className="rtc-tablewrap">
            <table className="rtc-table">
              <thead><tr><th>When</th><th>Who</th><th>What changed</th></tr></thead>
              <tbody>
                {log.map((r) => (
                  <tr key={r.id}>
                    <td>{fmtDateTime(r.changed_at)}</td>
                    <td>{(r.changed_by && names.get(r.changed_by)) || '—'}</td>
                    <td>{describeChange(r, cal)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="rtc-muted">No changes yet.</p>}
      </section>
    </div>
  )
}
