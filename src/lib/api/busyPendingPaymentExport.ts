import * as XLSX from 'xlsx'
import {
  BUSY_PAYMENT_EXPORT_HEADERS,
  buildBodyshopBusyPaymentExportRows,
  buildMechanicalBusyPaymentExportRows,
  isBusyPaymentExportBlocked,
  mechanicalExportInvoiceNumbers,
  mechanicalExportJcNumbers,
  mechanicalExportRegNumbers,
  uniqueDmsInvoiceDateByJc,
  type BodyshopPaymentModeFilter,
  type MechanicalPaymentModeFilter,
} from './accounts'
import { exportBodyshopCases, exportMechanicalCases, type BodyshopFilter, type MechanicalFilter } from './accountsDesk'
import {
  createBusyPaymentExportBatch,
  fetchPendingExportEligible,
  stableBusyExportIdempotencyKey,
  type BusyExportLineInput,
  type BusyPaymentMode,
  type BusyPaymentModule,
} from './accountsBusyPaymentExport'
import {
  buildBusyPartyNameByInvoice,
  buildBusyPartyNameByJobCard,
  buildBusyPartyNameByVehicleRegistration,
  dedupeBusyLabourRows,
  fetchBusyLabourRowsByInvoiceNumbers,
  fetchBusyLabourRowsByJobCardNumbers,
  fetchBusyLabourRowsByVehicleRegistrationNumbers,
} from '../busy'

function keyOf(module: BusyPaymentModule, id: number) {
  return `${module}:${id}`
}

async function buildModuleExportLines(input: {
  module: BusyPaymentModule
  mode: BusyPaymentMode
  period: { from: string; to: string }
  eligible: Set<string>
  eligibleSourceLineIds: Set<number>
  mechFilter?: MechanicalFilter
  bsFilter?: BodyshopFilter
}): Promise<BusyExportLineInput[]> {
  const modeFilter = input.mode as MechanicalPaymentModeFilter
  const period = input.period

  const mechExportRaw = input.module === 'mechanical' ? await exportMechanicalCases(input.mechFilter!) : null
  const bsExportRaw = input.module === 'bodyshop' ? await exportBodyshopCases(input.bsFilter!, false) : null

  const mechExport =
    mechExportRaw && input.eligibleSourceLineIds.size > 0
      ? (() => {
          const lines = mechExportRaw.lines.filter((line) => input.eligibleSourceLineIds.has(line.id))
          const receptionIds = new Set(lines.map((line) => line.reception_entry_id))
          return {
            cases: mechExportRaw.cases.filter((c) => receptionIds.has(c.reception_entry_id)),
            lines,
          }
        })()
      : mechExportRaw
  const bsExport =
    bsExportRaw && input.eligibleSourceLineIds.size > 0
      ? (() => {
          const lines = bsExportRaw.lines.filter((line) => input.eligibleSourceLineIds.has(line.id))
          const repairCardIds = new Set(lines.map((line) => line.repair_card_id))
          return {
            ...bsExportRaw,
            cases: bsExportRaw.cases.filter((c) => repairCardIds.has(c.repair_card_id)),
            lines,
          }
        })()
      : bsExportRaw

  const exportCases = mechExport
    ? mechExport.cases
    : (bsExport?.cases ?? []).map((row) => ({
        invoice_number: row.invoice_number,
        jc_number: row.job_card_no,
        reg_number: row.reg_number,
      }))

  const [labourByInvoice, labourByJc, labourByVrn] = await Promise.all([
    fetchBusyLabourRowsByInvoiceNumbers(mechanicalExportInvoiceNumbers(exportCases)),
    fetchBusyLabourRowsByJobCardNumbers(mechanicalExportJcNumbers(exportCases)),
    fetchBusyLabourRowsByVehicleRegistrationNumbers(mechanicalExportRegNumbers(exportCases)),
  ])
  const labour = dedupeBusyLabourRows([...labourByInvoice, ...labourByJc, ...labourByVrn])
  const { partyNameByInvoice, invoiceDateByInvoice } = buildBusyPartyNameByInvoice(labour)
  const { partyNameByJc } = buildBusyPartyNameByJobCard(labour)
  const { partyNameByVrn } = buildBusyPartyNameByVehicleRegistration(labour)
  const dmsByJc = uniqueDmsInvoiceDateByJc(labour)

  const result = input.module === 'mechanical'
    ? buildMechanicalBusyPaymentExportRows({
        cases: mechExport?.cases ?? [],
        lines: mechExport?.lines ?? [],
        paymentModeFilter: modeFilter,
        range: period,
        restrictLinesToRange: true,
        restrictByBusyExportDate: true,
        busyPartyNameByInvoice: partyNameByInvoice,
        busyPartyNameByJc: partyNameByJc,
        busyPartyNameByVrn: partyNameByVrn,
        dmsInvoiceDateByInvoice: invoiceDateByInvoice,
        dmsInvoiceDateByJc: dmsByJc,
      })
    : buildBodyshopBusyPaymentExportRows({
        cases: bsExport?.cases ?? [],
        lines: bsExport?.lines ?? [],
        range: period,
        paymentModeFilter: modeFilter as BodyshopPaymentModeFilter,
        busyPartyNameByInvoice: partyNameByInvoice,
        busyPartyNameByJc: partyNameByJc,
        busyPartyNameByVrn: partyNameByVrn,
        dmsInvoiceDateByInvoice: invoiceDateByInvoice,
        dmsInvoiceDateByJc: dmsByJc,
      })

  if (isBusyPaymentExportBlocked(result)) {
    throw new Error(`${result.missingEligibleVoucherCount} eligible receipt(s) lack persisted voucher numbers (${input.module}).`)
  }

  const out: BusyExportLineInput[] = []
  result.rows.forEach((row, i) => {
    const lk = result.lineKeys[i]
    if (!lk) return
    const k = keyOf(lk.source_module, lk.source_line_id)
    if (!input.eligible.has(k)) return
    out.push({
      source_module: lk.source_module,
      source_line_id: lk.source_line_id,
      row_snapshot: row,
      export_date_ymd: lk.export_date_ymd,
    })
  })
  return out
}

export type PendingBusyExportResult = {
  lines: BusyExportLineInput[]
  mechanicalCount: number
  bodyshopCount: number
  totalAmount: number
}

export async function preparePendingBusyPaymentExport(input: {
  mode: BusyPaymentMode
  from: string
  to: string
  branch?: string | null
  mechFilter: MechanicalFilter
  bsFilter: BodyshopFilter
}): Promise<PendingBusyExportResult> {
  const eligibleList = await fetchPendingExportEligible({
    mode: input.mode,
    from: input.from,
    to: input.to,
    branch: input.branch,
  })
  const eligible = new Set(eligibleList.map((e) => keyOf(e.source_module, e.source_line_id)))
  if (eligible.size === 0) {
    return { lines: [], mechanicalCount: 0, bodyshopCount: 0, totalAmount: 0 }
  }

  const period = { from: input.from, to: input.to }
  const hasMech = eligibleList.some((e) => e.source_module === 'mechanical')
  const hasBs = eligibleList.some((e) => e.source_module === 'bodyshop')

  const mechEligibleLineIds = new Set(
    eligibleList.filter((e) => e.source_module === 'mechanical').map((e) => e.source_line_id),
  )
  const bsEligibleLineIds = new Set(
    eligibleList.filter((e) => e.source_module === 'bodyshop').map((e) => e.source_line_id),
  )

  const mechLines = hasMech
    ? await buildModuleExportLines({
        module: 'mechanical',
        mode: input.mode,
        period,
        eligible,
        eligibleSourceLineIds: mechEligibleLineIds,
        mechFilter: { ...input.mechFilter, range: period },
      })
    : []
  const bsLines = hasBs
    ? await buildModuleExportLines({
        module: 'bodyshop',
        mode: input.mode,
        period,
        eligible,
        eligibleSourceLineIds: bsEligibleLineIds,
        bsFilter: { ...input.bsFilter, range: period },
      })
    : []

  const lines = [...mechLines, ...bsLines].sort((a, b) => {
    const d = a.export_date_ymd.localeCompare(b.export_date_ymd)
    if (d !== 0) return d
    return String(a.row_snapshot.voucher_no ?? '').localeCompare(String(b.row_snapshot.voucher_no ?? ''))
  })
  const totalAmount = lines.reduce((s, l) => s + Number(l.row_snapshot['Amount DR'] ?? 0), 0)
  return {
    lines,
    mechanicalCount: mechLines.length,
    bodyshopCount: bsLines.length,
    totalAmount,
  }
}

export async function recordAndDownloadPendingBusyExport(input: {
  mode: BusyPaymentMode
  from: string
  to: string
  branch?: string | null
  lines: BusyExportLineInput[]
}): Promise<void> {
  if (input.lines.length === 0) throw new Error('No pending vouchers to export')
  const exportScope = 'desk' as const

  const byModule = new Map<BusyPaymentModule, BusyExportLineInput[]>()
  for (const line of input.lines) {
    const list = byModule.get(line.source_module) ?? []
    list.push(line)
    byModule.set(line.source_module, list)
  }

  const snapshotByKey = new Map<string, BusyExportLineInput['row_snapshot']>()

  for (const [module, lines] of byModule) {
    const idem = stableBusyExportIdempotencyKey({
      module,
      mode: input.mode,
      periodFrom: input.from,
      periodTo: input.to,
      scope: exportScope,
      lineIds: lines.map((l) => ({ source_module: l.source_module, source_line_id: l.source_line_id })),
    })
    const { lines: saved } = await createBusyPaymentExportBatch({
      module,
      mode: input.mode,
      periodFrom: input.from,
      periodTo: input.to,
      branch: input.branch ?? null,
      exportScope,
      lines,
      idempotencyKey: idem,
    })
    for (const s of saved) {
      snapshotByKey.set(keyOf(s.source_module, s.source_line_id), s.row_snapshot)
    }
    for (const l of lines) {
      if (!snapshotByKey.has(keyOf(l.source_module, l.source_line_id))) {
        snapshotByKey.set(keyOf(l.source_module, l.source_line_id), l.row_snapshot)
      }
    }
  }

  const sheet = XLSX.utils.json_to_sheet(
    input.lines.map((l) => snapshotByKey.get(keyOf(l.source_module, l.source_line_id)) ?? l.row_snapshot),
    { header: [...BUSY_PAYMENT_EXPORT_HEADERS] },
  )
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, sheet, 'Payments')
  const label = `${input.from}_${input.to}`.replace(/-/g, '')
  XLSX.writeFile(wb, `accounts-busy-pending-${input.mode}-${label}.xlsx`)
}