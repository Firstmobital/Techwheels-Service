/**
 * Bodyshop Floor v2 — "Floor limits" card in Repair Tracker Settings (manager only).
 * Saves through bodyshop_update_floor_settings (DBL-0210), which checks the manager and the values again.
 * Limits are typed in working hours; the database keeps working minutes.
 */
import { useEffect, useMemo, useState } from 'react'
import { floorLimitsFrom, type FloorLimits } from '../../lib/bodyshopFloor/board'
import { floorLoadFrom, type FloorLoadSettings } from '../../lib/bodyshopFloor/team'

type Field = 'assign' | 'denting.minor' | 'denting.medium' | 'denting.major' | 'painting.minor' | 'painting.medium'
  | 'painting.major' | 'rubbing' | 'fitting' | 'edp' | 'qc'

const ROWS: { field: Field; label: string }[] = [
  { field: 'assign', label: 'Assign a team' },
  { field: 'denting.minor', label: 'Denting, minor damage' },
  { field: 'denting.medium', label: 'Denting, medium damage' },
  { field: 'denting.major', label: 'Denting, major damage' },
  { field: 'painting.minor', label: 'Painting, minor damage' },
  { field: 'painting.medium', label: 'Painting, medium damage' },
  { field: 'painting.major', label: 'Painting, major damage' },
  { field: 'fitting', label: 'Fitting' },
  { field: 'rubbing', label: 'Rubbing' },
  { field: 'edp', label: 'EDP check' },
  { field: 'qc', label: 'Quality check' },
]

function getMinutes(l: FloorLimits, f: Field): number {
  const [a, b] = f.split('.') as [keyof FloorLimits, 'minor' | 'medium' | 'major' | undefined]
  const v = l[a]
  return typeof v === 'number' ? v : v[b ?? 'minor']
}

const toHours = (m: number) => String(Math.round((m / 60) * 100) / 100)

/** Hours text → minutes, or null when it isn't a number of at least half an hour. */
function hoursToMinutes(text: string): number | null {
  const n = Number(text.trim().replace(',', '.'))
  if (!text.trim() || !Number.isFinite(n) || n < 0.5) return null
  return Math.round(n * 60)
}

function buildLimits(h: Record<Field, string>): FloorLimits | null {
  const m = {} as Record<Field, number>
  for (const r of ROWS) {
    const v = hoursToMinutes(h[r.field])
    if (v == null) return null
    m[r.field] = v
  }
  return {
    assign: m.assign,
    denting: { minor: m['denting.minor'], medium: m['denting.medium'], major: m['denting.major'] },
    painting: { minor: m['painting.minor'], medium: m['painting.medium'], major: m['painting.major'] },
    rubbing: m.rubbing,
    fitting: m.fitting,
    edp: m.edp,
    qc: m.qc,
  }
}

export default function FloorLimitsSettings({ rawLimits, rawLoad, busy, saving, onSave }: {
  rawLimits: unknown
  rawLoad: unknown
  busy: boolean
  saving: boolean
  onSave: (limits: FloorLimits, load: FloorLoadSettings) => void
}) {
  const limits = useMemo(() => floorLimitsFrom(rawLimits), [rawLimits])
  const load = useMemo(() => floorLoadFrom(rawLoad), [rawLoad])
  const initial = useMemo(
    () => Object.fromEntries(ROWS.map((r) => [r.field, toHours(getMinutes(limits, r.field))])) as Record<Field, string>,
    [limits],
  )
  const [hours, setHours] = useState(initial)
  const [waiting, setWaiting] = useState(String(load.full_waiting))
  const [overloaded, setOverloaded] = useState(String(load.overloaded_cars))

  useEffect(() => setHours(initial), [initial])
  useEffect(() => {
    setWaiting(String(load.full_waiting))
    setOverloaded(String(load.overloaded_cars))
  }, [load])

  const next = buildLimits(hours)
  const w = Number(waiting)
  const o = Number(overloaded)
  const loadOk = Number.isInteger(w) && w >= 1 && Number.isInteger(o) && o >= 2
  const dirty = ROWS.some((r) => hours[r.field] !== initial[r.field]) || w !== load.full_waiting || o !== load.overloaded_cars

  return (
    <section className="rtc-card" aria-labelledby="rts-floor">
      <h2 id="rts-floor">Floor limits</h2>
      <p className="rtc-muted">
        Working hours each floor job may take before it shows as overdue on the Floor board and the team gets an alert.
        Denting and painting depend on the damage size set on the car.
      </p>
      <div className="rtc-formgrid">
        {ROWS.map((r) => {
          const bad = hoursToMinutes(hours[r.field]) == null
          return (
            <label className="rtc-field" key={r.field}>
              {r.label} (hours)
              <input className="rtc-in" type="number" inputMode="decimal" min={0.5} step={0.5} value={hours[r.field]} disabled={busy}
                aria-invalid={bad || undefined} onChange={(e) => setHours((h) => ({ ...h, [r.field]: e.target.value }))} />
            </label>
          )
        })}
      </div>
      <h3 className="rts-sub">Team load</h3>
      <div className="rtc-formgrid">
        <label className="rtc-field">“Full” when cars waiting for a person reach
          <input className="rtc-in" type="number" min={1} step={1} value={waiting} disabled={busy} onChange={(e) => setWaiting(e.target.value)} />
        </label>
        <label className="rtc-field">“Overloaded” at this many cars
          <input className="rtc-in" type="number" min={2} step={1} value={overloaded} disabled={busy} onChange={(e) => setOverloaded(e.target.value)} />
        </label>
      </div>
      {(!next || !loadOk) && (
        <p className="rtc-muted" role="status">Each limit needs at least half an hour; “Full” at least 1 and “Overloaded” at least 2 cars.</p>
      )}
      <div className="rtc-row">
        <button type="button" className="rtc-btn rtc-btn--small rtc-btn--primary" disabled={busy || !dirty || !next || !loadOk}
          onClick={() => next && onSave(next, { full_waiting: w, overloaded_cars: o })}>
          {saving ? 'Saving…' : 'Save floor limits'}
        </button>
      </div>
    </section>
  )
}
