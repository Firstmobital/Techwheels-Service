import { useMemo, type ReactNode } from 'react'
import { useDashboard } from '../useAccidentalDashboard'
import { buildCardListDrill } from '../drill'
import {
  computeFloorReport,
  FLOOR_LANE_LABELS,
  FLOOR_REPORT_LABELS,
  formatHours,
  formatInr,
  formatPct,
  periodLabel,
  type FloorReportCol,
} from '../data/metrics360'
import { EXEC_FLOOR_WORK_LANE_COLORS } from '../laneLabels'
import { PIPELINE_STAGE_FILTER_BUCKETS } from '../../../lib/bodyshopFloorWork/pipelineStageFilter'
import type { RepairCard } from '../../../lib/api/bodyshopRepair'

type Tone = 'good' | 'warn' | 'bad' | null
const TONE_CLASS: Record<Exclude<Tone, null>, string> = { good: 'bs360-pill--good', warn: 'bs360-pill--warn', bad: 'bs360-pill--bad' }

type Row =
  | { kind: 'section'; label: string }
  | { kind: 'cards'; label: string; hint?: string; get: (c: FloorReportCol) => RepairCard[]; dot?: string; bad?: boolean }
  | { kind: 'text'; label: string; hint?: string; get: (c: FloorReportCol) => ReactNode; total: ReactNode; tone?: (c: FloorReportCol) => Tone }

const uniq = (lists: RepairCard[][]): RepairCard[] => {
  const seen = new Set<number>()
  return lists.flat().filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true)))
}
const hi = (v: number | null, good: number, warn: number): Tone => (v == null ? null : v >= good ? 'good' : v >= warn ? 'warn' : 'bad')
const lo = (v: number | null, good: number, warn: number): Tone => (v == null ? null : v <= good ? 'good' : v <= warn ? 'warn' : 'bad')

export function FloorReportCard() {
  const { dataset, filters, openDrill } = useDashboard()
  const { cols, floorTargetHours, period } = useMemo(() => computeFloorReport(dataset, filters), [dataset, filters])
  const floors = cols.filter((c) => c.key !== 'none')
  const listDrill = (title: string, cards: RepairCard[]) =>
    openDrill(buildCardListDrill(dataset, title, 'Click a vehicle to see its details', cards))

  // Totals across all columns
  const allDone = uniq(cols.map((c) => c.done))
  const staffTotal = floors.reduce((s, c) => s + c.staff.length, 0)
  const labourTotal = cols.reduce((s, c) => s + c.labour, 0)
  const doneWithHours = cols.filter((c) => c.avgFloorHours != null)
  const wAvg = (pick: (c: FloorReportCol) => number | null, weight: (c: FloorReportCol) => number) => {
    let n = 0; let d = 0
    for (const c of cols) { const v = pick(c); const w = weight(c); if (v != null && w > 0) { n += v * w; d += w } }
    return d ? n / d : null
  }
  const bays = floors.reduce((s, c) => s + c.bays, 0)
  const onFloorAll = cols.reduce((s, c) => s + c.onFloor.length, 0)
  const attendanceMarked = floors.some((c) => c.presentToday != null)

  const rows: Row[] = [
    { kind: 'section', label: 'People' },
    { kind: 'text', label: 'Floor manager', hint: 'Supervisor on most cars', get: (c) => (c.key === 'none' ? '—' : c.manager || <span className="bs360-mini-bad">Not set</span>), total: '' },
    { kind: 'text', label: 'Total staff on floor', hint: 'Workers who handled this floor\'s cars', get: (c) => (c.key === 'none' ? '—' : <strong>{c.staff.length}</strong>), total: <strong>{staffTotal}</strong> },
    ...['Denters', 'Painters', 'Fitters / technicians', 'Rubbing / polish'].map((g): Row => ({
      kind: 'text', label: `· ${g}`, get: (c) => (c.key === 'none' ? '—' : c.staffByGroup[g] ?? 0), total: floors.reduce((s, c) => s + (c.staffByGroup[g] ?? 0), 0),
    })),
    { kind: 'text', label: 'Present today', hint: attendanceMarked ? undefined : 'Mark attendance in Inputs', get: (c) => (c.key === 'none' ? '—' : c.presentToday ?? '—'), total: attendanceMarked ? floors.reduce((s, c) => s + (c.presentToday ?? 0), 0) : '—' },
    { kind: 'text', label: 'Busy now / free', hint: 'Clocked in on a car', get: (c) => (c.key === 'none' ? '—' : `${c.busyNow} / ${c.staff.length - c.busyNow}`), total: `${floors.reduce((s, c) => s + c.busyNow, 0)} / ${staffTotal - floors.reduce((s, c) => s + c.busyNow, 0)}` },

    { kind: 'section', label: 'Cars in process now (Live WIP)' },
    { kind: 'cards', label: 'Total Live WIP on this floor', get: (c) => c.wip },
    { kind: 'cards', label: 'Before floor work (stages 1–10, 15)', hint: 'Floor tagged, not yet on floor / at billing', get: (c) => c.preFloor },
    { kind: 'cards', label: 'On floor now (stages 11–14)', get: (c) => c.onFloor },
    ...PIPELINE_STAGE_FILTER_BUCKETS.map((b): Row => ({ kind: 'cards', label: `· ${FLOOR_LANE_LABELS[b]}`, get: (c) => c.lanes[b], dot: EXEC_FLOOR_WORK_LANE_COLORS[b] })),
    { kind: 'cards', label: `On floor > ${floorTargetHours} h`, hint: 'Over floor TAT target', get: (c) => c.agedOnFloor, bad: true },
    { kind: 'cards', label: 'On hold', get: (c) => c.onHold, bad: true },
    { kind: 'text', label: 'Bay utilisation', hint: 'On floor ÷ bays (set in Inputs)', get: (c) => (c.key === 'none' ? '—' : c.utilisation == null ? '—' : `${c.utilisation}% of ${c.bays}`), total: bays ? `${Math.round((onFloorAll / bays) * 100)}% of ${bays}` : '—', tone: (c) => lo(c.utilisation, 100, 115) },

    { kind: 'section', label: `Output · ${periodLabel(period)}` },
    { kind: 'cards', label: 'Cars done (floor completed)', get: (c) => c.done },
    { kind: 'text', label: 'Cars done per staff', get: (c) => c.perStaff ?? '—', total: staffTotal ? (Math.round((floors.reduce((s, c) => s + c.done.length, 0) / staffTotal) * 10) / 10) : '—' },
    { kind: 'text', label: 'Panels done', hint: 'Where panel count is filled', get: (c) => c.panels || '—', total: cols.reduce((s, c) => s + c.panels, 0) || '—' },
    { kind: 'text', label: 'Avg floor time', hint: 'Floor start → floor completed', get: (c) => formatHours(c.avgFloorHours), total: formatHours(wAvg((c) => c.avgFloorHours, (c) => c.done.length)) },
    { kind: 'text', label: `Done within ${floorTargetHours} h`, get: (c) => formatPct(c.withinTarget), total: formatPct(doneWithHours.length ? Math.round(wAvg((c) => c.withinTarget, (c) => c.done.length) ?? 0) : null), tone: (c) => hi(c.withinTarget, 85, 70) },
    { kind: 'cards', label: 'Done late (over target)', get: (c) => c.lateDone, bad: true },

    { kind: 'section', label: 'Quality' },
    { kind: 'text', label: 'QC first-time pass', get: (c) => formatPct(c.qcFirstPass), total: formatPct(wAvg((c) => c.qcFirstPass, (c) => c.qcChecked.length) == null ? null : Math.round(wAvg((c) => c.qcFirstPass, (c) => c.qcChecked.length)!)), tone: (c) => hi(c.qcFirstPass, 90, 80) },
    { kind: 'cards', label: 'Floor rework (reopened)', get: (c) => c.reopened, bad: true },
    { kind: 'text', label: 'Rework rate', get: (c) => formatPct(c.reworkPct), total: formatPct(allDone.length ? Math.round((uniq(cols.map((c) => c.reopened)).length / allDone.length) * 100) : null), tone: (c) => lo(c.reworkPct, 5, 10) },
    { kind: 'cards', label: 'Paint / QC defects logged', get: (c) => c.defects, bad: true },

    { kind: 'section', label: 'Money' },
    { kind: 'cards', label: 'Cars billed in period', get: (c) => c.billed },
    { kind: 'text', label: 'Labour billed', hint: 'From CRM invoices', get: (c) => formatInr(c.labour), total: formatInr(labourTotal) },
    { kind: 'text', label: 'Labour per staff', get: (c) => (c.labourPerStaff == null ? '—' : formatInr(c.labourPerStaff)), total: staffTotal ? formatInr(floors.reduce((s, c) => s + c.labour, 0) / staffTotal) : '—' },
  ]

  return (
    <section className="bs360-card" style={{ flex: '1 1 100%' }}>
      <h3 className="bs360-h3">Floor-wise report <span className="bs360-sub">Floor manager review · Live WIP now, output for {periodLabel(period)}</span></h3>
      <div className="bs360-scroll">
        <table className="bs360-tbl bs360-floor-tbl">
          <thead>
            <tr>
              <th>Measure</th>
              {cols.map((c) => <th key={c.key} className="num">{FLOOR_REPORT_LABELS[c.key]}</th>)}
              <th className="num">Total</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              if (r.kind === 'section') return <tr key={i} className="bs360-floor-sec"><td colSpan={cols.length + 2}>{r.label}</td></tr>
              const label = (
                <td>
                  {r.kind === 'cards' && r.dot ? <span className="bs360-lane"><span className="bs360-sw" style={{ background: r.dot }} />{r.label}</span> : r.label}
                  {r.hint ? <div className="bs360-sub">{r.hint}</div> : null}
                </td>
              )
              if (r.kind === 'cards') {
                const total = uniq(cols.map(r.get))
                return (
                  <tr key={i} className={total.length === 0 ? 'bs360-row-idle' : undefined}>
                    {label}
                    {cols.map((c) => {
                      const list = r.get(c)
                      return (
                        <td key={c.key} className="num">
                          {list.length ? <button type="button" className={`bs360-link${r.bad ? ' bs360-link--bad' : ''}`} onClick={() => listDrill(`${FLOOR_REPORT_LABELS[c.key]} — ${r.label.replace(/^· /, '')}`, list)}>{list.length}</button> : '·'}
                        </td>
                      )
                    })}
                    <td className="num">{total.length ? <button type="button" className="bs360-link" onClick={() => listDrill(`All floors — ${r.label.replace(/^· /, '')}`, total)}><strong>{total.length}</strong></button> : '·'}</td>
                  </tr>
                )
              }
              return (
                <tr key={i}>
                  {label}
                  {cols.map((c) => {
                    const tone = r.tone?.(c) ?? null
                    const v = r.get(c)
                    return <td key={c.key} className="num">{tone ? <span className={`bs360-pill ${TONE_CLASS[tone]}`}>{v}</span> : v}</td>
                  })}
                  <td className="num">{r.total}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <div className="bs360-grid2 bs360-mt">
        {floors.map((c) => (
          <details key={c.key} className="bs360-staff">
            <summary>{FLOOR_REPORT_LABELS[c.key]} staff ({c.staff.length}){c.manager ? ` · Manager: ${c.manager}` : ''}</summary>
            {c.staff.length === 0 ? <p className="bs360-empty">No worker activity on this floor in the period.</p> : (
              <table className="bs360-tbl">
                <thead><tr><th>Name</th><th>Role</th><th>Now</th>{c.presentToday != null ? <th>Today</th> : null}</tr></thead>
                <tbody>
                  {c.staff.map((s) => (
                    <tr key={s.code}>
                      <td>{s.name}<div className="bs360-sub">{s.code}</div></td>
                      <td>{s.group}</td>
                      <td><span className={`bs360-pill ${s.busy ? 'bs360-pill--good' : 'bs360-pill--muted'}`}>{s.busy ? 'On a car' : 'Free'}</span></td>
                      {c.presentToday != null ? <td>{s.present ? 'Present' : <span className="bs360-mini-bad">Absent / not marked</span>}</td> : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </details>
        ))}
      </div>
      <p className="bs360-note">
        Staff are counted on the floor where they worked most cars in the period (Employee Master has no floor field).
        Floor of a car = floor set on its repair card. Targets: done within target 85%+, QC first pass 90%+, rework 5% or less.
      </p>
    </section>
  )
}
