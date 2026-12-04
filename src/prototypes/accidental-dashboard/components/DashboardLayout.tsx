import { useState } from 'react'
import { Outlet } from 'react-router-dom'
import DateRangeFilter from '../../../components/DateRangeFilter'
import { useDashboard } from '../DashboardContext'
import { formatLastUpdated } from '../data/aggregates'
import { DrillDetailDrawer } from './DrillDetailDrawer'
import type { DashboardStatusFilter } from '../types'
import { IconDownload, IconRefresh } from './DashboardToolbarIcons'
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
    <div className={`ad-root ad-root--sidebar-hidden${dataError && !dataLoading ? ' ad-root--load-error' : ''}`}>
      <header className="ad-header">
        <div className="ad-header__brand">
          <div className="ad-logo-mark" aria-hidden />
          <div className="ad-logo-text">
            <span className="ad-logo-word">TECH</span>
            <span className="ad-logo-word ad-logo-word--accent">WHEELS</span>
          </div>
          <div className="ad-header__divider" />
          <span className="ad-header__title">Accidental Department Dashboard</span>
        </div>
        <div className="ad-header__right">
          <span className="ad-header__meta">
            Last updated: {formatLastUpdated(lastRefresh)}
            {dataLoading && loadProgress ? (
              <span className="ad-header__loading" role="status"> · {loadProgress.detail}</span>
            ) : null}
          </span>
          <button type="button" className="ad-icon-btn" aria-label="Refresh dashboard" onClick={refresh} disabled={dataLoading}>
            <IconRefresh />
          </button>
          <button type="button" className="ad-icon-btn" aria-label="Export or print" onClick={() => setDlOpen(!dlOpen)} aria-expanded={dlOpen}>
            <IconDownload />
          </button>
          {dlOpen ? (
            <div className="ad-cal-pop ad-cal-pop--right">
              <button type="button" className="ad-btn ad-btn--ghost" style={{ width: '100%' }} onClick={() => window.print()}>PDF / Print</button>
            </div>
          ) : null}
        </div>
      </header>

      {dataError && !dataLoading ? (
        <div className="ad-error-banner" role="alert">
          <span>{dataError}</span>
          <button type="button" className="ad-error-banner__retry" onClick={refresh}>
            Retry load
          </button>
        </div>
      ) : null}

      <div className="ad-filter-bar">
        <DateRangeFilter
          range={filters.dateRange}
          onChange={setDateRange}
          label="Period:"
          includeAll
          allLookbackDays={90}
          disabled={dataLoading}
        />
        <span className="ad-filter-sep" aria-hidden />
        <input
          className="ad-filter-search"
          type="search"
          placeholder="Search JC / reg / claim…"
          value={filters.search}
          onChange={(e) => setFilters({ search: e.target.value })}
          aria-label="Search dashboard"
        />
        <select
          className="ad-filter-sel"
          value={filters.branch}
          onChange={(e) => setFilters({ branch: e.target.value })}
          aria-label="Branch"
        >
          <option value="all">All Branches</option>
          {filterOptions.workshops.map((b) => (
            <option key={b} value={b}>{b}</option>
          ))}
        </select>
        <span className="ad-filter-label">Advisor</span>
        <select
          className="ad-filter-sel ad-filter-sel--advisor"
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
          className="ad-filter-sel"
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
          className="ad-filter-sel ad-filter-sel--status"
          value={filters.status}
          onChange={(e) => setFilters({ status: e.target.value as DashboardStatusFilter })}
          aria-label="Status"
        >
          <option value="all">All Status</option>
          <option value="active">Active</option>
          <option value="delivered">Delivered</option>
          <option value="cancelled">Cancelled</option>
        </select>
        <p className="ad-filter-hint" title="Tracker KPIs and stage flow use Period. Floor panels use branch and status only.">
          KPIs + stages: period · Floor panels: no period
        </p>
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
          <Outlet />
        </main>
      </div>
      <DrillDetailDrawer />
    </div>
  )
}