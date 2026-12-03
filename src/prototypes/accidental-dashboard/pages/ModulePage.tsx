import { ClickableMetric } from '../components/ClickableMetric'
import { useDashboard } from '../DashboardContext'
import { buildInsuranceAgeingDrill, buildProcessPlaceholderDrill } from '../drill'

const AGEING_BUCKETS = ['0-15', '16-30', '31-60', '61-90', '90+'] as const

export function ModulePage({ title, description }: { title: string; description: string }) {
  const { filters } = useDashboard()
  const isInsurance = title === 'Insurance Payment'

  return (
    <>
      <h2 className="ad-section-title" style={{ marginTop: 0 }}>{title}</h2>
      <p className="ad-muted">{description}</p>
      <div className="ad-kpi-row">
        <ClickableMetric label="Pending queue" value={12} payload={() => buildProcessPlaceholderDrill(title, 'Pending', 12)} />
        <ClickableMetric label="Today throughput" value={4} tone="green" payload={() => buildProcessPlaceholderDrill(title, 'Today completed', 4)} />
        <ClickableMetric label="Beyond TAT" value={2} tone="red" payload={() => buildProcessPlaceholderDrill(title, 'Beyond TAT', 2)} />
      </div>
      {isInsurance ? (
        <>
          <h3 className="ad-section-title">HDFC ERGO — outstanding ageing</h3>
          <div className="ad-kpi-row">
            {AGEING_BUCKETS.map((bucket) => (
              <ClickableMetric
                key={bucket}
                label={`${bucket} days`}
                value={bucket === '31-60' ? '₹1,92,700' : '₹0'}
                tone={bucket === '31-60' ? 'amber' : 'grey'}
                payload={() => buildInsuranceAgeingDrill('HDFC ERGO', bucket, filters)}
              />
            ))}
          </div>
        </>
      ) : null}
    </>
  )
}