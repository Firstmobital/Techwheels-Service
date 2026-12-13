// Floor board "Download Excel": one row per car shown (same filters), with the floor columns the
// Repair Tracker report already has plus the Floor v2 ones (current job, job status, Step 5 status,
// hold reason, not-needed reasons).
import * as XLSX from 'xlsx'
import {
  currentJob,
  DAMAGE_SIZE_LABEL,
  durationText,
  FLOOR_COLUMNS,
  FLOOR_HOLD_LABEL,
  holdText,
  JOB_STATUS_LABEL,
  jobCell,
  jobOf,
  notNeededReasons,
  personName,
  QC_DEFECT_LABEL,
  TIMING_LABEL,
  type FloorBoardRow,
} from '../../lib/bodyshopFloor/board'
import type { WorkCalendar } from '../../lib/bodyshopSteps/clock'

export type FloorExportFilter = { label: string; value: string }

function istDateTime(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })
}

function daysSince(iso: string | null | undefined): number | '' {
  if (!iso) return ''
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return ''
  return Math.max(0, Math.floor((Date.now() - t) / 86_400_000))
}

export function floorExportRows(rows: FloorBoardRow[], models: Map<number, string>, cal: WorkCalendar): Record<string, unknown>[] {
  return rows.map((r) => {
    const st = r.status
    const cur = currentJob(st)
    const qc = jobOf(st, 'qc')
    const last = qc?.last_check
    return {
      'Reg no.': r.reg_number ?? '',
      'Job card': r.job_card_no ?? '',
      Customer: r.customer_name ?? '',
      Branch: r.branch ?? '',
      'Advisor (SA)': r.sa_name ?? '',
      Model: models.get(r.repair_card_id) ?? '',
      'Bodyshop floor': r.bodyshop_floor ?? '',
      'Floor Incharge': st.incharge ? personName(st.incharge.name) || st.incharge.code : '',
      'Damage size': st.damage_size ? DAMAGE_SIZE_LABEL[st.damage_size] : 'Not set',
      'Board column': FLOOR_COLUMNS.find((c) => c.key === st.column)?.name ?? st.column,
      'Current job': st.column === 'ready_ri' ? 'Floor done' : cur?.label ?? '',
      'Job status': cur ? JOB_STATUS_LABEL[cur.status] : '',
      'Time in job': durationText(cur?.used_minutes, cal),
      'Job limit': durationText(cur?.limit_minutes, cal),
      'Job timing': cur?.timing ? TIMING_LABEL[cur.timing] : '',
      'Step 5 status': st.step5?.status ? TIMING_LABEL[st.step5.status] : '',
      'Time in Step 5': durationText(st.step5?.used_minutes, cal),
      'Step 5 limit': durationText(st.step5?.limit_minutes, cal),
      'On hold': holdText(st) ? 'Yes' : 'No',
      'Hold reason': st.on_hold ? FLOOR_HOLD_LABEL[st.hold_reason ?? ''] ?? st.hold_reason ?? '' : st.waiting_extra_approval ? 'Extra approval' : '',
      'Hold note': st.hold_note ?? '',
      Denting: jobCell(jobOf(st, 'denting')),
      Painting: jobCell(jobOf(st, 'painting')),
      Rubbing: jobCell(jobOf(st, 'rubbing')),
      'Fitting / Technician': jobCell(jobOf(st, 'fitting')),
      EDP: st.edp.status === 'not_needed' ? 'Not needed' : st.edp.name ? `${personName(st.edp.name)} — ${JOB_STATUS_LABEL[st.edp.status === 'not_assigned' ? 'not_assigned' : st.edp.status]}` : 'Not assigned',
      'Quality check': qc ? JOB_STATUS_LABEL[qc.status] : '',
      'Last QC': last ? `${last.result === 'pass' ? 'Pass' : 'Fail'}${last.defect ? ` (${QC_DEFECT_LABEL[last.defect] ?? last.defect})` : ''} ${istDateTime(last.at)}`.trim() : '',
      'Not needed reasons': notNeededReasons(st),
      Workers: st.crew.workers,
      'Not needed': st.crew.not_needed,
      'To assign': st.crew.to_assign,
      'Reopened (QC fail)': st.reopened_count,
      'On floor since': istDateTime(st.arrived_at),
      'Days on floor': daysSince(st.arrived_at),
      'Received at': istDateTime(r.received_at),
      'Days in shop': daysSince(r.received_at),
      'Promised delivery': istDateTime(r.promised_delivery_at),
      'Passed QC at': istDateTime(st.left_floor_at),
    }
  })
}

export function downloadFloorExcel(rows: FloorBoardRow[], models: Map<number, string>, cal: WorkCalendar, filters: FloorExportFilter[]): void {
  const data = floorExportRows(rows, models, cal)
  const wb = XLSX.utils.book_new()
  const ws = XLSX.utils.json_to_sheet(data)
  const headers = Object.keys(data[0] ?? {})
  ws['!cols'] = headers.map((h) => ({
    wch: Math.min(40, Math.max(h.length + 2, ...data.slice(0, 200).map((r) => String(r[h] ?? '').length + 1), 10)),
  }))
  XLSX.utils.book_append_sheet(wb, ws, 'Floor')
  const f = XLSX.utils.aoa_to_sheet([
    ['Bodyshop floor export'],
    ['Exported at', istDateTime(new Date().toISOString())],
    ['Rows', data.length],
    [],
    ['Filter', 'Value'],
    ...filters.map((x) => [x.label, x.value]),
  ])
  f['!cols'] = [{ wch: 18 }, { wch: 40 }]
  XLSX.utils.book_append_sheet(wb, f, 'Filters')
  XLSX.writeFile(wb, `Bodyshop_Floor_${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })}.xlsx`)
}
