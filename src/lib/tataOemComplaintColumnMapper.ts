import { excelCellIso, textIso } from './excelDate'
import { normalizeRegNumber } from './api/types'

export interface TataOemComplaintParseError {
  rowNumber: number
  fieldName: string
  columnName: string
  value: string
  error: string
}

export interface TataOemComplaintHeaderMapping {
  complaintRefNo: string
  registrationNo?: string
  chassisNumber?: string
  status?: string
  subStatus?: string
  primaryComplaintArea?: string
  subArea?: string
  problemArea?: string
  complaintDateTime?: string
  closedDateTime?: string
  handlingDealer?: string
  employee?: string
  mode?: string
  complaintType?: string
  complaintDescription?: string
  actionTaken?: string
  resolutionComments?: string
  productLine?: string
}

export interface TataOemComplaintRowPayload {
  complaint_ref_no: string
  registration_raw: string | null
  registration_key: string | null
  chassis_raw: string | null
  chassis_key: string | null
  status: string | null
  sub_status: string | null
  primary_complaint_area: string | null
  sub_area: string | null
  problem_area: string | null
  complaint_at: string | null
  closed_at: string | null
  handling_dealer: string | null
  employee: string | null
  mode: string | null
  complaint_type: string | null
  complaint_description: string | null
  action_taken: string | null
  resolution_comments: string | null
  product_line: string | null
  is_service_request: boolean
  source_row_number: number
  source_file_name: string
  source_payload: Record<string, unknown>
}

export interface BuildTataOemComplaintRowsResult {
  rows: TataOemComplaintRowPayload[]
  skippedBlankRows: number
  errors: TataOemComplaintParseError[]
}

const COMPLAINT_REF_ALIASES = ['complaintrefno', 'complaintref', 'srno', 'servicerequestno']
const REG_ALIASES = ['regnno', 'registrationno', 'vehiclenumber', 'regno', 'regnumber']
const CHASSIS_ALIASES = ['chassisnumber', 'chassisno', 'chassis']
const STATUS_ALIASES = ['status']
const SUB_STATUS_ALIASES = ['substatus']
const PRIMARY_AREA_ALIASES = ['primarycomplaintarea', 'complaintarea']
const SUB_AREA_ALIASES = ['subarea']
const PROBLEM_AREA_ALIASES = ['problemarea']
const COMPLAINT_DT_ALIASES = ['complaintdatetime', 'complaintdate']
const CLOSED_DT_ALIASES = ['closeddatetime', 'closeddate']
const HANDLING_DEALER_ALIASES = ['handlingdealer', 'dealer']
const EMPLOYEE_ALIASES = ['employee']
const MODE_ALIASES = ['mode']
const TYPE_ALIASES = ['type']
const DESCRIPTION_ALIASES = ['complaintdescription', 'description']
const ACTION_ALIASES = ['actiontaken']
const RESOLUTION_ALIASES = ['resolutioncomments', 'resolutioncomment']
const PRODUCT_LINE_ALIASES = ['productline']

function normalizeHeaderKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
}

function resolveColumn(headers: string[], aliases: string[]): string | undefined {
  const headerMap = new Map(headers.map((h) => [normalizeHeaderKey(h), h]))
  for (const alias of aliases) {
    const found = headerMap.get(alias)
    if (found) return found
  }
  return undefined
}

export function mapTataOemComplaintHeaders(
  headers: string[],
): { mapping: TataOemComplaintHeaderMapping } | { errors: TataOemComplaintParseError[] } {
  const complaintRefNo = resolveColumn(headers, COMPLAINT_REF_ALIASES)
  if (!complaintRefNo) {
    return {
      errors: [{
        rowNumber: 1,
        fieldName: 'complaint_ref_no',
        columnName: '(missing)',
        value: '',
        error: 'Required column "Complaint Ref No" was not found.',
      }],
    }
  }

  return {
    mapping: {
      complaintRefNo,
      registrationNo: resolveColumn(headers, REG_ALIASES),
      chassisNumber: resolveColumn(headers, CHASSIS_ALIASES),
      status: resolveColumn(headers, STATUS_ALIASES),
      subStatus: resolveColumn(headers, SUB_STATUS_ALIASES),
      primaryComplaintArea: resolveColumn(headers, PRIMARY_AREA_ALIASES),
      subArea: resolveColumn(headers, SUB_AREA_ALIASES),
      problemArea: resolveColumn(headers, PROBLEM_AREA_ALIASES),
      complaintDateTime: resolveColumn(headers, COMPLAINT_DT_ALIASES),
      closedDateTime: resolveColumn(headers, CLOSED_DT_ALIASES),
      handlingDealer: resolveColumn(headers, HANDLING_DEALER_ALIASES),
      employee: resolveColumn(headers, EMPLOYEE_ALIASES),
      mode: resolveColumn(headers, MODE_ALIASES),
      complaintType: resolveColumn(headers, TYPE_ALIASES),
      complaintDescription: resolveColumn(headers, DESCRIPTION_ALIASES),
      actionTaken: resolveColumn(headers, ACTION_ALIASES),
      resolutionComments: resolveColumn(headers, RESOLUTION_ALIASES),
      productLine: resolveColumn(headers, PRODUCT_LINE_ALIASES),
    },
  }
}

function stringValue(raw: Record<string, unknown>, column?: string): string | null {
  if (!column) return null
  const value = raw[column]
  if (value === null || value === undefined) return null
  const text = String(value).trim()
  return text || null
}

function chassisKey(value: string | null): string | null {
  if (!value) return null
  const key = value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
  return key || null
}

function parseDateTimeValue(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null
    if (value.getFullYear() < 1990 || value.getFullYear() > 2100) return null
    return excelCellIso(value)
  }

  const trimmed = String(value).trim()
  if (!trimmed) return null

  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const serial = Number(trimmed)
    if (serial > 30000 && serial < 60000) {
      const ms = Math.round((serial - 25569) * 86400 * 1000)
      const fromSerial = new Date(ms)
      if (!Number.isNaN(fromSerial.getTime()) && fromSerial.getFullYear() >= 1990 && fromSerial.getFullYear() <= 2100) {
        return fromSerial.toISOString()
      }
    }
  }

  const asDate = new Date(trimmed)
  if (!Number.isNaN(asDate.getTime()) && asDate.getFullYear() >= 1990 && asDate.getFullYear() <= 2100) {
    return textIso(trimmed)
  }
  return null
}

export function formatTataOemComplaintParseErrors(errors: TataOemComplaintParseError[]): string {
  if (errors.length === 0) return 'Unknown parse error'
  const head = errors.slice(0, 8)
  const lines = head.map(
    (e) => `Row ${e.rowNumber}: ${e.error}${e.columnName ? ` (${e.columnName})` : ''}`,
  )
  if (errors.length > head.length) {
    lines.push(`…and ${errors.length - head.length} more issue(s).`)
  }
  return lines.join('\n')
}

export function buildTataOemComplaintRows(
  rawRows: Record<string, unknown>[],
  options: { fileName: string; mapping: TataOemComplaintHeaderMapping },
): BuildTataOemComplaintRowsResult {
  const rows: TataOemComplaintRowPayload[] = []
  const errors: TataOemComplaintParseError[] = []
  let skippedBlankRows = 0

  rawRows.forEach((raw, index) => {
    const rowNumber = index + 2
    const complaintRef = stringValue(raw, options.mapping.complaintRefNo)
    if (!complaintRef) {
      const hasAny = Object.values(raw).some((v) => String(v ?? '').trim() !== '')
      if (!hasAny) {
        skippedBlankRows += 1
        return
      }
      errors.push({
        rowNumber,
        fieldName: 'complaint_ref_no',
        columnName: options.mapping.complaintRefNo,
        value: '',
        error: 'Complaint Ref No is blank.',
      })
      return
    }

    const registrationRaw = stringValue(raw, options.mapping.registrationNo)
    const registrationKey = registrationRaw ? normalizeRegNumber(registrationRaw) || null : null
    const chassisRaw = stringValue(raw, options.mapping.chassisNumber)
    const primaryArea = stringValue(raw, options.mapping.primaryComplaintArea)

    rows.push({
      complaint_ref_no: complaintRef,
      registration_raw: registrationRaw,
      registration_key: registrationKey,
      chassis_raw: chassisRaw,
      chassis_key: chassisKey(chassisRaw),
      status: stringValue(raw, options.mapping.status),
      sub_status: stringValue(raw, options.mapping.subStatus),
      primary_complaint_area: primaryArea,
      sub_area: stringValue(raw, options.mapping.subArea),
      problem_area: stringValue(raw, options.mapping.problemArea),
      complaint_at: parseDateTimeValue(
        options.mapping.complaintDateTime ? raw[options.mapping.complaintDateTime] : null,
      ),
      closed_at: parseDateTimeValue(
        options.mapping.closedDateTime ? raw[options.mapping.closedDateTime] : null,
      ),
      handling_dealer: stringValue(raw, options.mapping.handlingDealer),
      employee: stringValue(raw, options.mapping.employee),
      mode: stringValue(raw, options.mapping.mode),
      complaint_type: stringValue(raw, options.mapping.complaintType),
      complaint_description: stringValue(raw, options.mapping.complaintDescription),
      action_taken: stringValue(raw, options.mapping.actionTaken),
      resolution_comments: stringValue(raw, options.mapping.resolutionComments),
      product_line: stringValue(raw, options.mapping.productLine),
      is_service_request: (primaryArea ?? '').trim() === 'PV - Service Request',
      source_row_number: rowNumber,
      source_file_name: options.fileName,
      source_payload: { ...raw },
    })
  })

  return { rows, skippedBlankRows, errors }
}