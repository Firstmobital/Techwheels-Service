// DBL-0228: "Car limits" on the Team load tab — how many active cars each job may hold at once, plus a
// personal number for one worker. The database (bodyshop_floor_assign) refuses a car past the limit.
import { useEffect, useState } from 'react'
import { setFloorWorkLimit, type FloorWorkLimits } from '../../lib/api/bodyshopFloor'
import { limitFor, parseLimit } from '../../lib/bodyshopFloor/limits'
import { TEAM_ROLE_LABEL, TEAM_ROLES, type TeamRole } from '../../lib/bodyshopFloor/team'

export function RoleLimits({ limits, onSaved }: { limits: FloorWorkLimits; onSaved: () => void }) {
  const initial = () => Object.fromEntries(TEAM_ROLES.map((r) => [r, limits.roles[r] != null ? String(limits.roles[r]) : ''])) as Record<TeamRole, string>
  const [text, setText] = useState<Record<TeamRole, string>>(initial)
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setText(initial()), [limits])

  const changed = TEAM_ROLES.filter((r) => (text[r].trim() || '') !== (limits.roles[r] != null ? String(limits.roles[r]) : ''))
  const bad = TEAM_ROLES.filter((r) => parseLimit(text[r]) === undefined)

  async function save() {
    if (bad.length || !changed.length) return
    setSaving(true)
    setMsg(null)
    for (const r of changed) {
      const res = await setFloorWorkLimit('role', r, parseLimit(text[r]) ?? null)
      if (!res.ok) {
        setSaving(false)
        setMsg({ ok: false, text: `${TEAM_ROLE_LABEL[r]}: ${res.error}` })
        onSaved()
        return
      }
    }
    setSaving(false)
    setMsg({ ok: true, text: 'Car limits saved.' })
    onSaved()
  }

  return (
    <section className="fl-limits" aria-label="Car limits">
      <div className="fl-limits__head">
        <b>Car limits</b>
        <span className="rtc-muted">
          Most cars a worker can hold at once (jobs not finished yet). At the limit, the incharge cannot give them another car.
          {limits.canEdit ? ' Leave empty for no limit.' : ' Only a manager can change these.'}
        </span>
      </div>
      <div className="fl-limits__row">
        {TEAM_ROLES.map((r) => (
          <label key={r} className="fl-limits__field">
            <span>{TEAM_ROLE_LABEL[r]}</span>
            {limits.canEdit ? (
              <input
                className="rt-input"
                inputMode="numeric"
                placeholder="No limit"
                aria-invalid={parseLimit(text[r]) === undefined || undefined}
                value={text[r]}
                onChange={(e) => setText({ ...text, [r]: e.target.value })}
                onKeyDown={(e) => { if (e.key === 'Enter') void save() }}
              />
            ) : (
              <b>{limits.roles[r] != null ? `${limits.roles[r]} car${limits.roles[r] === 1 ? '' : 's'}` : 'No limit'}</b>
            )}
          </label>
        ))}
        {limits.canEdit && (
          <button type="button" className="rtc-btn rtc-btn--small rtc-btn--primary" disabled={saving || !changed.length || bad.length > 0} onClick={() => void save()}>
            {saving ? 'Saving…' : 'Save limits'}
          </button>
        )}
      </div>
      {bad.length > 0 && <div className="fl-limits__msg fl-limits__msg--err" role="alert">Use a whole number from 1 to 20, or leave it empty.</div>}
      {msg && <div className={`fl-limits__msg${msg.ok ? '' : ' fl-limits__msg--err'}`} role={msg.ok ? 'status' : 'alert'}>{msg.text}</div>}
    </section>
  )
}

/** Limit cell of one worker row: shows the number; a manager can set a personal number. */
export function PersonLimit({ code, name, role, limits, cars, onSaved }: {
  code: string
  name: string
  role: TeamRole
  limits: FloorWorkLimits | null
  cars: number
  onSaved: () => void
}) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const l = limitFor(limits, code, role)
  const full = l != null && cars >= l.max

  async function save() {
    const v = parseLimit(text)
    if (v === undefined) { setErr('1 to 20, or empty'); return }
    setBusy(true)
    const res = await setFloorWorkLimit('person', code, v)
    setBusy(false)
    if (!res.ok) { setErr(res.error); return }
    setEditing(false)
    setErr(null)
    onSaved()
  }

  if (editing) {
    return (
      <span className="fl-limitcell">
        <input
          className="rt-input fl-limitcell__input"
          inputMode="numeric"
          aria-label={`Own car limit for ${name} (empty = the job's limit)`}
          placeholder={limits?.roles[role] != null ? String(limits.roles[role]) : 'None'}
          value={text}
          autoFocus
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void save(); if (e.key === 'Escape') setEditing(false) }}
        />
        <button type="button" className="fl-linkbtn" disabled={busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</button>
        <button type="button" className="fl-linkbtn" disabled={busy} onClick={() => { setEditing(false); setErr(null) }}>Cancel</button>
        {err && <span className="fl-limits__msg--err" role="alert">{err}</span>}
      </span>
    )
  }
  return (
    <span className="fl-limitcell">
      {l ? (
        <span className={full ? 'fl-badge fl-load--full' : undefined} title={l.own ? 'Own limit for this worker' : 'Limit for this job'}>
          {cars} of {l.max}{l.own ? ' (own)' : ''}{full ? ' · at limit' : ''}
        </span>
      ) : <span className="rtc-muted">No limit</span>}
      {limits?.canEdit && (
        <button type="button" className="fl-linkbtn" onClick={() => { setText(limits.people[code.toUpperCase()] != null ? String(limits.people[code.toUpperCase()]) : ''); setEditing(true) }}>
          Change
        </button>
      )}
    </span>
  )
}
