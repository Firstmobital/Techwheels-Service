import { useCallback, useEffect, useMemo, useRef, useState, startTransition, type ReactNode } from 'react'
import { supabase } from '../../lib/supabase'
import type { DashboardFilters, DrillDownPayload } from './types'
import type { AccidentalDashboardDataset } from './data/datasetTypes'
import { emptyDataset } from './data/datasetTypes'
import { createDefaultDashboardFilters, monthToDateRange, syncReportingDate } from './data/dashboardFilters'
import { loadAccidentalDashboardDataset, type DashboardLoadProgress } from './data/loadDashboardDataset'
import { distinctValues } from './data/visitQuery'
import type { DateRange } from '../../components/DateRangeFilter'
import { DashboardBasePathContext, DashboardContext } from './dashboardContextRefs'

export function DashboardProvider({ children, basePath = '/bodyshop-dashboard' }: { children: ReactNode; basePath?: string }) {
  const [filters, setFiltersState] = useState<DashboardFilters>(() => {
    const base = createDefaultDashboardFilters()
    return { ...base, ...syncReportingDate(monthToDateRange()) }
  })
  const [drill, setDrill] = useState<DrillDownPayload | null>(null)
  const [visitDrillVisitId, setVisitDrillVisitId] = useState<string | null>(null)
  const [lastRefresh, setLastRefresh] = useState(() => new Date())
  const [scrollY, setScrollY] = useState(0)
  const [dataset, setDataset] = useState<AccidentalDashboardDataset>(emptyDataset)
  const [dataLoading, setDataLoading] = useState(true)
  const [dataError, setDataError] = useState<string | null>(null)
  const [loadProgress, setLoadProgress] = useState<DashboardLoadProgress | null>(null)
  const loadGen = useRef(0)
  const paintInteractive = useRef(false)
  const filtersRef = useRef(filters)
  filtersRef.current = filters
  const datasetRef = useRef(dataset)
  datasetRef.current = dataset

  const reload = useCallback(async (): Promise<AccidentalDashboardDataset> => {
    const gen = ++loadGen.current
    const f = filtersRef.current
    paintInteractive.current = false
    setDataLoading(true)
    setDataError(null)
    setLoadProgress({ phase: 'repair-cards', detail: 'Loading…' })
    try {
      const next = await loadAccidentalDashboardDataset({
        filters: f,
        isCancelled: () => gen !== loadGen.current,
        onProgress: (p) => {
          if (gen !== loadGen.current) return
          setLoadProgress(p)
        },
        onPartial: (partial) => {
          if (gen !== loadGen.current) return
          const apply = () => {
            setDataset(partial)
            datasetRef.current = partial
          }
          if (paintInteractive.current) startTransition(apply)
          else apply()
          const interactive =
            partial.repairCards.length > 0
            && partial.assignmentMaps
            && (partial.visits.length > 0 || partial.repairCards.length > 0)
          if (interactive) {
            paintInteractive.current = true
            setDataLoading(false)
            setLastRefresh(partial.loadedAt)
          }
        },
      })
      if (gen !== loadGen.current) return datasetRef.current
      setDataset(next)
      datasetRef.current = next
      setLastRefresh(next.loadedAt)
      setLoadProgress({ phase: 'done', detail: 'Live' })
      return next
    } catch (e) {
      if (gen !== loadGen.current) return datasetRef.current
      setDataError(e instanceof Error ? e.message : 'Failed to load dashboard data')
      return emptyDataset()
    } finally {
      if (gen === loadGen.current) setDataLoading(false)
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  // 360° extras (parts, attendance, invoice split, feedback) are fetched per period: reload when it changes.
  const periodKey = `${filters.dateRange.from ?? ''}|${filters.dateRange.to ?? ''}`
  const lastPeriodKey = useRef(periodKey)
  useEffect(() => {
    if (lastPeriodKey.current === periodKey) return
    lastPeriodKey.current = periodKey
    void reload()
  }, [periodKey, reload])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const schedule = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => void reload(), 12_000)
    }
    const channel = supabase
      .channel('accidental-dashboard-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'bodyshop_repair_cards' }, schedule)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'bodyshop_assignments' }, schedule)
      .subscribe()
    return () => {
      if (timer) clearTimeout(timer)
      void supabase.removeChannel(channel)
    }
  }, [reload])

  const setFilters = useCallback((patch: Partial<DashboardFilters>) => {
    setFiltersState((prev) => ({ ...prev, ...patch }))
  }, [])

  const setDateRange = useCallback((range: DateRange) => {
    setFiltersState((prev) => ({ ...prev, ...syncReportingDate(range) }))
  }, [])

  const filterOptions = useMemo(() => distinctValues(dataset), [dataset])

  const filterChips = useMemo(() => {
    const chips: { key: keyof DashboardFilters | 'dateRange'; label: string; value: string }[] = []
    const { from, to } = filters.dateRange
    if (from || to) {
      chips.push({ key: 'dateRange', label: 'Period', value: `${from || '…'} → ${to || '…'}` })
    }
    if (filters.branch !== 'all') chips.push({ key: 'branch', label: 'Branch', value: filters.branch })
    if (filters.status !== 'all') chips.push({ key: 'status', label: 'Status', value: filters.status })
    if (filters.insurer !== 'ALL') chips.push({ key: 'insurer', label: 'Insurer', value: filters.insurer })
    if (filters.advisor !== 'ALL') {
      const advisorLabel = filterOptions.advisors.find((a) => a.value === filters.advisor)?.label ?? filters.advisor
      chips.push({ key: 'advisor', label: 'Advisor', value: advisorLabel })
    }
    if (filters.search.trim()) chips.push({ key: 'search', label: 'Search', value: filters.search.trim() })
    return chips
  }, [filters, filterOptions.advisors])

  const removeChip = useCallback((key: keyof DashboardFilters | 'dateRange') => {
    if (key === 'dateRange') setDateRange(createDefaultDashboardFilters().dateRange)
    else if (key === 'branch') setFilters({ branch: 'all' })
    else if (key === 'status') setFilters({ status: 'all' })
    else if (key === 'insurer' || key === 'advisor') setFilters({ [key]: 'ALL' })
    else if (key === 'search') setFilters({ search: '' })
  }, [setFilters, setDateRange])

  const openDrill = useCallback((payload: DrillDownPayload) => {
    setScrollY(window.scrollY)
    setDrill(payload)
    setVisitDrillVisitId(null)
  }, [])

  const closeDrill = useCallback(() => {
    setDrill(null)
    setVisitDrillVisitId(null)
    requestAnimationFrame(() => window.scrollTo(0, scrollY))
  }, [scrollY])

  const openVisit = useCallback((visitId: string) => {
    setVisitDrillVisitId(visitId)
  }, [])

  const refresh = useCallback(() => {
    void reload()
  }, [reload])

  const value = useMemo(
    () => ({
      filters,
      setFilters,
      setDateRange,
      filterChips,
      removeChip,
      drill,
      openDrill,
      closeDrill,
      visitDrillVisitId,
      openVisit,
      lastRefresh,
      refresh,
      reloadDataset: reload,
      scrollY,
      setScrollY,
      dataset,
      dataLoading,
      dataError,
      loadProgress,
      filterOptions,
    }),
    [filters, setFilters, setDateRange, filterChips, removeChip, drill, openDrill, closeDrill, visitDrillVisitId, openVisit, lastRefresh, refresh, reload, scrollY, dataset, dataLoading, dataError, loadProgress, filterOptions],
  )

  return (
    <DashboardBasePathContext.Provider value={basePath}>
      <DashboardContext.Provider value={value}>{children}</DashboardContext.Provider>
    </DashboardBasePathContext.Provider>
  )
}