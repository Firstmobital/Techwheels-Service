import { useNavigate } from 'react-router-dom'
import { WARRANTY_REPORT_NAV } from './index'

/**
 * Sub-navigation for warranty full-page reports (ReportsPage hides the default report pill bar).
 */
export default function WarrantyReportsNav({ activeReportId }: { activeReportId: string }) {
  const navigate = useNavigate()

  return (
    <nav className="wty-reports-nav" aria-label="Warranty report selection">
      <div className="wty-reports-nav__inner">
        {WARRANTY_REPORT_NAV.map((item) => {
          const isDashboard = item.id === 'warranty-dashboard'
          const isActive = item.id === activeReportId
          return (
            <button
              key={item.id}
              type="button"
              className={[
                'wty-reports-nav__btn',
                isActive ? 'is-active' : '',
                isDashboard ? 'is-dashboard' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              onClick={() => navigate(`/reports/warranty/${item.id}`)}
            >
              {item.label}
            </button>
          )
        })}
      </div>
    </nav>
  )
}