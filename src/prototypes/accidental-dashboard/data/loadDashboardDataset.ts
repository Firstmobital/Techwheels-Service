import { supabase } from '../../../lib/supabase'
import { listRepairCards } from '../../../lib/api/bodyshopRepair'
import { listBodyshopDoRecovery } from '../../../lib/api/bodyshopRecovery'
import { fetchActiveAssignmentsForReport } from '../../../lib/bodyshopTrackerStatusReport'
import { listReceptionEntriesByJobCardNumbers } from '../../../lib/api/reception'
import type { AccidentalDashboardDataset, PendingStagesByCard } from './datasetTypes'
import { emptyDataset } from './datasetTypes'
import { mapRepairCardsToDataset } from './mapRepairCards'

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
  if (keys.length === 0) return map
  const res = await listReceptionEntriesByJobCardNumbers(keys)
  if (res.error || !res.data) return map
  for (const row of res.data) {
    const jc = String(row.jc_number ?? '').trim().toUpperCase()
    const model = String(row.model ?? '').trim()
    if (jc && model) map[jc] = model
  }
  return map
}

export async function loadAccidentalDashboardDataset(): Promise<AccidentalDashboardDataset> {
  const [cards, recoveryRows] = await Promise.all([
    listRepairCards({ status: 'active' }),
    listBodyshopDoRecovery().catch(() => []),
  ])

  const deliveredCards = await listRepairCards({ status: 'delivered' }).catch(() => [])
  const allCards = [...cards, ...deliveredCards.filter((d) => !cards.some((c) => c.id === d.id))]

  const assignmentMaps = await fetchActiveAssignmentsForReport(cards)
  const jcs = allCards.map((c) => String(c.job_card_no ?? '')).filter(Boolean)
  const [modelByJc, pendingByCard] = await Promise.all([
    loadModelsByJobCard(jcs),
    loadPendingStages(cards.map((c) => c.id)),
  ])

  const mapped = mapRepairCardsToDataset(allCards, assignmentMaps, modelByJc)

  for (const row of recoveryRows) {
    const vid = `RC-${row.repair_card_id}`
    const visit = mapped.visits.find((v) => v.visitId === vid)
    if (visit && row.invoice_number) visit.invoiceNumber = row.invoice_number
  }

  return {
    ...mapped,
    pendingByCard,
    recoveryRows,
    loadedAt: new Date(),
  }
}

export async function safeLoadAccidentalDashboardDataset(): Promise<AccidentalDashboardDataset> {
  try {
    return await loadAccidentalDashboardDataset()
  } catch (e) {
    console.error('Accidental dashboard load failed', e)
    return emptyDataset()
  }
}