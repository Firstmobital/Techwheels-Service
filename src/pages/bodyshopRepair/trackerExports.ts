// Repair Tracker exports: "Download Excel" (the cars on the board) and "Generate report"
// (operational snapshot: aging, floor, denting/painting process, floor team), both with
// step, step status and hold reason (acceptance check 11).
import * as XLSX from 'xlsx'
import { STAGE_LABELS, type RepairCard } from '../../lib/api/bodyshopRepair'
import { TRACKER_GAP_LABELS, type TrackerGapRow } from '../../lib/api/bodyshopDmsMissing'
import { supabase } from '../../lib/supabase'
import {
  buildTrackerStatusReportRows,
  fetchActiveAssignmentsForReport,
  trackerStatusReportToAoA,
} from '../../lib/bodyshopTrackerStatusReport'
import { loadBodyshopInsurerIdentityMap } from '../../lib/bodyshopInsurerIdentity'
import {
  CUSTOMER_GROUP_LABEL,
  formatWorkingDuration,
  PAYMENT_TYPE_LABEL,
  STEP_STATUS_LABEL,
  stepDef,
  type WorkCalendar,
} from '../../lib/bodyshopSteps'
import type { BoardCard } from './useRepairBoard'

export type ExportFilterLine = { label: string; value: string }

/** The board loads only its own columns; the status report needs the whole card, so read it here (in the board's order). */
async function fullCards(ids: number[]): Promise<RepairCard[]> {
  const byId = new Map<number, RepairCard>()
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase.from('bodyshop_repair_cards').select('*').in('id', ids.slice(i, i + 200))
    if (error) throw new Error(error.message || 'Could not load the cars for the report.')
    for (const c of (data ?? []) as RepairCard[]) byId.set(c.id, c)
  }
  return ids.map((id) => byId.get(id)).filter((c): c is RepairCard => c != null)
}

function istDateTime(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })
}

function stepColumns(b: BoardCard, cal: WorkCalendar) {
  return {
    Step: b.step,
    'Step name': stepDef(b.step)?.name ?? '',
    'Step status': b.status ? STEP_STATUS_LABEL[b.status] : '',
    'Time in step': b.usedMinutes == null ? '' : formatWorkingDuration(b.usedMinutes, cal),
    'Step limit': b.limitMinutes == null ? '' : formatWorkingDuration(b.limitMinutes, cal),
    'Due at': istDateTime(b.dueAt),
    'Hold reason': b.holdLabel ?? '',
    'What is missing': b.missing == null ? '' : b.missing.map((m) => m.label).join('; '),
  }
}

function filterSheet(filters: ExportFilterLine[], rows: number): XLSX.WorkSheet {
  const ws = XLSX.utils.aoa_to_sheet([
    ['Repair Tracker export'],
    ['Exported at', istDateTime(new Date().toISOString())],
    ['Rows', rows],
    [],
    ['Filter', 'Value'],
    ...filters.map((f) => [f.label, f.value]),
  ])
  ws['!cols'] = [{ wch: 18 }, { wch: 40 }]
  return ws
}

function autoCols(rows: Record<string, unknown>[]): { wch: number }[] {
  const headers = Object.keys(rows[0] ?? {})
  return headers.map((h) => ({
    wch: Math.min(40, Math.max(h.length + 2, ...rows.slice(0, 200).map((r) => String(r[h] ?? '').length + 1), 10)),
  }))
}

function fileStamp(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
}

/** "Download Excel": one row per car shown on the board (same filters). */
export function downloadBoardExcel(cards: BoardCard[], cal: WorkCalendar, filters: ExportFilterLine[]): void {
  const rows = cards.map((b) => {
    const c = b.card
    const oldStage = c.operational_stage ?? c.current_stage
    return {
      'Reg no.': c.reg_number ?? '',
      'Job card': c.job_card_no ?? '',
      Customer: c.customer_name ?? '',
      Phone: c.customer_phone ?? '',
      Branch: c.branch ?? '',
      Advisor: c.sa_name ?? c.sa_employee_code ?? '',
      'Payment type': b.paymentType ? PAYMENT_TYPE_LABEL[b.paymentType] : '',
      'Customer group': b.customerGroup ? CUSTOMER_GROUP_LABEL[b.customerGroup] : '',
      ...stepColumns(b, cal),
      'Old stage': oldStage ?? '',
      'Old stage name': oldStage ? STAGE_LABELS[oldStage] ?? '' : '',
      'Overall status': c.overall_status,
      'Received at': istDateTime(c.received_at ?? c.created_at),
      'Promised delivery': istDateTime(c.promised_delivery_at),
      Insurer: c.insurance_company ?? '',
      'Claim intimation no.': c.claim_intimation_no ?? '',
      'Estimate (INR)': c.estimated_amount ?? '',
      'Billed (INR)': c.billed_amount ?? '',
      'DO amount (INR)': c.do_amount ?? '',
      'Bodyshop floor': c.bodyshop_floor ?? '',
    }
  })
  const wb = XLSX.utils.book_new()
  const ws = XLSX.utils.json_to_sheet(rows)
  ws['!cols'] = autoCols(rows)
  XLSX.utils.book_append_sheet(wb, ws, 'Cars')
  XLSX.utils.book_append_sheet(wb, filterSheet(filters, rows.length), 'Filters')
  XLSX.writeFile(wb, `Repair_Tracker_${fileStamp()}.xlsx`)
}

/** "Download this list" on the Gaps & health tab. */
export function downloadGapsExcel(gaps: TrackerGapRow[], filters: ExportFilterLine[]): void {
  const rows = gaps.map((g) => ({
    Date: g.event_date ?? '',
    'Date is': g.period_basis === 'reception' ? 'Reception' : 'DMS invoice',
    Branch: g.dms_branch ?? '',
    Gap: TRACKER_GAP_LABELS[g.gap_type],
    'Reg no.': g.reg_number ?? '',
    Customer: g.customer_name ?? '',
    'Job card': g.job_card_number ?? '',
    Invoice: g.invoice_number ?? '',
    'Amount (INR)': g.total_invoice_amount ?? '',
    Note: g.tracker_note ?? '',
    'Repair card id': g.tracker_card_ids[0] ?? '',
    'Reception entry id': g.reception_entry_id ?? '',
    'DMS advisor code': g.dms_sa_employee_code ?? '',
    'DMS model': g.dms_model_hint ?? '',
    'EV / PV': g.dms_portal ?? '',
    'Owner phone': g.dms_owner_phone ?? '',
  }))
  const wb = XLSX.utils.book_new()
  const ws = XLSX.utils.json_to_sheet(rows)
  ws['!cols'] = autoCols(rows)
  XLSX.utils.book_append_sheet(wb, ws, 'Gaps')
  XLSX.utils.book_append_sheet(wb, filterSheet(filters, rows.length), 'Filters')
  XLSX.writeFile(wb, `Repair_Tracker_Gaps_${fileStamp()}.xlsx`)
}

/** "Generate report": the existing operational snapshot, plus step columns and a by-step summary. */
export async function downloadStatusReport(cards: BoardCard[], cal: WorkCalendar, filters: ExportFilterLine[]): Promise<number> {
  const raw = await fullCards(cards.map((b) => b.card.id))
  const maps = await fetchActiveAssignmentsForReport(raw)
  const identity = await loadBodyshopInsurerIdentityMap().catch(() => new Map())
  const stageOf = (c: (typeof raw)[number]) => c.operational_stage ?? c.current_stage ?? 1
  const rows = buildTrackerStatusReportRows(raw, maps, stageOf, (c) => Math.max(0, Math.min(17, stageOf(c) - 1)), identity)
  const byId = new Map(cards.map((b) => [b.card.id, b]))

  const aoa = trackerStatusReportToAoA(rows)
  const extraHeaders = ['Step', 'Step name', 'Step status', 'Time in step', 'Step limit', 'Due at', 'Hold reason', 'What is missing']
  aoa[0] = [...extraHeaders, ...aoa[0]]
  for (let i = 0; i < raw.length; i++) {
    const b = byId.get(raw[i].id)
    const extra = b ? Object.values(stepColumns(b, cal)) : extraHeaders.map(() => '')
    aoa[i + 1] = [...(extra as (string | number)[]), ...aoa[i + 1]]
  }

  const summary: (string | number)[][] = [['Step', 'Step name', 'Cars', 'Overdue', 'Due soon', 'On hold']]
  for (let s = 1; s <= 9; s++) {
    const inStep = cards.filter((b) => b.step === s)
    summary.push([
      s,
      stepDef(s)?.name ?? '',
      inStep.length,
      inStep.filter((b) => b.status === 'overdue').length,
      inStep.filter((b) => b.status === 'due_soon').length,
      inStep.filter((b) => b.holdLabel).length,
    ])
  }

  const wb = XLSX.utils.book_new()
  const sumWs = XLSX.utils.aoa_to_sheet(summary)
  sumWs['!cols'] = [{ wch: 6 }, { wch: 28 }, { wch: 8 }, { wch: 9 }, { wch: 9 }, { wch: 8 }]
  XLSX.utils.book_append_sheet(wb, sumWs, 'By step')
  const ws = XLSX.utils.aoa_to_sheet(aoa)
  ws['!cols'] = (aoa[0] ?? []).map((h) => ({ wch: Math.min(Math.max(String(h).length + 2, 10), 40) }))
  XLSX.utils.book_append_sheet(wb, ws, 'Vehicle detail')
  XLSX.utils.book_append_sheet(wb, filterSheet(filters, rows.length), 'Filters')
  XLSX.writeFile(wb, `Repair_Status_Report_${fileStamp()}.xlsx`)
  return rows.length
}
