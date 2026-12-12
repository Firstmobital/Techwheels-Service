import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { ReportViewProps } from '../types'
import { exportToCSV } from '../../../lib/exportUtils'
import { loadDriverTripReport } from '../../../lib/api/driverTripReport'
import {
  DRIVER_ON_TIME_GRACE_MINUTES,
  formatMinutes,
  formatPct,
  incentiveRows,
  istDay,
  istRangeForPreset,
  missingProofLabel,
  onTimePct,
  type DriverTripReport,
} from '../../../lib/driverTripReport'

type Tab = 'drivers' | 'days' | 'duty' | 'cancellations' | 'proof'

const GRACE_OPTIONS = [15, 30, 45, 60]

function Kpi({ label, value, hint, tone = 'slate' }: { label: string; value: string; hint?: string; tone?: 'slate' | 'emerald' | 'rose' | 'amber' }) {
  const toneClass = {
    slate: 'text-gray-900',
    emerald: 'text-emerald-700',
    rose: 'text-rose-700',
    amber: 'text-amber-700',
  }[tone]
  return (
    <div className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
      <p className="text-xs font-medium uppercase tracking-wide text-gray-500">{label}</p>
      <p className={`mt-1 text-2xl font-semibold ${toneClass}`}>{value}</p>
      {hint ? <p className="mt-0.5 text-xs text-gray-500">{hint}</p> : null}
    </div>
  )
}

function Th({ children, right }: { children: ReactNode; right?: boolean }) {
  return <th className={`px-3 py-2 text-xs font-semibold uppercase tracking-wide text-gray-500 ${right ? 'text-right' : 'text-left'}`}>{children}</th>
}

function Td({ children, right, muted }: { children: ReactNode; right?: boolean; muted?: boolean }) {
  return <td className={`px-3 py-2 text-sm ${right ? 'text-right tabular-nums' : ''} ${muted ? 'text-gray-500' : 'text-gray-900'}`}>{children}</td>
}

export default function DriverOperationsReport({ branch, dateFilter }: ReportViewProps) {
  const [grace, setGrace] = useState(DRIVER_ON_TIME_GRACE_MINUTES)
  const [tab, setTab] = useState<Tab>('drivers')
  const [report, setReport] = useState<DriverTripReport | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const range = useMemo(() => {
    const preset = dateFilter.preset
    const driverPreset =
      preset === 'today' ||
      preset === 'this-week' ||
      preset === 'this-month' ||
      preset === 'last-month' ||
      preset === 'custom'
        ? preset
        : 'this-month'
    return istRangeForPreset(driverPreset, new Date(), dateFilter.customFrom, dateFilter.customTo)
  }, [dateFilter.preset, dateFilter.customFrom, dateFilter.customTo])

  useEffect(() => {
    if (!range) {
      setReport(null)
      setIsLoading(false)
      setError('Choose a valid date range.')
      return
    }
    let active = true
    setIsLoading(true)
    setError(null)
    void loadDriverTripReport({ from: range.from, to: range.to, branch, graceMinutes: grace }).then((res) => {
      if (!active) return
      setReport(res.data)
      setError(res.error)
      setIsLoading(false)
    })
    return () => {
      active = false
    }
  }, [range, branch, grace])

  const s = report?.summary
  const fileSuffix = range ? `${range.from}_to_${range.to}` : istDay(new Date())

  const exportIncentive = () => {
    if (!report || report.by_driver.length === 0) return
    exportToCSV(incentiveRows(report), `driver-incentive-input_${fileSuffix}`)
  }

  const exportTab = () => {
    if (!report) return
    if (tab === 'drivers') {
      exportToCSV(report.by_driver.map((d) => ({
        employee_code: d.code,
        driver: d.name,
        trips: d.trips,
        completed: d.completed,
        pickups_completed: d.pickups_completed,
        drops_completed: d.drops_completed,
        cancelled: d.cancelled,
        on_time: d.on_time,
        on_time_eligible: d.on_time_eligible,
        on_time_pct: onTimePct(d.on_time, d.on_time_eligible) ?? '',
        avg_pickup_tat_min: d.avg_pickup_tat_min ?? '',
        avg_drop_tat_min: d.avg_drop_tat_min ?? '',
        trip_km: d.trip_km,
        duty_days: d.duty_days,
        duty_km: d.duty_km,
        missing_proof_trips: d.missing_proof,
      })), `driver-trips-by-driver_${fileSuffix}`)
    } else if (tab === 'days') {
      exportToCSV(report.by_day.map((d) => ({ ...d, on_time_pct: onTimePct(d.on_time, d.on_time_eligible) ?? '' })), `driver-trips-by-day_${fileSuffix}`)
    } else if (tab === 'duty') {
      exportToCSV(report.duty.map((d) => ({ date: d.day, employee_code: d.code, driver: d.name, shifts: d.shifts, km: d.km ?? '', hours: d.hours ?? '' })), `driver-duty-km_${fileSuffix}`)
    } else if (tab === 'cancellations') {
      exportToCSV(report.cancellations.map((c) => ({ trip: c.id, date: c.day, type: c.trip_type, reg_number: c.reg_number, customer: c.customer_name ?? '', branch: c.branch ?? '', driver: c.driver_name ?? '', reason: c.reason ?? '' })), `driver-cancellations_${fileSuffix}`)
    } else {
      exportToCSV(report.missing_proof.map((m) => ({ trip: m.id, date: m.day, type: m.trip_type, reg_number: m.reg_number, customer: m.customer_name ?? '', branch: m.branch ?? '', driver: m.driver_name ?? '', missing: m.missing.join('; '), override_reason: m.override_reason ?? '' })), `driver-missing-proof_${fileSuffix}`)
    }
  }

  const tabs: { key: Tab; label: string; count: number }[] = report
    ? [
        { key: 'drivers', label: 'By driver', count: report.by_driver.length },
        { key: 'days', label: 'By day', count: report.by_day.length },
        { key: 'duty', label: 'Duty KM', count: report.duty.length },
        { key: 'cancellations', label: 'Cancellations', count: report.cancellations.length },
        { key: 'proof', label: 'Missing proof', count: report.missing_proof.length },
      ]
    : []

  const pct = s ? onTimePct(s.on_time, s.on_time_eligible) : null

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-gray-900">Driver Operations</h2>
            <p className="mt-1 text-sm text-gray-500">
              Pickup &amp; drop trips{range ? ` from ${range.from} to ${range.to}` : ''}{branch && branch !== 'ALL' ? ` · ${branch}` : ''}. Trip date = scheduled date (IST).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-sm text-gray-600">
              On-time grace{' '}
              <select
                value={grace}
                onChange={(e) => setGrace(Number(e.target.value))}
                className="ml-1 rounded-lg border border-gray-300 px-2 py-1 text-sm"
              >
                {GRACE_OPTIONS.map((g) => (
                  <option key={g} value={g}>{g} min</option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={exportIncentive}
              disabled={!report || report.by_driver.length === 0}
              className="rounded-lg bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
              title="One row per driver for payroll incentive input (data only)"
            >
              Incentive export (CSV)
            </button>
          </div>
        </div>
      </div>

      {error ? <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">{error}</div> : null}

      {isLoading ? (
        <div className="rounded-xl border border-gray-200 bg-white p-8 text-center text-sm text-gray-500">Loading driver report…</div>
      ) : s ? (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Kpi label="Trips" value={String(s.trips)} hint={`${s.pickups} pickups · ${s.drops} drops`} />
            <Kpi label="Completed" value={String(s.completed)} hint={`${s.open} open · ${s.unassigned} without driver`} tone="emerald" />
            <Kpi label="On time" value={formatPct(pct)} hint={`${s.on_time} of ${s.on_time_eligible} scheduled · ${report?.grace_minutes ?? grace} min grace`} tone={pct !== null && pct < 80 ? 'amber' : 'emerald'} />
            <Kpi label="Cancelled" value={String(s.cancelled)} tone={s.cancelled > 0 ? 'rose' : 'slate'} />
            <Kpi label="Avg pickup time" value={formatMinutes(s.avg_pickup_tat_min)} hint="Assigned → reached workshop" />
            <Kpi label="Avg drop time" value={formatMinutes(s.avg_drop_tat_min)} hint="Ready for drop → delivered" />
            <Kpi label="Duty KM" value={s.duty_km.toLocaleString('en-IN')} hint={`Trip KM ${s.trip_km.toLocaleString('en-IN')}`} />
            <Kpi label="Missing proof" value={String(s.missing_proof)} hint="Completed without full photos / signature, or overridden" tone={s.missing_proof > 0 ? 'amber' : 'slate'} />
          </div>

          <div className="rounded-xl border border-gray-200 bg-white shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 px-4 py-3">
              <div className="flex flex-wrap gap-2">
                {tabs.map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => setTab(t.key)}
                    className={`rounded-lg px-3 py-1.5 text-sm font-medium ${tab === t.key ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-700 hover:bg-gray-200'}`}
                  >
                    {t.label} ({t.count})
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={exportTab}
                className="rounded-lg bg-blue-50 px-3 py-1.5 text-sm font-medium text-blue-700 hover:bg-blue-100"
              >
                Export this table (CSV)
              </button>
            </div>

            <div className="overflow-x-auto">
              {tab === 'drivers' && report ? (
                report.by_driver.length === 0 ? <p className="p-6 text-center text-sm text-gray-500">No driver trips or duty in this period.</p> : (
                  <table className="min-w-full divide-y divide-gray-100">
                    <thead className="bg-gray-50"><tr>
                      <Th>Driver</Th><Th right>Trips</Th><Th right>Done</Th><Th right>Pickups</Th><Th right>Drops</Th><Th right>Cancelled</Th>
                      <Th right>On time</Th><Th right>Avg pickup</Th><Th right>Avg drop</Th><Th right>Duty days</Th><Th right>Duty KM</Th><Th right>Missing proof</Th>
                    </tr></thead>
                    <tbody className="divide-y divide-gray-100">
                      {report.by_driver.map((d) => (
                        <tr key={d.code}>
                          <Td>{d.name}<span className="ml-1 text-xs text-gray-400">{d.code}</span></Td>
                          <Td right>{d.trips}</Td><Td right>{d.completed}</Td><Td right>{d.pickups_completed}</Td><Td right>{d.drops_completed}</Td><Td right>{d.cancelled}</Td>
                          <Td right>{formatPct(onTimePct(d.on_time, d.on_time_eligible))}<span className="ml-1 text-xs text-gray-400">{d.on_time}/{d.on_time_eligible}</span></Td>
                          <Td right>{formatMinutes(d.avg_pickup_tat_min)}</Td><Td right>{formatMinutes(d.avg_drop_tat_min)}</Td>
                          <Td right>{d.duty_days}</Td><Td right>{d.duty_km.toLocaleString('en-IN')}</Td><Td right>{d.missing_proof}</Td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
              ) : null}

              {tab === 'days' && report ? (
                report.by_day.length === 0 ? <p className="p-6 text-center text-sm text-gray-500">No trips in this period.</p> : (
                  <table className="min-w-full divide-y divide-gray-100">
                    <thead className="bg-gray-50"><tr>
                      <Th>Date</Th><Th right>Trips</Th><Th right>Pickups</Th><Th right>Drops</Th><Th right>Done</Th><Th right>Cancelled</Th><Th right>On time</Th><Th right>Drivers</Th>
                    </tr></thead>
                    <tbody className="divide-y divide-gray-100">
                      {report.by_day.map((d) => (
                        <tr key={d.day}>
                          <Td>{d.day}</Td><Td right>{d.trips}</Td><Td right>{d.pickups}</Td><Td right>{d.drops}</Td><Td right>{d.completed}</Td><Td right>{d.cancelled}</Td>
                          <Td right>{formatPct(onTimePct(d.on_time, d.on_time_eligible))}</Td><Td right>{d.drivers}</Td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
              ) : null}

              {tab === 'duty' && report ? (
                report.duty.length === 0 ? <p className="p-6 text-center text-sm text-gray-500">No duty shifts logged in this period.</p> : (
                  <table className="min-w-full divide-y divide-gray-100">
                    <thead className="bg-gray-50"><tr><Th>Date</Th><Th>Driver</Th><Th right>Shifts</Th><Th right>KM</Th><Th right>Hours</Th></tr></thead>
                    <tbody className="divide-y divide-gray-100">
                      {report.duty.map((d) => (
                        <tr key={`${d.day}-${d.code}`}>
                          <Td>{d.day}</Td><Td>{d.name}</Td><Td right>{d.shifts}</Td>
                          <Td right muted={d.km === null}>{d.km === null ? 'not closed' : d.km.toLocaleString('en-IN')}</Td>
                          <Td right muted={d.hours === null}>{d.hours === null ? '—' : d.hours.toFixed(1)}</Td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
              ) : null}

              {tab === 'cancellations' && report ? (
                report.cancellations.length === 0 ? <p className="p-6 text-center text-sm text-gray-500">No cancelled trips.</p> : (
                  <table className="min-w-full divide-y divide-gray-100">
                    <thead className="bg-gray-50"><tr><Th>Date</Th><Th>Trip</Th><Th>Vehicle</Th><Th>Customer</Th><Th>Driver</Th><Th>Reason</Th></tr></thead>
                    <tbody className="divide-y divide-gray-100">
                      {report.cancellations.map((c) => (
                        <tr key={c.id}>
                          <Td>{c.day}</Td><Td>#{c.id} {c.trip_type}</Td><Td>{c.reg_number}</Td><Td>{c.customer_name ?? '—'}</Td>
                          <Td muted={!c.driver_name}>{c.driver_name ?? 'none'}</Td><Td>{c.reason ?? '—'}</Td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
              ) : null}

              {tab === 'proof' && report ? (
                report.missing_proof.length === 0 ? <p className="p-6 text-center text-sm text-gray-500">Every completed trip has full proof.</p> : (
                  <table className="min-w-full divide-y divide-gray-100">
                    <thead className="bg-gray-50"><tr><Th>Date</Th><Th>Trip</Th><Th>Vehicle</Th><Th>Driver</Th><Th>What is missing</Th></tr></thead>
                    <tbody className="divide-y divide-gray-100">
                      {report.missing_proof.map((m) => (
                        <tr key={m.id}>
                          <Td>{m.day}</Td><Td>#{m.id} {m.trip_type}</Td><Td>{m.reg_number}</Td><Td>{m.driver_name ?? '—'}</Td><Td>{missingProofLabel(m)}</Td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )
              ) : null}
            </div>
          </div>

          <p className="text-xs text-gray-500">
            On time: pickup reached, or drop delivered, within the grace minutes after the scheduled time (completed trips with a time only).
            Pickup time = driver assigned → vehicle at workshop. Drop time = ready for drop → delivered. Duty KM = end KM − start KM of closed shifts.
            Lists show up to 500 rows. Incentive export is data only; no payout formula is applied.
          </p>
        </>
      ) : null}
    </div>
  )
}
