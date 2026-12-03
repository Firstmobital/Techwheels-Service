import { useMemo } from 'react'
import { ClickableMetric } from '../components/ClickableMetric'
import { useDashboard } from '../DashboardContext'
import { computeInsuranceAgeingBuckets } from '../data/aggregates'
import { pendingCardsWithStage } from '../data/visitQuery'
import { buildInsuranceAgeingDrill, buildProcessPlaceholderDrill, countDentingOverdue } from '../drill'

const AGEING_BUCKETS = ['0-15', '16-30', '31-60', '61-90', '90+'] as const

const STAGE_BY_MODULE: Record<string, number | undefined> = {
  'Estimate / Intimation': 6,
  Survey: 9,
  'Floor WIP': 11,
  Billing: 15,
  'Delivery Order': 16,
  'Customer Payment': 18,
  'Vehicle Delivery': 17,
  'Insurance Payment': 18,
}

export function ModulePage({ title, description }: { title: string; description: string }) {
  const { filters, dataset } = useDashboard()
  const isInsurance = title === 'Insurance Payment'
  const stageNo = STAGE_BY_MODULE[title]

  const pending = useMemo(() => {
    if (title === 'Floor WIP') return dataset.visits.filter((v) => v.liveWip && v.physicalPresent).length
    if (stageNo) return pendingCardsWithStage(dataset, stageNo, filters)
    return dataset.visits.length
  }, [dataset, filters, stageNo, title])

  const beyondTat = useMemo(() => {
    if (title === 'Floor WIP') return countDentingOverdue(dataset, filters)
    return pendingCardsWithStage(dataset, stageNo ?? 6, filters)
  }, [dataset, filters, pending, stageNo, title])

  const ageing = useMemo(() => computeInsuranceAgeingBuckets(dataset, filters), [dataset, filters])

  return (
    <>
      <h2 className="ad-section-title" style={{ marginTop: 0 }}>{title}</h2>
      <p className="ad-muted">{description}</p>
      <div className="ad-kpi-row">
        <ClickableMetric
          label="Pending queue"
          value={pending}
          payload={() => buildProcessPlaceholderDrill(dataset, filters, title, 'Pending', pending)}
        />
        <ClickableMetric
          label="Beyond TAT"
          value={beyondTat}
          tone="red"
          payload={() => buildProcessPlaceholderDrill(dataset, filters, title, 'Beyond TAT', beyondTat)}
        />
      </div>
      {isInsurance ? (
        <>
          <h3 className="ad-section-title">Insurance outstanding — ageing</h3>
          <div className="ad-kpi-row">
            {AGEING_BUCKETS.map((bucket) => {
              const amt = ageing.find((b) => b.bucket === bucket)?.amount ?? 0
              return (
                <ClickableMetric
                  key={bucket}
                  label={`${bucket} days`}
                  value={amt > 0 ? `₹${Math.round(amt).toLocaleString('en-IN')}` : '₹0'}
                  tone={amt > 0 ? 'amber' : 'grey'}
                  payload={() => buildInsuranceAgeingDrill(dataset, 'ALL', bucket, filters)}
                />
              )
            })}
          </div>
        </>
      ) : null}
    </>
  )
}