import { useCallback, useEffect, useMemo, useState } from 'react'
import type { BranchFilter } from '../../../lib/reportQueries'
import { getDateRangeBounds } from '../../../lib/reportQueries'
import { applyBranchFilterToQuery } from '../../../lib/branches'
import { supabase } from '../../../lib/supabase'
import type { ReportViewProps } from '../types'
import { exportToCSV } from '../../../lib/exportUtils'

type SourceTable = 'service_vas_jc_data' | 'job_card_closed_data'

interface EmployeeOption {
  employee_code: string
  employee_name: string
  role: string | null
}

interface ReportRow {
  location: string | null
  portal: string | null
  job_card_number: string | null
  sr_assigned_to: string | null
  employee_code: string | null
  event_time: string | null
  amount: number | null
}

const QUERY_PAGE_SIZE = 1000

// eslint-disable-next-line @typescript-eslint/no-unsafe-function-type -- Supabase builder accepts any callable
function applyJobCardClosedScopeFilterToQuery<T extends { eq: Function; in: Function }>(query: T, branch: BranchFilter): T {
  const normalized = String(branch ?? '').trim().toLowerCase().replace(/\s+/g, ' ')

  if (!normalized || normalized === 'all') return query

  if (normalized === 'all_pv') {
    return query.eq('portal', 'PV') as T
  }

  if (normalized === 'all_ev') {
    return query.eq('portal', 'EV') as T
  }

  if (normalized === 'sitapura pv') {
    return query.eq('location', 'Sitapura').eq('portal', 'PV') as T
  }

  if (normalized === 'sitapura ev') {
    return query.eq('location', 'Sitapura').eq('portal', 'EV') as T
  }

  if (normalized === 'sitapura') {
    return query.eq('location', 'Sitapura') as T
  }

  if (normalized === 'ajmer road pv') {
    return query.eq('location', 'Ajmer Road').eq('portal', 'PV') as T
  }

  if (normalized === 'ajmer road ev') {
    return query.eq('location', 'Ajmer Road').eq('portal', 'EV') as T
  }

  if (normalized === 'ajmer road') {
    return query.eq('location', 'Ajmer Road') as T
  }

  // Keep compatibility for any legacy/custom branch filters outside canonical options.
  return applyBranchFilterToQuery(query, branch)
}

export default function AdvisorPerformanceReport({ branch, dateFilter }: ReportViewProps) {
  const [sourceTable, setSourceTable] = useState<SourceTable>('service_vas_jc_data')
  const [employeeCode, setEmployeeCode] = useState('')

  const [employees, setEmployees] = useState<EmployeeOption[]>([])
  const [rows, setRows] = useState<ReportRow[]>([])
  const [, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const selectedEmployee = useMemo(
    () => employees.find((employee) => employee.employee_code === employeeCode) ?? null,
    [employeeCode, employees],
  )

  const totals = useMemo(() => {
    const totalAmount = rows.reduce((sum, row) => sum + (row.amount ?? 0), 0)
    return {
      rowCount: rows.length,
      totalAmount,
    }
  }, [rows])

  const loadEmployees = useCallback(async () => {
    const { data, error: fetchError } = await supabase
      .from('employee_master')
      .select('employee_code, employee_name, role')
      .order('employee_code', { ascending: true })

    if (fetchError) {
      setError(fetchError.message)
      return
    }

    setEmployees((data as EmployeeOption[]) ?? [])
  }, [])

  useEffect(() => {
    void loadEmployees()
  }, [loadEmployees])

  const runReport = useCallback(async () => {
    setError(null)
    setLoading(true)

    try {
      const bounds = getDateRangeBounds(dateFilter)

      const fetchAllRows = async (
        table: SourceTable,
        columns: string,
        dateColumn: 'jc_closed_date_time' | 'closed_date_time',
      ): Promise<Record<string, unknown>[]> => {
        const rows: Record<string, unknown>[] = []
        let from = 0

        while (true) {
          let query = supabase
            .from(table)
            .select(columns)
            .order(dateColumn, { ascending: false })
            .order('id', { ascending: false })
            .range(from, from + QUERY_PAGE_SIZE - 1)

          query =
            table === 'job_card_closed_data'
              ? applyJobCardClosedScopeFilterToQuery(query, branch as BranchFilter)
              : applyBranchFilterToQuery(query, branch as BranchFilter)
          if (employeeCode) query = query.eq('employee_code', employeeCode)
          if (bounds) query = query.gte(dateColumn, bounds.from).lt(dateColumn, bounds.toExclusive)

          const { data, error: fetchError } = await query
          if (fetchError) throw new Error(fetchError.message)

          const batch = Array.isArray(data)
            ? (data as unknown as Record<string, unknown>[])
            : []
          rows.push(...batch)

          if (batch.length < QUERY_PAGE_SIZE) break
          from += QUERY_PAGE_SIZE
        }

        return rows
      }

      if (sourceTable === 'service_vas_jc_data') {
        const data = await fetchAllRows(
          'service_vas_jc_data',
          'branch, job_card_number, sr_assigned_to, employee_code, jc_closed_date_time, job_value',
          'jc_closed_date_time',
        )

        const mappedRows: ReportRow[] = data.map((row) => ({
          location: row['branch'] == null ? null : String(row['branch']),
          portal: null,
          job_card_number: row.job_card_number == null ? null : String(row.job_card_number),
          sr_assigned_to: row.sr_assigned_to == null ? null : String(row.sr_assigned_to),
          employee_code: row.employee_code == null ? null : String(row.employee_code),
          event_time: row.jc_closed_date_time == null ? null : String(row.jc_closed_date_time),
          amount: typeof row.job_value === 'number' ? row.job_value : row.job_value == null ? null : Number(row.job_value),
        }))

        setRows(mappedRows)
        return
      }

      const data = await fetchAllRows(
        'job_card_closed_data',
        'location, portal, job_card_number, sr_assigned_to, employee_code, closed_date_time, total_invoice_amount',
        'closed_date_time',
      )

      const mappedRows: ReportRow[] = data.map((row) => ({
        location: row.location == null ? null : String(row.location),
        portal: row.portal == null ? null : String(row.portal),
        job_card_number: row.job_card_number == null ? null : String(row.job_card_number),
        sr_assigned_to: row.sr_assigned_to == null ? null : String(row.sr_assigned_to),
        employee_code: row.employee_code == null ? null : String(row.employee_code),
        event_time: row.closed_date_time == null ? null : String(row.closed_date_time),
        amount:
          (() => {
            const parsed =
              typeof row.total_invoice_amount === 'number'
                ? row.total_invoice_amount
                : row.total_invoice_amount == null
                ? null
                : Number(row.total_invoice_amount)
            if (parsed == null || !Number.isFinite(parsed)) return null
            return parsed / 1.18
          })(),
      }))

      setRows(mappedRows)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate report.')
    } finally {
      setLoading(false)
    }
  }, [branch, dateFilter, employeeCode, sourceTable])

  useEffect(() => {
    void runReport()
  }, [runReport])

  const handleExport = () => {
    if (rows.length === 0) return
    const exportData = rows.map((row) => ({
      location: row.location ?? '',
      portal: row.portal ?? '',
      jobCardNumber: row.job_card_number ?? '',
      advisorAssigned: row.sr_assigned_to ?? '',
      employeeCode: row.employee_code ?? '',
      eventTime: row.event_time ?? '',
      amount: row.amount ?? 0,
    }))
    exportToCSV(exportData, 'advisor-performance-report')
  }

  return (
    <div className="space-y-5">
      {error && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}

      <section className="rounded-xl border border-gray-200 bg-white px-5 py-4 shadow-sm">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="flex flex-col gap-1">
            <label className="text-xs font-medium text-gray-600">Data Source</label>
            <select
              value={sourceTable}
              onChange={(event) => setSourceTable(event.target.value as SourceTable)}
              className="rounded border border-gray-300 px-2 py-2 text-sm"
            >
              <option value="service_vas_jc_data">VAS Data</option>
              <option value="job_card_closed_data">PSF Revenue Report</option>
            </select>
          </div>

          <div className="sm:col-span-2 lg:col-span-3 flex flex-col gap-1">
            <label className="text-xs font-medium text-gray-600">Employee (Code and Name)</label>
            <select
              value={employeeCode}
              onChange={(event) => setEmployeeCode(event.target.value)}
              className="rounded border border-gray-300 px-2 py-2 text-sm"
            >
              <option value="">All employees</option>
              {employees.map((employee) => (
                <option key={employee.employee_code} value={employee.employee_code}>
                  {employee.employee_code} - {employee.employee_name}{employee.role ? ` (${employee.role})` : ''}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="mt-4 flex items-center gap-3">
          <span className="text-xs text-gray-500">
            {selectedEmployee
              ? `Selected: ${selectedEmployee.employee_code} - ${selectedEmployee.employee_name}${selectedEmployee.role ? ` (${selectedEmployee.role})` : ''}`
              : 'Selected: all employees'}
          </span>
        </div>
      </section>

      <section className="rounded-xl border border-gray-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-gray-100 px-5 py-4">
          <p className="text-sm font-semibold text-gray-900">Result</p>
          <div className="flex items-center">
            <div className="text-xs text-gray-500">
              <span className="mr-4">Rows: {totals.rowCount.toLocaleString()}</span>
              <span>Total Amount: Rs. {totals.totalAmount.toLocaleString('en-IN', { maximumFractionDigits: 2 })}</span>
            </div>
            {rows.length > 0 && (
              <button
                onClick={handleExport}
                className="ml-4 inline-flex items-center gap-2 rounded-lg bg-blue-50 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-100 transition-colors"
                title="Export data to CSV"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                </svg>
                Export
              </button>
            )}
          </div>
        </div>

        <div className="table-scroll-pane px-5 py-4">
          <table className="min-w-full border-collapse text-xs">
            <thead>
              <tr className="border-b border-gray-200 bg-gray-50 text-left text-gray-500">
                <th className="px-3 py-2 font-semibold">Date</th>
                <th className="px-3 py-2 font-semibold">Location</th>
                <th className="px-3 py-2 font-semibold">Job Card</th>
                <th className="px-3 py-2 font-semibold">SR Assigned To</th>
                <th className="px-3 py-2 font-semibold">Employee Code</th>
                <th className="px-3 py-2 font-semibold">Amount</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td className="px-3 py-3 text-gray-400" colSpan={6}>No records found for current filters.</td>
                </tr>
              ) : (
                rows.map((row, idx) => (
                  <tr key={`${row.job_card_number ?? 'row'}-${idx}`} className="border-b border-gray-100">
                    <td className="px-3 py-2 text-gray-500">
                      {row.event_time ? new Date(row.event_time).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : '-'}
                    </td>
                    <td className="px-3 py-2">{row.location ?? '-'}</td>
                    <td className="px-3 py-2">{row.job_card_number ?? '-'}</td>
                    <td className="px-3 py-2">{row.sr_assigned_to ?? '-'}</td>
                    <td className="px-3 py-2">{row.employee_code ?? '-'}</td>
                    <td className="px-3 py-2">
                      {row.amount == null ? '-' : row.amount.toLocaleString('en-IN', { maximumFractionDigits: 2 })}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}
