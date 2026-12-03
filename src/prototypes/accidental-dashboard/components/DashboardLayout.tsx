import { Link, Outlet, useLocation } from 'react-router-dom'
import { useDashboard, useDashboardBasePath } from '../DashboardContext'
import { SIDEBAR_ROUTES } from '../navigation'
import { DrillDetailDrawer } from './DrillDetailDrawer'
import '../accidental-dashboard.css'

const ADVISORS = ['ALL', 'Rahul Mehta', 'Priya Sharma', 'Amit Verma', 'Sneha Kapoor', 'Vikram Singh']
const INSURERS = ['ALL', 'ICICI Lombard', 'HDFC ERGO', 'Tata AIG', 'National Insurance', 'Cash']

export function DashboardLayout() {
  const { filters, setFilters, filterChips, removeChip, lastRefresh, refresh } = useDashboard()
  const loc = useLocation()
  const base = useDashboardBasePath()
  const rel = loc.pathname.replace(base, '').replace(/^\//, '') || ''

  const istNow = lastRefresh.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  const reportDmy = filters.reportingDate.split('-').reverse().join('-')

  return (
    <div className="ad-root">
      <header className="ad-header">
        <div>
          <h1>Techwheels | Accidental Department Dashboard</h1>
          <div className="ad-header__meta">
            Reporting {reportDmy} (IST) · Last refresh {istNow}
          </div>
        </div>
        <div className="ad-header__filters">
          <select value={filters.period} onChange={(e) => setFilters({ period: e.target.value as typeof filters.period })} aria-label="Period">
            <option value="today">Today</option>
            <option value="mtd">MTD</option>
            <option value="ytd">YTD</option>
            <option value="custom">Custom</option>
          </select>
          <input type="date" value={filters.reportingDate} onChange={(e) => setFilters({ reportingDate: e.target.value })} aria-label="Reporting date" />
          <select value={filters.workshop} onChange={(e) => setFilters({ workshop: e.target.value as typeof filters.workshop })} aria-label="Workshop">
            <option value="ALL">All workshops</option>
            <option value="Sitapura">Sitapura</option>
            <option value="Ajmer Road">Ajmer Road</option>
          </select>
          <select value={filters.insurer} onChange={(e) => setFilters({ insurer: e.target.value })} aria-label="Insurer">
            {INSURERS.map((i) => (
              <option key={i} value={i}>{i === 'ALL' ? 'All insurers' : i}</option>
            ))}
          </select>
          <select value={filters.advisor} onChange={(e) => setFilters({ advisor: e.target.value })} aria-label="Advisor">
            {ADVISORS.map((a) => (
              <option key={a} value={a}>{a === 'ALL' ? 'All advisors' : a}</option>
            ))}
          </select>
          <input
            type="search"
            placeholder="Reg, job card, claim, invoice"
            value={filters.search}
            onChange={(e) => setFilters({ search: e.target.value })}
            aria-label="Search"
          />
          <button type="button" className="ad-btn ad-btn--ghost" style={{ color: '#0b1f3a' }} onClick={refresh}>Refresh</button>
        </div>
      </header>

      <div className="ad-layout">
        <nav className="ad-sidebar" aria-label="Dashboard modules">
          {SIDEBAR_ROUTES.map((item) => {
            const to = item.path ? `${base}/${item.path}` : base
            const active = rel === item.path || (item.path === '' && (loc.pathname === base || loc.pathname === `${base}/`))
            return (
              <Link key={item.path || 'exec'} to={to} className={active ? 'is-active' : undefined}>
                {item.label}
              </Link>
            )
          })}
        </nav>
        <main className="ad-main">
          <div className="ad-prototype-banner">
            Prototype with deterministic sample data · every number below is clickable to its exact record list
          </div>
          {filterChips.length > 0 ? (
            <div className="ad-chips">
              {filterChips.map((c) => (
                <button type="button" key={c.key} className="ad-chip" onClick={() => removeChip(c.key)}>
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