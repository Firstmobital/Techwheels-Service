import { useEffect, useMemo, useState } from 'react'
import { getDateRangeBounds } from '../../../lib/reportQueries'
import { applyBranchFilterToQuery } from '../../../lib/branches'
import { exportToCSV, generateExportFilename } from '../../../lib/exportUtils'
import { supabase } from '../../../lib/supabase'
import { buildEmployeeLookupIndex, resolveEmployeeForSr, type EmployeeRecord } from '../../../lib/employeeMatcher'
import type { ReportViewProps } from '../types'

type EmployeeMasterRecord = EmployeeRecord & { fuel_type: string | null }

interface ServiceInvoiceOrderRow {
  branch: string | null
  job_card_number: string | null
  status: string | null
  invoiced: string | null
  sr_type: string | null
  created_date_time: string | null
  closed_date_time: string | null
  sr_assigned_to: string | null
  sr_assigned_to_name: string | null
  employee_location?: string | null
  employee_fuel_type?: string | null
  account: string | null
}

type KPIType = 'cancelled' | 'closed-not-invoiced' | 'open' | null
type ServiceTypeFilter = 'ALL' | 'ACCIDENT' | 'PDI' | 'MECHANICAL'

const QUERY_PAGE_SIZE = 1000

function isTruthyInvoiceValue(value: string | null): boolean {
  if (!value) return false
  const normalized = value.trim().toLowerCase()
  return ['yes', 'y', 'true', '1', 'invoiced', 'done'].includes(normalized)
}

function normalizeStatus(value: string | null): string {
  return String(value ?? '').trim().toLowerCase()
}

function isCancelledStatus(value: string | null): boolean {
  const status = normalizeStatus(value)
  return status.includes('cancel')
}

function isClosedStatus(value: string | null): boolean {
  const status = normalizeStatus(value)
  return status.includes('close')
}

function isOpenStatus(value: string | null): boolean {
  const status = normalizeStatus(value)
  if (!status) return false
  if (status.includes('cancel')) return false
  if (status.includes('close')) return false
  return status.includes('open')
}

function getKpiBucket(row: ServiceInvoiceOrderRow): 'cancelled' | 'closed-not-invoiced' | 'open' {
  const invoiced = isTruthyInvoiceValue(row.invoiced)
  const isCancelled = isCancelledStatus(row.status)
  const isClosed = isClosedStatus(row.status)

  if (isCancelled) return 'cancelled'
  if (isClosed && !invoiced) return 'closed-not-invoiced'
  return 'open'
}

function normalizeServiceTypeBucket(value: string | null): Exclude<ServiceTypeFilter, 'ALL'> {
  const normalized = String(value ?? '').trim().toLowerCase()
  if (normalized.includes('accident')) return 'ACCIDENT'
  if (normalized.includes('pdi')) return 'PDI'
  return 'MECHANICAL'
}

function formatDateTime(dateString: string | null): string {
  if (!dateString) return '—'
  try {
    const date = new Date(dateString)
    return date.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }) + ' ' + date.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })
  } catch {
    return dateString
  }
}

function parseFuelSelectionFromBranch(branch: string): 'PV' | 'EV' | null {
  const normalized = String(branch ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
  if (normalized === 'sitapura pv') return 'PV'
  if (normalized === 'sitapura ev') return 'EV'
  if (normalized === 'all_pv') return 'PV'
  if (normalized === 'all_ev') return 'EV'
  if (normalized === 'ajmer road pv') return 'PV'
  if (normalized === 'ajmer road ev') return 'EV'
  return null
}

function getFuelScopedBranch(branch: string): string {
  const normalized = String(branch ?? '').trim().toLowerCase().replace(/\s+/g, ' ')

  if (normalized.startsWith('sitapura')) return 'Sitapura'
  if (normalized.startsWith('ajmer road')) return 'Ajmer Road'

  return 'ALL'
}

function parseBranchSelectionFromFilter(branch: string): string {
  const normalized = String(branch ?? '').trim().toLowerCase().replace(/\s+/g, ' ')

  if (normalized === 'all' || normalized === 'all branches' || normalized === 'all_pv' || normalized === 'all_ev') {
    return 'ALL'
  }

  if (normalized === 'sitapura' || normalized === 'sitapura pv' || normalized === 'sitapura ev' || normalized === 'sitapura (pv+ev)') {
    return 'Sitapura'
  }

  if (normalized === 'ajmer road' || normalized === 'ajmer road pv' || normalized === 'ajmer road ev' || normalized === 'ajmer road (pv+ev)') {
    return 'Ajmer Road'
  }

  if (normalized === 'tonk') {
    return 'Tonk'
  }

  if (normalized === 'shahpura') {
    return 'Shahpura'
  }

  return branch
}

function normalizeFuelBucket(rawFuel: unknown): 'PV' | 'EV' | null {
  const normalized = String(rawFuel ?? '').trim().toLowerCase()
  if (!normalized) return null

  if (normalized === 'ev' || normalized.includes('electric')) {
    return 'EV'
  }

  if (
    normalized === 'pv' ||
    normalized.includes('petrol') ||
    normalized.includes('diesel') ||
    normalized.includes('cng') ||
    normalized.includes('hybrid') ||
    normalized.includes('lpg')
  ) {
    return 'PV'
  }

  return null
}

function normalizeJobCardNumber(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null

  const normalized = String(raw).trim().replace(/\s+/g, ' ').toUpperCase()
  if (!normalized) return null

  const withoutDecimalSuffix = normalized.replace(/\.0+$/, '')
  return withoutDecimalSuffix || null
}

function parseTime(value: string | null): number {
  if (!value) return Number.NaN
  const parsed = new Date(value).getTime()
  return Number.isNaN(parsed) ? Number.NaN : parsed
}

function getRowRecency(row: ServiceInvoiceOrderRow): number {
  const createdAt = parseTime(row.created_date_time)
  const closedAt = parseTime(row.closed_date_time)

  if (!Number.isNaN(createdAt) && !Number.isNaN(closedAt)) {
    return Math.max(createdAt, closedAt)
  }

  if (!Number.isNaN(closedAt)) return closedAt
  if (!Number.isNaN(createdAt)) return createdAt
  return Number.NEGATIVE_INFINITY
}

function dedupeRowsByJobCard(rows: ServiceInvoiceOrderRow[]): ServiceInvoiceOrderRow[] {
  const deduped = new Map<string, ServiceInvoiceOrderRow>()
  const noJobCardRows: ServiceInvoiceOrderRow[] = []

  for (const row of rows) {
    const jobCard = normalizeJobCardNumber(row.job_card_number)
    const branchKey = String(row.branch ?? '').trim().toUpperCase()

    if (!jobCard) {
      noJobCardRows.push(row)
      continue
    }

    const key = `${branchKey}::${jobCard}`
    const existing = deduped.get(key)

    if (!existing) {
      deduped.set(key, row)
      continue
    }

    if (getRowRecency(row) >= getRowRecency(existing)) {
      deduped.set(key, row)
    }
  }

  return [...deduped.values(), ...noJobCardRows]
}

export default function JobCardDetailsReport({ branch, dateFilter }: ReportViewProps) {
  const [rows, setRows] = useState<ServiceInvoiceOrderRow[]>([])
  const [openRows, setOpenRows] = useState<ServiceInvoiceOrderRow[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedKPI, setSelectedKPI] = useState<KPIType>(null)
  const [serviceTypeFilter, setServiceTypeFilter] = useState<ServiceTypeFilter>('ALL')
  const [employees, setEmployees] = useState<EmployeeMasterRecord[]>([])

  // Fetch employees once on mount
  useEffect(() => {
    const fetchEmployees = async () => {
      try {
        const { data, error: empError } = await supabase
          .from('employee_master')
          .select('employee_code, employee_name, location, department, role, fuel_type')
          .limit(5000)

        if (empError) throw new Error(empError.message)
        setEmployees((data as EmployeeMasterRecord[]) ?? [])
      } catch (err) {
        console.error('Failed to fetch employees:', err)
        setEmployees([])
      }
    }

    void fetchEmployees()
  }, [])

  // Build employee lookup index
  const employeeIndex = useMemo(() => buildEmployeeLookupIndex(employees), [employees])
  const employeeMasterByCode = useMemo(() => {
    const byCode = new Map<string, EmployeeMasterRecord>()
    for (const employee of employees) {
      const code = String(employee.employee_code ?? '').trim().toUpperCase()
      if (!code) continue
      byCode.set(code, employee)
    }
    return byCode
  }, [employees])

  useEffect(() => {
    let cancelled = false

    const run = async () => {
      setLoading(true)
      setError(null)

      try {
        const bounds = getDateRangeBounds(dateFilter)
        const fuelSelection = parseFuelSelectionFromBranch(branch)
        const branchSelection = parseBranchSelectionFromFilter(branch)
        const queryBranch = fuelSelection ? getFuelScopedBranch(branch) : branchSelection

        let from = 0
        const allRows: ServiceInvoiceOrderRow[] = []

        while (true) {
          let query = supabase
            .from('service_invoice_order_data')
            .select('branch, job_card_number, status, invoiced, sr_type, created_date_time, closed_date_time, sr_assigned_to, account')
            .order('created_date_time', { ascending: false })
            .range(from, from + QUERY_PAGE_SIZE - 1)

          query = applyBranchFilterToQuery(query, queryBranch)

          if (bounds) {
            query = query.gte('created_date_time', bounds.from).lt('created_date_time', bounds.toExclusive)
          }

          const { data, error: fetchError } = await query
          if (fetchError) throw new Error(fetchError.message)

          const batch = (data as ServiceInvoiceOrderRow[] | null) ?? []
          allRows.push(...batch)

          if (batch.length < QUERY_PAGE_SIZE) {
            break
          }

          from += QUERY_PAGE_SIZE
        }

        // Map sr_assigned_to with employee names and fuel buckets from employee_master
        let mappedRows = allRows.map((row) => {
          const matchResult = resolveEmployeeForSr(row.sr_assigned_to, employeeIndex)
          const matchedEmployee = matchResult.employeeCode
            ? employeeMasterByCode.get(matchResult.employeeCode.trim().toUpperCase())
            : undefined

          return {
            ...row,
            sr_assigned_to_name: matchedEmployee?.employee_name ?? row.sr_assigned_to,
            employee_location: matchedEmployee?.location ?? null,
            employee_fuel_type: matchedEmployee?.fuel_type ?? null,
          }
        })

        // Apply fuel filter AFTER merge using employee_master fuel_type
        if (fuelSelection) {
          mappedRows = mappedRows.filter((row) => {
            const employeeFuelBucket = normalizeFuelBucket(row.employee_fuel_type)
            return employeeFuelBucket === fuelSelection
          })
        }

        const uniqueRows = dedupeRowsByJobCard(mappedRows)
        const uniqueOpenRows = uniqueRows.filter((row) => {
          const normalizedJobCard = normalizeJobCardNumber(row.job_card_number)
          if (!normalizedJobCard) return false
          return isOpenStatus(row.status)
        })

        if (!cancelled) {
          setRows(uniqueRows)
          setOpenRows(uniqueOpenRows)
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load report.')
          setRows([])
          setOpenRows([])
        }
      } finally {
        if (!cancelled) {
          setLoading(false)
        }
      }
    }

    void run()

    return () => {
      cancelled = true
    }
  }, [branch, dateFilter, employeeIndex, employeeMasterByCode])

  const summary = useMemo(() => {
    const serviceTypeFilteredRows = serviceTypeFilter === 'ALL'
      ? rows
      : rows.filter((row) => normalizeServiceTypeBucket(row.sr_type) === serviceTypeFilter)
    const serviceTypeFilteredOpenRows = serviceTypeFilter === 'ALL'
      ? openRows
      : openRows.filter((row) => normalizeServiceTypeBucket(row.sr_type) === serviceTypeFilter)

    let cancelledCount = 0
    let closedNotInvoicedCount = 0
    let _openCount = 0

    for (const row of serviceTypeFilteredRows) {
      const invoiced = isTruthyInvoiceValue(row.invoiced)
      const isCancelled = isCancelledStatus(row.status)
      const isClosed = isClosedStatus(row.status)

      if (isCancelled) {
        cancelledCount += 1
      }
      else if (isClosed && !invoiced) {
        closedNotInvoicedCount += 1
      }
      else {
        _openCount += 1
      }
    }

    return {
      cancelledCount,
      closedNotInvoicedCount,
      openCount: serviceTypeFilteredOpenRows.length,
    }
  }, [rows, openRows, serviceTypeFilter])

  const serviceTypeFilteredRows = useMemo(() => {
    if (serviceTypeFilter === 'ALL') return rows
    return rows.filter((row) => normalizeServiceTypeBucket(row.sr_type) === serviceTypeFilter)
  }, [rows, serviceTypeFilter])

  const serviceTypeFilteredOpenRows = useMemo(() => {
    if (serviceTypeFilter === 'ALL') return openRows
    return openRows.filter((row) => normalizeServiceTypeBucket(row.sr_type) === serviceTypeFilter)
  }, [openRows, serviceTypeFilter])

  const filteredRows = useMemo(() => {
    if (!selectedKPI) return []

    return serviceTypeFilteredRows.filter((row) => {
      const invoiced = isTruthyInvoiceValue(row.invoiced)
      const isCancelled = isCancelledStatus(row.status)
      const isClosed = isClosedStatus(row.status)

      if (selectedKPI === 'cancelled') {
        return isCancelled
      } else if (selectedKPI === 'closed-not-invoiced') {
        return isClosed && !invoiced
      } else if (selectedKPI === 'open') {
        return !isCancelled && !isClosed
      }
      return false
    })
  }, [serviceTypeFilteredRows, selectedKPI])

  const resolvedFilteredRows = useMemo(() => {
    if (selectedKPI === 'open') return serviceTypeFilteredOpenRows
    return filteredRows
  }, [filteredRows, serviceTypeFilteredOpenRows, selectedKPI])

  const previewRows = useMemo(() => resolvedFilteredRows.slice(0, 100), [resolvedFilteredRows])

  const selectedKpiLabel = useMemo(() => {
    if (selectedKPI === 'cancelled') return 'Cancelled Job Cards'
    if (selectedKPI === 'closed-not-invoiced') return 'JC Closed But Not Invoiced'
    if (selectedKPI === 'open') return 'Open Job Cards'
    return 'Job Cards'
  }, [selectedKPI])

  const handleExport = () => {
    const exportSourceRows = selectedKPI
      ? (selectedKPI === 'open' ? serviceTypeFilteredOpenRows : filteredRows)
      : serviceTypeFilteredRows
    if (exportSourceRows.length === 0) return

    const exportData = exportSourceRows.map((row) => ({
      kpiBucket: getKpiBucket(row),
      branch: row.branch ?? '',
      jobCardNumber: row.job_card_number ?? '',
      status: row.status ?? '',
      serviceType: row.sr_type ?? '',
      serviceAdvisorName: row.sr_assigned_to_name ?? '',
      serviceAdvisorCode: row.sr_assigned_to ?? '',
      createdDateTime: row.created_date_time ?? '',
      closedDateTime: row.closed_date_time ?? '',
      invoiced: row.invoiced ?? '',
      account: row.account ?? '',
    }))

    const filename = generateExportFilename(`job-card-details-${selectedKPI ?? 'all'}`)
    exportToCSV(exportData, filename)
  }

  return (
    <div className="space-y-4">
      {error && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}

      <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-gray-900">Job Card Details</h2>
            <p className="mt-1 text-sm text-gray-600">Source: service_invoice_order_data</p>
          </div>
          <div className="flex items-center gap-2">
            <label className="text-sm text-gray-600">
              <span className="mr-2">Service Type:</span>
              <select
                value={serviceTypeFilter}
                onChange={(event) => setServiceTypeFilter(event.target.value as ServiceTypeFilter)}
                className="rounded-md border border-gray-300 bg-white px-2 py-1 text-sm text-gray-700 focus:border-blue-500 focus:outline-none"
              >
                <option value="ALL">All</option>
                <option value="ACCIDENT">Accident</option>
                <option value="PDI">PDI</option>
                <option value="MECHANICAL">Mechanical (All Other)</option>
              </select>
            </label>
            {(selectedKPI ? resolvedFilteredRows.length > 0 : serviceTypeFilteredRows.length > 0) && (
              <button
                onClick={handleExport}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-50 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-100 transition-colors"
                title={selectedKPI ? `Export ${selectedKpiLabel} to CSV` : 'Export all Job Card Details to CSV'}
              >
                <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                </svg>
                Export
              </button>
            )}
            {loading && <span className="text-sm text-gray-500">Loading...</span>}
          </div>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <button
            onClick={() => setSelectedKPI('cancelled')}
            className={`cursor-pointer rounded-lg border transition-all ${
              selectedKPI === 'cancelled'
                ? 'border-orange-500 bg-orange-50 ring-2 ring-orange-300'
                : 'border-gray-200 bg-gradient-to-br from-orange-50 to-orange-100 hover:shadow-md'
            } p-4`}
          >
            <p className="text-xs font-medium uppercase tracking-wide text-orange-600">Cancelled JC</p>
            <p className="mt-2 text-2xl font-bold text-orange-900">{summary.cancelledCount.toLocaleString('en-IN')}</p>
          </button>

          <button
            onClick={() => setSelectedKPI('closed-not-invoiced')}
            className={`cursor-pointer rounded-lg border transition-all ${
              selectedKPI === 'closed-not-invoiced'
                ? 'border-amber-500 bg-amber-50 ring-2 ring-amber-300'
                : 'border-gray-200 bg-gradient-to-br from-amber-50 to-amber-100 hover:shadow-md'
            } p-4`}
          >
            <p className="text-xs font-medium uppercase tracking-wide text-amber-600">JC Closed But Not Invoiced</p>
            <p className="mt-2 text-2xl font-bold text-amber-900">{summary.closedNotInvoicedCount.toLocaleString('en-IN')}</p>
          </button>

          <button
            onClick={() => setSelectedKPI('open')}
            className={`cursor-pointer rounded-lg border transition-all ${
              selectedKPI === 'open' ? 'border-blue-500 bg-blue-50 ring-2 ring-blue-300' : 'border-gray-200 bg-gradient-to-br from-blue-50 to-blue-100 hover:shadow-md'
            } p-4`}
          >
            <p className="text-xs font-medium uppercase tracking-wide text-blue-600">JC Open</p>
            <p className="mt-2 text-2xl font-bold text-blue-900">{summary.openCount.toLocaleString('en-IN')}</p>
          </button>
        </div>
      </section>

      {selectedKPI && (
        <section className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
          <div className="border-b border-gray-200 bg-gray-50 px-5 py-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-semibold text-gray-900">{selectedKpiLabel}</h3>
                <p className="mt-1 text-sm text-gray-600">
                  Showing {previewRows.length} of {resolvedFilteredRows.length} records
                </p>
              </div>
              {resolvedFilteredRows.length > 0 && (
                <button
                  onClick={handleExport}
                  className="inline-flex items-center gap-2 rounded-lg bg-blue-50 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-100 transition-colors"
                  title={`Export ${selectedKpiLabel} to CSV`}
                >
                  <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                  </svg>
                  Export
                </button>
              )}
            </div>
          </div>

          <div className="table-scroll-pane">
            <table className="min-w-full text-left text-sm">
              <thead className="bg-gray-50 text-gray-600">
                <tr>
                  <th className="px-4 py-3 font-medium">Branch</th>
                  <th className="px-4 py-3 font-medium">Job Card #</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Service Type</th>
                  <th className="px-4 py-3 font-medium">Service Advisor</th>
                  <th className="px-4 py-3 font-medium">Created Date</th>
                  <th className="px-4 py-3 font-medium">Account</th>
                </tr>
              </thead>
              <tbody>
                {previewRows.length > 0 ? (
                  previewRows.map((row, index) => (
                    <tr key={`${row.job_card_number ?? 'row'}-${index}`} className="border-t border-gray-100 hover:bg-gray-50">
                      <td className="px-4 py-3 text-gray-700">{row.branch ?? '—'}</td>
                      <td className="px-4 py-3 font-medium text-gray-900">{row.job_card_number ?? '—'}</td>
                      <td className="px-4 py-3 text-gray-700">{row.status ?? '—'}</td>
                      <td className="px-4 py-3 text-gray-700">{row.sr_type ?? '—'}</td>
                      <td className="px-4 py-3 text-gray-700">
                        <div className="text-gray-900 font-medium">{row.sr_assigned_to_name ?? '—'}</div>
                        <div className="text-[11px] text-gray-500">{row.sr_assigned_to ?? '—'}</div>
                      </td>
                      <td className="px-4 py-3 text-gray-700">{formatDateTime(row.created_date_time)}</td>
                      <td className="px-4 py-3 text-gray-700">{row.account ?? '—'}</td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={7} className="px-4 py-6 text-center text-gray-500">
                      {loading ? 'Loading records...' : 'No records found.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  )
}
