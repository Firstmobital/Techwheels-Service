import { useCallback, useEffect, useRef, useState } from 'react'
import { getRange, type DateRange, type DateRangePreset } from '../../components/DateRangeFilter'
import {
  listRepairCards,
  REPAIR_LOOKUP_MIN_CHARS,
  searchRepairCards,
  REPAIR_BOARD_COLUMNS,
  STAGE_LABELS,
  type RepairBoardCardRow,
} from '../../lib/api/bodyshopRepair'
import {
  countDataProblemCards,
  countDeliveredSince,
  getStepBoard,
  listStepSettingsSafe,
  type StepConfigRow,
  type StepMissingItem,
  type StepBoardRow,
  type StepSettingsRow,
} from '../../lib/api/bodyshopSteps'
import { supabase } from '../../lib/supabase'
import { listInvoiceMailStates, type InvoiceMailState } from '../../lib/api/bodyshopSurveyorEmail'
import {
  DEFAULT_CALENDAR,
  HOLD_REASONS,
  needsInvoiceMail,
  splitLegacyCustomerType,
  stepForOldStage,
  type CustomerGroup,
  type PaymentType,
  type StepNo,
  type StepStatus,
  type WorkCalendar,
} from '../../lib/bodyshopSteps'

export type PeriodPreset = DateRangePreset | 'all'

export type BoardLoadFilters = {
  period: PeriodPreset
  custom: DateRange
  status: 'active' | 'delivered' | 'cancelled' | 'all'
  /** Search text; 3+ characters searches all periods, like the classic tracker. */
  query: string
}

export type BoardCard = {
  card: RepairBoardCardRow
  step: StepNo
  paymentType: PaymentType | null
  customerGroup: CustomerGroup | null
  /** null when not known (9-step migration not applied yet). */
  missing: StepMissingItem[] | null
  status: StepStatus | null
  usedMinutes: number | null
  limitMinutes: number | null
  dueAt: string | null
  holdLabel: string | null
  /** Invoice mail to insurer & surveyor: null when the car has no invoice yet (or it is not visible to this user). */
  invoiceMail: { needed: boolean; sentAt: string | null; note: string | null } | null
}

export type BoardData = {
  loading: boolean
  /** true while a recently loaded board is on screen and the fresh one is on its way. */
  refreshing: boolean
  error: string | null
  /** false → database not migrated yet: steps come from the old stage, no timing. */
  stepsInstalled: boolean
  cards: BoardCard[]
  settings: StepSettingsRow[] | null
  config: StepConfigRow | null
  calendar: WorkCalendar
  dataProblemCards: number | null
  deliveredThisMonth: number | null
  /** Search returned cards removed by the Status filter (e.g. Active hides Delivered hits). */
  searchHiddenByStatus: number
  reload: () => void
}

const HOLD_LABEL = new Map(HOLD_REASONS.map((h) => [h.value as string, h.label.replace(/^Waiting for /, '')]))

function holdLabel(card: RepairBoardCardRow): string | null {
  const code = card.hold_reason_code
  if (!code) return null
  const base = HOLD_LABEL.get(code) ?? code
  const label = base.charAt(0).toUpperCase() + base.slice(1)
  return card.hold_note ? `${label} (${card.hold_note})` : label
}

export function rangeForPeriod(period: PeriodPreset, custom: DateRange): DateRange | null {
  if (period === 'all') return null
  return getRange(period, custom)
}

function monthStartIstIso(): string {
  const ymd = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
  return `${ymd.slice(0, 7)}-01T00:00:00+05:30`
}

export function toBoardCard(card: RepairBoardCardRow, r: StepBoardRow | undefined, mail?: InvoiceMailState): BoardCard {
  const legacy = splitLegacyCustomerType(card.customer_type)
  const paymentType = (card.payment_type ?? legacy.paymentType) as PaymentType | null
  const customerGroup = (card.customer_group ?? legacy.customerGroup) as CustomerGroup | null
  const step = (r?.step ?? card.step ?? stepForOldStage(card.operational_stage ?? card.current_stage, paymentType)) as StepNo
  return {
    card,
    step,
    paymentType,
    customerGroup,
    missing: r ? r.missing ?? [] : null,
    status: r?.status ?? null,
    usedMinutes: r?.used_minutes ?? null,
    limitMinutes: r?.limit_minutes ?? null,
    dueAt: r?.due_at ?? null,
    holdLabel: holdLabel(card),
    invoiceMail: mail
      ? {
          needed: needsInvoiceMail({ paymentType, overallStatus: card.overall_status, invoiceNumber: mail.invoiceNumber, doAmount: mail.doAmount ?? card.do_amount }),
          sentAt: mail.sentAt,
          note: mail.note,
        }
      : null,
  }
}

export function oldStageLabel(card: RepairBoardCardRow): string | null {
  const st = card.operational_stage ?? card.current_stage
  return st ? STAGE_LABELS[st] ?? null : null
}

type BoardState = Omit<BoardData, 'reload'>

const EMPTY_BOARD: BoardState = {
  loading: true,
  refreshing: false,
  error: null,
  stepsInstalled: true,
  cards: [],
  settings: null,
  config: null,
  calendar: DEFAULT_CALENDAR,
  dataProblemCards: null,
  deliveredThisMonth: null,
  searchHiddenByStatus: 0,
}

// The last loaded board, kept in memory only, so coming back from a car shows it at once while a fresh copy loads.
const LAST_BOARD_MAX_AGE_MS = 10 * 60 * 1000
let lastBoard: { key: string; at: number; state: BoardState } | null = null
let boardUser: string | null = null
// Another person signing in on this browser must not see it.
supabase.auth.onAuthStateChange((_event, session) => {
  const user = session?.user.id ?? null
  if (user !== boardUser) lastBoard = null
  boardUser = user
})

function recentBoard(key: string): BoardState | null {
  if (!lastBoard || lastBoard.key !== key || Date.now() - lastBoard.at > LAST_BOARD_MAX_AGE_MS) return null
  return { ...lastBoard.state, loading: false, refreshing: true, error: null }
}

export function useRepairBoard(filters: BoardLoadFilters): BoardData {
  const { period, status, query } = filters
  const customFrom = filters.custom.from
  const customTo = filters.custom.to
  const key = JSON.stringify([period, customFrom, customTo, status, query.trim()])
  const [state, setState] = useState<BoardState>(() => recentBoard(key) ?? EMPTY_BOARD)
  const [tick, setTick] = useState(0)
  const seq = useRef(0)
  const reload = useCallback(() => {
    lastBoard = null // after a save: wait for the new board
    setTick((t) => t + 1)
  }, [])

  useEffect(() => {
    const my = ++seq.current
    const user = boardUser
    setState((s) => recentBoard(key) ?? { ...s, loading: true, refreshing: false, error: null })
    void (async () => {
      try {
        const q = query.trim()
        const range = rangeForPeriod(period, { from: customFrom, to: customTo })
        const cardsPromise = q.length >= REPAIR_LOOKUP_MIN_CHARS
          ? searchRepairCards({ query: q, columns: REPAIR_BOARD_COLUMNS })
          : listRepairCards({
              columns: REPAIR_BOARD_COLUMNS,
              status: status === 'all' ? undefined : status,
              from: range?.from || undefined,
              to: range?.to || undefined,
            })
        let tiles: Partial<Pick<BoardState, 'dataProblemCards' | 'deliveredThisMonth'>> = {}
        // The header tiles load on their own: the board never waits for them (data problems is the slowest call).
        void Promise.all([
          countDataProblemCards().catch(() => null),
          countDeliveredSince(monthStartIstIso()).catch(() => null),
        ]).then(([problems, delivered]) => {
          if (my !== seq.current) return
          tiles = { dataProblemCards: problems, deliveredThisMonth: delivered }
          if (lastBoard?.key === key) lastBoard.state = { ...lastBoard.state, ...tiles }
          setState((s) => ({ ...s, ...tiles }))
        })
        // Only the board's columns are fetched: RepairBoardCardRow makes reading any other field a type error.
        const [cards, settingsRes]: [RepairBoardCardRow[], Awaited<ReturnType<typeof listStepSettingsSafe>>] =
          await Promise.all([cardsPromise, listStepSettingsSafe()])
        const searchHiddenByStatus =
          q.length >= REPAIR_LOOKUP_MIN_CHARS && status !== 'all'
            ? cards.filter((c) => c.overall_status !== status).length
            : 0
        const scoped = q.length >= REPAIR_LOOKUP_MIN_CHARS && status !== 'all'
          ? cards.filter((c) => c.overall_status === status)
          : cards
        // Invoice mail button: only cars at re-inspection or later can have an invoice. The board works without it.
        const [board, mails] = await Promise.all([
          getStepBoard(scoped.map((c) => c.id)),
          listInvoiceMailStates(scoped.filter((c) => c.overall_status === 'active' && (c.step ?? 9) >= 6).map((c) => c.id))
            .catch(() => new Map<number, InvoiceMailState>()),
        ])
        if (my !== seq.current) return
        const cfg = settingsRes?.config ?? null
        const loaded = {
          loading: false,
          refreshing: false,
          error: null,
          stepsInstalled: board !== null,
          cards: scoped.map((c) => toBoardCard(c, board?.get(c.id), mails.get(c.id))),
          searchHiddenByStatus,
          settings: settingsRes?.settings ?? null,
          config: cfg,
          calendar: cfg
            ? {
                openMinute: cfg.open_minute,
                closeMinute: cfg.close_minute,
                workDays: cfg.work_days,
                utcOffsetMinutes: 330,
                workingHoursOnly: cfg.working_hours_only,
              }
            : DEFAULT_CALENDAR,
        }
        // `user` is null when the page itself was just opened and the sign-in was still being read.
        if (boardUser && (user === null || user === boardUser)) lastBoard = { key, at: Date.now(), state: { ...EMPTY_BOARD, ...loaded, ...tiles } }
        setState((s) => ({ ...s, ...loaded }))
      } catch (e) {
        if (my !== seq.current) return
        setState((s) => ({ ...s, loading: false, refreshing: false, error: e instanceof Error ? e.message : 'Could not load repair cards' }))
      }
    })()
  }, [key, period, customFrom, customTo, status, query, tick])

  return { ...state, reload }
}
