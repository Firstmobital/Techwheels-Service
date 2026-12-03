import * as XLSX from 'xlsx'
import { useMemo } from 'react'
import { useDashboard } from '../DashboardContext'
import { buildVisitTimelineDrill } from '../drill'
import type { DrillListRow } from '../types'

export function DrillDetailDrawer() {
  const { drill, closeDrill, openDrill, visitDrillVisitId } = useDashboard()

  const payload = useMemo(() => {
    if (visitDrillVisitId) return buildVisitTimelineDrill(visitDrillVisitId)
    return drill
  }, [drill, visitDrillVisitId])

  if (!payload) return null

  function exportXlsx() {
    const header = [
      'Registration', 'Model', 'Job card', 'Workshop', 'Floor', 'Advisor', 'Insurer/Cash',
      'Assigned', 'Activity start', 'Hrs in activity', 'Workshop hrs', 'Target hrs', 'Overdue hrs',
      'Hold reason', 'Next action', 'Expected completion', 'TAT result',
    ]
    const body = payload.rows.map((r) => [
      r.regNumber, r.model, r.jobCard, r.workshop, r.floor, r.advisor, r.insurerOrCash,
      r.assignedTo ?? '', r.activityStart ?? '', r.timeInActivityHrs ?? '', r.workshopAgeHrs ?? '',
      r.targetHrs ?? '', r.overdueHrs ?? '', r.holdReason ?? '', r.nextAction ?? '', r.expectedCompletion ?? '',
      r.tatResult ?? '',
    ])
    const ws = XLSX.utils.aoa_to_sheet([header, ...body])
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Detail')
    XLSX.writeFile(wb, `accidental-drill-${Date.now()}.xlsx`)
  }

  function printPdf() {
    window.print()
  }

  return (
    <div className="ad-drawer-overlay" role="presentation" onClick={closeDrill}>
      <aside className="ad-drawer" onClick={(e) => e.stopPropagation()}>
        <header className="ad-drawer__head">
          <div>
            <h2>{payload.title}</h2>
            <p>{payload.subtitle}</p>
            <p className="ad-drawer__unit">{payload.unitLabel}</p>
          </div>
          <button type="button" className="ad-btn ad-btn--ghost" onClick={closeDrill}>← Back</button>
        </header>

        {payload.calculation ? (
          <div className="ad-calc">
            <strong>Calculation</strong>
            <div>{payload.calculation.formula}</div>
            <div>Numerator: {payload.calculation.numerator} · Denominator: {payload.calculation.denominator}</div>
          </div>
        ) : null}

        {payload.rows.length === 0 ? (
          <p className="ad-muted">{payload.emptyExplanation ?? 'No matching records.'}</p>
        ) : (
          <div className="ad-table-wrap">
            <table className="ad-table">
              <thead>
                <tr>
                  <th>Reg no</th>
                  <th>Advisor</th>
                  <th>Denting / activity start</th>
                  <th>Denting ageing (h)</th>
                  <th>Workshop ageing (h)</th>
                  <th>Delay / hold</th>
                  <th>Expected completion</th>
                </tr>
              </thead>
              <tbody>
                {payload.rows.map((r) => (
                  <DrillRow key={`${r.visitId}-${r.regNumber}-${r.activityStart}`} row={r} onOpenVisit={() => openDrill(buildVisitTimelineDrill(r.visitId))} />
                ))}
              </tbody>
            </table>
          </div>
        )}

        <footer className="ad-drawer__foot">
          <button type="button" className="ad-btn" onClick={exportXlsx}>Excel export</button>
          <button type="button" className="ad-btn ad-btn--ghost" onClick={printPdf}>PDF / Print</button>
        </footer>
      </aside>
    </div>
  )
}

function DrillRow({ row, onOpenVisit }: { row: DrillListRow; onOpenVisit: () => void }) {
  return (
    <tr className="ad-table__link" onClick={onOpenVisit}>
      <td><strong>{row.regNumber}</strong><div className="ad-muted">{row.model} · {row.jobCard}</div></td>
      <td>{row.advisor}</td>
      <td>{row.activityStart ?? '—'}</td>
      <td>{row.timeInActivityHrs ?? '—'}</td>
      <td>{row.workshopAgeHrs ?? '—'}</td>
      <td>{row.holdReason ?? row.nextAction ?? '—'}</td>
      <td>{row.expectedCompletion ?? '—'}</td>
    </tr>
  )
}