import * as XLSX from 'xlsx'
import { useMemo, useState } from 'react'
import { useDashboard } from '../useAccidentalDashboard'
import { buildLiveWipDrill, buildStageDrill, buildVisitTimelineDrill, countByStage } from '../drill'
import type { DrillListRow, WipScope } from '../types'
import { WORKFLOW_STAGES } from '../types'

type SortKey = 'reg' | 'advisor' | 'stageAgeDays'

export function DrillDetailDrawer() {
  const { drill, closeDrill, openDrill, visitDrillVisitId, filters, dataset } = useDashboard()
  const [q, setQ] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>('reg')
  const [wipScope, setWipScope] = useState<WipScope>('physical')

  const payload = useMemo(() => {
    if (visitDrillVisitId) return buildVisitTimelineDrill(dataset, visitDrillVisitId)
    return drill
  }, [drill, visitDrillVisitId, dataset])

  const rows = useMemo(() => {
    if (!payload) return []
    let list = [...payload.rows]
    const needle = q.trim().toLowerCase()
    if (needle) {
      list = list.filter((r) =>
        [r.regNumber, r.jobCard, r.model, r.advisor, r.assignedTo].filter(Boolean).join(' ').toLowerCase().includes(needle),
      )
    }
    list.sort((a, b) => {
      if (sortKey === 'advisor') return a.advisor.localeCompare(b.advisor)
      if (sortKey === 'stageAgeDays') {
        const days = (r: DrillListRow) => r.stageAgeDays ?? r.timeInActivityHrs ?? 0
        return days(b) - days(a)
      }
      return a.regNumber.localeCompare(b.regNumber)
    })
    return list
  }, [payload, q, sortKey])

  if (!payload) return null

  const detail = payload
  const isDenting = detail.columnSet === 'denting'
  const isFloor = detail.columnSet === 'floor'
  const showWipScope = detail.wipScope !== undefined || detail.title.startsWith('Live WIP')
  const stages = countByStage(dataset, filters)

  function exportXlsx() {
    const header = isFloor
      ? [
          'Registration', 'Model', 'Job card', 'Workshop', 'Floor', 'Advisor', 'Insurer/Cash',
          'Work lane / stage', 'Assigned', 'Work started', 'Workshop ageing (h)',
        ]
      : isDenting
      ? [
          'Registration', 'Model', 'Job card', 'Workshop', 'Floor', 'Advisor', 'Assigned dentor',
          'Denting start', 'Time in denting (h)', 'Workshop ageing (h)', 'Target TAT (h)', 'Overdue (h)',
          'Pending reason', 'Next action', 'Expected denting completion', 'Committed delivery',
        ]
      : [
          'Registration', 'Model', 'Job card', 'Advisor', 'Intake date', 'Stage ageing (days)', 'Stage since',
          'Stage / hold', 'Expected completion',
        ]
    const body = rows.map((r) =>
      isFloor
        ? [
            r.regNumber, r.model, r.jobCard, r.workshop, r.floor, r.advisor, r.insurerOrCash,
            r.nextAction ?? '', r.assignedTo ?? '', r.activityStart ?? '', r.workshopAgeHrs ?? '',
          ]
        : isDenting
        ? [
            r.regNumber, r.model, r.jobCard, r.workshop, r.floor, r.advisor, r.assignedTo ?? '',
            r.activityStart ?? '', r.timeInActivityHrs ?? '', r.workshopAgeHrs ?? '', r.targetHrs ?? '', r.overdueHrs ?? '',
            r.holdReason ?? '', r.nextAction ?? '', r.expectedCompletion ?? '', r.committedDelivery ?? '',
          ]
        : [
            r.regNumber, r.model, r.jobCard, r.advisor,
            r.intakeAt ?? r.activityStart ?? '',
            r.stageAgeDays ?? r.timeInActivityHrs ?? '',
            r.stageSinceAt ?? '',
            [r.currentStageLabel ?? r.nextAction ?? '', r.holdReason ?? ''].filter(Boolean).join(' · '),
            r.expectedCompletion ?? '',
          ],
    )
    const ws = XLSX.utils.aoa_to_sheet([header, ...body])
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'Detail')
    XLSX.writeFile(wb, `accidental-drill-${Date.now()}.xlsx`)
  }

  return (
    <div className="ad-drawer-overlay" role="dialog" aria-modal="true" aria-labelledby="drill-title" onClick={closeDrill}>
      <aside className="ad-drawer" onClick={(e) => e.stopPropagation()}>
        <header className="ad-drawer__head">
          <div>
            <h2 id="drill-title">{detail.title}</h2>
            <p>{detail.subtitle}</p>
            <p className="ad-drawer__unit">{detail.unitLabel} · {rows.length} shown</p>
          </div>
          <button type="button" className="ad-btn ad-btn--ghost" onClick={closeDrill}>← Back</button>
        </header>

        {showWipScope ? (
          <div className="ad-scope-tabs" role="tablist">
            {(['physical', 'all-open'] as WipScope[]).map((scope) => (
              <button
                key={scope}
                type="button"
                role="tab"
                className={wipScope === scope ? 'is-on' : undefined}
                onClick={() => {
                  setWipScope(scope)
                  openDrill(buildLiveWipDrill(dataset, filters, scope))
                }}
              >
                {scope === 'physical' ? 'Physically in workshop' : 'All open workflow cases'}
              </button>
            ))}
          </div>
        ) : null}

        {showWipScope ? (
          <div className="ad-scope-tabs" style={{ flexWrap: 'wrap' }}>
            {WORKFLOW_STAGES.map((stage) => (
              <button
                key={stage}
                type="button"
                onClick={() => openDrill(buildStageDrill(dataset, stage, filters))}
                aria-label={`${stage} ${stages[stage] ?? 0}`}
              >
                {stage} ({stages[stage] ?? 0})
              </button>
            ))}
          </div>
        ) : null}

        {detail.calculation ? (
          <div className="ad-calc">
            <strong>Calculation</strong>
            <div>{detail.calculation.formula}</div>
            <div>Numerator: {detail.calculation.numerator} · Denominator: {detail.calculation.denominator}</div>
          </div>
        ) : null}

        <input
          className="ad-drawer__search"
          placeholder="Search in list"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Search detail list"
        />
        <div style={{ display: 'flex', gap: 8, marginBottom: 8, fontSize: 11 }}>
          <label>
            Sort
            <select value={sortKey} onChange={(e) => setSortKey(e.target.value as SortKey)}>
              <option value="reg">Registration</option>
              <option value="advisor">Advisor</option>
              <option value="stageAgeDays">Stage ageing (days)</option>
            </select>
          </label>
        </div>

        {rows.length === 0 ? (
          <p className="ad-muted">{detail.emptyExplanation ?? 'No matching records for active filters.'}</p>
        ) : (
          <div className="ad-table-wrap">
            <table className="ad-table">
              <thead>
                {isFloor ? (
                  <tr>
                    <th>Reg / model</th>
                    <th>Workshop / floor</th>
                    <th>Advisor</th>
                    <th>Insurer</th>
                    <th>Lane / stage</th>
                    <th>Assigned</th>
                    <th>Work started</th>
                    <th>Workshop (h)</th>
                  </tr>
                ) : isDenting ? (
                  <tr>
                    <th>Reg / model</th>
                    <th>Workshop / floor</th>
                    <th>Advisor</th>
                    <th>Dentor</th>
                    <th>Denting start</th>
                    <th>In denting (h)</th>
                    <th>Workshop (h)</th>
                    <th>Target</th>
                    <th>Overdue</th>
                    <th>Reason / next</th>
                    <th>Expected / committed</th>
                  </tr>
                ) : (
                  <tr>
                    <th>Reg no</th>
                    <th>Advisor</th>
                    <th>Intake date</th>
                    <th>Stage ageing (days)</th>
                    <th>Stage / hold</th>
                    <th>Expected completion</th>
                  </tr>
                )}
              </thead>
              <tbody>
                {rows.map((r) => (
                  <DrillRow
                    key={`${r.visitId}-${r.regNumber}-${r.activityStart}`}
                    row={r}
                    denting={isDenting}
                    floor={isFloor}
                    onOpenVisit={() => openDrill(buildVisitTimelineDrill(dataset, r.visitId))}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}

        <footer className="ad-drawer__foot">
          <button type="button" className="ad-btn" onClick={exportXlsx}>Excel export</button>
          <button type="button" className="ad-btn ad-btn--ghost" onClick={() => window.print()}>PDF / Print</button>
        </footer>
      </aside>
    </div>
  )
}

function DrillRow({
  row,
  denting,
  floor,
  onOpenVisit,
}: {
  row: DrillListRow
  denting: boolean
  floor?: boolean
  onOpenVisit: () => void
}) {
  if (floor) {
    return (
      <tr className="ad-table__link" onClick={onOpenVisit} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && onOpenVisit()}>
        <td><strong>{row.regNumber}</strong><div className="ad-muted">{row.model} · {row.jobCard}</div></td>
        <td>{row.workshop} / {row.floor}</td>
        <td>{row.advisor}</td>
        <td>{row.insurerOrCash}</td>
        <td>{row.nextAction ?? 'N/A'}</td>
        <td>{row.assignedTo ?? 'Unassigned'}</td>
        <td>{row.activityStart ?? 'N/A'}</td>
        <td>{row.workshopAgeHrs ?? 'N/A'}</td>
      </tr>
    )
  }
  if (denting) {
    return (
      <tr className="ad-table__link" onClick={onOpenVisit} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && onOpenVisit()}>
        <td><strong>{row.regNumber}</strong><div className="ad-muted">{row.model} · {row.jobCard}</div></td>
        <td>{row.workshop} / {row.floor}</td>
        <td>{row.advisor}</td>
        <td>{row.assignedTo ?? '—'}</td>
        <td>{row.activityStart ?? '—'}</td>
        <td>{row.timeInActivityHrs ?? '—'}</td>
        <td>{row.workshopAgeHrs ?? '—'}</td>
        <td>{row.targetHrs ?? '—'}</td>
        <td>{row.overdueHrs ?? '—'}</td>
        <td>{row.holdReason ?? row.nextAction ?? '—'}</td>
        <td>{row.expectedCompletion ?? '—'}<div className="ad-muted">{row.committedDelivery}</div></td>
      </tr>
    )
  }
  const stageDays = row.stageAgeDays ?? row.timeInActivityHrs
  const stageLine = row.currentStageLabel ?? row.nextAction ?? '—'
  const holdLine = row.holdReason ? `Hold: ${row.holdReason}` : null

  return (
    <tr className="ad-table__link" onClick={onOpenVisit} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && onOpenVisit()}>
      <td>
        <strong className={row.isEv ? 'ad-reg-ev' : undefined}>{row.regNumber}</strong>
        <div className="ad-muted">{row.model} · {row.jobCard}</div>
      </td>
      <td>{row.advisor}</td>
      <td>{row.intakeAt ?? row.activityStart ?? '—'}</td>
      <td>
        {stageDays != null ? `${stageDays} day${stageDays === 1 ? '' : 's'}` : '—'}
        {row.stageSinceAt ? <div className="ad-muted">Since {row.stageSinceAt}</div> : null}
      </td>
      <td>
        {stageLine}
        {holdLine ? <div className="ad-muted">{holdLine}</div> : null}
      </td>
      <td>{row.expectedCompletion ?? '—'}</td>
    </tr>
  )
}