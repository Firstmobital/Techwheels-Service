import { useCallback, useEffect, useRef, useState } from 'react'
import { getRepairCard, type RepairCard } from '../../lib/api/bodyshopRepair'
import {
  getStepChecklist,
  getStepTiming,
  isStepsNotInstalledError,
  listStepMoves,
  listStepSettingsSafe,
  type StepChecklist,
  type StepConfigRow,
  type StepMoveRow,
  type StepSettingsRow,
  type StepTimingRow,
} from '../../lib/api/bodyshopSteps'
import {
  getActiveFloorAssignment,
  getCarModelFuel,
  getLatestSettlement,
  listCardAlerts,
  listCardDocuments,
  listCardPartsRequests,
  listHoldEvents,
  listIntakePhotos,
  listPromisedChanges,
  listStageHistory,
  listChecklistItems,
  listShortPaymentReasons,
  listDocReads,
  getMailboxDo,
  lookupUserNames,
  type DocReadRow,
  type MailboxDo,
  type ChecklistItemRow,
  type ShortReasonRow,
  type AlertLogRow,
  type CardDocumentRow,
  type FloorAssignment,
  type HoldEventRow,
  type IntakePhotoRow,
  type PartsRequestRow,
  type PromisedChangeRow,
  type SettlementRow,
  type StageHistoryRow,
} from '../../lib/api/bodyshopCarDetail'
import type { VehicleModelFuel } from '../../lib/vehicleModelFuel'
import { DEFAULT_CALENDAR, type WorkCalendar } from '../../lib/bodyshopSteps'
import { getBodyshopSettlement, type SuggestedInvoice } from '../../lib/api/bodyshopSettlement'

export type CarDetail = {
  card: RepairCard
  vehicle: VehicleModelFuel
  stepsInstalled: boolean
  checklist: StepChecklist | null
  timing: StepTimingRow | null
  moves: StepMoveRow[]
  settings: StepSettingsRow[] | null
  config: StepConfigRow | null
  calendar: WorkCalendar
  promisedChanges: PromisedChangeRow[]
  holds: HoldEventRow[]
  stageHistory: StageHistoryRow[]
  alerts: AlertLogRow[]
  photos: IntakePhotoRow[]
  documents: CardDocumentRow[]
  parts: PartsRequestRow[]
  settlement: SettlementRow | null
  floor: FloorAssignment | null
  userNames: Map<string, string>
  /** Latest live DMS invoice for this job card (from the existing settlement RPC). */
  dmsInvoice: SuggestedInvoice | null
  shortReasons: ShortReasonRow[]
  checklistItems: ChecklistItemRow[]
  /** phase 7: approval copy readings (newest first) */
  docReads: DocReadRow[]
  /** phase 7: DO email for this car from the insurance mailbox feed */
  mailboxDo: MailboxDo | null
  /** false while only the header and "Now" are loaded: the lists used by the sections below are still empty. */
  sectionsReady: boolean
}

export type CarDetailState = {
  loading: boolean
  error: string | null
  data: CarDetail | null
  reload: () => void
}

async function stepsPart<T>(p: Promise<T>): Promise<{ ok: true; value: T } | { ok: false; notInstalled: boolean }> {
  try {
    return { ok: true, value: await p }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return { ok: false, notInstalled: isStepsNotInstalledError({ message: msg }) }
  }
}

export function useCarDetail(cardId: number | null): CarDetailState {
  const [state, setState] = useState<Omit<CarDetailState, 'reload'>>({ loading: true, error: null, data: null })
  const [tick, setTick] = useState(0)
  const seq = useRef(0)
  /** The car whose sections are on screen. Its reloads replace everything at once, so no form sees half-new data. */
  const completeFor = useRef<number | null>(null)
  const reload = useCallback(() => setTick((t) => t + 1), [])

  useEffect(() => {
    if (!cardId) {
      setState({ loading: false, error: 'No repair card chosen.', data: null })
      return
    }
    const my = ++seq.current
    const firstLoad = completeFor.current !== cardId
    // Another car: never leave the previous one on screen under the new address.
    setState((s) => ({ loading: true, error: null, data: s.data?.card.id === cardId ? s.data : null }))
    void (async () => {
      try {
        // Header and "Now" first. These need only the id, so they do not wait for the card (none of them rejects).
        const nowPart = Promise.all([
          stepsPart(getStepChecklist(cardId)),
          stepsPart(getStepTiming(cardId)),
          stepsPart(listStepMoves(cardId)),
          listStepSettingsSafe(),
        ])
        const card = await getRepairCard(cardId)
        const [[checklistR, timingR, movesR, settingsRes], documents, vehicle] = await Promise.all([nowPart, listCardDocuments(card), getCarModelFuel(card)])
        if (my !== seq.current) return
        const moves = movesR.ok ? movesR.value : []
        const cfg = settingsRes?.config ?? null
        const now: CarDetail = {
          card,
          vehicle,
          stepsInstalled: checklistR.ok || (!checklistR.ok && !checklistR.notInstalled),
          checklist: checklistR.ok ? checklistR.value : null,
          timing: timingR.ok ? timingR.value : null,
          moves,
          settings: settingsRes?.settings ?? null,
          config: cfg,
          calendar: cfg
            ? { openMinute: cfg.open_minute, closeMinute: cfg.close_minute, workDays: cfg.work_days, utcOffsetMinutes: 330, workingHoursOnly: cfg.working_hours_only }
            : DEFAULT_CALENDAR,
          promisedChanges: [],
          holds: [],
          stageHistory: [],
          alerts: [],
          photos: [],
          documents,
          parts: [],
          settlement: null,
          floor: null,
          userNames: new Map(),
          dmsInvoice: null,
          shortReasons: [],
          checklistItems: [],
          docReads: [],
          mailboxDo: null,
          sectionsReady: false,
        }
        if (firstLoad) setState({ loading: true, error: null, data: now })

        // Then the sections below. Asked for after "Now", so they do not compete with it on a busy database.
        const [promisedChanges, holds, stageHistory, alerts, photos, parts, settlement, floor,
          settlementPayload, shortReasons, checklistItems, docReads, mailboxDo] =
          await Promise.all([
            listPromisedChanges(card.id),
            listHoldEvents(card.id),
            listStageHistory(card.id),
            listCardAlerts(card.id),
            listIntakePhotos(card),
            listCardPartsRequests(card.id),
            getLatestSettlement(card.id),
            getActiveFloorAssignment(card),
            getBodyshopSettlement(card.id).catch(() => null),
            listShortPaymentReasons(card.id),
            listChecklistItems(card.id),
            listDocReads(card.id),
            getMailboxDo(card.id),
          ])
        const userNames = await lookupUserNames([
          ...moves.map((m) => m.actor),
          ...promisedChanges.map((p) => p.changed_by),
          ...holds.map((h) => h.actor),
          ...stageHistory.map((h) => h.actor),
          card.customer_told_share_by,
        ])
        if (my !== seq.current) return
        completeFor.current = cardId
        setState({
          loading: false,
          error: null,
          data: {
            ...now,
            promisedChanges,
            holds,
            stageHistory,
            alerts,
            photos,
            parts,
            settlement,
            floor,
            userNames,
            dmsInvoice: settlementPayload?.suggested_invoice ?? null,
            shortReasons,
            checklistItems,
            docReads,
            mailboxDo,
            sectionsReady: true,
          },
        })
      } catch (e) {
        if (my !== seq.current) return
        completeFor.current = null
        setState({ loading: false, error: e instanceof Error ? e.message : 'Could not load the repair card', data: null })
      }
    })()
  }, [cardId, tick])

  return { ...state, reload }
}
