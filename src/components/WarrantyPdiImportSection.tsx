import { useId, useState } from 'react'
import { supabase } from '../lib/supabase'
import { Icon } from './Icon'
import { broadcastLastUpdated, useLastUpdated } from '../hooks/useLastUpdated'
import {
  buildPdiClaimRows,
  buildPdiOpenJobCardRows,
  openJobCardBranchForSlot,
  PDI_CLAIM_OPTIONAL_KEYS,
  PDI_SLOTS,
  readPdiSpreadsheet,
  validatePdiClaimHeaders,
  type PdiSlot,
  type SheetRows,
} from '../lib/warranty/pdiImport'
import { formatOpenJobCardsParseErrors } from '../lib/openJobCardsColumnMapper'
import { invalidateWarrantyDashboardCache, PDI_CLAIM_TABLE } from '../lib/warranty/dashboardModel'

/**
 * WARRANTY-001: two separate PDI uploads under Import → Warranty Reports.
 *  - PDI Open Job Cards → open_job_cards (PDI rows only)  → Warranty Dashboard "PDI open job cards" tab
 *  - PDI Claim Data     → warranty_pdi_claim_data          → Warranty Dashboard PDI claims
 *
 * Both cards take the four Tata CRM downloads (Ajmer Road PV/EV, Sitapura PV/EV) in separate slots, like every
 * other warranty report card. The slot a file is dropped in decides its branch.
 */

const CHUNK = 500
const ALLOWED_EXTS = ['xlsx', 'xls', 'csv']
const ACCEPT = '.xlsx,.xls,.csv'

async function readWorkbook(file: File): Promise<SheetRows[]> {
  return readPdiSpreadsheet(new Uint8Array(await file.arrayBuffer()), file.name)
}

// ─── Slot state ────────────────────────────────────────────────────────────────

interface SlotState {
  file: File | null
  sheets: SheetRows[] | null
  rowCount: number | null
  parseError: string | null
}

type Slots = Record<PdiSlot, SlotState>

const emptySlot = (): SlotState => ({ file: null, sheets: null, rowCount: null, parseError: null })
const emptySlots = (): Slots =>
  Object.fromEntries(PDI_SLOTS.map((s) => [s, emptySlot()])) as Slots

function useSlots() {
  const [slots, setSlots] = useState<Slots>(emptySlots)

  async function setFile(slot: PdiSlot, file: File) {
    setSlots((prev) => ({ ...prev, [slot]: { file, sheets: null, rowCount: null, parseError: null } }))
    try {
      const sheets = await readWorkbook(file)
      const rowCount = sheets.reduce((n, s) => n + s.rows.length, 0)
      setSlots((prev) =>
        prev[slot].file === file
          ? {
              ...prev,
              [slot]: {
                file,
                sheets,
                rowCount,
                parseError: rowCount === 0 ? 'The file has no data rows.' : null,
              },
            }
          : prev,
      )
    } catch (err) {
      setSlots((prev) =>
        prev[slot].file === file
          ? { ...prev, [slot]: { ...emptySlot(), file, parseError: err instanceof Error ? err.message : String(err) } }
          : prev,
      )
    }
  }

  const clear = (slot: PdiSlot) => setSlots((prev) => ({ ...prev, [slot]: emptySlot() }))
  const reset = () => setSlots(emptySlots())
  const ready = PDI_SLOTS.filter((s) => slots[s].sheets && !slots[s].parseError)
  const totalRows = ready.reduce((n, s) => n + (slots[s].rowCount ?? 0), 0)
  return { slots, setFile, clear, reset, ready, totalRows }
}

// ─── Shared UI (same markup/classes as ImportPage's SlotDropzone / ImportCard) ─

function PdiSlotDropzone({
  slot,
  state,
  onFile,
  onClear,
}: {
  slot: PdiSlot
  state: SlotState
  onFile: (slot: PdiSlot, file: File) => void
  onClear: (slot: PdiSlot) => void
}) {
  const inputId = useId()
  const [isDragging, setIsDragging] = useState(false)

  const handleFile = (file: File) => {
    const ext = file.name.split('.').pop()?.toLowerCase()
    if (!ext || !ALLOWED_EXTS.includes(ext)) return
    onFile(slot, file)
  }

  return (
    <div className="imp-slot">
      <div className="imp-slot__hd">
        <span className="imp-slot__br">{slot}</span>
        {state.file && (
          <button type="button" onClick={() => onClear(slot)} className="imp-slot__rm">
            Remove
          </button>
        )}
      </div>

      {state.file ? (
        <div
          className={`imp-slot__file ${state.parseError ? 'is-err' : state.rowCount === null ? 'is-parsing' : 'is-ok'}`}
        >
          {state.parseError ? (
            <span>{state.parseError}</span>
          ) : state.rowCount === null ? (
            <span>Parsing…</span>
          ) : (
            <>
              <Icon name="checksm" size={13} strokeWidth={2.4} />
              <span className="nm">{state.file.name}</span>
              <span className="ct">· {state.rowCount.toLocaleString('en-IN')} rows</span>
            </>
          )}
        </div>
      ) : (
        <label
          htmlFor={inputId}
          onDragOver={(e) => {
            e.preventDefault()
            setIsDragging(true)
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault()
            setIsDragging(false)
            const file = e.dataTransfer.files[0]
            if (file) handleFile(file)
          }}
          className={`imp-drop${isDragging ? ' is-drag' : ''}`}
        >
          <Icon name="upload" size={15} />
          Drop or click to browse
          <input
            id={inputId}
            type="file"
            accept={ACCEPT}
            aria-label={`${slot} file`}
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) handleFile(file)
              e.target.value = ''
            }}
          />
        </label>
      )}
    </div>
  )
}

type Status = { kind: 'idle' | 'working' | 'ok' | 'error'; message: string; detail?: string[] }

function StatusBox({ status }: { status: Status }) {
  if (status.kind === 'idle' || status.kind === 'working') return null
  const cls = status.kind === 'error' ? 'alert alert--error' : 'alert alert--ok'
  return (
    <div className={cls} style={{ margin: 12, marginTop: 0, whiteSpace: 'pre-wrap' }} data-testid="pdi-import-status">
      <div>
        <strong>{status.message}</strong>
        {status.detail?.length ? (
          <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
            {status.detail.map((d) => (
              <li key={d}>{d}</li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  )
}

function PdiCard({
  testId,
  title,
  description,
  tableName,
  slotsApi,
  status,
  onUpload,
  onReset,
}: {
  testId: string
  title: string
  description: string
  tableName: string
  slotsApi: ReturnType<typeof useSlots>
  status: Status
  onUpload: () => void
  onReset: () => void
}) {
  const { lastUpdated } = useLastUpdated(tableName)
  const lastUpdatedLabel = lastUpdated
    ? lastUpdated.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : null
  const { slots, setFile, clear, ready, totalRows } = slotsApi
  const working = status.kind === 'working'
  const done = status.kind === 'ok'

  return (
    <div className="imp-card" data-testid={testId}>
      <div className="imp-card__hd">
        <div style={{ minWidth: 0 }}>
          <div className="imp-card__title">{title}</div>
          <div className="imp-card__desc">{description}</div>
          <div className="imp-card__meta">
            {lastUpdatedLabel ? (
              <span className="imp-card__upd">Last: {lastUpdatedLabel}</span>
            ) : (
              <span className="imp-card__rows imp-card__rows--none">No imports yet</span>
            )}
          </div>
        </div>
        <code className="imp-card__tbl">{tableName}</code>
      </div>

      <div className="imp-card__slots">
        {PDI_SLOTS.map((slot) => (
          <PdiSlotDropzone key={slot} slot={slot} state={slots[slot]} onFile={(s, f) => void setFile(s, f)} onClear={clear} />
        ))}
      </div>

      {working && (
        <div className="imp-card__prog">
          <div className="imp-card__progcur">{status.message}</div>
        </div>
      )}

      <div className="imp-card__ft">
        <span className="imp-card__ready">
          {ready.length > 0 && totalRows > 0 ? `${totalRows.toLocaleString('en-IN')} rows ready` : ''}
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          {done && (
            <button type="button" onClick={onReset} className="linkbtn">
              Import more
            </button>
          )}
          <button
            type="button"
            onClick={onUpload}
            disabled={ready.length === 0 || working || done}
            className={`btn btn--sm ${done ? 'btn--ok-solid' : 'btn--primary'}`}
          >
            {working ? (
              <>
                <span className="imp-spin" /> Uploading…
              </>
            ) : done ? (
              <>
                <Icon name="checksm" size={15} strokeWidth={2.4} /> Uploaded
              </>
            ) : (
              <>
                <Icon name="upload" size={15} /> Upload all
              </>
            )}
          </button>
        </div>
      </div>
      <StatusBox status={status} />
    </div>
  )
}

// ─── PDI Open Job Cards ────────────────────────────────────────────────────────

function PdiOpenJobCardsCard() {
  const slotsApi = useSlots()
  const [status, setStatus] = useState<Status>({ kind: 'idle', message: '' })

  async function upload() {
    const { slots, ready } = slotsApi
    if (ready.length === 0) return
    setStatus({ kind: 'working', message: 'Validating files…' })
    try {
      // Build and validate every slot first, so a bad file stops the whole upload before anything is written.
      const byKey = new Map<string, Record<string, unknown>>()
      const perSlot: string[] = []
      let totalRead = 0
      let nonPdi = 0
      let repeated = 0
      for (const slot of ready) {
        const built = buildPdiOpenJobCardRows(slots[slot].sheets!, slot)
        const fileName = slots[slot].file!.name
        if (built.parseErrors.length) {
          throw new Error(
            `${slot} (${fileName}): rows could not be parsed:\n${formatOpenJobCardsParseErrors(built.parseErrors.slice(0, 10))}`,
          )
        }
        if (built.branchMismatch.length) {
          const m = built.branchMismatch[0]
          throw new Error(
            `${slot} (${fileName}): ${built.branchMismatch.length} PDI row(s) belong to ${m.fileBranch} by dealer code, e.g. ${m.rowLabel} ${m.jobCardNumber}. Check that the file is in the right slot. Nothing was imported.`,
          )
        }
        if (built.rows.length === 0) {
          throw new Error(
            `${slot} (${fileName}): no PDI job cards found (${built.totalRows} rows read, ${built.skippedNonPdi} non-PDI). The file needs a "JC #"/"Job Card #" column and "Service Type"/"SR Type" = PDI. Nothing was imported.`,
          )
        }
        totalRead += built.totalRows
        nonPdi += built.skippedNonPdi
        repeated += built.duplicateInFile
        for (const row of built.rows) {
          const key = `${String(row.job_card_number).toUpperCase()}|${row.branch}`
          if (byKey.has(key)) repeated += 1
          byKey.set(key, row)
        }
        perSlot.push(`${slot} ${built.rows.length}`)
      }
      const rows = [...byKey.values()]

      setStatus({ kind: 'working', message: `Saving ${rows.length} PDI job cards…` })
      // Upsert in groups with identical columns so a sheet lacking a column never blanks it on existing rows.
      const groups = new Map<string, Record<string, unknown>[]>()
      for (const row of rows) {
        const sig = Object.keys(row).sort().join(',')
        groups.set(sig, [...(groups.get(sig) ?? []), row])
      }
      for (const group of groups.values()) {
        for (let i = 0; i < group.length; i += CHUNK) {
          const { error } = await supabase
            .from('open_job_cards')
            .upsert(group.slice(i, i + CHUNK), { onConflict: 'job_card_number,branch' })
          if (error) throw new Error(`open_job_cards: ${error.message}`)
        }
      }

      // Verify: read back exactly what was written and what the dashboard will count as open.
      setStatus({ kind: 'working', message: 'Verifying…' })
      const sent = new Set(rows.map((r) => `${String(r.job_card_number)}|${r.branch}`))
      const jcs = [...new Set(rows.map((r) => String(r.job_card_number)))]
      let stored = 0
      let openNow = 0
      for (let i = 0; i < jcs.length; i += CHUNK) {
        const { data, error } = await supabase
          .from('open_job_cards')
          .select('job_card_number,branch,closed_date_time,sr_type')
          .in('job_card_number', jcs.slice(i, i + CHUNK))
          .ilike('sr_type', 'PDI')
        if (error) throw new Error(`Verification read failed: ${error.message}`)
        const mine = (data ?? []).filter((r) => sent.has(`${r.job_card_number}|${r.branch}`))
        stored += mine.length
        openNow += mine.filter((r) => !r.closed_date_time).length
      }
      if (stored < rows.length) {
        throw new Error(`Verification failed: ${rows.length} rows sent but only ${stored} found in open_job_cards.`)
      }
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
          `By slot: ${perSlot.join(' · ')}`,
          `Rows read ${totalRead} · non-PDI rows ignored ${nonPdi} · repeated ${repeated}`,
          `Open PDI job cards now in the system ${totalOpen ?? '—'} (dashboard "PDI open job cards")`,
          `Ajmer Road PV and EV are both stored as "${openJobCardBranchForSlot('Ajmer Road EV')}" (open_job_cards has no Ajmer EV branch).`,
          'Re-uploading the same file updates these job cards; it never adds duplicates.',
        ],
      })
    } catch (err) {
      setStatus({ kind: 'error', message: err instanceof Error ? err.message : String(err) })
    }
  }

  return (
    <PdiCard
      testId="pdi-open-job-cards-import"
      title="PDI Open Job Cards"
      description="Tata CRM OJC report (PDI sheet) or DMS open job card export — one file per branch. Only rows with Service Type / SR Type = PDI are imported; the slot decides the branch, and a file whose dealer code belongs to another branch is rejected. Feeds Warranty Dashboard → PDI open job cards."
      tableName="open_job_cards"
      slotsApi={slotsApi}
      status={status}
      onUpload={() => void upload()}
      onReset={() => {
        slotsApi.reset()
        setStatus({ kind: 'idle', message: '' })
      }}
    />
  )
}

// ─── PDI Claim Data ────────────────────────────────────────────────────────────

function PdiClaimDataCard() {
  const slotsApi = useSlots()
  const [status, setStatus] = useState<Status>({ kind: 'idle', message: '' })

  async function upload() {
    const { slots, ready } = slotsApi
    if (ready.length === 0) return
    setStatus({ kind: 'working', message: 'Validating files…' })
    try {
      // Validate every slot before writing anything.
      const plans: { slot: PdiSlot; built: ReturnType<typeof buildPdiClaimRows> }[] = []
      for (const slot of ready) {
        const fileName = slots[slot].file!.name
        const sheet = slots[slot].sheets!.find((s) => s.rows.length > 0)
        if (!sheet) throw new Error(`${slot} (${fileName}): the file has no data rows. Nothing was imported.`)
        const headers = Object.keys(sheet.rows[0])
        const check = validatePdiClaimHeaders(headers)
        if (!check.ok) {
          throw new Error(
            `${slot} (${fileName}): not a PDI claim export — missing column(s) ${check.missing.join(', ')} (or, for the SR claim status report, SR #, Claim Status and Chassis Number). Found: ${headers.join(', ')}. Nothing was imported.`,
          )
        }
        const built = buildPdiClaimRows(sheet.rows, slot, fileName)
        if (built.rows.length === 0) {
          throw new Error(`${slot} (${fileName}): no PDI rows with a Job Card No or SR # were found${built.skippedNonPdi ? ` (${built.skippedNonPdi} rows had a Service Type other than PDI)` : ''}. Nothing was imported.`)
        }
        plans.push({ slot, built })
      }

      const detail: string[] = []
      let grandTotal = 0
      const presentOptional = new Set<string>()
      for (const { slot, built } of plans) {
        setStatus({ kind: 'working', message: `Saving ${built.rows.length} PDI claims for ${slot}…` })
        for (let i = 0; i < built.rows.length; i += CHUNK) {
          const { error } = await supabase
            .from(PDI_CLAIM_TABLE)
            .upsert(built.rows.slice(i, i + CHUNK), { onConflict: 'branch,portal,source_row_hash' })
          if (error) throw new Error(`${slot}: ${PDI_CLAIM_TABLE}: ${error.message}`)
        }
        const hashes = built.rows.map((r) => r.source_row_hash)
        let stored = 0
        for (let i = 0; i < hashes.length; i += CHUNK) {
          const { count, error } = await supabase
            .from(PDI_CLAIM_TABLE)
            .select('id', { count: 'exact', head: true })
            .eq('branch', slot)
            .in('source_row_hash', hashes.slice(i, i + CHUNK))
          if (error) throw new Error(`${slot}: verification read failed: ${error.message}`)
          stored += count ?? 0
        }
        if (stored !== built.rows.length) {
          throw new Error(`${slot}: verification failed — ${built.rows.length} claims sent but ${stored} found.`)
        }
        const { count: branchTotal } = await supabase
          .from(PDI_CLAIM_TABLE)
          .select('id', { count: 'exact', head: true })
          .eq('branch', slot)
        for (const k of PDI_CLAIM_OPTIONAL_KEYS) if (k in built.rows[0].source_row_data) presentOptional.add(k)
        grandTotal += stored
        detail.push(
          `${slot}: ${stored} imported · rows read ${built.totalRows} · without Job Card No / SR # ${built.skippedNoJobCard}${built.skippedNonPdi ? ` · not PDI service type ${built.skippedNonPdi}` : ''} · repeated ${built.duplicateInFile} · stored for branch ${branchTotal ?? '—'}`,
        )
      }

      invalidateWarrantyDashboardCache()
      broadcastLastUpdated(PDI_CLAIM_TABLE, new Date().toISOString())
      setStatus({
        kind: 'ok',
        message: `Imported and verified ${grandTotal} PDI claims across ${plans.length} branch file(s).`,
        detail: [
          ...detail,
          `Reporting fields found: ${[...presentOptional].join(', ') || 'none beyond job card and status'}`,
          'Re-uploads update the same claim (keyed on Job Card No + Prowac No, or SR # + chassis for the SR claim status report); they never add duplicates.',
        ],
      })
    } catch (err) {
      setStatus({ kind: 'error', message: err instanceof Error ? err.message : String(err) })
    }
  }

  return (
    <PdiCard
      testId="pdi-claim-data-import"
      title="PDI Claim Data"
      description="PDI warranty claim export (Prowac claim layout: Job Card No, Claim Status, Prowac No, amounts; or the SR claim status report: SR #, Claim Status, Chassis Number, Service Type 4) — one file per branch. Stored separately from WC and settlement data and shown as PDI claims on the Warranty Dashboard."
      tableName={PDI_CLAIM_TABLE}
      slotsApi={slotsApi}
      status={status}
      onUpload={() => void upload()}
      onReset={() => {
        slotsApi.reset()
        setStatus({ kind: 'idle', message: '' })
      }}
    />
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
