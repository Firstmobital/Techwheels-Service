import { useState } from 'react'
import DateRangeFilter from '../../../components/DateRangeFilter'
import { ExecutiveDashboardPage } from '../pages/ExecutiveDashboardPage'
import { useDashboard } from '../DashboardContext'
import { formatLastUpdated } from '../data/aggregates'
import { DrillDetailDrawer } from './DrillDetailDrawer'
import type { DashboardStatusFilter } from '../types'
import { IconDownload } from './DashboardToolbarIcons'
import '../accidental-dashboard.css'

export function DashboardLayout() {
  const {
    filters,
    setFilters,
    setDateRange,
    filterChips,
    removeChip,
    refresh,
    lastRefresh,
    dataLoading,
    dataError,
    loadProgress,
    filterOptions,
  } = useDashboard()
  const [dlOpen, setDlOpen] = useState(false)

  return (
    <div
      className={`ad-root ad-root--embedded ad-root--sidebar-hidden${dataError && !dataLoading ? ' ad-root--load-error' : ''}`}
    >
      <div className="page page--dashboard-ad">
        <h1 className="pagehead__title pagehead__title--solo">Accidental Department Dashboard</h1>

        {dataError && !dataLoading ? (
          <div className="ad-error-banner ad-error-banner--inline" role="alert">
            <span>{dataError}</span>
            <button type="button" className="ad-error-banner__retry" onClick={refresh}>
              Retry load
            </button>
          </div>
        ) : null}

        <div className="brx-toolbar-stack ad-toolbar-stack">
          <div className="brx-toolbar ad-toolbar">
            <DateRangeFilter
              range={filters.dateRange}
              onChange={setDateRange}
              label="Period:"
              includeAll
              allLabel="All"
              disabled={dataLoading}
            />

            <span className="brx-sep" aria-hidden />

            <input
              className="inp brx-search"
              type="search"
              placeholder="Search JC / reg / claim…"
              value={filters.search}
              onChange={(e) => setFilters({ search: e.target.value })}
              aria-label="Search dashboard"
            />

            <select
              className="sel brx-sel brx-sel--branch"
              value={filters.branch}
              onChange={(e) => setFilters({ branch: e.target.value })}
              aria-label="Branch"
            >
              <option value="all">All Branches</option>
              {filterOptions.workshops.map((b) => (
                <option key={b} value={b}>{b}</option>
              ))}
            </select>

            <span className="brx-advisor-label">Advisor</span>
            <select
              className="sel brx-sel brx-sel--advisor"
              value={filters.advisor}
              onChange={(e) => setFilters({ advisor: e.target.value })}
              aria-label="Service advisor"
            >
              <option value="ALL">All Advisors</option>
              {filterOptions.advisors.map((a) => (
                <option key={a.value} value={a.value}>{a.label}</option>
              ))}
            </select>

            <select
              className="sel brx-sel"
              value={filters.insurer}
              onChange={(e) => setFilters({ insurer: e.target.value })}
              aria-label="Insurer"
            >
              <option value="ALL">All insurers</option>
              {filterOptions.insurers.map((i) => (
                <option key={i} value={i}>{i}</option>
              ))}
            </select>

            <select
              className="sel brx-sel brx-sel--status"
              value={filters.status}
              onChange={(e) => setFilters({ status: e.target.value as DashboardStatusFilter })}
              aria-label="Status"
            >
              <option value="all">All Status</option>
              <option value="active">Active</option>
              <option value="delivered">Delivered</option>
              <option value="cancelled">Cancelled</option>
            </select>

            <span className="brx-spacer" />

            <span className="ad-toolbar__meta">
              Updated {formatLastUpdated(lastRefresh)}
              {dataLoading && loadProgress ? (
                <span className="ad-toolbar__loading" role="status"> · {loadProgress.detail}</span>
              ) : null}
            </span>

            <button
              type="button"
              className="btn btn--soft btn--sm"
              aria-label="Refresh dashboard"
              onClick={refresh}
              disabled={dataLoading}
            >
              Refresh
            </button>
            <div className="ad-toolbar__export">
              <button
                type="button"
                className="btn btn--soft btn--sm"
                aria-label="Export or print"
                onClick={() => setDlOpen(!dlOpen)}
                aria-expanded={dlOpen}
              >
                <IconDownload />
              </button>
              {dlOpen ? (
                <div className="ad-cal-pop ad-cal-pop--toolbar">
                  <button type="button" className="btn btn--ghost btn--sm" style={{ width: '100%' }} onClick={() => window.print()}>
                    PDF / Print
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </div>

        <div className="ad-layout">
          <main className="ad-main">
            {filterChips.length > 0 ? (
              <div className="ad-chips">
                {filterChips.map((c) => (
                  <button type="button" key={String(c.key)} className="ad-chip" onClick={() => removeChip(c.key)}>
                    {c.label}: {c.value} ×
                  </button>
                ))}
              </div>
            ) : null}
            <ExecutiveDashboardPage />
          </main>
        </div>
      </div>
      <DrillDetailDrawer />
    </div>
  )
}