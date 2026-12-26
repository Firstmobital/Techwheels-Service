// Step 3, policy type TMI (DBL-0311): the AI employee files the claim intimation on the TMI portal and writes the claim no.
// on the car. This box shows where it stands, and asks staff only for what could not be read from the claim form.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { RepairCard } from '../../lib/api/bodyshopRepair'
import { getTmiIntimation, saveTmiIntimation, TMI_DAMAGE, type TmiDetails, type TmiIntimation } from '../../lib/api/bodyshopTmiIntimation'
import { fmtDateTime } from './carFormat'

const why = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.')

function state(t: TmiIntimation): { text: string; tone: string } {
  switch (t.status) {
    case 'filed': return { text: `✓ Filed on the TMI portal${t.filed_at ? ` on ${fmtDateTime(t.filed_at)}` : ''}: ${t.claim_no ?? ''}`, tone: 'rtc-ok' }
    case 'filing': return { text: 'The AI employee is filing the claim on the TMI portal now.', tone: 'rtc-muted' }
    case 'ready':
      if (t.login_needed) return { text: 'Ready, but the TMI portal needs a new sign-in. Open the AI employee "TMI Intimation" in AI OS, type the captcha and hand the browser back. Filing then goes on by itself.', tone: 'rtc-warn' }
      if (t.browser_taken) return { text: 'Ready, but a person has taken over the AI employee\'s browser. Hand it back in AI OS. Filing then goes on by itself.', tone: 'rtc-warn' }
      return { text: 'Details are complete. The AI employee files the claim in a few minutes.', tone: 'rtc-muted' }
    case 'needs_staff': return { text: 'The AI employee needs your help before it can file this claim:', tone: 'rtc-warn' }
    case 'unsure': return { text: 'Submit was pressed, but no claim no. was seen. Check the TMI portal. If the claim is there, type its number above.', tone: 'rtc-late' }
    case 'to_read': case 'reading': case 'papers': case 'ai_reading': case 'compare': case 'comparing': return { text: 'The AI employee is reading the claim form.', tone: 'rtc-muted' }
    default: return { text: 'The AI employee starts by itself when the claim form is uploaded and the policy no. is filled. You can also type the accident details.', tone: 'rtc-muted' }
  }
}

export function TmiIntimationBox({ card, onSaved }: { card: RepairCard; onSaved: () => void }) {
  const [t, setT] = useState<TmiIntimation | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const tmi = card.insurance_type === 'TMI'
  const seen = useRef<string | null>(null)
  const load = useCallback(async () => {
    try {
      const r = await getTmiIntimation(card.id)
      // the claim no. just arrived while this screen was open: show it on the car too
      if (r?.status === 'filed' && seen.current && seen.current !== 'filed') onSaved()
      seen.current = r?.status ?? null
      setT(r)
      setErr(null)
    } catch (e) { setErr(why(e)) }
  }, [card.id, onSaved])
  useEffect(() => {
    if (!tmi) return
    void load()
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void load() }, 30_000)
    return () => window.clearInterval(timer)
  }, [tmi, load, card.claim_intimation_no])

  if (!tmi) return null
  if (err && !t) return <p className="rtc-late">{err}</p>
  const open3 = card.overall_status === 'active' && card.step === 3 && !card.claim_intimation_no?.trim()
  if (!t || (t.status !== 'filed' && (!t.enabled || !open3))) return null
  const s = state(t)
  const editable = open3 && t.can_edit && t.status !== 'filing' && t.status !== 'filed'
  return (
    <div className="rtc-field" id="bf-tmi">
      <b>Claim intimation on the TMI portal</b>
      <p className={s.tone} role="status">{s.text}</p>
      {(t.status === 'needs_staff' || t.status === 'unsure') && t.problems.length > 0 && <ul>{t.problems.map((p) => <li key={p}>{p}</li>)}</ul>}
      {open3 && t.notes.map((n) => <p key={n} className="rtc-muted">{n}</p>)}
      {editable && !open && (
        <button type="button" className={`rtc-btn rtc-selfstart${t.status === 'needs_staff' ? ' rtc-btn--primary' : ''}`} onClick={() => setOpen(true)}>
          {t.status === 'needs_staff' ? 'Complete the details' : 'Check or type the details'}
        </button>
      )}
      {editable && open && <Form cardId={card.id} t={t} onClose={() => setOpen(false)} onDone={() => { setOpen(false); void load() }} />}
    </div>
  )
}

function Form({ cardId, t, onClose, onDone }: { cardId: number; t: TmiIntimation; onClose: () => void; onDone: () => void }) {
  const [d, setD] = useState<TmiDetails>(t.details)
  const [checked, setChecked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const set = (k: keyof TmiDetails, v: string | string[]) => setD((x) => ({ ...x, [k]: v }))
  const letters = (v: string) => v.replace(/[^A-Za-z ]+/g, ' ').replace(/ {2,}/g, ' ').trimStart().toUpperCase()
  const input = (k: Exclude<keyof TmiDetails, 'damage'>, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}, clean = letters) => (
    <label className="rtc-field">{label}
      <input className="rtc-in" value={d[k] ?? ''} disabled={busy} onChange={(e) => set(k, clean(e.target.value))} {...props} />
    </label>
  )
  const same = (v: string) => v
  const save = async () => {
    setBusy(true)
    setErr(null)
    try {
      const trimmed = Object.fromEntries(Object.entries(d).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v])) as TmiDetails
      await saveTmiIntimation(cardId, trimmed, checked)
      onDone()
    } catch (e) { setErr(why(e)) } finally { setBusy(false) }
  }
  return (
    <div className="rtc-field">
      <div className="rtc-formgrid">
        {input('accident_date', 'Accident date', { type: 'date' }, same)}
        {input('accident_time', 'Accident time', { type: 'time' }, same)}
        {input('place', 'Place of accident (letters only)', { maxLength: 80 })}
        {input('city', 'City', { maxLength: 60 })}
        {input('state', 'State', { maxLength: 60 })}
        {input('pincode', 'Pincode of the place', { inputMode: 'numeric', maxLength: 6 }, (v) => v.replace(/\D/g, ''))}
        {input('driver_name', 'Driver name', { maxLength: 60 })}
        <label className="rtc-field">Kind of loss
          <select className="rtc-in" value={d.loss ?? ''} disabled={busy} onChange={(e) => set('loss', e.target.value)}>
            <option value="">Choose</option><option value="partial">Partial loss (repair)</option><option value="total">Total loss</option><option value="theft">Theft</option>
          </select>
        </label>
        <label className="rtc-field">Third party loss, injury or police case
          <select className="rtc-in" value={d.third_party ?? ''} disabled={busy} onChange={(e) => set('third_party', e.target.value)}>
            <option value="">Choose</option><option value="no">No</option><option value="yes">Yes</option>
          </select>
        </label>
      </div>
      <label className="rtc-field">What happened, in English (letters and numbers only)
        <textarea className="rtc-in" rows={3} maxLength={250} value={d.description ?? ''} disabled={busy}
          onChange={(e) => set('description', e.target.value.replace(/[^A-Za-z0-9 ]+/g, ' ').replace(/ {2,}/g, ' ').trimStart())} />
      </label>
      <fieldset className="rtc-field"><legend>Damaged side</legend>
        <div className="rtc-row rtc-wrap">
          {TMI_DAMAGE.map(([k, label]) => (
            <label key={k} className="rtc-row"><input type="checkbox" disabled={busy} checked={d.damage?.includes(k) ?? false}
              onChange={(e) => set('damage', e.target.checked ? [...(d.damage ?? []), k] : (d.damage ?? []).filter((x) => x !== k))} /> {label}</label>
          ))}
        </div>
      </fieldset>
      {t.status === 'unsure' && (
        <label className="rtc-row"><input type="checkbox" checked={checked} disabled={busy} onChange={(e) => setChecked(e.target.checked)} /> I looked on the TMI portal: this claim is not there</label>
      )}
      {err && <p className="rtc-late" role="alert">{err}</p>}
      <p className="rtc-muted">After saving, the AI employee sends exactly these details to the insurer.</p>
      <div className="rtc-row rtc-wrap">
        <button type="button" className="rtc-btn rtc-btn--primary" disabled={busy || (t.status === 'unsure' && !checked)} onClick={() => void save()}>{busy ? 'Saving…' : 'Save and file the claim'}</button>
        <button type="button" className="rtc-btn" disabled={busy} onClick={onClose}>Cancel</button>
      </div>
    </div>
  )
}
