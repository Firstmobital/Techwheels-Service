import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { supabase } from '../../lib/supabase'
import type { DashboardFilters, DrillDownPayload } from './types'
import type { AccidentalDashboardDataset } from './data/datasetTypes'
import { emptyDataset } from './data/datasetTypes'
import { loadAccidentalDashboardDataset } from './data/loadDashboardDataset'
import { todayIstYmd } from './data/timeUtils'
import { distinctValues } from './data/visitQuery'

type DashboardContextValue = {
  filters: DashboardFilters
  setFilters: (patch: Partial<DashboardFilters>) => void
  filterChips: { key: keyof DashboardFilters; label: string; value: string }[]
  removeChip: (key: keyof DashboardFilters) => void
  drill: DrillDownPayload | null
  openDrill: (payload: DrillDownPayload) => void
  closeDrill: () => void
  visitDrillVisitId: string | null
  openVisit: (visitId: string) => void
  lastRefresh: Date
  refresh: () => void
  scrollY: number
  setScrollY: (y: number) => void
  dataset: AccidentalDashboardDataset
  dataLoading: boolean
  dataError: string | null
  filterOptions: { advisors: string[]; insurers: string[]; workshops: string[] }
}

const defaultFilters: DashboardFilters = {
  reportingDate: todayIstYmd(),
  period: 'mtd',
  workshop: 'ALL',
  insurer: 'ALL',
  advisor: 'ALL',
  search: '',
}

const DashboardContext = createContext<DashboardContextValue | null>(null)

const DashboardBasePathContext = createContext<string>('/bodyshop-dashboard')

export function useDashboardBasePath(): string {
  return useContext(DashboardBasePathContext)
}

export function DashboardProvider({ children, basePath = '/bodyshop-dashboard' }: { children: ReactNode; basePath?: string }) {
  const [filters, setFiltersState] = useState<DashboardFilters>(defaultFilters)
  const [drill, setDrill] = useState<DrillDownPayload | null>(null)
  const [visitDrillVisitId, setVisitDrillVisitId] = useState<string | null>(null)
  const [lastRefresh, setLastRefresh] = useState(() => new Date())
  const [scrollY, setScrollY] = useState(0)
  const [dataset, setDataset] = useState<AccidentalDashboardDataset>(emptyDataset)
  const [dataLoading, setDataLoading] = useState(true)
  const [dataError, setDataError] = useState<string | null>(null)
  const loadGen = useRef(0)

  const reload = useCallback(async () => {
    const gen = ++loadGen.current
    setDataLoading(true)
    setDataError(null)
    try {
      const next = await loadAccidentalDashboardDataset()
      if (gen !== loadGen.current) return
      setDataset(next)
      setLastRefresh(next.loadedAt)
    } catch (e) {
      if (gen !== loadGen.current) return
      setDataError(e instanceof Error ? e.message : 'Failed to load dashboard data')
    } finally {
      if (gen === loadGen.current) setDataLoading(false)
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const schedule = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => void reload(), 1200)
    }
    const channel = supabase
      .channel('accidental-dashboard-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'bodyshop_repair_cards' }, schedule)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'bodyshop_assignments' }, schedule)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'bodyshop_settlements' }, schedule)
      .subscribe()
    return () => {
      if (timer) clearTimeout(timer)
      void supabase.removeChannel(channel)
    }
  }, [reload])

  const setFilters = useCallback((patch: Partial<DashboardFilters>) => {
    setFiltersState((prev) => ({ ...prev, ...patch }))
  }, [])

  const filterChips = useMemo(() => {
    const chips: { key: keyof DashboardFilters; label: string; value: string }[] = []
    if (filters.workshop !== 'ALL') chips.push({ key: 'workshop', label: 'Workshop', value: filters.workshop })
    if (filters.insurer !== 'ALL') chips.push({ key: 'insurer', label: 'Insurer', value: filters.insurer })
    if (filters.advisor !== 'ALL') chips.push({ key: 'advisor', label: 'Advisor', value: filters.advisor })
    if (filters.search.trim()) chips.push({ key: 'search', label: 'Search', value: filters.search.trim() })
    return chips
  }, [filters])

  const removeChip = useCallback((key: keyof DashboardFilters) => {
    if (key === 'workshop' || key === 'insurer' || key === 'advisor') setFilters({ [key]: 'ALL' })
    if (key === 'search') setFilters({ search: '' })
  }, [setFilters])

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

  const filterOptions = useMemo(() => distinctValues(dataset), [dataset])

  const value = useMemo(
    () => ({
      filters,
      setFilters,
      filterChips,
      removeChip,
      drill,
      openDrill,
      closeDrill,
      visitDrillVisitId,
      openVisit,
      lastRefresh,
      refresh,
      scrollY,
      setScrollY,
      dataset,
      dataLoading,
      dataError,
      filterOptions,
    }),
    [filters, setFilters, filterChips, removeChip, drill, openDrill, closeDrill, visitDrillVisitId, openVisit, lastRefresh, refresh, scrollY, dataset, dataLoading, dataError, filterOptions],
  )

  return (
    <DashboardBasePathContext.Provider value={basePath}>
      <DashboardContext.Provider value={value}>{children}</DashboardContext.Provider>
    </DashboardBasePathContext.Provider>
  )
}

export function useDashboard(): DashboardContextValue {
  const ctx = useContext(DashboardContext)
  if (!ctx) throw new Error('useDashboard must be used within DashboardProvider')
  return ctx
}