/**
 * Production verification for DBL-0233 — both original failed CSVs via production RPC.
 * Run: npx tsx scripts/dbl-0233-prod-verify.ts
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import fs from 'fs/promises'
import Papa from 'papaparse'
import path from 'path'
import { fileURLToPath } from 'url'
import {
  buildPsfRevenueDmsInsertRow,
  mapPsfRevenueDmsHeaders,
} from '../src/lib/psfRevenueDmsColumnMapper.ts'
import {
  buildEmployeeLookupIndex,
  resolveEmployeeForSr,
  type EmployeeRecord,
} from '../src/lib/employeeMatcher.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')
const CHUNK = 75

const FILES = [
  {
    label: '106-row Dec 13',
    path: '/Users/vkbin/.cursor/projects/Users-vkbin-Techwheels-Service/attachments/275f7809-885a-4902-9ac5-b2888f766c9b/output_-_2026-12-13T131617.071__1_.csv',
  },
  {
    label: '593-row Dec 15',
    path: '/Users/vkbin/.cursor/projects/Users-vkbin-Techwheels-Service/attachments/275f7809-885a-4902-9ac5-b2888f766c9b/output_-_2026-12-15T102022.957.csv',
  },
]

const DEALER_CODE_RULES = [
  { key: '3000840', location: 'Sitapura' as const, portal: 'PV' as const },
  { key: '500A840', location: 'Sitapura' as const, portal: 'EV' as const },
  { key: '3001440', location: 'Ajmer Road' as const, portal: 'PV' as const },
]

type Portal = 'PV' | 'EV'
type CanonicalRow = Record<string, unknown> & {
  location: string
  portal: string
  branch: string
  job_card_number: string
  invoice_date: string
}

function resolveDealerCode(raw: unknown): { location: 'Ajmer Road' | 'Sitapura'; portal: Portal } | null {
  if (raw == null) return null
  const code = String(raw).trim().toUpperCase()
  if (!code) return null
  const rule = DEALER_CODE_RULES.find((r) => code.includes(r.key))
  return rule ? { location: rule.location, portal: rule.portal } : null
}

function normalizePortalFromFuelType(value: string | null | undefined): Portal | null {
  if (!value) return null
  const n = value.trim().toUpperCase()
  if (n === 'PV' || n === 'ICE') return 'PV'
  if (n === 'EV') return 'EV'
  return null
}

function normalizeLocationValue(value: string | null | undefined): 'Ajmer Road' | 'Sitapura' | null {
  if (!value) return null
  const n = value.trim().toLowerCase()
  if (!n) return null
  if (n.includes('ajmer')) return 'Ajmer Road'
  if (n.includes('sitapura')) return 'Sitapura'
  return null
}

async function loadEnv() {
  const merged = { ...process.env }
  for (const rel of ['.env.local', '.env']) {
    try {
      const text = await fs.readFile(path.join(repoRoot, rel), 'utf8')
      for (const line of text.split('\n')) {
        const t = line.trim()
        if (!t || t.startsWith('#')) continue
        const i = t.indexOf('=')
        if (i <= 0) continue
        let v = t.slice(i + 1).trim()
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
          v = v.slice(1, -1)
        }
        merged[t.slice(0, i).trim()] = v
      }
    } catch {
      /* ignore */
    }
  }
  return merged
}

async function parseCsvFile(filePath: string): Promise<Record<string, unknown>[]> {
  const buf = await fs.readFile(filePath)
  let text: string
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    text = new TextDecoder('utf-16le').decode(buf.slice(2)).replace(/^\uFEFF/, '')
  } else if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    text = new TextDecoder('utf-16be').decode(buf.slice(2)).replace(/^\uFEFF/, '')
  } else {
    text = buf.toString('utf8').replace(/^\uFEFF/, '')
  }
  const parsed = Papa.parse<Record<string, unknown>>(text, {
    header: true,
    skipEmptyLines: true,
    delimiter: text.includes('\t') && !text.includes(',"') ? '\t' : ',',
  })
  if (parsed.errors.length > 0) throw new Error(`CSV parse: ${parsed.errors[0]?.message}`)
  return parsed.data
}

function prepareCanonicalRows(rows: Record<string, unknown>[]): CanonicalRow[] {
  const normalized = rows
    .map((row) => {
      const location = String(row.location ?? '').trim()
      const portal = String(row.portal ?? '').trim()
      const jobCardNumber = String(row.job_card_number ?? '').trim().toUpperCase()
      const invoiceDate = String(row.invoice_date ?? '').trim().slice(0, 10)
      if (!location || !portal || !jobCardNumber || !invoiceDate) return null
      return {
        ...row,
        location,
        portal,
        branch: location,
        job_card_number: jobCardNumber,
        invoice_date: invoiceDate,
      } as CanonicalRow
    })
    .filter((r): r is CanonicalRow => r !== null)

  const isCancelled = (row: CanonicalRow) => String(row.invoice_cancellation_date ?? '').trim() !== ''
  const key = (row: CanonicalRow) =>
    `${row.location.toLowerCase()}|${row.portal.toUpperCase()}|${row.job_card_number}|${row.invoice_date.slice(0, 10)}`

  const map = new Map<string, CanonicalRow>()
  for (const row of normalized) {
    const k = key(row)
    const existing = map.get(k)
    if (!existing) {
      map.set(k, row)
      continue
    }
    if (isCancelled(existing) === isCancelled(row) || !isCancelled(row)) {
      map.set(k, row)
    }
  }
  return Array.from(map.values())
}

async function buildRowsFromCsv(
  rawRows: Record<string, unknown>[],
  lookup: ReturnType<typeof buildEmployeeLookupIndex>,
): Promise<Record<string, unknown>[]> {
  const headers = Object.keys(rawRows[0] ?? {})
  const mapping = mapPsfRevenueDmsHeaders(headers)
  const out: Record<string, unknown>[] = []
  const errors: string[] = []

  for (let i = 0; i < rawRows.length; i++) {
    const { row, errors: rowErrs } = buildPsfRevenueDmsInsertRow(rawRows[i], 'Sitapura', mapping, i + 2)
    if (rowErrs.length > 0) {
      if (errors.length < 8) errors.push(...rowErrs.map((e) => `row ${e.rowNumber}: ${e.error}`))
      continue
    }
    if (!row) continue
    const matched = resolveEmployeeForSr(row.sr_assigned_to, lookup)
    row.employee_code = matched.employeeCode
    const code = row.employee_code == null ? null : String(row.employee_code).trim().toUpperCase()
    const byCode = code ? lookup.byCode.get(code) : null
    const loc =
      normalizeLocationValue(byCode?.location) ?? resolveDealerCode(code ?? row.sr_assigned_to)?.location
    const portal =
      normalizePortalFromFuelType(byCode?.fuel_type) ??
      resolveDealerCode(code ?? row.sr_assigned_to)?.portal
    if (!loc || !portal) {
      if (errors.length < 8) errors.push(`row ${i + 2}: cannot resolve location/portal`)
      continue
    }
    row.location = loc
    row.portal = portal
    row.branch = loc
    row.job_card_number = String(row.job_card_number).trim().toUpperCase()
    out.push(row)
  }
  if (errors.length > 0) throw new Error(errors.join('; '))
  return out
}

async function importBatches(supabase: SupabaseClient, rows: Record<string, unknown>[]) {
  const deduped = prepareCanonicalRows(rows)
  const t0 = performance.now()
  let totalProcessed = 0
  let totalUpdated = 0
  for (let i = 0; i < deduped.length; i += CHUNK) {
    const chunk = deduped.slice(i, i + CHUNK)
    const { data, error } = await supabase.rpc('run_psf_revenue_dms_import_batch', {
      p_rows: chunk,
      p_sync_job_cards: false,
    })
    if (error) throw new Error(error.message)
    const result = (data as Array<Record<string, unknown>> | null)?.[0]
    totalProcessed += Number(result?.processed_rows ?? chunk.length)
    totalUpdated += Number(result?.updated_rows ?? 0)
  }
  return {
    ms: Math.round(performance.now() - t0),
    canonical_rows: deduped.length,
    processed: totalProcessed,
    updated_rows_reported: totalUpdated,
  }
}

async function drainQueue(supabase: SupabaseClient): Promise<number> {
  for (let round = 0; round < 200; round++) {
    const { data, error } = await supabase.rpc('psf_revenue_dms_drain_downstream_queue', {
      p_limit: 15,
      p_max_ms: 45000,
    })
    if (error) throw new Error(error.message)
    const pending = Number((data as Record<string, unknown>)?.pending ?? 0)
    const processed = Number((data as Record<string, unknown>)?.processed ?? 0)
    if (pending === 0 || processed === 0) return pending
  }
  const { data } = await supabase.rpc('psf_revenue_dms_drain_downstream_queue', { p_limit: 1, p_max_ms: 1000 })
  return Number((data as Record<string, unknown>)?.pending ?? -1)
}

async function main() {
  const env = await loadEnv()
  const supabase = createClient(env.VITE_SUPABASE_URL!, env.VITE_SUPABASE_SERVICE_KEY!)

  const { data: employees, error: empErr } = await supabase
    .from('employee_master')
    .select('employee_code, employee_name, location, fuel_type, department, role')
  if (empErr) throw empErr
  const lookup = buildEmployeeLookupIndex((employees ?? []) as EmployeeRecord[])

  const report: Record<string, unknown> = {
    commit_expected: '6a052ef7',
    started_at: new Date().toISOString(),
    files: [] as Record<string, unknown>[],
  }

  for (const file of FILES) {
    const fr: Record<string, unknown> = { label: file.label, basename: path.basename(file.path) }
    try {
      await fs.access(file.path)
      const raw = await parseCsvFile(file.path)
      fr.raw_rows = raw.length
      const built = await buildRowsFromCsv(raw, lookup)
      fr.built_rows = built.length

      const imp1 = await importBatches(supabase, built)
      fr.first_import = imp1
      fr.queue_pending_after_drain_1 = await drainQueue(supabase)

      const imp2 = await importBatches(supabase, built)
      fr.reimport = imp2
      fr.queue_pending_after_drain_2 = await drainQueue(supabase)

      const deduped = prepareCanonicalRows(built)
      const mid = Math.max(1, Math.floor(deduped.length / 2))
      const tC = performance.now()
      const [ra, rb] = await Promise.all([
        supabase.rpc('run_psf_revenue_dms_import_batch', {
          p_rows: deduped.slice(0, mid),
          p_sync_job_cards: false,
        }),
        supabase.rpc('run_psf_revenue_dms_import_batch', {
          p_rows: deduped.slice(mid),
          p_sync_job_cards: false,
        }),
      ])
      fr.concurrent = {
        ms: Math.round(performance.now() - tC),
        ok: !ra.error && !rb.error,
        error: ra.error?.message ?? rb.error?.message ?? null,
      }
      fr.queue_pending_after_concurrent_drain = await drainQueue(supabase)
      fr.ok = true
    } catch (e) {
      fr.ok = false
      fr.error = e instanceof Error ? e.message : String(e)
    }
    ;(report.files as Record<string, unknown>[]).push(fr)
  }

  report.finished_at = new Date().toISOString()
  const outPath = path.join(repoRoot, 'docs/shared/evidence/PSF_DMS_IMPORT_RELIABILITY_DBL_0233_PROD_VERIFY.json')
  await fs.writeFile(outPath, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
  const allOk = (report.files as Record<string, unknown>[]).every((f) => f.ok === true)
  if (!allOk) process.exit(1)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})