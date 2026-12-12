import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { REPORT_BRANCH_OPTIONS, WARRANTY_REPORT_BRANCH_OPTIONS } from '../lib/branches'
import {
  type BranchFilter,
  type DateRangeFilter,
  type DateRangePreset,
  type DateFieldType,
  getLabourKpiSummary,
  getManpowerWiseFilterOptions,
  getServiceTypeCounts,
  REPORT_LOAD_NOTICE_EVENT,
  type ReportLoadNotice,
} from '../lib/reportQueries'
import ReportFiltersPanel from './reports/components/ReportFiltersPanel'
import {
  visibleReportCategories,
  getReportById,
  getReportsByCategory,
  isCategoryId,
  isReportId,
} from './reports'
import type { ReportCategoryId } from './reports/types'
import WarrantyReportsNav from './reports/warranty/WarrantyReportsNav'

const DEFAULT_CATEGORY_ID: ReportCategoryId = 'labour-revenue'

interface HeaderStats {
  monthlyJobCards: number
  monthlyRevenue: number
  totalVasRevenue: number
  totalVasCount: number
}

const BLOCKED_SERVICE_ADVISOR_VALUES = new Set(['.', 'ankit', '., ankit', 'panwar, aakansha'])

function sanitizeServiceAdvisorOptions(values: string[]): string[] {
  return values.filter((value) => {
    const normalized = value.trim().toLowerCase()
    return normalized !== '' && !BLOCKED_SERVICE_ADVISOR_VALUES.has(normalized)
  })
}

function getTodayDateInputValue(): string {
  const now = new Date()
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export default function ReportsPage({ allowedModules }: { allowedModules: ReadonlySet<string> }) {
  const navigate = useNavigate()
  const params = useParams<{ categoryId?: string; reportId?: string }>()

  const [branch, setBranch] = useState<BranchFilter>('ALL')
  const branchOptions = useMemo<string[]>(() => [...REPORT_BRANCH_OPTIONS], [])
  const [fuelType, setFuelType] = useState<'ALL' | 'PV' | 'EV'>('ALL')

  const [datePreset, setDatePreset] = useState<DateRangePreset>('this-month')
  const [customFrom, setCustomFrom] = useState(getTodayDateInputValue)
  const [customTo, setCustomTo] = useState(getTodayDateInputValue)
  const [dateFieldType, setDateFieldType] = useState<DateFieldType>('closed_date')
  const [serviceTypeFilter, setServiceTypeFilter] = useState<string[]>([])
  const [parentProductLineFilter, setParentProductLineFilter] = useState<'ALL' | string>('ALL')
  const [serviceAdvisorFilter, setServiceAdvisorFilter] = useState<string[]>([])
  const [serviceTypeOptions, setServiceTypeOptions] = useState<string[]>([])
  const [parentProductLineOptions, setParentProductLineOptions] = useState<string[]>([])
  const [serviceAdvisorOptions, setServiceAdvisorOptions] = useState<string[]>([])
  const [headerStats, setHeaderStats] = useState<HeaderStats>({
    monthlyJobCards: 0,
    monthlyRevenue: 0,
    totalVasRevenue: 0,
    totalVasCount: 0,
  })
  const [headerStatsLoading, setHeaderStatsLoading] = useState(true)
  const [rowCapNotice, setRowCapNotice] = useState<number | null>(null)

  const categories = useMemo(() => visibleReportCategories(allowedModules), [allowedModules])
  const isHiddenCategory = isCategoryId(params.categoryId) && !categories.some((c) => c.id === params.categoryId)

  // First category this user may see (a driver coordinator may see only Drivers).
  const fallbackCategoryId: ReportCategoryId = categories.some((c) => c.id === DEFAULT_CATEGORY_ID)
    ? DEFAULT_CATEGORY_ID
    : categories[0]?.id ?? DEFAULT_CATEGORY_ID

  const resolvedCategoryId = useMemo<ReportCategoryId>(() => {
    return isCategoryId(params.categoryId) && !isHiddenCategory ? params.categoryId : fallbackCategoryId
  }, [params.categoryId, isHiddenCategory, fallbackCategoryId])

  const reportsInCategory = useMemo(
    () => getReportsByCategory(resolvedCategoryId),
    [resolvedCategoryId],
  )

  const selectedReport = useMemo(() => {
    if (!isReportId(params.reportId)) return null
    const report = getReportById(params.reportId)
    if (!report || report.categoryId !== resolvedCategoryId) return null
    return report
  }, [params.reportId, resolvedCategoryId])

  const activeReport = selectedReport ?? reportsInCategory[0] ?? null
  const isWarrantyDashboardReport = activeReport?.id === 'warranty-dashboard'

  const resetGlobalFilters = useCallback(() => {
    setBranch('ALL')
    setFuelType('ALL')
    setDatePreset('this-month')
    const today = getTodayDateInputValue()
    setCustomFrom(today)
    setCustomTo(today)
  }, [])

  const filtersPanelBranchOptions = useMemo<string[]>(
    () => (isWarrantyDashboardReport ? [...WARRANTY_REPORT_BRANCH_OPTIONS] : branchOptions),
    [isWarrantyDashboardReport, branchOptions],
  )

  // Loaders raise a notice when they stop at the row cap; show it so totals are never silently partial (ACCOUNTS-002 2.1).
  useEffect(() => {
    setRowCapNotice(null)
  }, [activeReport?.id, branch, fuelType, datePreset, customFrom, customTo, dateFieldType, serviceTypeFilter, parentProductLineFilter, serviceAdvisorFilter])
  useEffect(() => {
    const onNotice = (event: Event) => {
      const detail = (event as CustomEvent<ReportLoadNotice>).detail
      if (detail?.kind === 'row_cap') setRowCapNotice(detail.limit)
    }
    window.addEventListener(REPORT_LOAD_NOTICE_EVENT, onNotice)
    return () => window.removeEventListener(REPORT_LOAD_NOTICE_EVENT, onNotice)
  }, [])
  const [grnFolderOpen, setGrnFolderOpen] = useState(
    () => ['grn-sitapura-ev', 'grn-sitapura-pv', 'grn-ajmer-pv'].includes(params.reportId ?? '')
  )

  const isManpowerReportSelected = activeReport?.id === 'manpower-wise-labour-revenue'
  const isServiceTypeWiseReportSelected = activeReport?.id === 'service-type-labour-revenue'
  const isBranchLabourRevenueReportSelected = activeReport?.id === 'branch-labour-revenue'
  const isVasRevenueReportSelected = activeReport?.id === 'vas-revenue-report'
  const isDashboardCategorySelected = resolvedCategoryId === 'dashboard'
  const isRevenueCategorySelected = resolvedCategoryId === 'revenue'
  const shouldShowServiceTypeFilter =
    isDashboardCategorySelected ||
    isRevenueCategorySelected ||
    isManpowerReportSelected ||
    isServiceTypeWiseReportSelected ||
    isBranchLabourRevenueReportSelected ||
    isVasRevenueReportSelected
  const shouldShowManpowerWiseFilter = isManpowerReportSelected
  const shouldShowServiceAdvisorFilter = isRevenueCategorySelected

  const canApplyFuelTypeFilter =
    branch === 'Sitapura' ||
    branch === 'ALL' ||
    (resolvedCategoryId === 'warranty' && branch === 'Ajmer Road')

  const isPnlCategory = resolvedCategoryId === 'pnl'
  // Driver trips have one branch name and no fuel type or invoice/closed date.
  const isDriversCategory = resolvedCategoryId === 'drivers'

  const effectiveBranchFilter = useMemo<BranchFilter>(() => {
    // Expenses are kept per branch, not per fuel type.
    if (resolvedCategoryId === 'pnl' || resolvedCategoryId === 'drivers') return branch

    if (resolvedCategoryId === 'warranty' && fuelType !== 'ALL') {
      if (branch === 'ALL') {
        return `ALL_${fuelType}`
      }

      if (branch === 'Sitapura' || branch === 'Ajmer Road') {
        return `${branch} ${fuelType}`
      }
    }

    if (branch === 'ALL' && fuelType !== 'ALL') {
      return `ALL_${fuelType}`
    }

    if (branch === 'Sitapura' && fuelType !== 'ALL') {
      return `Sitapura ${fuelType}`
    }

    return branch
  }, [branch, fuelType, resolvedCategoryId])

  const forceInvoiceDateFilter =
    resolvedCategoryId === 'dashboard' || resolvedCategoryId === 'labour-revenue' || resolvedCategoryId === 'revenue' || isPnlCategory

  const effectiveDateFieldType = useMemo<DateFieldType>(() => {
    if (forceInvoiceDateFilter) {
      return 'invoice_date'
    }

    return dateFieldType
  }, [dateFieldType, forceInvoiceDateFilter])

  const showDateFieldTypeFilter = !forceInvoiceDateFilter && !isDriversCategory
  const isMasterDataCategory = resolvedCategoryId === 'master-data'

  const dateFilter = useMemo<DateRangeFilter>(
    () => ({
      preset: datePreset,
      customFrom,
      customTo,
      dateFieldType: effectiveDateFieldType,
    }),
    [customFrom, customTo, datePreset, effectiveDateFieldType],
  )

  const customDateError = useMemo(() => {
    if (datePreset === 'all-dates') return null
    if (datePreset !== 'custom') return null
    if (!customFrom || !customTo) return 'Select both From and To date.'
    if (customTo < customFrom) return 'To date cannot be earlier than From date.'
    return null
  }, [customFrom, customTo, datePreset])

  useEffect(() => {
    if (!isCategoryId(params.categoryId) || isHiddenCategory) {
      navigate(`/reports/${fallbackCategoryId}`, { replace: true })
      return
    }

    const firstReport = reportsInCategory[0]

    if (!params.reportId) {
      if (firstReport) {
        navigate(`/reports/${params.categoryId}/${firstReport.id}`, { replace: true })
      }
      return
    }

    if (!isReportId(params.reportId)) {
      if (firstReport) {
        navigate(`/reports/${params.categoryId}/${firstReport.id}`, { replace: true })
      }
      return
    }

    const report = getReportById(params.reportId)
    if (!report || report.categoryId !== params.categoryId) {
      if (firstReport) {
        navigate(`/reports/${params.categoryId}/${firstReport.id}`, { replace: true })
      }
    }
  }, [navigate, params.categoryId, params.reportId, reportsInCategory, isHiddenCategory, fallbackCategoryId])

  useEffect(() => {
    let active = true

    const loadHeaderStats = async () => {
      setHeaderStatsLoading(true)

      try {
        const summary = await getLabourKpiSummary(
          effectiveBranchFilter,
          dateFilter,
          shouldShowServiceTypeFilter ? serviceTypeFilter : 'ALL',
        )

        if (!active) return
        setHeaderStats(summary)
      } catch {
        if (!active) return
        setHeaderStats({
          monthlyJobCards: 0,
          monthlyRevenue: 0,
          totalVasRevenue: 0,
          totalVasCount: 0,
        })
      } finally {
        if (active) setHeaderStatsLoading(false)
      }
    }

    void loadHeaderStats()

    return () => {
      active = false
    }
  }, [
    dateFilter,
    effectiveBranchFilter,
    serviceTypeFilter,
    shouldShowServiceTypeFilter,
  ])

  useEffect(() => {
    if (branch === 'ALL') return
    if (branchOptions.includes(branch)) return
    setBranch('ALL')
  }, [branch, branchOptions])

  useEffect(() => {
    if (canApplyFuelTypeFilter) return
    if (fuelType === 'ALL') return
    setFuelType('ALL')
  }, [canApplyFuelTypeFilter, fuelType])

  useEffect(() => {
    if (!shouldShowServiceTypeFilter && !shouldShowManpowerWiseFilter && !shouldShowServiceAdvisorFilter) {
      setServiceTypeOptions([])
      setServiceTypeFilter([])
      setParentProductLineOptions([])
      setParentProductLineFilter('ALL')
      setServiceAdvisorOptions([])
      setServiceAdvisorFilter([])
      return
    }

    let active = true

    if (isManpowerReportSelected || shouldShowManpowerWiseFilter) {
      getManpowerWiseFilterOptions(effectiveBranchFilter, dateFilter)
        .then((options) => {
          if (!active) return
          setServiceTypeOptions(options.serviceTypes)
          setServiceTypeFilter((prev) => prev.filter((value) => options.serviceTypes.includes(value)))

          if (isManpowerReportSelected) {
            setParentProductLineOptions(options.parentProductLines)
            setParentProductLineFilter((prev) =>
              prev === 'ALL' || options.parentProductLines.includes(prev) ? prev : 'ALL',
            )
          } else {
            setParentProductLineOptions([])
            setParentProductLineFilter('ALL')
            const advisorOptions = sanitizeServiceAdvisorOptions(options.manpowerNames)
            setServiceAdvisorOptions(advisorOptions)
            setServiceAdvisorFilter((prev) => prev.filter((value) => advisorOptions.includes(value)))
          }
        })
        .catch(() => {
          if (!active) return
          setServiceTypeOptions([])
          setParentProductLineOptions([])
          setServiceTypeFilter([])
          setParentProductLineFilter('ALL')
          setServiceAdvisorOptions([])
          setServiceAdvisorFilter([])
        })
    } else if (shouldShowServiceAdvisorFilter) {
      Promise.all([
        getServiceTypeCounts(effectiveBranchFilter, dateFilter),
        getManpowerWiseFilterOptions(effectiveBranchFilter, dateFilter),
      ])
        .then(([counts, manpowerOptions]) => {
          if (!active) return

          const options = counts
            .map((item) => item.serviceType)
            .filter((value) => value !== 'Unknown')

          setServiceTypeOptions(options)
          setServiceTypeFilter((prev) => prev.filter((value) => options.includes(value)))

          setParentProductLineOptions([])
          setParentProductLineFilter('ALL')

          const advisorOptions = sanitizeServiceAdvisorOptions(manpowerOptions.manpowerNames)
          setServiceAdvisorOptions(advisorOptions)
          setServiceAdvisorFilter((prev) =>
            prev.filter((value) => advisorOptions.includes(value)),
          )
        })
        .catch(() => {
          if (!active) return
          setServiceTypeOptions([])
          setServiceTypeFilter([])
          setParentProductLineOptions([])
          setParentProductLineFilter('ALL')
          setServiceAdvisorOptions([])
          setServiceAdvisorFilter([])
        })
    } else {
      getServiceTypeCounts(effectiveBranchFilter, dateFilter)
        .then((counts) => {
          if (!active) return
          const options = counts
            .map((item) => item.serviceType)
            .filter((value) => value !== 'Unknown')
          setServiceTypeOptions(options)
          setServiceTypeFilter((prev) => prev.filter((value) => options.includes(value)))
          setParentProductLineOptions([])
          setParentProductLineFilter('ALL')
          setServiceAdvisorOptions([])
          setServiceAdvisorFilter([])
        })
        .catch(() => {
          if (!active) return
          setServiceTypeOptions([])
          setServiceTypeFilter([])
          setParentProductLineOptions([])
          setParentProductLineFilter('ALL')
          setServiceAdvisorOptions([])
          setServiceAdvisorFilter([])
        })
    }

    return () => {
      active = false
    }
  }, [
    dateFilter,
    effectiveBranchFilter,
    isManpowerReportSelected,
    shouldShowServiceTypeFilter,
    shouldShowManpowerWiseFilter,
    shouldShowServiceAdvisorFilter,
  ])

  // Warranty: full-page report components + explicit sub-nav (category pill bar is hidden above).
  if (resolvedCategoryId === 'warranty' && activeReport) {
    return (
      <div className="page page--warranty-reports">
        <WarrantyReportsNav activeReportId={activeReport.id} />
        <activeReport.Component
          key={activeReport.id}
          branch={effectiveBranchFilter}
          dateFilter={dateFilter}
          fuelType={fuelType}
          serviceTypeFilter={serviceTypeFilter}
          parentProductLineFilter={parentProductLineFilter}
          serviceAdvisorFilter={serviceAdvisorFilter}
        />
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-gray-50 px-6 py-8">
      <div className="mx-auto max-w-7xl space-y-6">
        {!isMasterDataCategory && (
          <div>
            <h1 className="text-xl font-semibold text-gray-900">Reports</h1>
          </div>
        )}

        {!isMasterDataCategory && !isPnlCategory && resolvedCategoryId !== 'parts' &&
          (headerStatsLoading ? (
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              {Array.from({ length: 4 }).map((_, idx) => (
                <div key={idx} className="animate-pulse bg-gray-100 rounded h-24" />
              ))}
            </div>
          ) : (
            <div className="space-y-2">
            <p className="text-xs text-gray-500">
              Headline revenue uses closed job-card amounts with an estimated 18% GST split (operational measure).
              For finance-grade invoice totals with actual GST, open Revenue Reports → Invoice Revenue (Finance basis).
            </p>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <div className="rounded-xl border border-gray-200 border-l-4 border-l-blue-500 bg-white p-4 shadow-sm">
                <p className="text-sm text-gray-600">Job Cards This Month</p>
                <p className="mt-1 text-2xl font-semibold text-gray-900">
                  {headerStats.monthlyJobCards.toLocaleString('en-IN')}
                </p>
              </div>
              <div className="rounded-xl border border-gray-200 border-l-4 border-l-green-500 bg-white p-4 shadow-sm">
                <p className="text-sm text-gray-600">Revenue This Month</p>
                <p className="mt-1 text-2xl font-semibold text-gray-900">
                  ₹{(headerStats.monthlyRevenue / 100000).toFixed(1)}L
                </p>
              </div>
              <div className="rounded-xl border border-gray-200 border-l-4 border-l-red-500 bg-white p-4 shadow-sm">
                <p className="text-sm text-gray-600">Total VAS Revenue</p>
                <p className="mt-1 text-2xl font-semibold text-gray-900">
                  ₹{(headerStats.totalVasRevenue / 100000).toFixed(1)}L
                </p>
              </div>
              <div className="rounded-xl border border-gray-200 border-l-4 border-l-amber-500 bg-white p-4 shadow-sm">
                <p className="text-sm text-gray-600">Total VAS Count</p>
                <p className="mt-1 text-2xl font-semibold text-gray-900">
                  {headerStats.totalVasCount.toLocaleString('en-IN')}
                </p>
              </div>
            </div>
            </div>
          ))}

        {!isMasterDataCategory && (
          <section className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
            <div className="mb-3 flex flex-wrap gap-2 border-b border-gray-100 pb-3">
              {categories.map((category) => {
                const isActive = resolvedCategoryId === category.id
                return (
                  <button
                    key={category.id}
                    type="button"
                    onClick={() => navigate(`/reports/${category.id}`)}
                    className={[
                      'rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                      isActive
                        ? 'bg-slate-900 text-white'
                        : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900',
                    ].join(' ')}
                  >
                    {category.label}
                  </button>
                )
              })}
            </div>

            {resolvedCategoryId === 'parts' ? (
              /* Parts: grouped pill bar with Daily Operations section */
              <div className="space-y-2">
                {/* Analytics group (no group tag) */}
                <div className="flex flex-wrap gap-2">
                  {reportsInCategory.filter(r => !r.group).map((report) => {
                    const isActive = activeReport?.id === report.id
                    return (
                      <button key={report.id} type="button"
                        onClick={() => navigate(`/reports/${resolvedCategoryId}/${report.id}`)}
                        className={['rounded-lg px-3 py-2 text-sm font-medium transition-colors', isActive ? 'bg-blue-600 text-white' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'].join(' ')}>
                        {report.label}
                      </button>
                    )
                  })}
                </div>
                {/* Daily Operations group */}
                {reportsInCategory.some(r => r.group === 'Daily Operations') && (
                  <div className="flex items-center flex-wrap gap-2">
                    <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-amber-700 ring-1 ring-amber-200">
                      <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                      Daily Operations
                    </span>
                    {reportsInCategory.filter(r => r.group === 'Daily Operations').map((report) => {
                      const isActive = activeReport?.id === report.id
                      return (
                        <button key={report.id} type="button"
                          onClick={() => navigate(`/reports/${resolvedCategoryId}/${report.id}`)}
                          className={['rounded-lg px-3 py-2 text-sm font-medium transition-colors', isActive ? 'bg-amber-600 text-white' : 'text-gray-600 hover:bg-amber-50 hover:text-amber-800'].join(' ')}>
                          {report.label}
                        </button>
                      )
                    })}
                  </div>
                )}
                {/* GRN Reports collapsible folder */}
                {reportsInCategory.some(r => r.group === 'GRN Reports') && (
                  <div className="rounded-xl border border-indigo-200 bg-indigo-50/60">
                    {/* Folder header — click to toggle */}
                    <button
                      type="button"
                      onClick={() => setGrnFolderOpen(v => !v)}
                      className="flex w-full items-center gap-2 px-3 py-2 text-sm font-semibold text-indigo-800 hover:bg-indigo-100/60 rounded-xl transition-colors"
                    >
                      <svg className={`h-3.5 w-3.5 transition-transform ${grnFolderOpen ? 'rotate-90' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                      </svg>
                      <svg className="h-4 w-4 text-indigo-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" />
                      </svg>
                      GRN Reports
                      <span className="ml-auto rounded-full bg-indigo-200 px-2 py-0.5 text-[10px] font-bold text-indigo-700">
                        {reportsInCategory.filter(r => r.group === 'GRN Reports').length}
                      </span>
                    </button>
                    {/* Folder contents */}
                    {grnFolderOpen && (
                      <div className="flex flex-wrap gap-2 border-t border-indigo-200 px-3 py-2">
                        {reportsInCategory.filter(r => r.group === 'GRN Reports').map((report) => {
                          const isActive = activeReport?.id === report.id
                          const colorClass = report.id === 'grn-sitapura-ev'
                            ? (isActive ? 'bg-emerald-600 text-white' : 'text-emerald-700 hover:bg-emerald-50')
                            : report.id === 'grn-sitapura-pv'
                              ? (isActive ? 'bg-blue-600 text-white' : 'text-blue-700 hover:bg-blue-50')
                              : (isActive ? 'bg-purple-600 text-white' : 'text-purple-700 hover:bg-purple-50')
                          return (
                            <button key={report.id} type="button"
                              onClick={() => navigate(`/reports/${resolvedCategoryId}/${report.id}`)}
                              className={['rounded-lg px-3 py-2 text-sm font-medium transition-colors', colorClass].join(' ')}>
                              {report.id === 'grn-sitapura-ev' && '🟢 '}
                              {report.id === 'grn-sitapura-pv' && '🔵 '}
                              {report.id === 'grn-ajmer-pv' && '🟣 '}
                              {report.label}
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {reportsInCategory.map((report) => {
                  const isActive = activeReport?.id === report.id
                  return (
                    <button
                      key={report.id}
                      type="button"
                      onClick={() => navigate(`/reports/${resolvedCategoryId}/${report.id}`)}
                      className={[
                        'rounded-lg px-3 py-2 text-sm font-medium transition-colors',
                        isActive
                          ? 'bg-blue-600 text-white'
                          : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900',
                      ].join(' ')}
                    >
                      {report.label}
                    </button>
                  )
                })}
              </div>
            )}
          </section>
        )}

        {!isMasterDataCategory &&
          resolvedCategoryId !== 'parts' &&
          activeReport?.id !== 'pnl-expenses' &&
          activeReport?.id !== 'pnl-setup' &&
          !isWarrantyDashboardReport && (
          <ReportFiltersPanel
            branch={branch}
            onBranchChange={setBranch}
            branchOptions={filtersPanelBranchOptions}
            branchError={null}
            showFuelTypeFilter={!isPnlCategory && !isDriversCategory}
            fuelType={fuelType}
            onFuelTypeChange={setFuelType}
            disableFuelType={!canApplyFuelTypeFilter}
            filterProfile={isWarrantyDashboardReport ? 'warranty-dashboard' : 'default'}
            onResetFilters={isWarrantyDashboardReport ? resetGlobalFilters : undefined}
            showServiceTypeFilter={shouldShowServiceTypeFilter}
            showManpowerFilters={isManpowerReportSelected}
            serviceTypeFilter={serviceTypeFilter}
            onServiceTypeFilterChange={setServiceTypeFilter}
            serviceTypeOptions={serviceTypeOptions}
            parentProductLineFilter={parentProductLineFilter}
            onParentProductLineFilterChange={setParentProductLineFilter}
            parentProductLineOptions={parentProductLineOptions}
            manpowerFilterLabel={isManpowerReportSelected ? 'Parent Product Line' : 'Manpower Wise'}
            showServiceAdvisorFilter={shouldShowServiceAdvisorFilter}
            serviceAdvisorFilter={serviceAdvisorFilter}
            onServiceAdvisorFilterChange={setServiceAdvisorFilter}
            serviceAdvisorOptions={serviceAdvisorOptions}
            datePreset={datePreset}
            onDatePresetChange={setDatePreset}
            dateFieldType={effectiveDateFieldType}
            onDateFieldTypeChange={setDateFieldType}
            showDateFieldTypeFilter={showDateFieldTypeFilter}
            customFrom={customFrom}
            onCustomFromChange={setCustomFrom}
            customTo={customTo}
            onCustomToChange={setCustomTo}
            customDateError={customDateError}
          />
        )}

        {!isMasterDataCategory && resolvedCategoryId !== 'parts' && activeReport?.id !== 'pnl-expenses' && activeReport?.id !== 'pnl-setup' && customDateError ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-700 shadow-sm">
            Fix the date range validation to view the selected report.
          </div>
        ) : (
          <>
            {rowCapNotice !== null && (
              <div className="mb-4 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
                This report loaded the maximum of {rowCapNotice.toLocaleString('en-IN')} rows. Rows beyond that were not loaded, so totals and counts may be incomplete. Narrow the period or branch and run it again.
              </div>
            )}
            {activeReport ? (
              <activeReport.Component
                branch={effectiveBranchFilter}
                dateFilter={dateFilter}
                fuelType={fuelType}
                serviceTypeFilter={serviceTypeFilter}
                parentProductLineFilter={parentProductLineFilter}
                serviceAdvisorFilter={serviceAdvisorFilter}
                resetGlobalFilters={isWarrantyDashboardReport ? resetGlobalFilters : undefined}
                globalFiltersSlot={
                  isWarrantyDashboardReport && !customDateError ? (
                    <ReportFiltersPanel
                      branch={branch}
                      onBranchChange={setBranch}
                      branchOptions={filtersPanelBranchOptions}
                      branchError={null}
                      showFuelTypeFilter={!isPnlCategory && !isDriversCategory}
                      fuelType={fuelType}
                      onFuelTypeChange={setFuelType}
                      disableFuelType={!canApplyFuelTypeFilter}
                      filterProfile="warranty-dashboard"
                      onResetFilters={resetGlobalFilters}
                      showServiceTypeFilter={shouldShowServiceTypeFilter}
                      showManpowerFilters={isManpowerReportSelected}
                      serviceTypeFilter={serviceTypeFilter}
                      onServiceTypeFilterChange={setServiceTypeFilter}
                      serviceTypeOptions={serviceTypeOptions}
                      parentProductLineFilter={parentProductLineFilter}
                      onParentProductLineFilterChange={setParentProductLineFilter}
                      parentProductLineOptions={parentProductLineOptions}
                      manpowerFilterLabel={isManpowerReportSelected ? 'Parent Product Line' : 'Manpower Wise'}
                      showServiceAdvisorFilter={shouldShowServiceAdvisorFilter}
                      serviceAdvisorFilter={serviceAdvisorFilter}
                      onServiceAdvisorFilterChange={setServiceAdvisorFilter}
                      serviceAdvisorOptions={serviceAdvisorOptions}
                      datePreset={datePreset}
                      onDatePresetChange={setDatePreset}
                      dateFieldType={effectiveDateFieldType}
                      onDateFieldTypeChange={setDateFieldType}
                      showDateFieldTypeFilter={showDateFieldTypeFilter}
                      customFrom={customFrom}
                      onCustomFromChange={setCustomFrom}
                      customTo={customTo}
                      onCustomToChange={setCustomTo}
                      customDateError={customDateError}
                    />
                  ) : undefined
                }
              />
            ) : (
              <div className="rounded-xl border border-gray-200 bg-white p-8 text-center shadow-sm">
                <p className="text-sm font-semibold text-gray-800">No reports configured for this category.</p>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
