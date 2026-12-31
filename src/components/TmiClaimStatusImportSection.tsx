import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { WorkBook } from 'xlsx'
import { Icon } from './Icon'
import { getSpreadsheetSheetRows, parseSpreadsheetUploadFile } from '../lib/parseSpreadsheetUploadFile'
import {
  buildTmiClaimStatusRows,
  formatTmiClaimStatusParseErrors,
  mapTmiClaimStatusHeaders,
} from '../lib/tmiClaimStatusColumnMapper'
import {
  TMI_UPLOAD_INTERVAL_DAYS,
  correctRepairCardFromTmi,
  getLastTmiClaimStatusUpload,
  importTmiClaimStatusRows,
  listTmiClaimStatusMismatches,
  type TmiClaimStatusLastUpload,
  type TmiClaimStatusMismatchRow,
  type TmiFieldStatus,
} from '../lib/api/tmiClaimStatus'
import { getCachedUserResponse } from '../lib/session'
import { convertToCSV, downloadCSV } from '../lib/exportUtils'

type SlotMsg = { type: 'progress' | 'success' | 'error'; text: string }
type FieldFilter = 'all' | 'car_no' | 'policy_no' | 'claim_no'

interface PendingWorkbook {
  file: File
  workbook: WorkBook
  sheetNames: string[]
  selectedSheet: string
}

async function sha256Hex(file: File): Promise<string> {
  const buf = await file.arrayBuffer()
  const hash = await crypto.subtle.digest('SHA-256', buf)
  return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })

function cellClass(s: TmiFieldStatus): string {
  if (s === 'mismatch') return 'bg-red-50 text-red-700 font-semibold'
  if (s === 'missing_in_record' || s === 'missing_in_tmi') return 'bg-amber-50 text-amber-700'
  return ''
}

const STATUS_LABEL: Record<TmiFieldStatus, string> = {
  match: 'OK',
  mismatch: 'Mismatch',
  missing_in_tmi: 'Missing in TMI',
  missing_in_record: 'Missing in our record',
}

function CorrectionModal({
  row,
  onClose,
  onSaved,
}: {
  row: TmiClaimStatusMismatchRow
  onClose: () => void
  onSaved: () => void
}) {
  const initial = {
    reg: row.tmi_veh_regist_no ?? row.card_reg_number ?? '',
    policy: row.tmi_policy_no ?? row.card_policy_no ?? '',
    claim: row.tmi_ic_claim_number ?? row.card_claim_no ?? '',
  }
  const [vals, setVals] = useState(initial)
  const [use, setUse] = useState({
    reg: row.reg_status === 'mismatch' || row.reg_status === 'missing_in_record',
    policy: row.policy_status === 'mismatch' || row.policy_status === 'missing_in_record',
    claim: row.claim_status === 'mismatch' || row.claim_status === 'missing_in_record',
  })
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const fields: Array<{ key: 'reg' | 'policy' | 'claim'; label: string; ours: string | null; tmi: string | null }> = [
    { key: 'reg', label: 'Car No', ours: row.card_reg_number, tmi: row.tmi_veh_regist_no },
    { key: 'policy', label: 'Policy No', ours: row.card_policy_no, tmi: row.tmi_policy_no },
    { key: 'claim', label: 'Claim No', ours: row.card_claim_no, tmi: row.tmi_ic_claim_number },
  ]

  const save = async () => {
    if (!use.reg && !use.policy && !use.claim) { setErr('Select at least one field to update.'); return }
    for (const f of fields) {
      if (use[f.key] && !vals[f.key].trim()) { setErr(`${f.label} cannot be empty.`); return }
    }
    setSaving(true)
    setErr(null)
    try {
      await correctRepairCardFromTmi({
        repairCardId: row.repair_card_id,
        regNumber: use.reg ? vals.reg.trim() : undefined,
        policyNo: use.policy ? vals.policy.trim() : undefined,
        claimNo: use.claim ? vals.claim.trim() : undefined,
        tmiRecordId: row.tmi_record_id,
        note: note.trim() || null,
      })
      onSaved()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-xl rounded-xl bg-white p-5 shadow-xl">
        <h3 className="mb-1 text-base font-semibold text-gray-900">Correct our record</h3>
        <p className="mb-3 text-xs text-gray-500">
          Job card {row.job_card_no ?? row.repair_card_id} · {row.customer_name ?? '—'} · matched by {row.match_reason ?? '—'}
        </p>
        <div className="space-y-3">
          {fields.map((f) => (
            <div key={f.key} className="rounded-lg border border-gray-200 p-3">
              <label className="mb-1 flex items-center gap-2 text-sm font-medium">
                <input
                  type="checkbox"
                  checked={use[f.key]}
                  onChange={(e) => setUse({ ...use, [f.key]: e.target.checked })}
                />
                Update {f.label}
              </label>
              <div className="mb-2 grid grid-cols-2 gap-2 text-xs text-gray-500">
                <span>Ours: <b className="text-gray-800">{f.ours || '—'}</b></span>
                <span>TMI: <b className="text-gray-800">{f.tmi || '—'}</b></span>
              </div>
              <input
                className="inp w-full"
                value={vals[f.key]}
                disabled={!use[f.key]}
                onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })}
                placeholder={`New ${f.label} (edit manually or keep TMI value)`}
              />
            </div>
          ))}
          <input className="inp w-full" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" />
        </div>
        {err && <div className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{err}</div>}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" className="btn btn--ghost" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="button" className="btn btn--primary" onClick={() => void save()} disabled={saving}>
            {saving ? 'Saving…' : 'Save correction'}
          </button>
        </div>
      </div>
    </div>
  )
}

export function TmiClaimStatusImportSection() {
  const [expanded, setExpanded] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [msg, setMsg] = useState<SlotMsg | null>(null)
  const [lastUpload, setLastUpload] = useState<TmiClaimStatusLastUpload | null>(null)
  const [pending, setPending] = useState<PendingWorkbook | null>(null)
  const [dragging, setDragging] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const [rows, setRows] = useState<TmiClaimStatusMismatchRow[] | null>(null)
  const [loadingRows, setLoadingRows] = useState(false)
  const [fieldFilter, setFieldFilter] = useState<FieldFilter>('all')
  const [includeMissing, setIncludeMissing] = useState(false)
  const [ourOnly, setOurOnly] = useState(true)
  const [search, setSearch] = useState('')
  const [editing, setEditing] = useState<TmiClaimStatusMismatchRow | null>(null)

  const loadMeta = useCallback(async () => {
    try {
      setLastUpload(await getLastTmiClaimStatusUpload())
    } catch {
      /* table may be unavailable before migration is applied */
    }
  }, [])

  const loadMismatches = useCallback(async () => {
    setLoadingRows(true)
    try {
      setRows(await listTmiClaimStatusMismatches({ ourWorkshopOnly: ourOnly, includeMissing: true }))
    } catch (error) {
      setMsg({ type: 'error', text: `❌ ${error instanceof Error ? error.message : String(error)}` })
    } finally {
      setLoadingRows(false)
    }
  }, [ourOnly])

  useEffect(() => { void loadMeta() }, [loadMeta])
  useEffect(() => { if (expanded && lastUpload) void loadMismatches() }, [expanded, lastUpload, loadMismatches])

  const dueInfo = useMemo(() => {
    if (!lastUpload) return { label: 'Not uploaded yet', overdue: true }
    const due = new Date(lastUpload.uploaded_at).getTime() + TMI_UPLOAD_INTERVAL_DAYS * 86400000
    const days = Math.ceil((due - Date.now()) / 86400000)
    return days < 0
      ? { label: `Overdue by ${-days} day(s)`, overdue: true }
      : { label: days === 0 ? 'Due today' : `Due in ${days} day(s)`, overdue: false }
  }, [lastUpload])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return (rows ?? []).filter((r) => {
      if (!includeMissing && !r.has_value_diff) return false
      if (includeMissing && !r.has_value_diff && !r.has_missing_field) return false
      if (fieldFilter !== 'all') {
        const st = fieldFilter === 'car_no' ? r.reg_status : fieldFilter === 'policy_no' ? r.policy_status : r.claim_status
        if (st === 'match') return false
        if (!includeMissing && st !== 'mismatch') return false
      }
      if (!q) return true
      return [r.job_card_no, r.card_reg_number, r.card_policy_no, r.card_claim_no, r.tmi_veh_regist_no, r.tmi_policy_no,
        r.tmi_ic_claim_number, r.tmi_claim_notification_no, r.customer_name]
        .some((v) => String(v ?? '').toLowerCase().includes(q))
    })
  }, [rows, includeMissing, fieldFilter, search])

  const exportCsv = () => {
    const data = filtered.map((r) => ({
      'Job Card': r.job_card_no ?? '',
      Customer: r.customer_name ?? '',
      'Our Car No': r.card_reg_number ?? '',
      'TMI Car No': r.tmi_veh_regist_no ?? '',
      'Car Status': STATUS_LABEL[r.reg_status],
      'Our Policy No': r.card_policy_no ?? '',
      'TMI Policy No': r.tmi_policy_no ?? '',
      'Policy Status': STATUS_LABEL[r.policy_status],
      'Our Claim No': r.card_claim_no ?? '',
      'TMI Claim No': r.tmi_ic_claim_number ?? '',
      'TMI Notification No': r.tmi_claim_notification_no ?? '',
      'TMI Claim Reg No': r.tmi_claim_reg_no ?? '',
      'Claim Status': STATUS_LABEL[r.claim_status],
      'Matched By': r.match_reason ?? '',
    }))
    downloadCSV(convertToCSV(data), `tmi-claim-mismatch-${new Date().toISOString().slice(0, 10)}.csv`)
  }

  const uploadSheet = useCallback(async (file: File, workbook: WorkBook, sheetName: string) => {
    setUploading(true)
    setPending(null)
    try {
      const sheetRows = getSpreadsheetSheetRows(workbook, sheetName)
      if (sheetRows.length === 0) throw new Error('Selected sheet is empty.')
      const { mapping, missing } = mapTmiClaimStatusHeaders(Object.keys(sheetRows[0]))
      if (missing.length > 0) throw new Error(`Missing required column(s): ${missing.join(', ')}. Use the TMI ClaimStatusView export.`)
      const built = buildTmiClaimStatusRows(sheetRows, mapping, file.name)
      if (built.rows.length === 0) {
        throw new Error(`No valid rows found. ${formatTmiClaimStatusParseErrors(built.errors)}`)
      }
      setMsg({ type: 'progress', text: `Uploading ${built.rows.length.toLocaleString('en-IN')} row(s)…` })
      const { data: { user } } = await getCachedUserResponse()
      const result = await importTmiClaimStatusRows(
        built.rows,
        {
          fileName: file.name,
          sheetName,
          uploadedByEmail: user?.email ?? null,
          fileHash: await sha256Hex(file),
          skippedBlankRows: built.skippedBlankRows,
        },
        (done, total) => setMsg({ type: 'progress', text: `Uploading… ${done}/${total}` }),
      )
      setMsg({
        type: 'success',
        text: `✅ ${result.rowCount.toLocaleString('en-IN')} rows saved (${result.insertedCount} new, ${result.updatedCount} updated) · ${result.ourWorkshopRowCount} are our workshop${built.errors.length ? ` · ${built.errors.length} warning(s): ${formatTmiClaimStatusParseErrors(built.errors, 3)}` : ''}`,
      })
      await loadMeta()
      await loadMismatches()
    } catch (error) {
      setMsg({ type: 'error', text: `❌ ${error instanceof Error ? error.message : String(error)}` })
    } finally {
      setUploading(false)
    }
  }, [loadMeta, loadMismatches])

  const handleFile = useCallback(async (file: File) => {
    try {
      const { workbook, sheetNames } = await parseSpreadsheetUploadFile(file)
      if (sheetNames.length === 0) throw new Error('No data sheets found in file.')
      if (sheetNames.length === 1) { await uploadSheet(file, workbook, sheetNames[0]); return }
      setPending({ file, workbook, sheetNames, selectedSheet: sheetNames[0] })
    } catch (error) {
      setMsg({ type: 'error', text: `❌ ${error instanceof Error ? error.message : String(error)}` })
    }
  }, [uploadSheet])

  const counts = useMemo(() => {
    const all = rows ?? []
    return {
      car: all.filter((r) => r.reg_status === 'mismatch').length,
      policy: all.filter((r) => r.policy_status === 'mismatch').length,
      claim: all.filter((r) => r.claim_status === 'mismatch').length,
    }
  }, [rows])

  return (
    <section className="imp-group">
      <button type="button" onClick={() => setExpanded((v) => !v)} className="imp-group__hd" aria-expanded={expanded}>
        <span className="imp-group__ic"><Icon name="shield" size={18} /></span>
        <span style={{ flex: 1, textAlign: 'left', minWidth: 0 }}>
          <span className="imp-group__title">TMI Claim Status</span>
          <span className="imp-group__desc">
            Upload the TMI portal ClaimStatusView file every {TMI_UPLOAD_INTERVAL_DAYS} days and check Car No / Policy No / Claim No mismatches.
            {dueInfo.overdue && ' ⚠ Upload due.'}
          </span>
        </span>
        <Icon name="chevron" size={18} className="imp-group__chev" style={{ transform: expanded ? 'rotate(180deg)' : 'none' }} />
      </button>

      {expanded && (
        <div className="imp-group__body">
          <div
            className={`relative rounded-xl border-2 p-4 transition-all ${dragging ? 'border-amber-400 bg-amber-50' : 'border-gray-200 bg-white'}`}
            onDragOver={(e) => { e.preventDefault(); setDragging(true) }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault()
              setDragging(false)
              const file = e.dataTransfer.files[0]
              if (file) void handleFile(file)
            }}
          >
            <div className="mb-4 grid gap-2 text-sm text-gray-600 sm:grid-cols-3">
              <div>
                <span className="block text-xs font-semibold uppercase text-gray-400">Last upload</span>
                <strong className="text-gray-900">{lastUpload ? fmtDate(lastUpload.uploaded_at) : 'Not uploaded yet'}</strong>
              </div>
              <div>
                <span className="block text-xs font-semibold uppercase text-gray-400">Next upload</span>
                <strong className={dueInfo.overdue ? 'text-red-600' : 'text-emerald-700'}>{dueInfo.label}</strong>
              </div>
              <div>
                <span className="block text-xs font-semibold uppercase text-gray-400">Rows (our workshop)</span>
                <strong className="text-gray-900">
                  {lastUpload ? `${lastUpload.row_count.toLocaleString('en-IN')} (${lastUpload.our_workshop_row_count.toLocaleString('en-IN')})` : '—'}
                </strong>
              </div>
            </div>

            {pending && (
              <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
                <p className="mb-2 font-medium text-amber-900">Select sheet</p>
                <select className="sel mb-2 w-full" value={pending.selectedSheet} onChange={(e) => setPending({ ...pending, selectedSheet: e.target.value })}>
                  {pending.sheetNames.map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
                <div className="flex gap-2">
                  <button type="button" className="btn btn--primary" disabled={uploading}
                    onClick={() => void uploadSheet(pending.file, pending.workbook, pending.selectedSheet)}>Upload selected sheet</button>
                  <button type="button" className="btn btn--ghost" onClick={() => setPending(null)}>Cancel</button>
                </div>
              </div>
            )}

            <input
              ref={fileRef}
              type="file"
              accept=".xlsx,.xls,.csv,.txt"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (file) void handleFile(file)
                e.target.value = ''
              }}
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileRef.current?.click()}
              className={`flex w-full items-center justify-center gap-2 rounded-lg px-4 py-3 text-sm font-semibold text-white transition ${uploading ? 'cursor-not-allowed bg-amber-400 opacity-60' : 'bg-amber-600 hover:bg-amber-700'}`}
            >
              <Icon name="upload" size={16} />
              {uploading ? 'Uploading…' : 'Upload TMI Claim Status file (ClaimStatusView)'}
            </button>
            {dragging && (
              <div className="absolute inset-0 flex items-center justify-center rounded-xl bg-amber-100/85 text-sm font-semibold text-amber-800">
                Drop file here
              </div>
            )}
            {msg && (
              <div className={`mt-3 rounded-lg px-3 py-2 text-xs font-medium ${msg.type === 'error' ? 'bg-red-50 text-red-700' : msg.type === 'success' ? 'bg-emerald-50 text-emerald-700' : 'bg-blue-50 text-blue-700'}`}>
                {msg.text}
              </div>
            )}
          </div>

          {lastUpload && (
            <div className="mt-4 rounded-xl border border-gray-200 bg-white p-4">
              <div className="mb-3 flex flex-wrap items-center gap-3">
                <h4 className="text-sm font-semibold text-gray-900">Mismatch report</h4>
                <span className="text-xs text-gray-500">
                  Car: <b className="text-red-600">{counts.car}</b> · Policy: <b className="text-red-600">{counts.policy}</b> · Claim: <b className="text-red-600">{counts.claim}</b>
                </span>
                <span style={{ flex: 1 }} />
                <button type="button" className="btn btn--ghost" onClick={() => void loadMismatches()} disabled={loadingRows}>
                  {loadingRows ? 'Loading…' : 'Refresh'}
                </button>
                <button type="button" className="btn btn--ghost" onClick={exportCsv} disabled={filtered.length === 0}>Export CSV</button>
              </div>
              <div className="mb-3 flex flex-wrap items-center gap-3 text-xs">
                <select className="sel" value={fieldFilter} onChange={(e) => setFieldFilter(e.target.value as FieldFilter)}>
                  <option value="all">All fields</option>
                  <option value="car_no">Car No</option>
                  <option value="policy_no">Policy No</option>
                  <option value="claim_no">Claim No</option>
                </select>
                <input className="inp" placeholder="Search job card / car / policy / claim" value={search} onChange={(e) => setSearch(e.target.value)} />
                <label className="flex items-center gap-1">
                  <input type="checkbox" checked={includeMissing} onChange={(e) => setIncludeMissing(e.target.checked)} /> Include missing values
                </label>
                <label className="flex items-center gap-1">
                  <input type="checkbox" checked={ourOnly} onChange={(e) => setOurOnly(e.target.checked)} /> Our workshop only
                </label>
                <span className="text-gray-500">{filtered.length} record(s)</span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-gray-50 text-gray-500">
                    <tr>
                      <th className="p-2">Job Card</th>
                      <th className="p-2">Car No (ours → TMI)</th>
                      <th className="p-2">Policy No (ours → TMI)</th>
                      <th className="p-2">Claim No (ours → TMI)</th>
                      <th className="p-2">Matched by</th>
                      <th className="p-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.slice(0, 500).map((r) => (
                      <tr key={r.repair_card_id} className="border-t border-gray-100 align-top">
                        <td className="p-2">
                          <div className="font-semibold">{r.job_card_no ?? r.repair_card_id}</div>
                          <div className="text-gray-500">{r.customer_name ?? ''}</div>
                        </td>
                        <td className={`p-2 ${cellClass(r.reg_status)}`}>{r.card_reg_number || '—'} → {r.tmi_veh_regist_no || '—'}</td>
                        <td className={`p-2 ${cellClass(r.policy_status)}`}>{r.card_policy_no || '—'} → {r.tmi_policy_no || '—'}</td>
                        <td className={`p-2 ${cellClass(r.claim_status)}`}>{r.card_claim_no || '—'} → {r.tmi_ic_claim_number || '—'}</td>
                        <td className="p-2 text-gray-500">{r.match_reason ?? '—'}</td>
                        <td className="p-2">
                          {r.tmi_record_id != null && (
                            <button type="button" className="btn btn--primary" onClick={() => setEditing(r)}>Correct</button>
                          )}
                        </td>
                      </tr>
                    ))}
                    {filtered.length === 0 && (
                      <tr><td colSpan={6} className="p-4 text-center text-gray-400">{loadingRows ? 'Loading…' : 'No mismatches 🎉'}</td></tr>
                    )}
                  </tbody>
                </table>
                {filtered.length > 500 && <p className="mt-2 text-xs text-gray-500">Showing first 500. Use filters or Export CSV for all.</p>}
              </div>
            </div>
          )}
        </div>
      )}

      {editing && (
        <CorrectionModal
          row={editing}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); setMsg({ type: 'success', text: '✅ Record corrected.' }); void loadMismatches() }}
        />
      )}
    </section>
  )
}
