import * as XLSX from 'xlsx'
import {
  buildBodyshopBusyPaymentExportRows,
  buildMechanicalBusyPaymentExportRows,
  BUSY_PAYMENT_EXPORT_HEADERS,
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
  classifyBusyExportPreview,
  createBusyPaymentExportBatch,
  fetchAllBusyVoucherFlags,
  getBusyPaymentWorkflowStatus,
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

function periodBounds(range: { from: string; to: string }) {
  const from = range.from || range.to || '2026-09-02'
  const to = range.to || range.from || from
  return { from, to }
}

/** Accounts desk: one-click BUSY payment export (Excel) with automatic server-side batch tracking. */
export async function downloadBusyDeskPaymentExport(input: {
  module: BusyPaymentModule
  mode: BusyPaymentMode
  mechFilter: MechanicalFilter
  bsFilter: BodyshopFilter
  branch?: string | null
}): Promise<{ count: number }> {
  const wf = await getBusyPaymentWorkflowStatus()
  const isMech = input.module === 'mechanical'
  const period = periodBounds(isMech ? input.mechFilter.range : input.bsFilter.range)
  const modeFilter = input.mode as MechanicalPaymentModeFilter

  const mechExport = isMech ? await exportMechanicalCases(input.mechFilter) : null
  const bsExport = isMech ? null : await exportBodyshopCases(input.bsFilter, false)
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

  const result = isMech
    ? buildMechanicalBusyPaymentExportRows({
        cases: mechExport?.cases ?? [],
        lines: mechExport?.lines ?? [],
        paymentModeFilter: modeFilter,
        range: period,
        restrictLinesToRange: false,
        restrictByBusyExportDate: false,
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
    throw new Error(`${result.missingEligibleVoucherCount} eligible receipt(s) lack persisted voucher numbers.`)
  }

  const zipped: BusyExportLineInput[] = result.rows.map((row, i) => {
    const key = result.lineKeys[i]
    if (!key) throw new Error('Export row missing payment line identity')
    return {
      source_module: key.source_module,
      source_line_id: key.source_line_id,
      row_snapshot: row,
      export_date_ymd: key.export_date_ymd,
    }
  })

  const flagRows = await fetchAllBusyVoucherFlags({
    module: input.module,
    mode: input.mode,
    from: period.from,
    to: period.to,
    branch: input.branch ?? null,
  })
  const importedKeys = new Set<string>()
  const unconfirmedKeys = new Set<string>()
  for (const row of flagRows) {
    const k = `${row.source_module}:${row.source_line_id}`
    if (row.imported || row.reconciliation_status === 'verified_imported' || row.needs_busy_correction) {
      importedKeys.add(k)
    }
    if (row.exported_unconfirmed) unconfirmedKeys.add(k)
  }

  const classified = classifyBusyExportPreview({
    lines: zipped,
    periodFrom: period.from,
    periodTo: period.to,
    cutoff: wf.cutoff,
    importedKeys,
    unconfirmedKeys,
    regularExportAllowed: false,
    deskOnly: true,
  })

  if (classified.eligible.length === 0) {
    throw new Error('No vouchers match the current filters and payment mode for this period.')
  }

  const idem = stableBusyExportIdempotencyKey({
    module: input.module,
    mode: input.mode,
    periodFrom: period.from,
    periodTo: period.to,
    scope: 'desk',
    lineIds: classified.eligible.map((l) => ({
      source_module: l.source_module,
      source_line_id: l.source_line_id,
    })),
  })
  await createBusyPaymentExportBatch({
    module: input.module,
    mode: input.mode,
    periodFrom: period.from,
    periodTo: period.to,
    branch: input.branch ?? null,
    exportScope: 'desk',
    lines: classified.eligible,
    idempotencyKey: idem,
  })

  const sheet = XLSX.utils.json_to_sheet(
    classified.eligible.map((l) => l.row_snapshot),
    { header: [...BUSY_PAYMENT_EXPORT_HEADERS] },
  )
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, sheet, 'Payments')
  const fname = input.module === 'mechanical'
    ? 'accounts-mechanical-busy-payments.xlsx'
    : 'accounts-bodyshop-busy-payments.xlsx'
  XLSX.writeFile(wb, fname)

  return { count: classified.eligible.length }
}