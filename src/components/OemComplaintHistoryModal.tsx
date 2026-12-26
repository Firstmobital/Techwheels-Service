import { useEffect, useState } from 'react'
import {
  listOemComplaintsForRegistration,
  type OemComplaintListItem,
  type ReceptionOemComplaintContext,
} from '../lib/api/oemComplaint'

type OemComplaintHistoryModalProps = {
  open: boolean
  regNumber: string
  context: ReceptionOemComplaintContext | null
  onClose: () => void
}

function formatDt(value: string | null | undefined): string {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return value
  return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })
}

function ExpandableText({ label, value }: { label: string; value: string | null }) {
  const [open, setOpen] = useState(false)
  if (!value?.trim()) return null
  const preview = value.length > 120 && !open ? `${value.slice(0, 120)}…` : value
  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>{label}</div>
      <p style={{ margin: '4px 0 0', fontSize: 13, color: '#334155', whiteSpace: 'pre-wrap' }}>{preview}</p>
      {value.length > 120 && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          style={{ marginTop: 4, fontSize: 12, color: '#2563eb', background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}
        >
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  )
}

function ComplaintCard({ item, sensitiveAllowed }: { item: OemComplaintListItem; sensitiveAllowed: boolean }) {
  return (
    <article
      style={{
        border: '1px solid #e2e8f0',
        borderRadius: 12,
        padding: '12px 14px',
        background: item.is_service_request ? '#f8fafc' : '#fff',
      }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 8 }}>
        <strong style={{ fontSize: 13, color: '#0f172a' }}>{item.complaint_ref_no}</strong>
        {item.is_service_request && (
          <span style={{ fontSize: 10, fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: '#e0f2fe', color: '#0369a1' }}>
            Service request
          </span>
        )}
        {item.status && (
          <span style={{ fontSize: 11, color: '#475569' }}>{item.status}</span>
        )}
      </div>
      <div style={{ fontSize: 12, color: '#64748b', display: 'grid', gap: 4 }}>
        <span>Complaint date: {formatDt(item.complaint_at)}</span>
        {item.closed_at && <span>Closed: {formatDt(item.closed_at)}</span>}
        {item.primary_complaint_area && <span>Category: {item.primary_complaint_area}</span>}
        {item.sub_area && <span>Sub-area: {item.sub_area}</span>}
        {item.problem_area && <span>Problem: {item.problem_area}</span>}
        {item.handling_dealer && <span>Handling dealer: {item.handling_dealer}</span>}
        {item.employee && <span>Employee: {item.employee}</span>}
        {item.sub_status && <span>Sub-status: {item.sub_status}</span>}
      </div>
      {sensitiveAllowed && (
        <>
          <ExpandableText label="Complaint details" value={item.complaint_description} />
          <ExpandableText label="Action taken" value={item.action_taken} />
          <ExpandableText label="Resolution" value={item.resolution_comments} />
        </>
      )}
      {!sensitiveAllowed && (item.complaint_description || item.resolution_comments) && (
        <p style={{ marginTop: 8, fontSize: 12, color: '#94a3b8', fontStyle: 'italic' }}>
          Full complaint text is visible to authorised complaint / manager roles only.
        </p>
      )}
    </article>
  )
}

export default function OemComplaintHistoryModal({
  open,
  regNumber,
  context,
  onClose,
}: OemComplaintHistoryModalProps) {
  const [loading, setLoading] = useState(false)
  const [items, setItems] = useState<OemComplaintListItem[]>([])
  const [sensitiveAllowed, setSensitiveAllowed] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open || !regNumber.trim()) return
    let cancelled = false
    setLoading(true)
    setError(null)
    void listOemComplaintsForRegistration(regNumber).then((result) => {
      if (cancelled) return
      setLoading(false)
      if (result.error || !result.data) {
        setError(result.error ?? 'Failed to load complaint history')
        setItems([])
        return
      }
      setItems(result.data.items)
      setSensitiveAllowed(result.data.include_sensitive)
    })
    return () => {
      cancelled = true
    }
  }, [open, regNumber])

  if (!open) return null

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="OEM complaint history"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 12000,
        background: 'rgba(15, 23, 42, 0.45)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
      onClick={onClose}
    >
      <div
        style={{
          width: 'min(640px, 100%)',
          maxHeight: '85vh',
          overflow: 'auto',
          background: '#fff',
          borderRadius: 16,
          padding: '18px 20px',
          boxShadow: '0 20px 50px rgba(0,0,0,0.18)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
          <div>
            <h3 style={{ margin: 0, fontSize: 18, color: '#0f172a' }}>Tata complaint history</h3>
            <p style={{ margin: '6px 0 0', fontSize: 13, color: '#64748b' }}>
              {regNumber}
              {context?.has_oem_complaint_history && (
                <>
                  {' · '}
                  {context.total_count ?? 0} record(s)
                  {(context.open_count ?? 0) > 0 ? ` · ${context.open_count} open` : ''}
                  {(context.service_request_count ?? 0) > 0 ? ` · ${context.service_request_count} SR` : ''}
                </>
              )}
            </p>
          </div>
          <button type="button" className="btn btn--ghost" onClick={onClose}>Close</button>
        </div>

        {loading && <p style={{ marginTop: 16, color: '#64748b' }}>Loading…</p>}
        {error && <p style={{ marginTop: 16, color: '#b91c1c' }}>{error}</p>}

        {!loading && !error && (
          <div style={{ marginTop: 16, display: 'grid', gap: 12 }}>
            {items.length === 0 ? (
              <p style={{ color: '#64748b' }}>No complaint history found.</p>
            ) : (
              items.map((item) => (
                <ComplaintCard key={item.id} item={item} sensitiveAllowed={sensitiveAllowed} />
              ))
            )}
          </div>
        )}
      </div>
    </div>
  )
}