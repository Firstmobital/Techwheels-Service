import { useCallback, useEffect, useRef, useState } from 'react'
import type { WorkBook } from 'xlsx'
import { Icon } from './Icon'
import { supabase } from '../lib/supabase'
import {
  getSpreadsheetSheetRows,
  parseSpreadsheetUploadFile,
} from '../lib/parseSpreadsheetUploadFile'
import {
  buildTataOemComplaintRows,
  formatTataOemComplaintParseErrors,
  mapTataOemComplaintHeaders,
} from '../lib/tataOemComplaintColumnMapper'
import { getCachedUserResponse } from '../lib/session'

interface LastUpload {
  file_name: string | null
  sheet_name: string | null
  uploaded_at: string
  row_count: number
  inserted_count: number
  updated_count: number
}

type SlotMsg = { type: 'progress' | 'success' | 'error'; text: string }

interface PendingWorkbook {
  file: File
  workbook: WorkBook
  sheetNames: string[]
  selectedSheet: string
}

async function sha256Hex(file: File): Promise<string> {
  const buf = await file.arrayBuffer()
  const hash = await crypto.subtle.digest('SHA-256', buf)
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

export function CustomerComplaintImportSection() {
  const [expanded, setExpanded] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [msg, setMsg] = useState<SlotMsg | null>(null)
  const [lastUpload, setLastUpload] = useState<LastUpload | null>(null)
  const [stats, setStats] = useState<{ records: number; regs: number } | null>(null)
  const [pending, setPending] = useState<PendingWorkbook | null>(null)
  const [dragging, setDragging] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const loadMeta = useCallback(async () => {
    const [uploadRes, countRes, regRowsRes] = await Promise.all([
      supabase
        .from('tata_oem_complaint_uploads')
        .select('file_name,sheet_name,uploaded_at,row_count,inserted_count,updated_count')
        .order('uploaded_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      supabase.from('tata_oem_complaint_history').select('id', { count: 'exact', head: true }),
      supabase
        .from('tata_oem_complaint_history')
        .select('registration_key')
        .not('registration_key', 'is', null)
        .limit(50000),
    ])

    if (!uploadRes.error && uploadRes.data) {
      setLastUpload(uploadRes.data as LastUpload)
    }

    const records = countRes.count ?? 0
    const regs = !regRowsRes.error && regRowsRes.data
      ? new Set(regRowsRes.data.map((r) => r.registration_key).filter(Boolean)).size
      : 0
    setStats({ records, regs })
  }, [])

  useEffect(() => {
    if (expanded) void loadMeta()
  }, [expanded, loadMeta])

  const uploadSheet = useCallback(async (file: File, workbook: WorkBook, sheetName: string) => {
    setUploading(true)
    setMsg({ type: 'progress', text: `Parsing ${file.name}…` })

    try {
      if (!file.name.match(/\.(xlsx|xls|csv|txt)$/i)) {
        throw new Error('Please upload an Excel file (.xlsx / .xls).')
      }

      const rawRows = getSpreadsheetSheetRows(workbook, sheetName)
      if (rawRows.length === 0) {
        throw new Error(`Sheet "${sheetName}" has no data rows.`)
      }

      const headers = Object.keys(rawRows[0] ?? {})
      const headerResult = mapTataOemComplaintHeaders(headers)
      if ('errors' in headerResult) {
        throw new Error(formatTataOemComplaintParseErrors(headerResult.errors))
      }

      const built = buildTataOemComplaintRows(rawRows, {
        fileName: file.name,
        mapping: headerResult.mapping,
      })
      if (built.errors.length > 0) {
        throw new Error(formatTataOemComplaintParseErrors(built.errors))
      }

      const uploadSessionId = crypto.randomUUID()
      const { data: { user } } = await getCachedUserResponse()
      const fileHash = await sha256Hex(file)

      setMsg({
        type: 'progress',
        text: `Uploading ${built.rows.length.toLocaleString('en-IN')} complaint row(s)…`,
      })

      const { data, error } = await supabase.rpc('apply_tata_oem_complaint_import', {
        p_upload_session_id: uploadSessionId,
        p_file_name: file.name,
        p_sheet_name: sheetName,
        p_uploaded_by_email: user?.email ?? null,
        p_file_hash: fileHash,
        p_skipped_blank_rows: built.skippedBlankRows,
        p_rows: built.rows,
      })
      if (error) throw new Error(error.message)

      const insertedTotal = Number((data as { inserted_count?: number })?.inserted_count ?? 0)
      const updatedTotal = Number((data as { updated_count?: number })?.updated_count ?? 0)
      const invalidTotal = Number((data as { invalid_reg_count?: number })?.invalid_reg_count ?? 0)

      setMsg({
        type: 'success',
        text: `✅ Imported ${built.rows.length.toLocaleString('en-IN')} row(s): ${insertedTotal.toLocaleString('en-IN')} new, ${updatedTotal.toLocaleString('en-IN')} updated${invalidTotal > 0 ? ` · ${invalidTotal} invalid reg` : ''}${built.skippedBlankRows > 0 ? ` · ${built.skippedBlankRows} blank skipped` : ''}`,
      })
      setTimeout(() => setMsg(null), 10000)
      await loadMeta()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setMsg({ type: 'error', text: `❌ ${message}` })
    } finally {
      setUploading(false)
      setPending(null)
    }
  }, [loadMeta])

  const handleFile = useCallback(async (file: File) => {
    try {
      const { workbook, sheetNames } = await parseSpreadsheetUploadFile(file)
      if (sheetNames.length === 0) throw new Error('No data sheets found in file.')
      if (sheetNames.length === 1) {
        await uploadSheet(file, workbook, sheetNames[0])
        return
      }
      setPending({ file, workbook, sheetNames, selectedSheet: sheetNames[0] })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setMsg({ type: 'error', text: `❌ ${message}` })
    }
  }, [uploadSheet])

  return (
    <section className="imp-group">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="imp-group__hd"
        aria-expanded={expanded}
      >
        <span className="imp-group__ic"><Icon name="complaints" size={18} /></span>
        <span style={{ flex: 1, textAlign: 'left', minWidth: 0 }}>
          <span className="imp-group__title">Customer Complaint History</span>
          <span className="imp-group__desc">Upload monthly Tata Motors complaint and service request data.</span>
        </span>
        <Icon
          name="chevron"
          size={18}
          className="imp-group__chev"
          style={{ transform: expanded ? 'rotate(180deg)' : 'none' }}
        />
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
                <span className="block text-xs font-semibold uppercase text-gray-400">Imported records</span>
                <strong className="text-gray-900">{(stats?.records ?? 0).toLocaleString('en-IN')}</strong>
              </div>
              <div>
                <span className="block text-xs font-semibold uppercase text-gray-400">Registration numbers</span>
                <strong className="text-gray-900">{(stats?.regs ?? 0).toLocaleString('en-IN')}</strong>
              </div>
              <div>
                <span className="block text-xs font-semibold uppercase text-gray-400">Last upload</span>
                <strong className="text-gray-900">
                  {lastUpload
                    ? new Date(lastUpload.uploaded_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })
                    : 'Not uploaded yet'}
                </strong>
              </div>
            </div>

            <p className="mb-3 text-xs text-gray-500">
              Existing complaints are updated. New complaints are added. Historical records are preserved.
            </p>

            {pending && (
              <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
                <p className="mb-2 font-medium text-amber-900">Select sheet</p>
                <select
                  className="sel mb-2 w-full"
                  value={pending.selectedSheet}
                  onChange={(e) => setPending({ ...pending, selectedSheet: e.target.value })}
                >
                  {pending.sheetNames.map((name) => (
                    <option key={name} value={name}>{name}</option>
                  ))}
                </select>
                <div className="flex gap-2">
                  <button
                    type="button"
                    className="btn btn--primary"
                    disabled={uploading}
                    onClick={() => void uploadSheet(pending.file, pending.workbook, pending.selectedSheet)}
                  >
                    Upload selected sheet
                  </button>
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

            <label
              htmlFor="customer-complaint-import-file"
              className={`flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg px-4 py-3 text-sm font-semibold text-white transition ${uploading ? 'cursor-not-allowed bg-amber-400 opacity-60' : 'bg-amber-600 hover:bg-amber-700'}`}
              onClick={() => !uploading && fileRef.current?.click()}
            >
              <Icon name="upload" size={16} />
              {uploading ? 'Uploading…' : 'Upload Complaint Sheet'}
            </label>

            {dragging && (
              <div className="absolute inset-0 flex items-center justify-center rounded-xl bg-amber-100/85 text-sm font-semibold text-amber-800">
                Drop Excel file here
              </div>
            )}

            {msg && (
              <div className={`mt-3 rounded-lg px-3 py-2 text-xs font-medium ${
                msg.type === 'error'
                  ? 'bg-red-50 text-red-700'
                  : msg.type === 'success'
                    ? 'bg-emerald-50 text-emerald-700'
                    : 'bg-blue-50 text-blue-700'
              }`}>
                {msg.text}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  )
}