/**
 * WC report import helpers (Import → Warranty Reports → WC only).
 * Authority: WARRANTY-001 slot portal rule + branch isolation (same dealer/JC rules as PDI).
 */
import {
  normalizeWarrantyRow,
  openJobCardBranchForSlot,
  resolvePdiOpenJobCardBranch,
  type PdiSlot,
} from './pdiImport'

export type WcSlot = PdiSlot

export const WC_REQUIRED_HEADER_LABELS = ['Claim Status', 'Job Card No'] as const

const WC_REQUIRED_NORMALIZED_KEYS = ['claim_status', 'job_card_no'] as const

export function wcSourceRowHash(payload: Record<string, string>): string {
  const DATE_FIELDS = new Set(['posting_date_yyyy_mm_dd', 'invc_date_yyyy_mm_dd'])
  const canonical = Object.entries(payload)
    .filter(([k]) => !DATE_FIELDS.has(k))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('|')
  let hash = 2166136261
  for (let i = 0; i < canonical.length; i++) {
    hash ^= canonical.charCodeAt(i)
    hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24)
  }
  return (hash >>> 0).toString(16)
}

export function validateWcParsedHeaders(sampleRow: Record<string, unknown> | undefined): { ok: true } | { ok: false; message: string } {
  if (!sampleRow || Object.keys(sampleRow).length === 0) {
    return { ok: false, message: 'WC report is empty or could not be read. Use the .csv/.xlsx export from Tata WC (UTF-16 tab-separated .csv is supported).' }
  }
  const normalized = normalizeWarrantyRow(sampleRow)
  const missing = WC_REQUIRED_NORMALIZED_KEYS.filter((k) => !(k in normalized))
  if (missing.length > 0) {
  const got = Object.keys(normalized).slice(0, 6).join(', ')
    return {
      ok: false,
      message: `This does not look like a WC report (missing ${WC_REQUIRED_HEADER_LABELS.filter((_, i) => missing.includes(WC_REQUIRED_NORMALIZED_KEYS[i])).join(' and ')}). Columns detected: ${got || 'none'}. If you used a .csv file, ensure it is the Tata download (tab-separated, not opened and re-saved as comma CSV).`,
    }
  }
  return { ok: true }
}

export interface WcSlotMismatchRow {
  rowNumber: number
  jobCardNo: string
  dealerCode: string
  fileBranch: string
}

export interface WcSlotValidationResult {
  ok: boolean
  mismatchRows: WcSlotMismatchRow[]
  duplicateHashesInFile: number
}

/** Refuse the batch when rows clearly belong to another branch/portal slot (Sitapura PV vs EV vs Ajmer). */
export function validateWcRowsForSlot(
  rawRows: Record<string, unknown>[],
  slot: WcSlot,
): WcSlotValidationResult {
  const slotBranch = openJobCardBranchForSlot(slot)
  const expectedPortal: 'PV' | 'EV' = slot.endsWith('EV') ? 'EV' : 'PV'
  const mismatchRows: WcSlotMismatchRow[] = []

  rawRows.forEach((raw, idx) => {
    const data = normalizeWarrantyRow(raw)
    const rowNumber = idx + 2
    const jobCardNo = data.job_card_no ?? ''
    const dealerCode = data.service_dealer_code ?? ''
    const resolved = resolvePdiOpenJobCardBranch(dealerCode, jobCardNo)

    if (resolved) {
      if (resolved === 'Ajmer Road' && !slot.startsWith('Ajmer Road')) {
        mismatchRows.push({ rowNumber, jobCardNo, dealerCode, fileBranch: 'Ajmer Road' })
      } else if (resolved === 'Sitapura PV' && slotBranch !== 'Sitapura PV') {
        mismatchRows.push({ rowNumber, jobCardNo, dealerCode, fileBranch: 'Sitapura PV' })
      } else if (resolved === 'Sitapura EV' && slotBranch !== 'Sitapura EV') {
        mismatchRows.push({ rowNumber, jobCardNo, dealerCode, fileBranch: 'Sitapura EV' })
      }
    }

    const portalFromDealer = dealerCode.toUpperCase().includes('500A840')
      ? 'EV'
      : dealerCode.toUpperCase().includes('3000840')
        ? 'PV'
        : null
    if (portalFromDealer && portalFromDealer !== expectedPortal && slot.startsWith('Sitapura')) {
      mismatchRows.push({
        rowNumber,
        jobCardNo,
        dealerCode,
        fileBranch: portalFromDealer === 'EV' ? 'Sitapura EV' : 'Sitapura PV',
      })
    }
  })

  const hashCounts = new Map<string, number>()
  for (const raw of rawRows) {
    const h = wcSourceRowHash(normalizeWarrantyRow(raw))
    hashCounts.set(h, (hashCounts.get(h) ?? 0) + 1)
  }
  let duplicateHashesInFile = 0
  for (const count of hashCounts.values()) {
    if (count > 1) duplicateHashesInFile += count - 1
  }

  const uniqueMismatch = new Map<string, WcSlotMismatchRow>()
  for (const m of mismatchRows) {
    uniqueMismatch.set(`${m.rowNumber}:${m.fileBranch}`, m)
  }

  return {
    ok: uniqueMismatch.size === 0,
    mismatchRows: [...uniqueMismatch.values()],
    duplicateHashesInFile,
  }
}

export function formatWcSlotMismatchError(slot: WcSlot, fileName: string, rows: WcSlotMismatchRow[]): string {
  const m = rows[0]!
  return `${slot} (${fileName}): ${rows.length} row(s) belong to ${m.fileBranch} (e.g. Job Card ${m.jobCardNo || '—'}, dealer ${m.dealerCode || '—'}, row ${m.rowNumber}). Drop the file in that branch's slot. Nothing was imported.`
}

/** Collapse duplicate conflict keys inside one upsert batch (Postgres: "cannot affect row a second time"). Last row wins. */
export function dedupeRowsForOnConflict(
  rows: Record<string, unknown>[],
  onConflict: string,
): Record<string, unknown>[] {
  const columns = onConflict.split(',').map((c) => c.trim())
  const map = new Map<string, Record<string, unknown>>()
  for (const row of rows) {
    const key = columns.map((col) => String(row[col] ?? '')).join('\u0001')
    map.set(key, row)
  }
  return [...map.values()]
}