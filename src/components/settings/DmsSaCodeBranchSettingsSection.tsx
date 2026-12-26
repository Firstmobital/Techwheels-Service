import { istYmd } from '../../lib/ist'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as XLSX from 'xlsx'
import Icon from '../Icon'
import {
  getDmsSaCodeBranchOverview,
  saveDmsSaCodeBranches,
  type DmsSaCodeBranchInput,
  type DmsSaCodeBranchOverview,
  type DmsSaCodeBranchRow,
} from '../../lib/api/settings'

/**
 * DBL-0221: SA code → Branch map. Each DMS invoice goes to the branch of its SA code, so the downloaded
 * DMS sheet segregates by branch on its own (Shahpura / Tonk invoices arrive under the Sitapura dealer
 * code). The cash book picks the branch from here when it lists DMS invoices to capture.
 */

type Filter = 'all' | 'unmapped' | 'mapped' | `branch:${string}`

const NEW_BRANCH = '__new__'

function normalizeCode(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, '').toUpperCase()
}

function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(`${iso.slice(0, 10)}T00:00:00`)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: '2-digit' })
}

function isMissingFunctionError(message: string): boolean {
  const m = message.toLowerCase()
  return m.includes('dms_sa_code_branch') && (m.includes('could not find') || m.includes('does not exist') || m.includes('pgrst202'))
}

function readSheet(file: File): Promise<DmsSaCodeBranchInput[]> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = (event) => {
      try {
        const workbook = XLSX.read(new Uint8Array(event.target?.result as ArrayBuffer), { type: 'array' })
        const sheet = workbook.Sheets[workbook.SheetNames[0]]
        const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' })
        const pick = (row: Record<string, unknown>, names: string[]) => {
          const key = Object.keys(row).find((k) => names.includes(k.trim().toLowerCase().replace(/[\s_]+/g, ' ')))
          return key ? String(row[key] ?? '').trim() : ''
        }
        const out = rows
          .map((row) => ({
            sa_code: normalizeCode(pick(row, ['sa code', 'sacode', 'code', 'employee code', 'sr assigned to'])),
            branch: pick(row, ['branch', 'location']),
            note: pick(row, ['note', 'notes', 'remark', 'remarks']) || undefined,
          }))
          .filter((r) => r.sa_code)
        if (out.length === 0) {
          reject(new Error('No rows found. The sheet needs columns "SA Code" and "Branch".'))
          return
        }
        resolve(out)
      } catch (err) {
        reject(err instanceof Error ? err : new Error('Could not read the file.'))
      }
    }
    reader.onerror = () => reject(new Error('Could not read the file.'))
    reader.readAsArrayBuffer(file)
  })
}

export function DmsSaCodeBranchSettingsSection({
  onMessage,
  onError,
  onStatsChanged,
}: {
  onMessage: (msg: string) => void
  onError: (msg: string) => void
  onStatsChanged?: (stats: { total: number; unmapped: number }) => void
}) {
  const [data, setData] = useState<DmsSaCodeBranchOverview | null>(null)
  const [ready, setReady] = useState(true)
  const [loading, setLoading] = useState(false)
  const [savingCode, setSavingCode] = useState<string | null>(null)
  const [bulkBusy, setBulkBusy] = useState(false)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [newCode, setNewCode] = useState('')
  const [newBranch, setNewBranch] = useState('')
  const [extraBranches, setExtraBranches] = useState<string[]>([])
  const fileRef = useRef<HTMLInputElement>(null)
  // Parent passes inline callbacks; keep them in a ref so load() stays stable (no reload loop).
  const cb = useRef({ onMessage, onError, onStatsChanged })
  useEffect(() => {
    cb.current = { onMessage, onError, onStatsChanged }
  })

  const load = useCallback(async () => {
    setLoading(true)
    const result = await getDmsSaCodeBranchOverview(365)
    setLoading(false)
    if (result.error || !result.data) {
      const msg = String(result.error ?? 'Could not load the SA code branch map.')
      if (isMissingFunctionError(msg)) {
        setReady(false)
        return
      }
      cb.current.onError(msg)
      return
    }
    setReady(true)
    setData(result.data)
    cb.current.onStatsChanged?.({
      total: result.data.rows.length,
      unmapped: result.data.rows.filter((r) => !r.branch).length,
    })
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const rows = useMemo(() => data?.rows ?? [], [data])
  const canEdit = Boolean(data?.can_edit) && ready
  const branches = useMemo(() => {
    const set = new Set<string>([...(data?.branches ?? []), ...extraBranches])
    return [...set].sort((a, b) => a.localeCompare(b))
  }, [data, extraBranches])

  const branchCounts = useMemo(() => {
    const m = new Map<string, number>()
    for (const r of rows) if (r.branch) m.set(r.branch, (m.get(r.branch) ?? 0) + 1)
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [rows])
  const unmapped = rows.filter((r) => !r.branch)
  const suggestable = unmapped.filter((r) => r.suggested_branch)

  const filtered = useMemo(() => {
    const q = search.trim().toUpperCase()
    return rows.filter((r) => {
      if (filter === 'unmapped' && r.branch) return false
      if (filter === 'mapped' && !r.branch) return false
      if (filter.startsWith('branch:') && r.branch !== filter.slice(7)) return false
      if (!q) return true
      return [r.sa_code, r.sa_name, r.branch, r.dms_location, r.employee_location]
        .some((v) => (v ?? '').toUpperCase().includes(q))
    })
  }, [rows, filter, search])

  const save = useCallback(async (input: DmsSaCodeBranchInput[], successMsg: string) => {
    const result = await saveDmsSaCodeBranches(input)
    if (result.error) {
      cb.current.onError(String(result.error))
      return false
    }
    cb.current.onMessage(successMsg)
    await load()
    return true
  }, [load])

  const askNewBranch = (): string | null => {
    const name = window.prompt('New branch name (as it is written in the cash book, e.g. Shahpura):')?.trim()
    if (!name) return null
    setExtraBranches((prev) => (prev.includes(name) ? prev : [...prev, name]))
    return name
  }

  const handleRowBranch = async (row: DmsSaCodeBranchRow, value: string) => {
    let branch: string | null = value || null
    if (value === NEW_BRANCH) {
      branch = askNewBranch()
      if (!branch) return
    }
    if ((branch ?? null) === (row.branch ?? null)) return
    if (!branch && !window.confirm(`Remove the branch of ${row.sa_code}? Its invoices will follow the DMS sheet location (${row.dms_location ?? '—'}).`)) return
    setSavingCode(row.sa_code)
    await save([{ sa_code: row.sa_code, branch }], branch ? `${row.sa_code} → ${branch}` : `${row.sa_code}: branch removed`)
    setSavingCode(null)
  }

  const handleAdd = async () => {
    const code = normalizeCode(newCode)
    let branch = newBranch
    if (!code) return onError('Enter the SA code (e.g. EHS1_500A840).')
    if (branch === NEW_BRANCH) branch = askNewBranch() ?? ''
    if (!branch) return onError('Choose the branch for this SA code.')
    setBulkBusy(true)
    const done = await save([{ sa_code: code, branch }], `${code} → ${branch}`)
    setBulkBusy(false)
    if (done) {
      setNewCode('')
      setNewBranch('')
    }
  }

  const handleApplySuggestions = async () => {
    if (suggestable.length === 0) return
    const lines = suggestable.slice(0, 12).map((r) => `${r.sa_code} → ${r.suggested_branch}`).join('\n')
    const more = suggestable.length > 12 ? `\n… and ${suggestable.length - 12} more` : ''
    if (!window.confirm(`Set the suggested branch for ${suggestable.length} SA code(s)?\n\n${lines}${more}\n\nSuggestion = Employee Master location, else the DMS sheet location.`)) return
    setBulkBusy(true)
    await save(
      suggestable.map((r) => ({ sa_code: r.sa_code, branch: r.suggested_branch })),
      `Branch set for ${suggestable.length} SA code(s) from suggestions.`,
    )
    setBulkBusy(false)
  }

  const handleExport = () => {
    if (rows.length === 0) return onError('Nothing to export.')
    const sheet = XLSX.utils.json_to_sheet(rows.map((r) => ({
      'SA Code': r.sa_code,
      'SA Name': r.sa_name ?? '',
      Branch: r.branch ?? '',
      'Suggested Branch': r.suggested_branch ?? '',
      'DMS Location': r.dms_location ?? '',
      Portal: r.portal ?? '',
      'Invoices (365 days)': r.invoice_count,
      'Last Invoice': r.last_invoice_date ?? '',
      Note: r.note ?? '',
    })))
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, sheet, 'SA Code Branch')
    XLSX.writeFile(book, `sa_code_branch_${istYmd()}.xlsx`)
  }

  const handleImport = async (file: File) => {
    setBulkBusy(true)
    try {
      const input = await readSheet(file)
      const withBranch = input.filter((r) => r.branch)
      if (withBranch.length === 0) {
        onError('No row in the file has a Branch. Blank branches are skipped on import.')
        return
      }
      if (!window.confirm(`Import ${withBranch.length} SA code(s) with their branch? Existing codes are overwritten.`)) return
      await save(withBranch, `Imported ${withBranch.length} SA code(s).`)
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Import failed.')
    } finally {
      setBulkBusy(false)
    }
  }

  const branchSelect = (value: string, onChange: (v: string) => void, disabled: boolean, placeholder: string) => (
    <select
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
      className={`rounded border px-2 py-1 text-xs ${value ? 'border-gray-300 bg-white text-gray-800' : 'border-amber-300 bg-amber-50 text-amber-800'} disabled:opacity-60`}
    >
      <option value="">{placeholder}</option>
      {branches.map((b) => <option key={b} value={b}>{b}</option>)}
      <option value={NEW_BRANCH}>+ New branch…</option>
    </select>
  )

  return (
    <section id="sa-code-branch" className="scroll-mt-24 rounded-xl border border-gray-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 px-5 py-4">
        <div>
          <h2 className="text-sm font-semibold text-gray-900">
            SA Code → Branch <span className="font-medium text-gray-500">({rows.length} codes)</span>
          </h2>
          <p className="mt-0.5 text-xs text-gray-500">
            Every DMS invoice goes to the branch of its SA code. The cash book uses this to list each branch's DMS invoices.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
          >
            <Icon name="download" size={13} strokeWidth={2.2} />
            Export
          </button>
          {canEdit ? (
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => fileRef.current?.click()}
              className="inline-flex items-center gap-1 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50"
            >
              <Icon name="upload" size={13} strokeWidth={2.2} />
              Import
            </button>
          ) : null}
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            className="sr-only"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) void handleImport(file)
              e.target.value = ''
            }}
          />
        </div>
      </div>

      <div className="space-y-4 px-5 py-4">
        {!ready ? (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            SA code branch map is not deployed yet. Apply migration{' '}
            <code className="font-mono">20261224100000_dms_sa_code_branch_map_DBL_0221.sql</code> on Supabase.
          </div>
        ) : null}

        <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800">
          The SA code is read from the DMS sheet (SA code, else SR Assigned To). Codes without a branch follow the DMS
          sheet location (Sitapura / Ajmer Road). Shahpura and Tonk invoices come under the Sitapura dealer code, so their
          SA codes must be set here. Import file columns: <strong>SA Code</strong>, <strong>Branch</strong> (optional <strong>Note</strong>).
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <FilterChip on={filter === 'all'} onClick={() => setFilter('all')} label={`All · ${rows.length}`} />
          <FilterChip on={filter === 'unmapped'} onClick={() => setFilter('unmapped')} label={`Branch not set · ${unmapped.length}`} tone={unmapped.length ? 'warn' : undefined} />
          <FilterChip on={filter === 'mapped'} onClick={() => setFilter('mapped')} label={`Branch set · ${rows.length - unmapped.length}`} />
          {branchCounts.map(([b, n]) => (
            <FilterChip key={b} on={filter === `branch:${b}`} onClick={() => setFilter(`branch:${b}`)} label={`${b} · ${n}`} />
          ))}
          {canEdit && suggestable.length > 0 ? (
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => void handleApplySuggestions()}
              className="ml-auto inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              <Icon name="check" size={13} strokeWidth={2.3} />
              Apply suggestions ({suggestable.length})
            </button>
          ) : null}
        </div>

        <div className="flex flex-col gap-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <span className="pointer-events-none absolute inset-y-0 left-2 flex items-center text-gray-400">
              <Icon name="search" size={14} strokeWidth={2.2} />
            </span>
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search SA code, name, branch"
              className="w-full rounded-lg border border-gray-300 bg-white py-1.5 pl-8 pr-3 text-xs outline-none ring-blue-100 focus:border-blue-500 focus:ring"
            />
          </div>
          {canEdit ? (
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={newCode}
                onChange={(e) => setNewCode(e.target.value.toUpperCase())}
                placeholder="New SA code"
                className="rounded border border-gray-300 px-2 py-1 font-mono text-xs"
              />
              {branchSelect(newBranch, setNewBranch, bulkBusy, 'Branch')}
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => void handleAdd()}
                className="inline-flex items-center gap-1 rounded bg-gray-800 px-3 py-1 text-xs font-semibold text-white disabled:opacity-50"
              >
                <Icon name="plus" size={12} strokeWidth={2.3} />
                Add
              </button>
            </div>
          ) : null}
          <span className="text-xs font-medium text-gray-500">{filtered.length} shown</span>
        </div>

        <div className="table-scroll-pane rounded-lg border border-gray-200">
          <table className="min-w-full border-collapse text-xs">
            <thead>
              <tr className="border-b border-gray-200 bg-gray-50 text-left text-gray-500">
                <th className="px-3 py-2 font-semibold">SA Code</th>
                <th className="px-3 py-2 font-semibold">SA Name</th>
                <th className="px-3 py-2 font-semibold">Branch</th>
                <th className="px-3 py-2 font-semibold">Suggested</th>
                <th className="px-3 py-2 font-semibold">DMS location</th>
                <th className="px-3 py-2 text-right font-semibold">Invoices (1 yr)</th>
                <th className="px-3 py-2 font-semibold">Last invoice</th>
                <th className="px-3 py-2 font-semibold">Updated</th>
              </tr>
            </thead>
            <tbody>
              {loading && rows.length === 0 ? (
                <tr><td colSpan={8} className="px-3 py-3 text-gray-400">Loading SA codes…</td></tr>
              ) : filtered.length === 0 ? (
                <tr><td colSpan={8} className="px-3 py-3 text-gray-400">{rows.length === 0 ? 'No SA codes found in the DMS sheet.' : 'No SA codes match.'}</td></tr>
              ) : (
                filtered.map((r) => (
                  <tr key={r.sa_code} className={`border-b border-gray-100 ${r.branch ? '' : 'bg-amber-50/40'}`}>
                    <td className="px-3 py-2 font-mono font-semibold text-gray-800">{r.sa_code}</td>
                    <td className="px-3 py-2 text-gray-700">{r.sa_name ?? <span className="text-gray-400">Not in Employee Master</span>}</td>
                    <td className="px-3 py-2">
                      {canEdit
                        ? branchSelect(r.branch ?? '', (v) => void handleRowBranch(r, v), savingCode === r.sa_code, '— not set —')
                        : <span className={r.branch ? 'font-medium text-gray-800' : 'text-amber-700'}>{r.branch ?? 'Not set'}</span>}
                    </td>
                    <td className="px-3 py-2 text-gray-500">
                      {r.suggested_branch ?? '—'}
                      {canEdit && !r.branch && r.suggested_branch ? (
                        <button
                          type="button"
                          disabled={savingCode === r.sa_code}
                          onClick={() => void handleRowBranch(r, r.suggested_branch ?? '')}
                          className="ml-2 rounded border border-blue-200 bg-blue-50 px-1.5 py-0.5 text-[11px] font-semibold text-blue-700 hover:bg-blue-100"
                        >
                          Use
                        </button>
                      ) : null}
                    </td>
                    <td className="px-3 py-2 text-gray-500">{r.dms_location ?? '—'}{r.portal ? ` · ${r.portal}` : ''}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-gray-700">{r.invoice_count.toLocaleString('en-IN')}</td>
                    <td className="px-3 py-2 text-gray-500">{formatDate(r.last_invoice_date)}</td>
                    <td className="px-3 py-2 text-gray-400">{r.updated_at ? `${formatDate(r.updated_at)}${r.updated_by ? ` · ${r.updated_by}` : ''}` : '—'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  )
}

function FilterChip({ on, onClick, label, tone }: { on: boolean; onClick: () => void; label: string; tone?: 'warn' }) {
  const base = 'rounded-full border px-2.5 py-1 font-semibold transition-colors'
  const cls = on
    ? 'border-blue-600 bg-blue-600 text-white'
    : tone === 'warn'
      ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
      : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={`${base} ${cls}`}>
      {label}
    </button>
  )
}
