import { excelCellDateYmd } from '../excelDate.ts'
import { resolveBusyBranch, resolveDebtorGroup, type BusyBranch } from './branch.ts'
import { formatBusyBillDate, isDateInInclusiveRange, isIsoDate } from './dates.ts'
import {
  busyVoucherSeries,
  expectedPrefixForPortal,
  invoiceMatchesPortalSeries,
  isCancelledInvoiceStatus,
  normalizeInvoiceNumber,
  normalizePortal,
} from './eligibility.ts'
import { BUSY_INSURANCE_MASTER, matchBusyInsurance, readAuthoritativeGstin, type BusyInsuranceMasterRow } from './insuranceMaster.ts'
import { inclusiveFromNet, inclusiveFromNetAndTax, parseAmount, roundOffToNearestRupee, roundPaise, toPaise } from './money.ts'
import { classifyBusyInvoice, PDI_PARTY_NAME, resolvePartyName } from './partyName.ts'
import type {
  BusyClassification,
  BusyLabourRow,
  BusyPartsAccountMasterRow,
  BusyPartsLine,
  BusyRowStatus,
} from './types.ts'
import { ITEM_LABOUR_18, ITEM_SPARE_PARTS_18, ITEM_SPARE_PARTS_5, ROUND_OFF_MINUS, ROUND_OFF_PLUS } from './types.ts'
import type { VehiclePortal } from './types.ts'

export interface BusyPreviewRow {
  status: BusyRowStatus
  invoiceDate: string
  invoiceNumber: string
  portal: VehiclePortal | ''
  jobCard: string
  classification: BusyClassification | ''
  branch: BusyBranch | ''
  partyName: string
  debtorGroup: string
  gstin: string
  vehicleRegistration: string
  parts5: number
  parts18: number
  labour: number
  roundOff: number
  hasParts5Line: boolean
  total: number
  issue: string
  exclusionKind: 'series' | 'date' | 'cancelled' | 'empty' | ''
}

export interface InvoiceVoucherRow {
  'Bill date': string
  'bill no': string
  'Party Name': string
  'Item Name': string
  Qty: number
  Price: number
  Amount: number
  naration: string
  Series: string
  'Rounded Off (-)': number | ''
  'Rounded Off (+)': number | ''
}

export interface PartyAccountRow {
  'Party Name': string
  Group: string
  GSTIN: string
}

export interface BusyTransformResult {
  preview: BusyPreviewRow[]
  invoiceRows: InvoiceVoucherRow[]
  partyRows: PartyAccountRow[]
  unmatchedParts: BusyPartsLine[]
  summary: {
    eligible: number
    pv: number
    ev: number
    parts5: number
    parts18: number
    labour: number
    distinctParties: number
    ready: number
    blocked: number
    excluded: number
    warnings: number
    unmappedBodyshop: number
  }
}

function normalizeJobCard(raw: unknown): string {
  return String(raw ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
}

/** Labour voucher identity: portal + normalized invoice number + ISO invoice date. */
function partsLineMatchesLabourVoucher(
  line: BusyPartsLine,
  portal: VehiclePortal,
  labourInvoiceNumber: string,
  labourInvoiceDate: string,
): boolean {
  if (line.portal !== portal) return false
  const partsInvoice = normalizeInvoiceNumber(line.invoiceNumber)
  if (!partsInvoice || partsInvoice.toUpperCase() !== labourInvoiceNumber.toUpperCase()) return false
  return String(line.invoiceDate ?? '').slice(0, 10) === labourInvoiceDate
}

function labourDateIso(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return excelCellDateYmd(value)
  }
  const raw = String(value ?? '').trim()
  if (!raw) return null
  if (isIsoDate(raw.slice(0, 10))) return raw.slice(0, 10)
  return null
}

function labourKey(jobCard: string, invoiceNumber: string, invoiceDate: string): string {
  return `${jobCard}::${invoiceNumber}::${invoiceDate}`
}

function aggregateParts(lines: BusyPartsLine[]): {
  parts5: number
  parts18: number
  hasParts5Line: boolean
  gstIssue: string | null
} {
  let net5 = 0
  let tax5 = 0
  let hasTax5 = true
  let net18 = 0
  let tax18 = 0
  let hasTax18 = true
  let hasParts5Line = false
  const gstIssues: string[] = []

  for (const line of lines) {
    if (line.gstIssue || line.gstRate == null) {
      gstIssues.push(line.gstIssue || `unsupported GST on row ${line.sourceRowNumber}`)
      continue
    }
    if (line.gstRate === 5) {
      hasParts5Line = true
      net5 += line.netAmount
      if (line.taxAmount == null) hasTax5 = false
      else tax5 += line.taxAmount
    } else {
      net18 += line.netAmount
      if (line.taxAmount == null) hasTax18 = false
      else tax18 += line.taxAmount
    }
  }

  return {
    parts5: net5 === 0 ? 0 : hasTax5 ? inclusiveFromNetAndTax(net5, tax5) : inclusiveFromNet(net5, 5),
    parts18: net18 === 0 ? 0 : hasTax18 ? inclusiveFromNetAndTax(net18, tax18) : inclusiveFromNet(net18, 18),
    hasParts5Line,
    gstIssue: gstIssues.length > 0 ? gstIssues.join('; ') : null,
  }
}

function partsAccountCodeOf(line: BusyPartsLine): string {
  return String(line.accountCode ?? '').trim().toUpperCase()
}

function partsAccountMasterByCode(
  rows: readonly BusyPartsAccountMasterRow[] | undefined,
): Map<string, BusyPartsAccountMasterRow> {
  const map = new Map<string, BusyPartsAccountMasterRow>()
  for (const row of rows ?? []) {
    const code = String(row.code ?? '').trim().toUpperCase()
    if (!code || map.has(code)) continue
    map.set(code, {
      code,
      partyName: String(row.partyName ?? '').replace(/\s+/g, ' ').trim(),
      gstin: String(row.gstin ?? '').replace(/[\s-]/g, '').toUpperCase(),
      busyGroup: String(row.busyGroup ?? '').replace(/\s+/g, ' ').trim(),
    })
  }
  return map
}

/**
 * Parts invoices with no Labour row become vouchers only when every line
 * shares one account code that exists in the dealer master. Labour-owned
 * bill numbers and unmapped Parts stay on the existing path.
 */
function buildPartsOnlyDealerPreviews(input: {
  preview: BusyPreviewRow[]
  partsLines: BusyPartsLine[]
  labourMatchedSourceRowKeys: Set<string>
  fromDate: string
  toDate: string
  masterByCode: Map<string, BusyPartsAccountMasterRow>
}): { previews: BusyPreviewRow[]; consumed: Set<BusyPartsLine> } {
  const consumed = new Set<BusyPartsLine>()
  const previews: BusyPreviewRow[] = []
  if (input.masterByCode.size === 0) return { previews, consumed }

  const labourOwnedInvoices = new Set(
    input.preview
      .map((row) => normalizeInvoiceNumber(row.invoiceNumber).toUpperCase())
      .filter(Boolean),
  )

  const groups = new Map<string, BusyPartsLine[]>()
  for (const line of input.partsLines) {
    if (line.sourceRowKey && input.labourMatchedSourceRowKeys.has(line.sourceRowKey)) continue
    const invoiceKey = normalizeInvoiceNumber(line.invoiceNumber).toUpperCase()
    if (!invoiceKey || labourOwnedInvoices.has(invoiceKey)) continue
    const groupKey = `${line.portal}::${invoiceKey}`
    const list = groups.get(groupKey) ?? []
    list.push(line)
    groups.set(groupKey, list)
  }

  for (const lines of groups.values()) {
    const invoiceNumber = normalizeInvoiceNumber(lines[0]?.invoiceNumber)
    const portal = lines[0]?.portal
    if (!invoiceNumber || !portal) continue

    const dates = [...new Set(lines.map((line) => String(line.invoiceDate ?? '').slice(0, 10)).filter(Boolean))]
    const codes = lines.map(partsAccountCodeOf)
    const code = codes[0] ?? ''
    const mapped = code ? input.masterByCode.get(code) : undefined
    const uniformMapped = Boolean(
      mapped
      && dates.length === 1
      && codes.every((value) => value === code),
    )
    if (!uniformMapped || !mapped) continue

    for (const line of lines) consumed.add(line)

    const invoiceDate = dates[0]
    const jobCard = [...new Set(lines.map((line) => String(line.jobCardNumber ?? '').trim()).filter(Boolean))].join(', ')
    const base = {
      invoiceDate,
      invoiceNumber,
      portal,
      jobCard,
      classification: 'Dealer' as const,
      partyName: mapped.partyName,
      debtorGroup: mapped.busyGroup,
      gstin: mapped.gstin,
    }

    if (!isDateInInclusiveRange(invoiceDate, input.fromDate, input.toDate)) {
      previews.push({
        ...emptyAmounts(base),
        status: 'excluded',
        issue: 'Invoice date is outside the selected range',
        exclusionKind: 'date',
      })
      continue
    }

    if (!invoiceMatchesPortalSeries(invoiceNumber, portal)) {
      previews.push({
        ...emptyAmounts(base),
        status: 'excluded',
        issue: `${portal} invoices require prefix ${expectedPrefixForPortal(portal)}`,
        exclusionKind: 'series',
      })
      continue
    }

    const partsAgg = aggregateParts(lines)
    const blocked = Boolean(partsAgg.gstIssue)
    const subtotal = roundPaise(partsAgg.parts5 + partsAgg.parts18)
    const roundOff = roundOffToNearestRupee(subtotal)
    previews.push({
      status: blocked ? 'blocked' : 'ready',
      invoiceDate,
      invoiceNumber,
      portal,
      jobCard,
      classification: 'Dealer',
      branch: '',
      partyName: mapped.partyName,
      debtorGroup: mapped.busyGroup,
      gstin: mapped.gstin,
      vehicleRegistration: '',
      parts5: partsAgg.parts5,
      parts18: partsAgg.parts18,
      labour: 0,
      roundOff,
      hasParts5Line: partsAgg.hasParts5Line,
      total: roundPaise(subtotal + roundOff),
      issue: partsAgg.gstIssue ?? '',
      exclusionKind: '',
    })
  }

  return { previews, consumed }
}

function emptyAmounts(input: {
  invoiceDate: string
  invoiceNumber: string
  portal: VehiclePortal
  jobCard: string
  classification: BusyClassification
  partyName: string
  debtorGroup: string
  gstin: string
}): Omit<BusyPreviewRow, 'status' | 'issue' | 'exclusionKind'> {
  return {
    invoiceDate: input.invoiceDate,
    invoiceNumber: input.invoiceNumber,
    portal: input.portal,
    jobCard: input.jobCard,
    classification: input.classification,
    branch: '',
    partyName: input.partyName,
    debtorGroup: input.debtorGroup,
    gstin: input.gstin,
    vehicleRegistration: '',
    parts5: 0,
    parts18: 0,
    labour: 0,
    roundOff: 0,
    hasParts5Line: false,
    total: 0,
  }
}

export function transformBusyAccounting(input: {
  labourRows: BusyLabourRow[]
  partsLines: BusyPartsLine[]
  fromDate: string
  toDate: string
  insuranceMaster?: readonly BusyInsuranceMasterRow[]
  partsAccountMaster?: readonly BusyPartsAccountMasterRow[]
}): BusyTransformResult {
  const insuranceMaster = input.insuranceMaster && input.insuranceMaster.length > 0
    ? input.insuranceMaster
    : BUSY_INSURANCE_MASTER
  const partsByJob = new Map<string, BusyPartsLine[]>()
  for (const line of input.partsLines) {
    const key = `${line.portal}::${normalizeJobCard(line.jobCardNumber)}`
    const list = partsByJob.get(key) ?? []
    list.push(line)
    partsByJob.set(key, list)
  }

  const labourMatchedSourceRowKeys = new Set<string>()
  const preview: BusyPreviewRow[] = []
  const invoiceNumberOwners = new Map<string, string[]>()

  for (const labour of input.labourRows) {
    const invoiceNumber = normalizeInvoiceNumber(labour.invoice_number)
    const invoiceDate = labourDateIso(labour.invoice_date)
    const portal = normalizePortal(labour.portal)
    const jobCard = String(labour.job_card_number ?? '').trim()
    const labourAmountRaw = parseAmount(labour.final_labour_amount)
    const labourAmount = labourAmountRaw == null ? 0 : roundPaise(labourAmountRaw)
    const vehicleRegistration = String(labour.vehicle_registration_number ?? '').replace(/\s+/g, ' ').trim()

    if (!invoiceNumber) {
      preview.push(blockedPreview({
        invoiceDate: invoiceDate ?? '',
        invoiceNumber: '',
        portal: portal ?? '',
        jobCard,
        issue: 'Labour invoice number is missing',
      }))
      continue
    }

    if (!invoiceDate) {
      preview.push(blockedPreview({
        invoiceDate: '',
        invoiceNumber,
        portal: portal ?? '',
        jobCard,
        issue: 'Labour invoice date is missing or invalid',
      }))
      continue
    }

    if (!isDateInInclusiveRange(invoiceDate, input.fromDate, input.toDate)) {
      preview.push(excludedPreview({
        invoiceDate,
        invoiceNumber,
        portal: portal ?? '',
        jobCard,
        issue: 'Invoice date is outside the selected range',
        exclusionKind: 'date',
      }))
      continue
    }

    if (isCancelledInvoiceStatus(labour.invoice_status)) {
      preview.push(excludedPreview({
        invoiceDate,
        invoiceNumber,
        portal: portal ?? '',
        jobCard,
        issue: 'Cancelled invoice',
        exclusionKind: 'cancelled',
      }))
      continue
    }

    if (!portal) {
      preview.push(blockedPreview({
        invoiceDate,
        invoiceNumber,
        portal: '',
        jobCard,
        issue: 'PV/EV portal is missing on the Labour row',
      }))
      continue
    }

    if (!invoiceMatchesPortalSeries(invoiceNumber, portal)) {
      preview.push(excludedPreview({
        invoiceDate,
        invoiceNumber,
        portal,
        jobCard,
        issue: `${portal} invoices require prefix ${expectedPrefixForPortal(portal)}`,
        exclusionKind: 'series',
      }))
      continue
    }

    const branch = resolveBusyBranch(labour.sr_assigned_to)
    if (!branch) {
      preview.push(blockedPreview({
        invoiceDate,
        invoiceNumber,
        portal,
        jobCard,
        issue: 'SR Assigned To is missing; branch cannot be resolved',
      }))
      continue
    }

    const classification = classifyBusyInvoice(labour.sr_type, labour.account)
    const party = resolvePartyName({
      classification,
      firstName: labour.first_name,
      lastName: labour.last_name,
      account: labour.account,
      branch,
      vehicleRegistrationNumber: labour.vehicle_registration_number,
    })

    const insurance = classification === 'Bodyshop' ? matchBusyInsurance(labour.account, insuranceMaster) : null
    const customerGstin = readAuthoritativeGstin(labour.gstin)
    const debtorGroup = classification === 'PDI'
      ? resolveDebtorGroup('Sitapura')
      : classification === 'Bodyshop'
        ? (insurance?.match?.busyGroup ?? '')
        : resolveDebtorGroup(branch)
    const gstin = classification === 'Bodyshop'
      ? (insurance?.match?.gstin ?? '')
      : customerGstin

    const partsKey = `${portal}::${normalizeJobCard(jobCard)}`
    const jobCardParts = partsByJob.get(partsKey) ?? []
    const voucherParts = jobCardParts.filter((line) =>
      partsLineMatchesLabourVoucher(line, portal, invoiceNumber, invoiceDate),
    )
    for (const line of voucherParts) {
      if (line.sourceRowKey) labourMatchedSourceRowKeys.add(line.sourceRowKey)
    }

    const partsAgg = aggregateParts(voucherParts)
    const foreignJobCardParts = jobCardParts.filter(
      (line) => !partsLineMatchesLabourVoucher(line, portal, invoiceNumber, invoiceDate),
    )
    const mismatchedInvoices = [...new Set(
      foreignJobCardParts
        .map((line) => normalizeInvoiceNumber(line.invoiceNumber))
        .filter(Boolean),
    )]
    const mismatchedDates = [...new Set(
      foreignJobCardParts
        .map((line) => String(line.invoiceDate ?? '').slice(0, 10))
        .filter(Boolean),
    )]

    const issues: string[] = []
    if (party.issue) issues.push(party.issue)
    if (insurance?.issue) issues.push(insurance.issue)
    if (partsAgg.gstIssue) issues.push(partsAgg.gstIssue)
    if (jobCardParts.length > 0 && voucherParts.length === 0) {
      issues.push(`Parts exist for this job card but none match Labour invoice ${invoiceNumber} dated ${invoiceDate}`)
    }
    if (voucherParts.length > 0 && mismatchedInvoices.length > 0) {
      issues.push(`Parts Invoice_No ${mismatchedInvoices.join(', ')} on this job card stored but ignored; Labour invoice ${invoiceNumber} used`)
    }
    if (voucherParts.length > 0 && mismatchedDates.length > 0) {
      issues.push(`Parts Invoice_Date ${mismatchedDates.join(', ')} on this job card stored but ignored; Labour invoice date ${invoiceDate} used`)
    }

    const blocked = Boolean(
      party.issue
      || insurance?.issue
      || partsAgg.gstIssue
      || (jobCardParts.length > 0 && voucherParts.length === 0),
    )
    const warning = !blocked && voucherParts.length > 0 && foreignJobCardParts.length > 0
    const status: BusyRowStatus = blocked ? 'blocked' : warning ? 'warning' : 'ready'
    const subtotal = roundPaise(partsAgg.parts5 + partsAgg.parts18 + labourAmount)
    const roundOff = roundOffToNearestRupee(subtotal)
    const total = roundPaise(subtotal + roundOff)

    preview.push({
      status,
      invoiceDate,
      invoiceNumber,
      portal,
      jobCard,
      classification,
      branch,
      partyName: party.partyName ?? '',
      debtorGroup,
      gstin,
      vehicleRegistration,
      parts5: partsAgg.parts5,
      parts18: partsAgg.parts18,
      labour: labourAmount,
      roundOff,
      hasParts5Line: partsAgg.hasParts5Line,
      total,
      issue: issues.join('; '),
      exclusionKind: '',
    })

    const owners = invoiceNumberOwners.get(invoiceNumber.toUpperCase()) ?? []
    owners.push(labourKey(jobCard, invoiceNumber, invoiceDate))
    invoiceNumberOwners.set(invoiceNumber.toUpperCase(), owners)
  }

  const duplicateInvoices = new Set(
    [...invoiceNumberOwners.entries()]
      .filter(([, owners]) => new Set(owners).size > 1)
      .map(([invoice]) => invoice),
  )

  for (const row of preview) {
    if (!row.invoiceNumber) continue
    if (!duplicateInvoices.has(row.invoiceNumber.toUpperCase())) continue
    if (row.status === 'excluded') continue
    row.status = 'blocked'
    row.issue = [row.issue, 'Duplicate Labour invoice number'].filter(Boolean).join('; ')
  }

  const dealer = buildPartsOnlyDealerPreviews({
    preview,
    partsLines: input.partsLines,
    labourMatchedSourceRowKeys,
    fromDate: input.fromDate,
    toDate: input.toDate,
    masterByCode: partsAccountMasterByCode(input.partsAccountMaster),
  })
  preview.push(...dealer.previews)

  const unmatchedParts = input.partsLines.filter((line) => {
    if (line.sourceRowKey && labourMatchedSourceRowKeys.has(line.sourceRowKey)) return false
    return !dealer.consumed.has(line)
  })

  const exportable = preview.filter((row) => row.status === 'ready' || row.status === 'warning')
  const invoiceRows: InvoiceVoucherRow[] = []

  for (const row of exportable) {
    const voucherNarration = buildNarration(row)
    // 5% row only when matched Parts data has a genuine 5% GST line (not amount > 0).
    // 18% Parts and Labour rows are always emitted, including Amount 0.
    // Round Off is columns J/K on one host row, never an Item Name line.
    const itemRows: Array<{ itemName: string; amount: number }> = []
    if (row.hasParts5Line) itemRows.push({ itemName: ITEM_SPARE_PARTS_5, amount: row.parts5 })
    itemRows.push({ itemName: ITEM_SPARE_PARTS_18, amount: row.parts18 })
    itemRows.push({ itemName: ITEM_LABOUR_18, amount: row.labour })
    for (let index = 0; index < itemRows.length; index += 1) {
      const item = itemRows[index]
      invoiceRows.push(voucherRow(row, item.itemName, item.amount, voucherNarration, index === 0))
    }
  }

  const partySeen = new Set<string>()
  const partyRows: PartyAccountRow[] = []
  for (const row of exportable) {
    // Dealer-master parties already exist in BUSY ERP. Classification is the
    // authority; BUSY Group text is not, because other parties can share it.
    if (row.classification === 'Dealer') continue
    const key = row.partyName
    if (!key || partySeen.has(key)) continue
    partySeen.add(key)
    partyRows.push({ 'Party Name': row.partyName, Group: row.debtorGroup, GSTIN: row.gstin })
  }

  const ready = preview.filter((row) => row.status === 'ready').length
  const blocked = preview.filter((row) => row.status === 'blocked').length
  const excluded = preview.filter((row) => row.status === 'excluded').length
  const warnings = preview.filter((row) => row.status === 'warning').length
  const unmappedBodyshop = preview.filter((row) => /Unmapped Bodyshop insurance company|Ambiguous Bodyshop insurance company/.test(row.issue)).length
  const eligible = exportable.length

  return {
    preview,
    invoiceRows,
    partyRows,
    unmatchedParts,
    summary: {
      eligible,
      pv: exportable.filter((row) => row.portal === 'PV').length,
      ev: exportable.filter((row) => row.portal === 'EV').length,
      parts5: fromPaiseSum(exportable.map((row) => row.parts5)),
      parts18: fromPaiseSum(exportable.map((row) => row.parts18)),
      labour: fromPaiseSum(exportable.map((row) => row.labour)),
      distinctParties: partyRows.length,
      ready,
      blocked,
      excluded,
      warnings,
      unmappedBodyshop,
    },
  }
}

function fromPaiseSum(values: number[]): number {
  return roundPaise(fromPaiseTotal(values))
}

function fromPaiseTotal(values: number[]): number {
  return values.reduce((sum, value) => sum + toPaise(value), 0) / 100
}

function buildNarration(row: BusyPreviewRow): string {
  // Reference Invoice format.xlsx was not in the workspace. Vehicle registration
  // is the established DMS narration component available on Labour rows.
  if (row.classification === 'PDI') return PDI_PARTY_NAME
  if (row.classification === 'Dealer') return row.jobCard
  return row.vehicleRegistration || row.jobCard
}

/** First name in final export order. BUSY reads Round Off only from that row. */
export function selectRoundOffHostItem(itemNames: readonly string[]): string {
  return itemNames[0] ?? ''
}

/**
 * Signed difference stays in preview.roundOff.
 * The workbook writes the magnitude in only one column, and only on the host row.
 * The other column, non-host rows, and a zero difference stay blank.
 */
export function roundOffExportCells(signedRoundOff: number, isHost: boolean): Pick<InvoiceVoucherRow, 'Rounded Off (-)' | 'Rounded Off (+)'> {
  if (!isHost || signedRoundOff === 0) {
    return { [ROUND_OFF_MINUS]: '', [ROUND_OFF_PLUS]: '' }
  }
  if (signedRoundOff < 0) {
    return { [ROUND_OFF_MINUS]: roundPaise(Math.abs(signedRoundOff)), [ROUND_OFF_PLUS]: '' }
  }
  return { [ROUND_OFF_MINUS]: '', [ROUND_OFF_PLUS]: roundPaise(signedRoundOff) }
}

function voucherRow(row: BusyPreviewRow, itemName: string, amount: number, narration: string, isRoundOffHost: boolean): InvoiceVoucherRow {
  return {
    'Bill date': formatBusyBillDate(row.invoiceDate),
    'bill no': row.invoiceNumber,
    'Party Name': row.partyName,
    'Item Name': itemName,
    Qty: 0,
    Price: 0,
    Amount: amount,
    naration: narration,
    Series: busyVoucherSeries(row.invoiceNumber),
    ...roundOffExportCells(row.roundOff, isRoundOffHost),
  }
}

function blockedPreview(input: {
  invoiceDate: string
  invoiceNumber: string
  portal: VehiclePortal | ''
  jobCard: string
  issue: string
}): BusyPreviewRow {
  return {
    status: 'blocked',
    invoiceDate: input.invoiceDate,
    invoiceNumber: input.invoiceNumber,
    portal: input.portal,
    jobCard: input.jobCard,
    classification: '',
    branch: '',
    partyName: '',
    debtorGroup: '',
    gstin: '',
    vehicleRegistration: '',
    parts5: 0,
    parts18: 0,
    labour: 0,
    roundOff: 0,
    hasParts5Line: false,
    total: 0,
    issue: input.issue,
    exclusionKind: '',
  }
}

function excludedPreview(input: {
  invoiceDate: string
  invoiceNumber: string
  portal: VehiclePortal | ''
  jobCard: string
  issue: string
  exclusionKind: BusyPreviewRow['exclusionKind']
}): BusyPreviewRow {
  return {
    status: 'excluded',
    invoiceDate: input.invoiceDate,
    invoiceNumber: input.invoiceNumber,
    portal: input.portal,
    jobCard: input.jobCard,
    classification: '',
    branch: '',
    partyName: '',
    debtorGroup: '',
    gstin: '',
    vehicleRegistration: '',
    parts5: 0,
    parts18: 0,
    labour: 0,
    roundOff: 0,
    hasParts5Line: false,
    total: 0,
    issue: input.issue,
    exclusionKind: input.exclusionKind,
  }
}
