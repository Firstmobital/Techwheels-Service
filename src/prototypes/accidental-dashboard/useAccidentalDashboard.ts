import { useContext } from 'react'
import { DashboardBasePathContext, DashboardContext, type DashboardContextValue } from './dashboardContextRefs'

export function useDashboardBasePath(): string {
  return useContext(DashboardBasePathContext)
}

export function useDashboard(): DashboardContextValue {
  const ctx = useContext(DashboardContext)
  if (!ctx) throw new Error('useDashboard must be used within DashboardProvider')
  return ctx
}