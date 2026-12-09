import { useState } from 'react'
import DateRangeFilter from '../../../components/DateRangeFilter'
import { Bodyshop360Page } from '../pages/Bodyshop360Page'
import { DashboardInputsDrawer } from './DashboardInputsDrawer'
import { ActionDesk } from './ActionDesk'
import { dashboard360Period } from '../data/dashboardFilters'
import { periodLabel } from '../data/metrics360'
import { useDashboard } from '../useAccidentalDashboard'
import { formatLastUpdated } from '../data/aggregates'
import { DrillDetailDrawer } from './DrillDetailDrawer'
import type { DashboardStatusFilter } from '../types'
import '../accidental-dashboard.css'
import '../bodyshop360.css'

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
  const [inputsOpen, setInputsOpen] = useState(false)
  const [deskOpen, setDeskOpen] = useState(() => typeof window === 'undefined' || window.innerWidth >= 1200)

  return (
    <div
      className={`ad-root ad-root--embedded ad-root--sidebar-hidden bs360-shell${dataError && !dataLoading ? ' ad-root--load-error' : ''}`}
    >
      <div className="page page--dashboard-ad">
        <header className="bs360-head">
          <div>
            <h1 className="bs360-page-title">Bodyshop 360°</h1>
            <p className="bs360-page-meta">
              {filters.branch === 'all' ? 'All branches' : filters.branch} · {periodLabel(dashboard360Period(filters))} · Updated {formatLastUpdated(lastRefresh)}
              {dataLoading && loadProgress ? <span className="bs360-page-meta__loading" role="status"> · {loadProgress.detail}</span> : null}
            </p>
          </div>
          <div className="bs360-head__actions">
            <button type="button" className="bs360-btn" onClick={refresh} disabled={dataLoading}>Refresh</button>
            <button type="button" className="bs360-btn" onClick={() => window.print()}>Print / PDF</button>
            <button type="button" className="bs360-btn" onClick={() => setInputsOpen(true)}>Inputs</button>
            <button type="button" className="bs360-btn bs360-btn--primary" aria-pressed={deskOpen} onClick={() => setDeskOpen((v) => !v)}>{deskOpen ? 'Hide action desk' : 'Action desk'}</button>
          </div>
        </header>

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

          </div>
        </div>

        <div className={`ad-layout${deskOpen ? ' bs360-with-desk' : ''}`}>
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
            <Bodyshop360Page onOpenInputs={() => setInputsOpen(true)} />
          </main>
          {deskOpen ? <ActionDesk onClose={() => setDeskOpen(false)} /> : null}
        </div>
      </div>
      <DrillDetailDrawer />
      {inputsOpen ? <DashboardInputsDrawer onClose={() => setInputsOpen(false)} /> : null}
    </div>
  )
}