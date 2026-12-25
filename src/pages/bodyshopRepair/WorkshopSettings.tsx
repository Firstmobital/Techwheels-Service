// Workshop details and default CC per branch for the claim intimation mail (DBL-0302). Managers only, checked by the database.
import { useCallback, useEffect, useState } from 'react'
import { listWorkshops, saveWorkshop, type WorkshopForm } from '../../lib/api/bodyshopClaimIntimation'
import type { IntimationWorkshop } from '../../lib/bodyshopSteps'

const FIELDS: { key: keyof WorkshopForm; label: string; hint?: string }[] = [
  { key: 'workshop_name', label: 'Workshop name' },
  { key: 'address', label: 'Address' },
  { key: 'city', label: 'City' },
  { key: 'state', label: 'State' },
  { key: 'pincode', label: 'Pincode' },
  { key: 'landmark', label: 'Landmark' },
  { key: 'contact_name', label: 'Contact person' },
  { key: 'contact_mobile', label: 'Contact mobile no.' },
  { key: 'alternate_mobile', label: 'Other contact no.' },
  { key: 'intimator_name', label: 'Intimator name', hint: 'Filled in on every claim intimation. Empty: the person who is logged in' },
  { key: 'intimator_mobile', label: 'Intimator mobile no.' },
  { key: 'email', label: 'Workshop email', hint: 'The mail is sent from this mailbox' },
  { key: 'intimation_cc', label: 'Copy to (CC)', hint: 'Separate with commas' },
]

const toForm = (branch: string, w: IntimationWorkshop | undefined): WorkshopForm => ({
  branch, workshop_name: w?.workshop_name ?? '', address: w?.address ?? '', city: w?.city ?? '', state: w?.state ?? '', pincode: w?.pincode ?? '',
  landmark: w?.landmark ?? '', contact_name: w?.contact_name ?? '', contact_mobile: w?.contact_mobile ?? '', alternate_mobile: w?.alternate_mobile ?? '',
  intimator_name: w?.intimator_name ?? '', intimator_mobile: w?.intimator_mobile ?? '', email: w?.email ?? '', intimation_cc: (w?.intimation_cc ?? []).join(', '),
})

export default function WorkshopSettings() {
  const [data, setData] = useState<{ branches: string[]; rows: IntimationWorkshop[] } | null>(null)
  const [form, setForm] = useState<WorkshopForm | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const load = useCallback(async (branch?: string) => {
    const d = await listWorkshops()
    const b = branch ?? d.branches[0] ?? ''
    setData(d)
    setForm(toForm(b, d.rows.find((r) => r.branch === b)))
  }, [])
  useEffect(() => { void load().catch((e: unknown) => setMsg({ ok: false, text: e instanceof Error ? e.message : 'Could not load.' })) }, [load])

  const save = async () => {
    if (!form) return
    setBusy(true)
    setMsg(null)
    try {
      await saveWorkshop(form)
      await load(form.branch)
      setMsg({ ok: true, text: 'Workshop details saved.' })
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : 'Could not save.' })
    } finally {
      setBusy(false)
    }
  }
  const saved = data && form ? toForm(form.branch, data.rows.find((r) => r.branch === form.branch)) : null

  return (
    <section className="rtc-card" aria-labelledby="rts-workshop">
      <h2 id="rts-workshop">Workshop details for claim intimation mails</h2>
      {form && data && (
        <>
          <label className="rtc-field">Branch
            <select className="rtc-in" value={form.branch} disabled={busy} onChange={(e) => { setMsg(null); setForm(toForm(e.target.value, data.rows.find((r) => r.branch === e.target.value))) }}>
              {data.branches.map((b) => <option key={b} value={b}>{b}{data.rows.some((r) => r.branch === b) ? '' : ' (not filled in)'}</option>)}
            </select>
          </label>
          <div className="rtc-formgrid">
            {FIELDS.map((f) => (
              <label key={f.key} className="rtc-field">{f.label}
                <input className="rtc-in" value={form[f.key]} disabled={busy} onChange={(e) => setForm({ ...form, [f.key]: e.target.value })} />
                {f.hint && <span className="rtc-hint">{f.hint}</span>}
              </label>
            ))}
          </div>
          <button type="button" className="rtc-btn rtc-btn--primary rtc-selfstart" disabled={busy || JSON.stringify(form) === JSON.stringify(saved)} onClick={() => void save()}>
            {busy ? 'Saving…' : 'Save workshop details'}
          </button>
        </>
      )}
      {msg && <p className={msg.ok ? 'rtc-ok' : 'rtc-late'} role={msg.ok ? 'status' : 'alert'}>{msg.text}</p>}
    </section>
  )
}
