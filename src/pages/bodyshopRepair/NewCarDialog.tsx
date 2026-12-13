// "+ Receive a new car" on the 9-step board (was the classic page's New Car Intake form).
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { createRepairCard, type CustomerType } from '../../lib/api/bodyshopRepair'
import { CarDialog } from './CarDialog'

const EMPTY = { job_card_no: '', reg_number: '', customer_name: '', customer_phone: '', sa_name: '', customer_type: '' as CustomerType | '', branch: '' }

export function NewCarDialog({ branches, onClose }: { branches: string[]; onClose: () => void }) {
  const navigate = useNavigate()
  const [f, setF] = useState(EMPTY)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const set = (k: keyof typeof EMPTY, v: string) => setF((x) => ({ ...x, [k]: v }))
  const text: { k: keyof typeof EMPTY; label: string; mode?: 'tel' }[] = [
    { k: 'job_card_no', label: 'Job card no. (needed)' },
    { k: 'reg_number', label: 'Car number' },
    { k: 'customer_name', label: 'Customer name' },
    { k: 'customer_phone', label: 'Customer phone', mode: 'tel' },
    { k: 'sa_name', label: 'Advisor' },
  ]
  return (
    <CarDialog
      title="Receive a new car"
      submitLabel="Create repair card"
      submitDisabled={!f.job_card_no.trim() || !f.customer_type}
      busy={busy}
      onClose={onClose}
      onSubmit={() => {
        setBusy(true)
        setErr(null)
        void createRepairCard({ ...f, customer_type: f.customer_type as CustomerType })
          .then((card) => navigate(`/bodyshop-repair/board/car/${card.id}`))
          .catch((e) => setErr(e instanceof Error ? e.message : 'Could not create the repair card.'))
          .finally(() => setBusy(false))
      }}
    >
      {text.map((t) => (
        <label key={t.k} className="rtc-field">
          {t.label}
          <input className="rtc-in" inputMode={t.mode} value={f[t.k]} onChange={(e) => set(t.k, e.target.value)} />
        </label>
      ))}
      <label className="rtc-field">
        Customer type (needed)
        <select className="rtc-in" value={f.customer_type} onChange={(e) => set('customer_type', e.target.value)}>
          <option value="">Choose…</option>
          <option value="individual">Individual (insurance)</option>
          <option value="firm">Firm (insurance)</option>
          <option value="cash">Cash</option>
          <option value="foc">FOC (free of cost)</option>
        </select>
      </label>
      <label className="rtc-field">
        Branch
        <select className="rtc-in" value={f.branch} onChange={(e) => set('branch', e.target.value)}>
          <option value="">Choose…</option>
          {branches.map((b) => <option key={b} value={b}>{b}</option>)}
        </select>
      </label>
      <p className="rtc-muted">If Reception has an accident entry with this job card, it is linked automatically.</p>
      {err && <p className="rtc-late" role="alert">{err}</p>}
    </CarDialog>
  )
}
