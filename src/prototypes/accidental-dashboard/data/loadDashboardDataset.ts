import { supabase } from '../../../lib/supabase'
import { listRepairCards } from '../../../lib/api/bodyshopRepair'
import { listBodyshopDoRecovery, type DoRecoveryRow } from '../../../lib/api/bodyshopRecovery'
import { fetchActiveAssignmentsForReport } from '../../../lib/bodyshopTrackerStatusReport'
import { listReceptionEntriesByJobCardNumbers } from '../../../lib/api/reception'
import type { RepairCard } from '../../../lib/api/bodyshopRepair'
import type { DashboardFilters } from '../types'
import type { AccidentalDashboardDataset, PendingStagesByCard } from './datasetTypes'
import { emptyDataset } from './datasetTypes'
import { createDefaultDashboardFilters } from './dashboardFilters'
import { mapRepairCardsToDataset } from './mapRepairCards'

export type DashboardLoadPhase =
  | 'repair-cards'
  | 'assignments'
  | 'recovery'
  | 'pending-stages'
  | 'delivered'
  | 'models'
  | 'done'

export type DashboardLoadProgress = {
  phase: DashboardLoadPhase
  detail: string
}

type AssignmentMaps = Awaited<ReturnType<typeof fetchActiveAssignmentsForReport>>

async function loadPendingStages(cardIds: number[]): Promise<PendingStagesByCard> {
  const out: PendingStagesByCard = {}
  if (cardIds.length === 0) return out

  for (let i = 0; i < cardIds.length; i += 500) {
    const chunk = cardIds.slice(i, i + 500)
    const { data, error } = await supabase
      .from('bodyshop_stage_worklist_projection')
      .select('repair_card_id, stage_no')
      .eq('is_pending', true)
      .in('repair_card_id', chunk)
    if (error) throw error
    for (const row of data ?? []) {
      const cardId = Number(row.repair_card_id)
      const stageNo = Number(row.stage_no)
      if (!Number.isFinite(cardId) || !Number.isFinite(stageNo)) continue
      if (!out[cardId]) out[cardId] = []
      if (!out[cardId].includes(stageNo)) out[cardId].push(stageNo)
    }
  }

  for (const id of Object.keys(out)) {
    out[Number(id)].sort((a, b) => a - b)
  }
  return out
}

async function loadModelsByJobCard(jcs: string[]): Promise<Record<string, string>> {
  const keys = Array.from(new Set(jcs.map((j) => j.trim().toUpperCase()).filter(Boolean)))
  const map: Record<string, string> = {}
  const chunk = 120
  for (let i = 0; i < keys.length; i += chunk) {
    const batch = keys.slice(i, i + chunk)
    const res = await listReceptionEntriesByJobCardNumbers(batch)
    if (res.error || !res.data) continue
    for (const row of res.data) {
      const jc = String(row.jc_number ?? '').trim().toUpperCase()
      const model = String(row.model ?? '').trim()
      if (jc && model) map[jc] = model
    }
  }
  return map
}

function attachRecoveryInvoices(ds: AccidentalDashboardDataset): void {
  for (const row of ds.recoveryRows) {
    const vid = `RC-${row.repair_card_id}`
    const visit = ds.visits.find((v) => v.visitId === vid)
    if (visit && row.invoice_number) visit.invoiceNumber = row.invoice_number
  }
}

function remap(
  cards: RepairCard[],
  assignmentMaps: AssignmentMaps,
  modelByJc: Record<string, string>,
): Pick<AccidentalDashboardDataset, 'visits' | 'activities'> {
  return mapRepairCardsToDataset(cards, assignmentMaps, modelByJc)
}

function mergeCards(primary: RepairCard[], extra: RepairCard[]): RepairCard[] {
  const seen = new Set(primary.map((c) => c.id))
  const out = [...primary]
  for (const c of extra) {
    if (!seen.has(c.id)) {
      seen.add(c.id)
      out.push(c)
    }
  }
  return out
}

async function attachSettlementBalances(rows: DoRecoveryRow[]): Promise<{ rows: DoRecoveryRow[]; loaded: boolean }> {
  if (rows.length === 0) return { rows, loaded: true }
  const map = new Map<number, { remaining: number | null; posted: number | null }>()
  try {
    for (let i = 0; i < rows.length; i += 400) {
      const chunk = rows.slice(i, i + 400).map((r) => r.repair_card_id)
      const { data, error } = await supabase
        .from('bodyshop_settlements')
        .select('repair_card_id, customer_remaining_amount, customer_posted_amount')
        .in('repair_card_id', chunk)
      if (error) return { rows, loaded: false }
      for (const row of data ?? []) {
        map.set(Number(row.repair_card_id), {
          remaining: row.customer_remaining_amount == null ? null : Number(row.customer_remaining_amount),
          posted: row.customer_posted_amount == null ? null : Number(row.customer_posted_amount),
        })
      }
    }
  } catch {
    return { rows, loaded: false }
  }
  return {
    loaded: true,
    rows: rows.map((r) => {
      const extra = map.get(r.repair_card_id)
      if (!extra) return { ...r, customer_remaining_amount: null }
      return {
        ...r,
        customer_remaining_amount: extra.remaining,
        customer_posted_amount: extra.posted,
      }
    }),
  }
}

export type ProgressiveLoadOptions = {
  filters?: DashboardFilters
  onProgress?: (progress: DashboardLoadProgress) => void
  onPartial?: (dataset: AccidentalDashboardDataset) => void
  isCancelled?: () => boolean
}

async function fetchCardsForDashboard(f: DashboardFilters): Promise<RepairCard[]> {
  const from = String(f.dateRange.from ?? '').trim()
  const to = String(f.dateRange.to ?? '').trim()
  const branch = f.branch !== 'all' ? f.branch : 'all'
  const status = f.status

  const listOpts: Parameters<typeof listRepairCards>[0] = {
    branch,
    status: status === 'all' ? 'all' : status,
  }
  if (from) listOpts.from = from
  if (to) listOpts.to = to

  let cards = await listRepairCards(listOpts)

  if (from && to && (status === 'all' || status === 'active')) {
    const live = await listRepairCards({ status: 'active', branch })
    cards = mergeCards(live, cards)
  }

  if (status === 'all' && (!from || !to)) {
    const delivered = await listRepairCards({ status: 'delivered', branch }).catch(() => [] as RepairCard[])
    cards = mergeCards(cards, delivered)
  } else if (status === 'delivered' || status === 'all') {
    const delivered = await listRepairCards({
      status: 'delivered',
      branch,
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
    }).catch(() => [] as RepairCard[])
    cards = mergeCards(cards, delivered)
  }

  return cards
}

export async function loadAccidentalDashboardDataset(opts: ProgressiveLoadOptions = {}): Promise<AccidentalDashboardDataset> {
  const filters = opts.filters ?? createDefaultDashboardFilters()
  const emit = (phase: DashboardLoadPhase, detail: string, partial: AccidentalDashboardDataset) => {
    if (opts.isCancelled?.()) return
    opts.onProgress?.({ phase, detail })
    opts.onPartial?.(partial)
  }

  let cards: RepairCard[] = []
  let allCards: RepairCard[] = []
  let assignmentMaps: AssignmentMaps = { byJobCard: {}, byRepairId: {} }
  let modelByJc: Record<string, string> = {}
  let recoveryRows: AccidentalDashboardDataset['recoveryRows'] = []
  let pendingByCard: PendingStagesByCard = {}

  try {
    cards = await fetchCardsForDashboard(filters)
    if (opts.isCancelled?.()) return emptyDataset()
    allCards = cards
    const mapped = remap(allCards, assignmentMaps, modelByJc)
    emit('repair-cards', `${cards.length} active repair cards`, {
      ...emptyDataset(),
      ...mapped,
      repairCards: allCards,
      assignmentMaps,
      pendingByCard,
      recoveryRows,
      loadedAt: new Date(),
    })

    assignmentMaps = await fetchActiveAssignmentsForReport(cards)
    if (opts.isCancelled?.()) return emptyDataset()
    const withAssign = remap(allCards, assignmentMaps, modelByJc)
    emit('assignments', 'Floor assignments synced', {
      ...emptyDataset(),
      ...withAssign,
      repairCards: allCards,
      assignmentMaps,
      pendingByCard,
      recoveryRows,
      loadedAt: new Date(),
    })

    const recoveryBook = await listBodyshopDoRecovery()
    const withBalances = await attachSettlementBalances(recoveryBook)
    recoveryRows = withBalances.rows
    const settlementBalancesLoaded = withBalances.loaded
    if (opts.isCancelled?.()) return emptyDataset()
    const withRecovery = {
      ...emptyDataset(),
      ...remap(allCards, assignmentMaps, modelByJc),
      repairCards: allCards,
      assignmentMaps,
      pendingByCard,
      recoveryRows,
      settlementBalancesLoaded,
      loadedAt: new Date(),
    }
    attachRecoveryInvoices(withRecovery)
    emit('recovery', `${recoveryRows.length} DO recovery rows`, withRecovery)

    pendingByCard = await loadPendingStages(cards.map((c) => c.id))
    if (opts.isCancelled?.()) return emptyDataset()
    emit('pending-stages', 'Workflow pending stages', {
      ...withRecovery,
      repairCards: allCards,
      pendingByCard,
      loadedAt: new Date(),
    })

    allCards = cards
    modelByJc = await loadModelsByJobCard(allCards.map((c) => String(c.job_card_no ?? '')).filter(Boolean))
    if (opts.isCancelled?.()) return emptyDataset()
    const finalMapped = remap(allCards, assignmentMaps, modelByJc)
    const done: AccidentalDashboardDataset = {
      ...finalMapped,
      repairCards: allCards,
      assignmentMaps,
      pendingByCard,
      recoveryRows,
      settlementBalancesLoaded,
      loadedAt: new Date(),
    }
    attachRecoveryInvoices(done)
    emit('models', 'Vehicle models from reception', done)
    emit('done', 'Dashboard live', done)
    return done
  } catch (e) {
    console.error('Accidental dashboard load failed', e)
    throw e
  }
}

export async function safeLoadAccidentalDashboardDataset(opts?: ProgressiveLoadOptions): Promise<AccidentalDashboardDataset> {
  try {
    return await loadAccidentalDashboardDataset(opts)
  } catch {
    return emptyDataset()
  }
}