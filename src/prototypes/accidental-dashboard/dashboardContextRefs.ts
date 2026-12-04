import { createContext } from 'react'
import type { DashboardFilters, DrillDownPayload } from './types'
import type { AccidentalDashboardDataset } from './data/datasetTypes'
import type { DashboardLoadProgress } from './data/loadDashboardDataset'

export type DashboardContextValue = {
  filters: DashboardFilters
  setFilters: (patch: Partial<DashboardFilters>) => void
  setDateRange: (range: import('../../components/DateRangeFilter').DateRange) => void
  filterChips: { key: keyof DashboardFilters | 'dateRange'; label: string; value: string }[]
  removeChip: (key: keyof DashboardFilters | 'dateRange') => void
  drill: DrillDownPayload | null
  openDrill: (payload: DrillDownPayload) => void
  closeDrill: () => void
  visitDrillVisitId: string | null
  openVisit: (visitId: string) => void
  lastRefresh: Date
  refresh: () => void
  reloadDataset: () => Promise<AccidentalDashboardDataset>
  scrollY: number
  setScrollY: (y: number) => void
  dataset: AccidentalDashboardDataset
  dataLoading: boolean
  dataError: string | null
  loadProgress: DashboardLoadProgress | null
  filterOptions: { advisors: { value: string; label: string }[]; insurers: string[]; workshops: string[] }
}

export const DashboardContext = createContext<DashboardContextValue | null>(null)
export const DashboardBasePathContext = createContext<string>('/bodyshop-dashboard')