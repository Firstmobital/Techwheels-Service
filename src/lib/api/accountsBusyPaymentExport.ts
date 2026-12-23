import { supabase } from '../supabase'
import type { MechanicalBusyPaymentExportRow } from './accounts'

function rpcError(error: { message?: string } | null, fallback: string): Error {
  return new Error(error?.message?.trim() || fallback)
}

export type BusyPaymentModule = 'mechanical' | 'bodyshop'
export type BusyPaymentMode = 'cash' | 'upi' | 'card'
export type BusyExportScope = 'desk' | 'regular'
export type BusyReconciliationStatus = 'unreviewed' | 'verified_imported' | 'verified_missing'

export interface BusyPaymentWorkflowStatus {
  cutoff: string
  historical_reconciliation_completed_at: string | null
  regular_export_enabled: boolean
  regular_export_allowed: boolean
  unreviewed_eligible_count?: number
}

export interface BusyVoucherFlagRow {
  source_module: BusyPaymentModule
  source_line_id: number
  reconciliation_status: BusyReconciliationStatus
  imported: boolean
  needs_busy_correction: boolean
  exported_unconfirmed: boolean
}

export interface BusyExportLineInput {
  source_module: BusyPaymentModule
  source_line_id: number
  row_snapshot: MechanicalBusyPaymentExportRow
  export_date_ymd: string
  previously_exported_unconfirmed?: boolean
}

export interface BusyExportBatchLine {
  source_module: BusyPaymentModule
  source_line_id: number
  sort_order: number
  row_snapshot: MechanicalBusyPaymentExportRow
  previously_exported: boolean
  confirmed_at: string | null
}

export interface BusyExportBatch {
  id: number
  batch_code: string
  created_at: string
  created_by_name: string | null
  source_module: BusyPaymentModule
  payment_mode: BusyPaymentMode
  period_from: string
  period_to: string
  branch_filter: string | null
  export_scope: BusyExportScope
  voucher_count: number
  total_amount: number
}

export interface BusyReconciliationRow {
  source_module: BusyPaymentModule
  source_line_id: number
  voucher_no: string
  amount: number
  payment_mode: string
  reference: string | null
  export_date: string
  branch: string | null
  job_card: string | null
  reg_number: string | null
  invoice_number: string | null
  customer_name: string | null
  reconciliation_status: BusyReconciliationStatus
  needs_busy_correction: boolean
  imported: boolean
  exported_unconfirmed?: boolean
}

function record(data: unknown): Record<string, unknown> {
  return (data ?? {}) as Record<string, unknown>
}

export async function getBusyPaymentWorkflowStatus(): Promise<BusyPaymentWorkflowStatus> {
  const { data, error } = await supabase.rpc('accounts_busy_payment_workflow_status')
  if (error) throw rpcError(error, 'Failed to load BUSY export workflow status')
  const d = record(data)
  return {
    cutoff: String(d.cutoff ?? '2026-09-02'),
    historical_reconciliation_completed_at: (d.historical_reconciliation_completed_at as string) ?? null,
    regular_export_enabled: Boolean(d.regular_export_enabled),
    regular_export_allowed: Boolean(d.regular_export_allowed),
    unreviewed_eligible_count: Number(d.unreviewed_eligible_count ?? 0),
  }
}

export async function fetchBusyVoucherFlagsPage(input: {
  module: BusyPaymentModule
  mode: BusyPaymentMode
  from: string
  to: string
  branch?: string | null
  limit?: number
  offset?: number
}): Promise<{ total: number; rows: BusyVoucherFlagRow[]; limit: number; offset: number }> {
  const { data, error } = await supabase.rpc('accounts_busy_payment_voucher_flags', {
    p_module: input.module,
    p_mode: input.mode,
    p_from: input.from,
    p_to: input.to,
    p_branch: input.branch ?? null,
    p_limit: input.limit ?? 5000,
    p_offset: input.offset ?? 0,
  })
  if (error) throw rpcError(error, 'Failed to load voucher export flags')
  const d = record(data)
  return {
    total: Number(d.total ?? 0),
    limit: Number(d.limit ?? 0),
    offset: Number(d.offset ?? 0),
    rows: (d.rows as BusyVoucherFlagRow[]) ?? [],
  }
}

/** Loads all voucher flags in pages (no silent truncation). */
export async function fetchAllBusyVoucherFlags(input: {
  module: BusyPaymentModule
  mode: BusyPaymentMode
  from: string
  to: string
  branch?: string | null
}): Promise<BusyVoucherFlagRow[]> {
  const pageSize = 5000
  const out: BusyVoucherFlagRow[] = []
  let offset = 0
  let total = Infinity
  while (offset < total) {
    const page = await fetchBusyVoucherFlagsPage({ ...input, limit: pageSize, offset })
    total = page.total
    out.push(...page.rows)
    if (page.rows.length === 0) break
    offset += page.rows.length
  }
  return out
}

export async function getBusyReconciliationSummary(input: {
  module: BusyPaymentModule
  mode: BusyPaymentMode
  from?: string
  to?: string
  branch?: string | null
}) {
  const { data, error } = await supabase.rpc('accounts_busy_payment_reconciliation_summary', {
    p_module: input.module,
    p_mode: input.mode,
    p_from: input.from ?? null,
    p_to: input.to ?? null,
    p_branch: input.branch ?? null,
  })
  if (error) throw rpcError(error, 'Failed to load reconciliation summary')
  return record(data)
}

export async function getBusyPaymentDashboard(module: BusyPaymentModule, branch?: string | null) {
  const { data, error } = await supabase.rpc('accounts_busy_payment_dashboard', {
    p_module: module,
    p_branch: branch ?? null,
  })
  if (error) throw rpcError(error, 'Failed to load BUSY export summary')
  return record(data)
}

export type BusyReconciliationSummaryTotals = {
  total_count: number
  total_amount: number
  unreviewed_count: number
  verified_imported_count: number
  verified_missing_count: number
}

export async function listBusyReconciliation(input: {
  module: BusyPaymentModule
  mode: BusyPaymentMode
  from?: string
  to?: string
  branch?: string | null
  status?: BusyReconciliationStatus | null
  voucherSearch?: string
  limit?: number
  offset?: number
  /** When false, server skips full count (use for page 2+). */
  includeTotal?: boolean
}): Promise<{ total: number; rows: BusyReconciliationRow[] }> {
  const { data, error } = await supabase.rpc('accounts_busy_payment_reconciliation_list', {
    p_module: input.module,
    p_mode: input.mode,
    p_from: input.from ?? null,
    p_to: input.to ?? null,
    p_branch: input.branch ?? null,
    p_status: input.status ?? null,
    p_voucher_search: input.voucherSearch ?? null,
    p_limit: input.limit ?? 100,
    p_offset: input.offset ?? 0,
    p_include_total: input.includeTotal ?? true,
  })
  if (error) throw rpcError(error, 'Failed to load reconciliation list')
  const d = record(data)
  const rawTotal = Number(d.total ?? 0)
  return {
    total: rawTotal >= 0 ? rawTotal : Number.NaN,
    rows: (d.rows as BusyReconciliationRow[]) ?? [],
  }
}

/** Loads every reconciliation row matching filters (paginated server calls). */
export async function listAllBusyReconciliation(
  input: Omit<Parameters<typeof listBusyReconciliation>[0], 'limit' | 'offset'>,
  pageSize = 500,
): Promise<BusyReconciliationRow[]> {
  const out: BusyReconciliationRow[] = []
  let offset = 0
  let total = Infinity
  while (offset < total) {
    const page = await listBusyReconciliation({
      ...input,
      limit: pageSize,
      offset,
      includeTotal: offset === 0,
    })
    if (offset === 0 && Number.isFinite(page.total)) {
      total = page.total
    }
    out.push(...page.rows)
    if (page.rows.length === 0) break
    if (!Number.isFinite(total) && page.rows.length < pageSize) break
    offset += page.rows.length
  }
  return out
}

function parseSummary(data: Record<string, unknown>): BusyReconciliationSummaryTotals {
  return {
    total_count: Number(data.total_count ?? 0),
    total_amount: Number(data.total_amount ?? 0),
    unreviewed_count: Number(data.unreviewed_count ?? 0),
    verified_imported_count: Number(data.verified_imported_count ?? 0),
    verified_missing_count: Number(data.verified_missing_count ?? 0),
  }
}

/** Org-wide historical population for date/branch filters (all modules × payment modes). */
export async function getConsolidatedBusyReconciliationSummary(input: {
  from?: string
  to?: string
  branch?: string | null
}): Promise<BusyReconciliationSummaryTotals> {
  const modules: BusyPaymentModule[] = ['mechanical', 'bodyshop']
  const modes: BusyPaymentMode[] = ['cash', 'upi', 'card']
  const jobs = modules.flatMap((module) =>
    modes.map((mode) => ({ module, mode })),
  )
  const parts: Record<string, unknown>[] = []
  for (const { module, mode } of jobs) {
    parts.push(
      await getBusyReconciliationSummary({
        module,
        mode,
        from: input.from,
        to: input.to,
        branch: input.branch,
      }),
    )
  }
  const empty: BusyReconciliationSummaryTotals = {
    total_count: 0,
    total_amount: 0,
    unreviewed_count: 0,
    verified_imported_count: 0,
    verified_missing_count: 0,
  }
  return parts.reduce<BusyReconciliationSummaryTotals>((acc, raw) => {
    const s = parseSummary(raw)
    return {
      total_count: acc.total_count + s.total_count,
      total_amount: acc.total_amount + s.total_amount,
      unreviewed_count: acc.unreviewed_count + s.unreviewed_count,
      verified_imported_count: acc.verified_imported_count + s.verified_imported_count,
      verified_missing_count: acc.verified_missing_count + s.verified_missing_count,
    }
  }, empty)
}

export async function applyBusyReconciliation(
  items: Array<{ source_module: BusyPaymentModule; source_line_id: number }>,
  newStatus: BusyReconciliationStatus,
  confirmPhrase?: string,
) {
  const { data, error } = await supabase.rpc('accounts_busy_payment_reconciliation_apply', {
    p_items: items,
    p_new_status: newStatus,
    p_confirm_phrase: confirmPhrase ?? null,
  })
  if (error) throw rpcError(error, 'Failed to update reconciliation')
  return record(data)
}

/** Applies reconciliation in governed chunks (same safeguards per chunk). */
export async function applyBusyReconciliationBatched(
  items: Array<{ source_module: BusyPaymentModule; source_line_id: number }>,
  newStatus: BusyReconciliationStatus,
  confirmPhrase?: string,
  chunkSize = 200,
): Promise<number> {
  let updated = 0
  for (let i = 0; i < items.length; i += chunkSize) {
    const chunk = items.slice(i, i + chunkSize)
    const phrase = chunk.length >= 50 ? confirmPhrase : undefined
    const res = await applyBusyReconciliation(chunk, newStatus, phrase ?? undefined)
    updated += Number(res.updated_count ?? chunk.length)
  }
  return updated
}

export async function createBusyPaymentExportBatch(input: {
  module: BusyPaymentModule
  mode: BusyPaymentMode
  periodFrom: string
  periodTo: string
  branch?: string | null
  exportScope: BusyExportScope
  lines: BusyExportLineInput[]
  idempotencyKey: string
}): Promise<{ batch: BusyExportBatch; lines: BusyExportBatchLine[] }> {
  const payload = input.lines.map((line) => ({
    source_module: line.source_module,
    source_line_id: line.source_line_id,
    row_snapshot: line.row_snapshot,
  }))
  const { data, error } = await supabase.rpc('accounts_busy_payment_export_create', {
    p_module: input.module,
    p_mode: input.mode,
    p_period_from: input.periodFrom,
    p_period_to: input.periodTo,
    p_branch: input.branch ?? null,
    p_export_scope: input.exportScope,
    p_lines: payload,
    p_idempotency_key: input.idempotencyKey,
  })
  if (error) throw rpcError(error, 'Failed to record export batch')
  const d = record(data)
  return {
    batch: d.batch as BusyExportBatch,
    lines: (d.lines as BusyExportBatchLine[]) ?? [],
  }
}

export async function getBusyPaymentExportBatch(batchId: number) {
  const { data, error } = await supabase.rpc('accounts_busy_payment_get_batch', { p_batch_id: batchId })
  if (error) throw rpcError(error, 'Failed to load export batch')
  const d = record(data)
  return {
    batch: d.batch as BusyExportBatch,
    lines: (d.lines as BusyExportBatchLine[]) ?? [],
  }
}

export async function listBusyPaymentExportBatches(input: {
  module?: BusyPaymentModule
  mode?: BusyPaymentMode
  from?: string
  to?: string
  branch?: string | null
  limit?: number
}) {
  const { data, error } = await supabase.rpc('accounts_busy_payment_list_batches', {
    p_module: input.module ?? null,
    p_mode: input.mode ?? null,
    p_from: input.from ?? null,
    p_to: input.to ?? null,
    p_branch: input.branch ?? null,
    p_limit: input.limit ?? 50,
  })
  if (error) throw rpcError(error, 'Failed to list export batches')
  return (data as BusyExportBatch[]) ?? []
}

export async function confirmBusyPaymentImport(
  batchId: number,
  lineIds?: Array<{ source_module: BusyPaymentModule; source_line_id: number }>,
) {
  const { data, error } = await supabase.rpc('accounts_busy_payment_confirm_import', {
    p_batch_id: batchId,
    p_line_ids: lineIds?.length ? lineIds : null,
  })
  if (error) throw rpcError(error, 'Failed to confirm import')
  return record(data)
}

export async function undoBusyPaymentImportConfirmation(
  sourceModule: BusyPaymentModule,
  sourceLineId: number,
  reason: string,
) {
  const { data, error } = await supabase.rpc('accounts_busy_payment_undo_import_confirmation', {
    p_source_module: sourceModule,
    p_source_line_id: sourceLineId,
    p_reason: reason,
  })
  if (error) throw rpcError(error, 'Failed to undo import confirmation')
  return record(data) as {
    ok: boolean
    voucher_no?: string
    open_batches?: Array<{ batch_id: number; batch_code: string; confirmed_at: string | null }>
  }
}

export async function adminCompleteBusyHistoricalReconciliation() {
  const { data, error } = await supabase.rpc('accounts_busy_payment_admin_complete_historical_reconciliation')
  if (error) throw rpcError(error, 'Failed to mark historical reconciliation complete')
  return data as BusyPaymentWorkflowStatus
}

export async function adminSetBusyRegularExport(enabled: boolean) {
  const { data, error } = await supabase.rpc('accounts_busy_payment_admin_set_regular_export', { p_enabled: enabled })
  if (error) throw rpcError(error, 'Failed to update regular export setting')
  return data as BusyPaymentWorkflowStatus
}

export type BusyLedgerImportPreview = {
  import_id: number
  payment_mode: BusyPaymentMode
  file_sha256: string
  exact_count: number
  exact_amount: number
  mismatch_count: number
  unmatched_count: number
  skipped_count: number
  exact_matches: Array<Record<string, unknown>>
  mismatches: Array<Record<string, unknown>>
  unmatched_ledger: Array<Record<string, unknown>>
  skipped: Array<Record<string, unknown>>
}

export type BusyLedgerImportHistoryRow = {
  id: number
  created_at: string
  created_by_name: string | null
  payment_mode: BusyPaymentMode
  file_name: string | null
  ledger_account_label: string | null
  applied_at: string | null
  exact_count: number | null
  mismatch_count: number | null
  applied_count: number | null
}

export async function fetchPendingExportEligible(input: {
  mode: BusyPaymentMode
  from: string
  to: string
  branch?: string | null
}): Promise<Array<{ source_module: BusyPaymentModule; source_line_id: number }>> {
  const { data, error } = await supabase.rpc('accounts_busy_payment_pending_export_eligible', {
    p_mode: input.mode,
    p_from: input.from,
    p_to: input.to,
    p_branch: input.branch ?? null,
  })
  if (error) throw rpcError(error, 'Failed to load pending export vouchers')
  return (data as Array<{ source_module: BusyPaymentModule; source_line_id: number }>) ?? []
}

export async function previewBusyLedgerImport(input: {
  mode: BusyPaymentMode
  fileSha256: string
  fileName: string
  ledgerAccountLabel: string
  rows: Array<{ voucher_no: string; ledger_date: string; amount: number }>
}): Promise<BusyLedgerImportPreview> {
  const { data, error } = await supabase.rpc('accounts_busy_payment_ledger_import_preview', {
    p_mode: input.mode,
    p_file_sha256: input.fileSha256,
    p_file_name: input.fileName,
    p_ledger_account_label: input.ledgerAccountLabel,
    p_rows: input.rows,
  })
  if (error) throw rpcError(error, 'Ledger preview failed')
  return record(data) as BusyLedgerImportPreview
}

export async function applyBusyLedgerImport(importId: number, confirmPhrase?: string) {
  const { data, error } = await supabase.rpc('accounts_busy_payment_ledger_import_apply', {
    p_import_id: importId,
    p_confirm_phrase: confirmPhrase ?? null,
  })
  if (error) throw rpcError(error, 'Ledger apply failed')
  return record(data)
}

export async function listBusyLedgerImports(limit = 20): Promise<BusyLedgerImportHistoryRow[]> {
  const { data, error } = await supabase.rpc('accounts_busy_payment_list_ledger_imports', { p_limit: limit })
  if (error) throw rpcError(error, 'Failed to list ledger imports')
  return (data as BusyLedgerImportHistoryRow[]) ?? []
}

export type BusyLedgerExceptionItem = {
  kind: 'ledger_mismatch' | 'unmatched_ledger' | 'duplicate_voucher'
  import_id: number
  payment_mode: BusyPaymentMode
  file_name: string | null
  created_at: string
  voucher_no: string
  ledger_date: string | null
  ledger_amount: number | null
  tw_amount: number | null
  tw_export_date: string | null
  detail: string
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : []
}

/** Ledger rows that did not auto-reconcile (recent imports), for the Exceptions panel. */
export async function fetchRecentLedgerExceptionItems(importLimit = 30): Promise<BusyLedgerExceptionItem[]> {
  const { data, error } = await supabase
    .from('accounts_busy_payment_ledger_imports')
    .select('id, created_at, payment_mode, file_name, preview_summary')
    .order('created_at', { ascending: false })
    .limit(importLimit)
  if (error) throw rpcError(error, 'Failed to load ledger exception history')

  const out: BusyLedgerExceptionItem[] = []
  for (const row of data ?? []) {
    const summary = record(row.preview_summary)
    const mode = String(row.payment_mode) as BusyPaymentMode
    const base = {
      import_id: Number(row.id),
      payment_mode: mode,
      file_name: (row.file_name as string) ?? null,
      created_at: String(row.created_at),
    }
    for (const m of asArray<Record<string, unknown>>(summary.mismatches)) {
      const reason = String(m.reason ?? 'mismatch')
      out.push({
        ...base,
        kind: 'ledger_mismatch',
        voucher_no: String(m.voucher_no ?? ''),
        ledger_date: (m.ledger_date as string) ?? null,
        ledger_amount: m.ledger_amount != null ? Number(m.ledger_amount) : null,
        tw_amount: m.tw_amount != null ? Number(m.tw_amount) : null,
        tw_export_date: (m.tw_export_date as string) ?? null,
        detail: reason.replace(/_/g, ' '),
      })
    }
    for (const u of asArray<Record<string, unknown>>(summary.unmatched_ledger)) {
      out.push({
        ...base,
        kind: 'unmatched_ledger',
        voucher_no: String(u.voucher_no ?? ''),
        ledger_date: (u.ledger_date as string) ?? null,
        ledger_amount: u.amount != null ? Number(u.amount) : null,
        tw_amount: null,
        tw_export_date: null,
        detail: 'No matching Techwheels voucher',
      })
    }
    for (const s of asArray<Record<string, unknown>>(summary.skipped)) {
      if (String(s.reason ?? '') !== 'duplicate_in_file') continue
      out.push({
        ...base,
        kind: 'duplicate_voucher',
        voucher_no: String(s.voucher_no ?? ''),
        ledger_date: null,
        ledger_amount: null,
        tw_amount: null,
        tw_export_date: null,
        detail: 'Duplicate voucher in ledger file',
      })
    }
  }
  return out
}

const BUSY_MODULES: BusyPaymentModule[] = ['mechanical', 'bodyshop']
const BUSY_MODES: BusyPaymentMode[] = ['cash', 'upi', 'card']

function voucherExceptionRow(row: BusyReconciliationRow): boolean {
  return row.needs_busy_correction || row.reconciliation_status === 'verified_missing'
}

/** Voucher-level exceptions only (not ordinary unreviewed / pending export backlog). */
export async function listBusyVoucherExceptionRows(input: {
  from: string
  to: string
  branch?: string | null
}): Promise<BusyReconciliationRow[]> {
  const byKey = new Map<string, BusyReconciliationRow>()

  const tasks = BUSY_MODULES.flatMap((module) =>
    BUSY_MODES.map((mode) => ({ module, mode })),
  )
  const outcomes = await Promise.allSettled(
    tasks.map(async ({ module, mode }) => {
      const missing = await listBusyReconciliation({
        module,
        mode,
        from: input.from,
        to: input.to,
        branch: input.branch,
        status: 'verified_missing',
        limit: 500,
        offset: 0,
      })
      for (const row of missing.rows) byKey.set(`${row.source_module}:${row.source_line_id}`, row)

      const flags = await fetchAllBusyVoucherFlags({
        module,
        mode,
        from: input.from,
        to: input.to,
        branch: input.branch,
      })
      const correctionIds = new Set(
        flags.filter((f) => f.needs_busy_correction).map((f) => f.source_line_id),
      )
      if (correctionIds.size === 0) return

      let offset = 0
      const pageSize = 2000
      while (correctionIds.size > 0) {
        const page = await listBusyReconciliation({
          module,
          mode,
          from: input.from,
          to: input.to,
          branch: input.branch,
          status: null,
          limit: pageSize,
          offset,
        })
        for (const row of page.rows) {
          if (correctionIds.has(row.source_line_id)) {
            byKey.set(`${row.source_module}:${row.source_line_id}`, row)
            correctionIds.delete(row.source_line_id)
          }
        }
        if (page.rows.length < pageSize || offset + page.rows.length >= page.total) break
        offset += page.rows.length
      }
    }),
  )
  const failures = outcomes.filter((o): o is PromiseRejectedResult => o.status === 'rejected')
  if (failures.length > 0 && failures.length === outcomes.length) {
    throw failures[0].reason
  }

  return [...byKey.values()].filter(voucherExceptionRow).sort((a, b) => {
    const d = a.export_date.localeCompare(b.export_date)
    if (d !== 0) return d
    return a.voucher_no.localeCompare(b.voucher_no)
  })
}

/** Classify export lines for preview (regular workflow uses backlog + period buckets). */
export function stableBusyExportIdempotencyKey(input: {
  module: BusyPaymentModule
  mode: BusyPaymentMode
  periodFrom: string
  periodTo: string
  scope: BusyExportScope
  lineIds: Array<{ source_module: BusyPaymentModule; source_line_id: number }>
}): string {
  const sorted = [...input.lineIds]
    .sort((a, b) => a.source_module.localeCompare(b.source_module) || a.source_line_id - b.source_line_id)
    .map((l) => `${l.source_module}:${l.source_line_id}`)
    .join(',')
  const raw = `${input.module}|${input.mode}|${input.periodFrom}|${input.periodTo}|${input.scope}|${sorted}`
  let hash = 0
  for (let i = 0; i < raw.length; i += 1) hash = ((hash << 5) - hash + raw.charCodeAt(i)) | 0
  return `abp-${Math.abs(hash)}`
}

export function classifyBusyExportPreview(input: {
  lines: BusyExportLineInput[]
  periodFrom: string
  periodTo: string
  cutoff: string
  importedKeys: Set<string>
  unconfirmedKeys: Set<string>
  regularExportAllowed: boolean
  deskOnly: boolean
}) {
  const key = (m: BusyPaymentModule, id: number) => `${m}:${id}`
  const eligible: BusyExportLineInput[] = []
  let backlogCount = 0
  let backlogAmount = 0
  let periodCount = 0
  let periodAmount = 0
  let reexportCount = 0

  for (const line of input.lines) {
    const k = key(line.source_module, line.source_line_id)
    if (input.importedKeys.has(k)) continue
    const ymd = line.export_date_ymd
    if (!ymd || ymd < input.cutoff || ymd > input.periodTo) continue

    const inPeriod = ymd >= input.periodFrom && ymd <= input.periodTo
    const isBacklog = ymd < input.periodFrom
    if (input.deskOnly || !input.regularExportAllowed) {
      if (!inPeriod) continue
    } else if (!inPeriod && !isBacklog) continue

    if (input.unconfirmedKeys.has(k)) {
      line.previously_exported_unconfirmed = true
      reexportCount += 1
    }
    const amt = Number(line.row_snapshot['Amount DR'] ?? 0)
    eligible.push(line)
    if (inPeriod) {
      periodCount += 1
      periodAmount += amt
    } else {
      backlogCount += 1
      backlogAmount += amt
    }
  }

  return {
    eligible,
    backlogCount,
    backlogAmount,
    periodCount,
    periodAmount,
    reexportCount,
    totalCount: eligible.length,
    totalAmount: backlogAmount + periodAmount,
  }
}

export function zipMechanicalBusyExportLines(input: {
  cases: Array<{ reception_entry_id: number }>
  lines: Array<{ id: number; reception_entry_id: number; voucher_no?: string | null; amount: number }>
  rows: MechanicalBusyPaymentExportRow[]
}): BusyExportLineInput[] {
  const byCase = new Map<number, typeof input.lines>()
  for (const line of input.lines) {
    const list = byCase.get(line.reception_entry_id) ?? []
    list.push(line)
    byCase.set(line.reception_entry_id, list)
  }
  const used = new Set<number>()
  const out: BusyExportLineInput[] = []
  for (const row of input.rows) {
    const voucher = String(row.voucher_no ?? '').trim()
    const amount = Number(row['Amount DR'])
    const exportDate = String(row['Invoice date'] ?? '').slice(0, 10)
    let matched: (typeof input.lines)[number] | undefined
    for (const caseRow of input.cases) {
      const caseLines = byCase.get(caseRow.reception_entry_id) ?? []
      matched = caseLines.find((l) => !used.has(l.id)
        && String(l.voucher_no ?? '').trim() === voucher
        && Number(l.amount) === amount)
      if (matched) break
    }
    if (!matched) continue
    used.add(matched.id)
    out.push({
      source_module: 'mechanical',
      source_line_id: matched.id,
      row_snapshot: row,
      export_date_ymd: exportDate,
    })
  }
  return out
}

export function zipBodyshopBusyExportLines(input: {
  lines: Array<{ id: number; repair_card_id: number; voucher_no?: string | null; amount: number }>
  rows: MechanicalBusyPaymentExportRow[]
}): BusyExportLineInput[] {
  const used = new Set<number>()
  const out: BusyExportLineInput[] = []
  for (const row of input.rows) {
    const voucher = String(row.voucher_no ?? '').trim()
    const amount = Number(row['Amount DR'])
    const exportDate = String(row['Invoice date'] ?? '').slice(0, 10)
    const matched = input.lines.find((l) => !used.has(l.id)
      && String(l.voucher_no ?? '').trim() === voucher
      && Number(l.amount) === amount)
    if (!matched) continue
    used.add(matched.id)
    out.push({
      source_module: 'bodyshop',
      source_line_id: matched.id,
      row_snapshot: row,
      export_date_ymd: exportDate,
    })
  }
  return out
}