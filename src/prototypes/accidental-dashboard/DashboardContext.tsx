import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import type { DashboardFilters, DrillDownPayload } from './types'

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
}

const defaultFilters: DashboardFilters = {
  reportingDate: '2026-12-03',
  period: 'today',
  workshop: 'ALL',
  insurer: 'ALL',
  advisor: 'ALL',
  search: '',
}

const DashboardContext = createContext<DashboardContextValue | null>(null)

const DashboardBasePathContext = createContext<string>('/prototype/accidental-dashboard')

export function useDashboardBasePath(): string {
  return useContext(DashboardBasePathContext)
}

export function DashboardProvider({ children, basePath = '/prototype/accidental-dashboard' }: { children: ReactNode; basePath?: string }) {
  const [filters, setFiltersState] = useState<DashboardFilters>(defaultFilters)
  const [drill, setDrill] = useState<DrillDownPayload | null>(null)
  const [visitDrillVisitId, setVisitDrillVisitId] = useState<string | null>(null)
  const [lastRefresh, setLastRefresh] = useState(() => new Date())
  const [scrollY, setScrollY] = useState(0)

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

  const refresh = useCallback(() => setLastRefresh(new Date()), [])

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
    }),
    [filters, setFilters, filterChips, removeChip, drill, openDrill, closeDrill, visitDrillVisitId, openVisit, lastRefresh, refresh, scrollY],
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