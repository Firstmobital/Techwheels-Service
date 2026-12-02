import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import type { DateRange } from '../components/DateRangeFilter'
import {
  defaultTaskAnalyticsRange,
  fetchStaffTaskAnalyticsReport,
  taskAnalyticsDatesFromRange,
  type StaffTaskAnalyticsReport,
} from '../lib/api/taskAnalytics'
import { formatTaskPeriodLabel } from '../lib/taskPeriodFilter'

function toDateInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function fmtHours(h: number): string {
  if (!Number.isFinite(h) || h <= 0) return '—'
  if (h < 1) return `${Math.round(h * 60)}m`
  if (h < 48) return `${h.toFixed(1)}h`
  return `${(h / 24).toFixed(1)}d`
}

type AnalyticsProps = {
  /** When set, reports follow the Tasks page Period bar (Bodyshop Tracker style). */
  dateRange?: DateRange
}

export function TaskManagementAnalytics({ dateRange }: AnalyticsProps) {
  const sharedDates = useMemo(
    () => (dateRange ? taskAnalyticsDatesFromRange(dateRange) : null),
    [dateRange],
  )

  const initial = defaultTaskAnalyticsRange()
  const [fromStr, setFromStr] = useState(toDateInput(initial.from))
  const [toStr, setToStr] = useState(toDateInput(initial.to))
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [report, setReport] = useState<StaffTaskAnalyticsReport | null>(null)

  const effectiveFrom = sharedDates?.from ?? fromStr
  const effectiveTo = sharedDates?.to ?? toStr

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const from = new Date(`${effectiveFrom}T00:00:00`)
      const to = new Date(`${effectiveTo}T23:59:59`)
      const data = await fetchStaffTaskAnalyticsReport(from, to)
      setReport(data)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load task report')
    } finally {
      setLoading(false)
    }
  }, [effectiveFrom, effectiveTo])

  useEffect(() => {
    void load()
  }, [load])

  const dailyChart = useMemo(() => report?.daily ?? [], [report])
  const employeeChart = useMemo(
    () =>
      (report?.by_employee ?? []).slice(0, 15).map((r) => ({
        name: r.employee_name.length > 18 ? `${r.employee_name.slice(0, 16)}…` : r.employee_name,
        completed: r.completed,
        avgCloseH: Number(r.avg_hours_to_close ?? 0),
      })),
    [report],
  )
  const maxDaily = useMemo(
    () => dailyChart.reduce((m, d) => Math.max(m, d.completed, d.submitted, d.created), 0),
    [dailyChart],
  )

  return (
    <div className="tm-analytics">
      <div className="tm-analytics__toolbar">
        <div>
          <h2 className="tm-analytics__title">Task Reports</h2>
          <p className="tm-analytics__sub">Daily completions · staff turnaround · time taken</p>
        </div>
        {dateRange ? (
          <p className="tm-analytics__sub">
            Report range: <strong>{formatTaskPeriodLabel(dateRange)}</strong>
            {' '}
            ({effectiveFrom} → {effectiveTo})
          </p>
        ) : (
          <div className="tm-analytics__filters">
            <label>
              <span>From</span>
              <input type="date" className="inp" value={fromStr} onChange={(e) => setFromStr(e.target.value)} />
            </label>
            <label>
              <span>To</span>
              <input type="date" className="inp" value={toStr} onChange={(e) => setToStr(e.target.value)} />
            </label>
            <button type="button" className="btn btn--primary btn--sm" onClick={() => void load()} disabled={loading}>
              {loading ? 'Loading…' : 'Apply'}
            </button>
          </div>
        )}
      </div>

      {error && <div className="tm-toast tm-toast--err">{error}</div>}

      {loading && !report ? (
        <div className="tm-empty">
          <div className="tm-empty__title">Loading reports…</div>
        </div>
      ) : null}

      {report && (
        <>
          <div className="tm-analytics-kpis">
            <div className="tm-analytics-kpi">
              <strong>{report.summary.completed}</strong>
              <span>Closed (Verified)</span>
            </div>
            <div className="tm-analytics-kpi">
              <strong>{report.summary.submitted_for_verify}</strong>
              <span>Submitted for Verify</span>
            </div>
            <div className="tm-analytics-kpi">
              <strong>{report.summary.created}</strong>
              <span>New Assigned</span>
            </div>
            <div className="tm-analytics-kpi">
              <strong>{fmtHours(report.summary.avg_hours_to_done)}</strong>
              <span>Avg Time to Mark Done</span>
            </div>
            <div className="tm-analytics-kpi">
              <strong>{fmtHours(report.summary.avg_hours_to_close)}</strong>
              <span>Avg Time to Close</span>
            </div>
          </div>

          <div className="tm-analytics-grid">
            <div className="tm-analytics-card tm-analytics-card--wide">
              <h3>Daily task activity (IST)</h3>
              <p className="tm-analytics-card__hint">Tasks created, submitted, or closed each day</p>
              <div className="tm-analytics-chart">
                <ResponsiveContainer width="100%" height={280}>
                  <BarChart data={dailyChart} margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} />
                    <XAxis dataKey="label" tick={{ fontSize: 11 }} interval="preserveStartEnd" />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Legend />
                    <Bar dataKey="completed" name="Closed" fill="#16a34a" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="submitted" name="Submitted" fill="#7c3aed" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="created" name="Created" fill="#2563eb" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              {maxDaily === 0 && <div className="tm-analytics-empty">No task activity in this period.</div>}
            </div>

            <div className="tm-analytics-card">
              <h3>Completions by employee</h3>
              <p className="tm-analytics-card__hint">Closed count in selected period</p>
              <div className="tm-analytics-chart">
                <ResponsiveContainer width="100%" height={320}>
                  <BarChart data={employeeChart} layout="vertical" margin={{ top: 8, right: 16, left: 8, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                    <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11 }} />
                    <YAxis type="category" dataKey="name" width={110} tick={{ fontSize: 11 }} />
                    <Tooltip />
                    <Legend />
                    <Bar dataKey="completed" name="Closed count" fill="#0d9488" radius={[0, 4, 4, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          <div className="tm-analytics-card">
            <h3>Employee turnaround table</h3>
            <div className="tm-table-wrap">
              <table className="tm-table tm-table--compact">
                <thead>
                  <tr>
                    <th>Employee</th>
                    <th>Closed</th>
                    <th>Open now</th>
                    <th>Avg → Done</th>
                    <th>Avg → Close</th>
                  </tr>
                </thead>
                <tbody>
                  {(report.by_employee ?? []).map((row) => (
                    <tr key={row.employee_code}>
                      <td>
                        <div style={{ fontWeight: 700 }}>{row.employee_name}</div>
                        <div className="tm-task-meta">{row.employee_code}</div>
                      </td>
                      <td>{row.completed}</td>
                      <td>{row.open_tasks}</td>
                      <td>{fmtHours(row.avg_hours_to_done)}</td>
                      <td>{fmtHours(row.avg_hours_to_close)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <h3 style={{ marginTop: 20 }}>Recent closures (time taken)</h3>
            <div className="tm-table-wrap">
              <table className="tm-table tm-table--compact">
                <thead>
                  <tr>
                    <th>Task</th>
                    <th>Assignee</th>
                    <th>Time to Done</th>
                    <th>Time to Close</th>
                  </tr>
                </thead>
                <tbody>
                  {(report.recent ?? []).map((row) => (
                    <tr key={row.task_no}>
                      <td>
                        <div className="tm-task-meta">{row.task_no}</div>
                        <div>{row.title}</div>
                      </td>
                      <td>{row.employee_name}</td>
                      <td>{fmtHours(row.hours_to_done)}</td>
                      <td>{row.hours_to_close != null ? fmtHours(row.hours_to_close) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  )
}