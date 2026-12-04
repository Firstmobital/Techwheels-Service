import { useCallback, useEffect, useState } from 'react'
import {
  INSURANCE_RECON_QUEUE_SINCE_ISO,
  listInsuranceReconIntegrityAlerts,
  type InsuranceReconIntegrityRow,
} from '../lib/insuranceReconAudit'

function inr(v: number | null | undefined) {
  if (v == null || Number.isNaN(Number(v))) return '—'
  return `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

type Props = {
  active: boolean
}

export function InsuranceReconIntegrityPanel({ active }: Props) {
  const [rows, setRows] = useState<InsuranceReconIntegrityRow[]>([])
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setRows(await listInsuranceReconIntegrityAlerts(INSURANCE_RECON_QUEUE_SINCE_ISO))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load integrity alerts')
      setRows([])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (active) void load()
  }, [active, load])

  if (!active) return null

  return (
    <details className="brx-recov-ingest-health" aria-label="Insurance data integrity">
      <summary className="brx-recov-ingest-health__head">
        <strong>Data integrity (matcher v2 vs effective)</strong>
        <button type="button" className="brx-recov-ingest-health__refresh" onClick={() => void load()}>
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </summary>
      {error ? <p className="brx-recov-ingest-health__err">{error}</p> : null}
      {!error && rows.length === 0 && !loading ? (
        <p className="brx-recov-ingest-health__meta">No integrity alerts in queue window (or RPC not deployed yet).</p>
      ) : null}
      {rows.length > 0 ? (
        <div className="brx-recov-ingest-health__table-wrap">
          <table className="brx-recov-ingest-health__table">
            <thead>
              <tr>
                <th>Claim</th>
                <th>Action</th>
                <th>Suggested main</th>
                <th>Effective main</th>
                <th>Suggested GST</th>
                <th>Effective GST</th>
                <th>Eff. liability</th>
                <th>Eff. TDS</th>
                <th>Flags</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, 40).map((r) => (
                <tr key={r.match_key}>
                  <td>{r.match_key}</td>
                  <td>{r.action_code}</td>
                  <td>{inr(r.suggested_main)}</td>
                  <td>{inr(r.effective_main)}</td>
                  <td>{inr(r.suggested_gst)}</td>
                  <td>{inr(r.effective_gst)}</td>
                  <td>{inr(r.effective_liability_inr)}</td>
                  <td>{inr(r.effective_tds)}</td>
                  <td>
                    {r.integrity_flags?.gst_double_count_risk ? 'GST double-count risk' : '—'}
                    {r.matcher_version_used ? ` · ${r.matcher_version_used}` : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </details>
  )
}