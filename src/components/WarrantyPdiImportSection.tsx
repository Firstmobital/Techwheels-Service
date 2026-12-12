import { useRef, useState } from 'react'
import * as XLSX from 'xlsx'
import { supabase } from '../lib/supabase'
import { broadcastLastUpdated } from '../hooks/useLastUpdated'
import {
  buildPdiClaimRows,
  buildPdiOpenJobCardRows,
  PDI_CLAIM_OPTIONAL_KEYS,
  validatePdiClaimHeaders,
  type SheetRows,
} from '../lib/warranty/pdiImport'
import { formatOpenJobCardsParseErrors } from '../lib/openJobCardsColumnMapper'
import { invalidateWarrantyDashboardCache, PDI_CLAIM_TABLE } from '../lib/warranty/dashboardModel'

/**
 * WARRANTY-001: two separate PDI uploads under Import → Warranty Reports.
 *  - PDI Open Job Cards → open_job_cards (PDI rows only)  → Warranty Dashboard "PDI open job cards" tab
 *  - PDI Claim Data     → warranty_pdi_claim_data          → Warranty Dashboard PDI claims
 */

const CLAIM_SLOTS = ['Sitapura PV', 'Sitapura EV', 'Ajmer Road PV', 'Ajmer Road EV'] as const
type ClaimSlot = (typeof CLAIM_SLOTS)[number]

const CHUNK = 500

async function readWorkbook(file: File): Promise<SheetRows[]> {
  const data = await file.arrayBuffer()
  // Dates stay as Excel serials; pdiImport converts them as IST wall-clock time.
  const wb = XLSX.read(data, { type: 'array' })
  return wb.SheetNames.map((sheetName) => ({
    sheetName,
    rows: XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[sheetName], { defval: null, raw: true }),
  }))
}

type Status = { kind: 'idle' | 'working' | 'ok' | 'error'; message: string; detail?: string[] }

function StatusBox({ status }: { status: Status }) {
  if (status.kind === 'idle') return null
  const cls =
    status.kind === 'error' ? 'alert alert--error' : status.kind === 'ok' ? 'alert alert--ok' : 'alert'
  return (
    <div className={cls} style={{ margin: 12, marginTop: 0, whiteSpace: 'pre-wrap' }} data-testid="pdi-import-status">
      <strong>{status.message}</strong>
      {status.detail?.length ? (
        <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
          {status.detail.map((d) => (
            <li key={d}>{d}</li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

function PdiOpenJobCardsCard() {
  const inputRef = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [status, setStatus] = useState<Status>({ kind: 'idle', message: '' })

  async function upload() {
    if (!file) return
    setStatus({ kind: 'working', message: 'Reading file…' })
    try {
      const sheets = await readWorkbook(file)
      const built = buildPdiOpenJobCardRows(sheets)
      if (built.parseErrors.length) {
        throw new Error(`Rows could not be parsed:\n${formatOpenJobCardsParseErrors(built.parseErrors.slice(0, 10))}`)
      }
      if (built.unresolvedBranch.length) {
        throw new Error(
          `Branch could not be identified for ${built.unresolvedBranch.length} PDI row(s) (no Division dealer code / unknown JC prefix), e.g. ${built.unresolvedBranch
            .slice(0, 3)
            .map((u) => `${u.rowLabel} ${u.jobCardNumber}`)
            .join('; ')}. Nothing was imported.`,
        )
      }
      if (built.rows.length === 0) {
        throw new Error(
          `No PDI job cards found (${built.totalRows} rows read, ${built.skippedNonPdi} non-PDI). The file needs a "JC #"/"Job Card #" column and "Service Type"/"SR Type" = PDI.`,
        )
      }
      setStatus({ kind: 'working', message: `Saving ${built.rows.length} PDI job cards…` })
      // Upsert in groups with identical columns so a sheet lacking a column never blanks it on existing rows.
      const groups = new Map<string, Record<string, unknown>[]>()
      for (const row of built.rows) {
        const sig = Object.keys(row).sort().join(',')
        groups.set(sig, [...(groups.get(sig) ?? []), row])
      }
      for (const rows of groups.values()) {
        for (let i = 0; i < rows.length; i += CHUNK) {
          const { error } = await supabase
            .from('open_job_cards')
            .upsert(rows.slice(i, i + CHUNK), { onConflict: 'job_card_number,branch' })
          if (error) throw new Error(`open_job_cards: ${error.message}`)
        }
      }

      // Verify: read back exactly what was written and what the dashboard will count as open.
      const jcs = built.rows.map((r) => String(r.job_card_number))
      let stored = 0
      let openNow = 0
      for (let i = 0; i < jcs.length; i += CHUNK) {
        const { data, error } = await supabase
          .from('open_job_cards')
          .select('job_card_number,branch,closed_date_time,sr_type')
          .in('job_card_number', jcs.slice(i, i + CHUNK))
          .ilike('sr_type', 'PDI')
        if (error) throw new Error(`Verification read failed: ${error.message}`)
        stored += data?.length ?? 0
        openNow += (data ?? []).filter((r) => !r.closed_date_time).length
      }
      if (stored < built.rows.length) {
        throw new Error(`Verification failed: ${built.rows.length} rows sent but only ${stored} found in open_job_cards.`)
      }
      const fileOpen = built.rows.filter((r) => !r.closed_date_time).length
      const { count: totalOpen } = await supabase
        .from('open_job_cards')
        .select('id', { count: 'exact', head: true })
        .ilike('sr_type', 'PDI')
        .is('closed_date_time', null)

      invalidateWarrantyDashboardCache()
      broadcastLastUpdated('open_job_cards', new Date().toISOString())
      setStatus({
        kind: 'ok',
        message: `Imported and verified ${stored} PDI job cards (${openNow} open).`,
        detail: [
          `By branch: ${Object.entries(built.byBranch).map(([b, n]) => `${b} ${n}`).join(' · ')}`,
          `Rows read ${built.totalRows} · non-PDI rows ignored ${built.skippedNonPdi} · repeated in file ${built.duplicateInFile}`,
          `Open in this file ${fileOpen} · open PDI job cards now in the system ${totalOpen ?? '—'} (dashboard "PDI open job cards")`,
          'Re-uploading the same file updates these job cards; it never adds duplicates.',
        ],
      })
      setFile(null)
      if (inputRef.current) inputRef.current.value = ''
    } catch (err) {
      setStatus({ kind: 'error', message: err instanceof Error ? err.message : String(err) })
    }
  }

  return (
    <div className="imp-card" data-testid="pdi-open-job-cards-import">
      <div className="imp-card__hd">
        <div style={{ minWidth: 0 }}>
          <div className="imp-card__title">PDI Open Job Cards</div>
          <div className="imp-card__desc">
            Tata OJC report (PDI sheet) or DMS open job card export. Only rows with Service Type / SR Type = PDI are
            imported; branch is taken from the Division dealer code (3000840 Sitapura PV, 500A840 Sitapura EV, 3001440
            Ajmer Road). Feeds Warranty Dashboard → PDI open job cards.
          </div>
        </div>
        <code className="imp-card__tbl">open_job_cards</code>
      </div>
      <div className="imp-card__slots" style={{ padding: 12 }}>
        <input
          ref={inputRef}
          type="file"
          accept=".xlsx,.xls,.csv"
          aria-label="PDI Open Job Cards file"
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null)
            setStatus({ kind: 'idle', message: '' })
          }}
        />
      </div>
      <div className="imp-card__ft">
        <span className="imp-card__ready">{file ? file.name : 'All branches in one file'}</span>
        <button
          type="button"
          className="btn btn--sm btn--primary"
          disabled={!file || status.kind === 'working'}
          onClick={() => void upload()}
        >
          {status.kind === 'working' ? 'Uploading…' : 'Upload PDI Open Job Cards'}
        </button>
      </div>
      <StatusBox status={status} />
    </div>
  )
}

function PdiClaimDataCard() {
  const inputRef = useRef<HTMLInputElement>(null)
  const [slot, setSlot] = useState<ClaimSlot>('Sitapura PV')
  const [file, setFile] = useState<File | null>(null)
  const [status, setStatus] = useState<Status>({ kind: 'idle', message: '' })

  async function upload() {
    if (!file) return
    setStatus({ kind: 'working', message: 'Reading file…' })
    try {
      const sheets = await readWorkbook(file)
      const sheet = sheets.find((s) => s.rows.length > 0)
      if (!sheet) throw new Error('The file has no data rows.')
      const headers = Object.keys(sheet.rows[0])
      const check = validatePdiClaimHeaders(headers)
      if (!check.ok) {
        throw new Error(
          `This is not a PDI claim export: missing column(s) ${check.missing.join(', ')}. Found: ${headers.join(', ')}. Nothing was imported.`,
        )
      }
      const built = buildPdiClaimRows(sheet.rows, slot, file.name)
      if (built.rows.length === 0) throw new Error('No rows with a Job Card No were found. Nothing was imported.')
      setStatus({ kind: 'working', message: `Saving ${built.rows.length} PDI claims…` })
      for (let i = 0; i < built.rows.length; i += CHUNK) {
        const { error } = await supabase
          .from(PDI_CLAIM_TABLE)
          .upsert(built.rows.slice(i, i + CHUNK), { onConflict: 'branch,portal,source_row_hash' })
        if (error) throw new Error(`${PDI_CLAIM_TABLE}: ${error.message}`)
      }
      const hashes = built.rows.map((r) => r.source_row_hash)
      let stored = 0
      for (let i = 0; i < hashes.length; i += CHUNK) {
        const { count, error } = await supabase
          .from(PDI_CLAIM_TABLE)
          .select('id', { count: 'exact', head: true })
          .eq('branch', slot)
          .in('source_row_hash', hashes.slice(i, i + CHUNK))
        if (error) throw new Error(`Verification read failed: ${error.message}`)
        stored += count ?? 0
      }
      if (stored !== built.rows.length) {
        throw new Error(`Verification failed: ${built.rows.length} claims sent but ${stored} found.`)
      }
      const { count: branchTotal } = await supabase
        .from(PDI_CLAIM_TABLE)
        .select('id', { count: 'exact', head: true })
        .eq('branch', slot)
      const presentOptional = PDI_CLAIM_OPTIONAL_KEYS.filter((k) => k in built.rows[0].source_row_data)
      invalidateWarrantyDashboardCache()
      broadcastLastUpdated(PDI_CLAIM_TABLE, new Date().toISOString())
      setStatus({
        kind: 'ok',
        message: `Imported and verified ${stored} PDI claims for ${slot}.`,
        detail: [
          `Rows read ${built.totalRows} · without Job Card No ${built.skippedNoJobCard} · repeated in file ${built.duplicateInFile}`,
          `PDI claims stored for ${slot}: ${branchTotal ?? '—'} (re-uploads update the same claim, keyed on Job Card No + Prowac No)`,
          `Reporting fields found: ${presentOptional.join(', ') || 'none beyond job card and status'}`,
        ],
      })
      setFile(null)
      if (inputRef.current) inputRef.current.value = ''
    } catch (err) {
      setStatus({ kind: 'error', message: err instanceof Error ? err.message : String(err) })
    }
  }

  return (
    <div className="imp-card" data-testid="pdi-claim-data-import">
      <div className="imp-card__hd">
        <div style={{ minWidth: 0 }}>
          <div className="imp-card__title">PDI Claim Data</div>
          <div className="imp-card__desc">
            PDI warranty claim export (Prowac claim layout: Job Card No, Claim Status, Prowac No, amounts). Stored
            separately from WC and settlement data and shown as PDI claims on the Warranty Dashboard.
          </div>
        </div>
        <code className="imp-card__tbl">{PDI_CLAIM_TABLE}</code>
      </div>
      <div className="imp-card__slots" style={{ padding: 12, display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <label style={{ fontSize: 13 }}>
          Branch{' '}
          <select value={slot} onChange={(e) => setSlot(e.target.value as ClaimSlot)} aria-label="PDI claim branch">
            {CLAIM_SLOTS.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <input
          ref={inputRef}
          type="file"
          accept=".xlsx,.xls,.csv"
          aria-label="PDI Claim Data file"
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null)
            setStatus({ kind: 'idle', message: '' })
          }}
        />
      </div>
      <div className="imp-card__ft">
        <span className="imp-card__ready">{file ? `${file.name} → ${slot}` : 'One file per branch'}</span>
        <button
          type="button"
          className="btn btn--sm btn--primary"
          disabled={!file || status.kind === 'working'}
          onClick={() => void upload()}
        >
          {status.kind === 'working' ? 'Uploading…' : 'Upload PDI Claim Data'}
        </button>
      </div>
      <StatusBox status={status} />
    </div>
  )
}

export function WarrantyPdiImportSection() {
  return (
    <div className="imp-group__body" aria-label="PDI imports" data-testid="warranty-pdi-imports">
      <PdiOpenJobCardsCard />
      <PdiClaimDataCard />
    </div>
  )
}
