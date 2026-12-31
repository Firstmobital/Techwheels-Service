import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as XLSX from 'xlsx'
import { BodyshopSettlementPanel } from '../components/BodyshopSettlementPanel'
import DateRangeFilter, { getRange, type DateRange } from '../components/DateRangeFilter'
import {
  bodyshopAccountsInsurerLabel,
  buildMechanicalAccountsExportRows,
  deleteAccountsMechanicalInvoiceFile,
  isCustomerPaymentClosed,
  isMechanicalPendingRemarkEditable,
  mechanicalPendingRemark,
  setAccountsMechanicalPendingRemark,
  lookupAccountsMechanicalDmsInvoice,
  mechanicalInvoiceAmountPrefill,
  mechanicalInvoiceDateInputValue,
  mechanicalExportInvoiceNumbers,
  openBodyshopGatepass,
  openMechanicalInvoiceFile,
  settlementCardFromAccountsRow,
  accountsBodyshopGrossArOutstanding,
  upsertAccountsMechanicalInvoice,
  type AccountsBodyshopCase,
  type AccountsBodyshopPaymentLine,
  type AccountsMechanicalCase,
  type AccountsMechanicalPayment,
  type BodyshopPaymentModeFilter,
  type MechanicalDmsInvoiceLookup,
  type MechanicalStatusFilter,
  type MechanicalPaymentModeFilter,
} from '../lib/api/accounts'
import {
  loadBodyshopInsurerIdentityMap,
  loadBodyshopSettlementInsurerIdentityMaps,
  settlementInsurerIdentityForInvoice,
  type BodyshopInsurerIdentityRow,
  type BodyshopSettlementInsurerIdentityRow,
} from '../lib/bodyshopInsurerIdentity'
import {
  bodyshopCustomerReceiptLinesForCase,
  buildBodyshopConsolidatedCustomerReceiptPayload,
  isBodyshopConsolidatedCustomerReceiptEligible,
  resolveBodyshopInsurerGstin,
  resolveBodyshopReceiptBusyPartyName,
} from '../lib/accounts/bodyshopCustomerReceipt'
import { openBodyshopCustomerReceiptPrint } from '../lib/accounts/bodyshopCustomerReceiptPrint'
import {
  buildMechanicalConsolidatedCustomerReceiptPayload,
  resolveMechanicalReceiptBusyPartyName,
} from '../lib/accounts/mechanicalCustomerReceipt'
import { openMechanicalCustomerReceiptPrint } from '../lib/accounts/mechanicalCustomerReceiptPrint'
import { uploadServiceAdvisorInvoice } from '../lib/api/reception'
import { supabase } from '../lib/supabase'
import type { RepairCard } from '../lib/api/bodyshopRepair'
import { settlementStatusLabel } from '../lib/api/bodyshopSettlement'
import { issueAccountsGatePass } from '../lib/gatepass'
import {
  buildBusyPartyNameByInvoice,
  fetchBusyLabourRowsByInvoiceNumbers,
  BUSY_INSURANCE_MASTER,
  fetchBusyInsuranceMaster,
  masterRowsForTransform,
  type BusyInsuranceMasterRow,
} from '../lib/busy'
import { getCachedSession } from '../lib/session'
import {
  ACCOUNTS_PAGE_SIZE,
  exportBodyshopCases,
  exportMechanicalCases,
  getAccountsSaOptions,
  getBodyshopSummary,
  getMechanicalSummary,
  listBodyshopCasesPage,
  listMechanicalCasesPage,
  type AccountsSaOption,
  type BodyshopFilter as BodyshopServerFilter,
  type BodyshopSummary,
  type MechanicalFilter,
  type MechanicalSummary,
} from '../lib/api/accountsDesk'
import { perfMark } from '../lib/perf'
import {
  DESK_STATUS_LABEL,
  getMyAccountsPermissions,
  getRowStatus,
  issueGatepass,
  listCreditRequests,
  type CreditRequestRow,
  listPaymentLines,
  owedAfterRoundOff,
  printAndOpenGatepass,
  remainingAfterRoundOff,
  type AccountsPermissions,
  type DeskStatus,
  type PaymentLine,
  type RowStatus,
} from '../lib/api/accountsProcess'
import StatusChip from '../components/accounts/StatusChip'
import CapturePanel from '../components/accounts/CapturePanel'
import CustomerDiscountPanel from '../components/accounts/CustomerDiscountPanel'
import CreditRequestModal from '../components/accounts/CreditRequestModal'
import CreditDecisionModal, { type CreditDecisionKind } from '../components/accounts/CreditDecisionModal'
import CreditApprovalsTab from '../components/accounts/CreditApprovalsTab'
import CreditAgeingTab from '../components/accounts/CreditAgeingTab'
import AuditLogTab from '../components/accounts/AuditLogTab'
import ExcessRefundsTab from '../components/accounts/ExcessRefundsTab'
import PaymentInboxTab from '../components/accounts/PaymentInboxTab'
import Portal from '../components/accounts/Portal'
import BusyReconciliationTab from '../components/accounts/BusyReconciliationTab'
import type { BusyPaymentMode } from '../lib/api/accountsBusyPaymentExport'
import { useAuthSession } from '../lib/session'

type Section = 'mechanical' | 'bodyshop' | 'payment_inbox' | 'approvals' | 'ageing' | 'refunds' | 'audit' | 'busy_recon'
type BodyshopFilter = 'remaining' | 'all' | 'received' | 'pending'

const ACCOUNTS_SA_FILTER_ALL = 'all'

function bodyshopAccountsSaLabel(row: Pick<AccountsBodyshopCase, 'sa_name'>): string {
  return String(row.sa_name ?? '').trim()
}

const DESK_STATUS_FILTERS: { value: DeskStatus | 'all'; label: string }[] = [
  { value: 'all', label: 'All statuses' },
  { value: 'awaiting_payment', label: DESK_STATUS_LABEL.awaiting_payment },
  { value: 'part_paid', label: DESK_STATUS_LABEL.part_paid },
  { value: 'settled', label: DESK_STATUS_LABEL.settled },
  { value: 'no_charge', label: DESK_STATUS_LABEL.no_charge },
  { value: 'credit_requested', label: DESK_STATUS_LABEL.credit_requested },
  { value: 'on_credit', label: DESK_STATUS_LABEL.on_credit },
  { value: 'credit_rejected', label: DESK_STATUS_LABEL.credit_rejected },
]

/** Why the Gatepass button is disabled, from the server's status. */
function gatepassBlockedReason(st: RowStatus | null | undefined): string {
  if (!st) return 'Loading status…'
  if (st.can_reprint) return `Gatepass ${st.gp_number ?? ''} already issued`
  if (st.status === 'credit_requested') return 'Waiting for credit approval'
  if (st.status === 'credit_rejected') return 'Credit was rejected: collect payment or request again'
  if (['settled', 'settled_round_off', 'no_charge', 'on_credit'].includes(st.status) && !st.invoice_number && Number(st.billed) > 0)
    return 'Enter the invoice number first'
  if (st.billed == null) return 'Capture the invoice and billed amount first'
  if (Number(st.billed) === 0) return 'Billed ₹0: the SA must pick a No-charge reason'
  return `Still owed ₹${Number(st.gap ?? 0).toLocaleString('en-IN')}: collect it or request credit`
}

function inr(v: number | null | undefined) {
  if (v == null || Number.isNaN(Number(v))) return '—'
  return `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function inrKpi(v: number | null | undefined) {
  if (v == null || Number.isNaN(Number(v))) return '—'
  const n = Number(v)
  const whole = Math.abs(n - Math.round(n)) < 0.005
  return `₹${n.toLocaleString('en-IN', {
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  })}`
}

type DeskLoadState = 'idle' | 'loading' | 'ok' | 'error'

function isAccountsNetworkError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e)
  return msg === 'Failed to fetch' || msg.includes('NetworkError')
}

function accountsDeskLoadErrorMessage(e: unknown): string {
  if (isAccountsNetworkError(e)) {
    return 'Could not reach Supabase (network timeout or Data API errors). Use Refresh — totals are not loaded until the request succeeds.'
  }
  return e instanceof Error ? e.message : 'Failed to load Accounts'
}

async function withAccountsNetworkRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    if (!isAccountsNetworkError(e)) throw e
    await new Promise((r) => window.setTimeout(r, 750))
    return await fn()
  }
}

function kpiCountValue(state: DeskLoadState, hasSummary: boolean, count: number): string | number {
  if (state === 'loading' || state === 'idle') return '…'
  if (state === 'error' && !hasSummary) return '—'
  return count
}

function kpiMoneyValue(state: DeskLoadState, hasSummary: boolean, amount: number): string {
  if (state === 'loading' || state === 'idle') return '…'
  if (state === 'error' && !hasSummary) return '—'
  return inrKpi(amount)
}

function fmtWhen(iso: string | null | undefined) {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return String(iso)
  return d.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' })
}

function fmtDate(iso: string | null | undefined) {
  if (!iso) return '—'
  return new Date(`${String(iso).slice(0, 10)}T00:00:00+05:30`).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  })
}

function bodyshopOutstanding(row: Pick<AccountsBodyshopCase, 'outstanding_amount' | 'insurance_due_amount' | 'customer_remaining_amount'>): number {
  if (row.outstanding_amount != null) return Number(row.outstanding_amount)
  return Number(row.insurance_due_amount ?? 0) + Number(row.customer_remaining_amount ?? 0)
}

function bodyshopOverallStatus(row: Pick<AccountsBodyshopCase, 'derived_payment_status'>): string {
  return String(row.derived_payment_status ?? 'pending').toLowerCase()
}

function numOrNull(raw: string) {
  const t = raw.trim()
  if (!t) return null
  const n = Number(t)
  return Number.isFinite(n) ? n : null
}

function KpiTile({
  label,
  value,
  active,
  onClick,
  title,
}: {
  label: string
  value: string | number
  active?: boolean
  onClick?: () => void
  title?: string
}) {
  const className = `brx-recov-kpi${active ? ' is-active' : ''}${onClick ? '' : ' is-static'}`
  const body = (
    <>
      <span className="brx-recov-kpi__l">{label}</span>
      <span className="brx-recov-kpi__v">{value}</span>
    </>
  )
  if (onClick) {
    return (
      <button type="button" className={className} onClick={onClick} title={title} aria-pressed={Boolean(active)}>
        {body}
      </button>
    )
  }
  return (
    <div className={className} title={title}>
      {body}
    </div>
  )
}

export default function AccountsPage() {
  const { ready: authReady } = useAuthSession()
  const [section, setSection] = useState<Section>('mechanical')
  // Current page of cases (server-filtered, ACCOUNTS_PAGE_SIZE rows) and their payment lines.
  const [mechRows, setMechRows] = useState<AccountsMechanicalCase[]>([])
  const [bsRows, setBsRows] = useState<AccountsBodyshopCase[]>([])
  const [mechTotal, setMechTotal] = useState(0)
  const [bsTotal, setBsTotal] = useState(0)
  const [mechPage, setMechPage] = useState(0)
  const [bsPage, setBsPage] = useState(0)
  const [mechSummary, setMechSummary] = useState<MechanicalSummary | null>(null)
  const [bsSummary, setBsSummary] = useState<BodyshopSummary | null>(null)
  const [saOptions, setSaOptions] = useState<{ mechanical: AccountsSaOption[]; bodyshop: AccountsSaOption[] }>({
    mechanical: [],
    bodyshop: [],
  })
  const [bodyshopOpened, setBodyshopOpened] = useState(false)
  const [reloadTick, setReloadTick] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [mechLoadState, setMechLoadState] = useState<DeskLoadState>('idle')
  const [bsLoadState, setBsLoadState] = useState<DeskLoadState>('idle')
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null)
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [saFilter, setSaFilter] = useState(ACCOUNTS_SA_FILTER_ALL)
  const [dateRange, setDateRange] = useState<DateRange>(() => getRange('this-week', { from: '', to: '' }))
  const [bsFilter, setBsFilter] = useState<BodyshopFilter>('remaining')
  const [mechStatusFilter, setMechStatusFilter] = useState<MechanicalStatusFilter>('all')
  const [mechPaymentModeFilter, setMechPaymentModeFilter] = useState<MechanicalPaymentModeFilter>('all')
  const [bsPaymentModeFilter, setBsPaymentModeFilter] = useState<BodyshopPaymentModeFilter>('all')
  const [mechPayLines, setMechPayLines] = useState<AccountsMechanicalPayment[]>([])
  const [bsPayLines, setBsPayLines] = useState<AccountsBodyshopPaymentLine[]>([])
  const [busyInsuranceMaster, setBusyInsuranceMaster] = useState<readonly BusyInsuranceMasterRow[]>(BUSY_INSURANCE_MASTER)
  const [editRow, setEditRow] = useState<AccountsMechanicalCase | null>(null)
  const [invoiceNumber, setInvoiceNumber] = useState('')
  const [invoiceDate, setInvoiceDate] = useState('')
  const [billedAmount, setBilledAmount] = useState('')
  const [saving, setSaving] = useState(false)
  const [uploadingInvoice, setUploadingInvoice] = useState(false)
  const [deletingInvoice, setDeletingInvoice] = useState(false)
  const [dmsLookup, setDmsLookup] = useState<MechanicalDmsInvoiceLookup | null>(null)
  const [loadingDms, setLoadingDms] = useState(false)
  const [isAdmin, setIsAdmin] = useState(false)
  // Accounts desk v2: permissions + settings, the open job card's status / lines, and the credit form.
  const [perms, setPerms] = useState<AccountsPermissions | null>(null)
  const [mechDeskStatus, setMechDeskStatus] = useState<DeskStatus | 'all'>('all')
  const [modalStatus, setModalStatus] = useState<RowStatus | null>(null)
  const [modalLines, setModalLines] = useState<PaymentLine[]>([])
  const [creditTarget, setCreditTarget] = useState<{ status: RowStatus; jc: string; amount: number } | null>(null)
  const [historyRow, setHistoryRow] = useState<{ id: number; jc: string } | null>(null)
  const [approvalsCount, setApprovalsCount] = useState(0)
  /** Open credit requests by id, so a waiting job card can be decided from its own row. */
  const [openCredits, setOpenCredits] = useState<Map<number, CreditRequestRow>>(new Map())
  const [creditDecision, setCreditDecision] = useState<{ row: CreditRequestRow; kind: CreditDecisionKind } | null>(null)
  const [reprintingId, setReprintingId] = useState<number | null>(null)
  const [postRow, setPostRow] = useState<AccountsBodyshopCase | null>(null)
  const [postCard, setPostCard] = useState<RepairCard | null>(null)
  const [gatepassConfirmTarget, setGatepassConfirmTarget] = useState<{
    type: 'mechanical' | 'bodyshop'
    mechRow?: AccountsMechanicalCase
    bsRow?: AccountsBodyshopCase
  } | null>(null)
  const [issuingGatepass, setIssuingGatepass] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [busyExporting, setBusyExporting] = useState(false)
  const [busyBranchFilter, setBusyBranchFilter] = useState('')
  const [pendingRemarkDrafts, setPendingRemarkDrafts] = useState<Record<number, string>>({})
  const [savingPendingRemarkId, setSavingPendingRemarkId] = useState<number | null>(null)
  const [bsInsurerIdentityByCard, setBsInsurerIdentityByCard] = useState<Map<number, BodyshopInsurerIdentityRow>>(
    new Map(),
  )
  const [settlementInsurerByAccount, setSettlementInsurerByAccount] = useState<
    Map<string, BodyshopSettlementInsurerIdentityRow>
  >(new Map())

  const bodyshopInsurerLabelForRow = useCallback(
    (row: AccountsBodyshopCase) =>
      bodyshopAccountsInsurerLabel(row, {
        cardIdentity: bsInsurerIdentityByCard.get(row.repair_card_id),
        invoiceIdentity: settlementInsurerIdentityForInvoice(
          row.repair_card_id,
          row.invoice_account,
          settlementInsurerByAccount,
        ),
      }),
    [bsInsurerIdentityByCard, settlementInsurerByAccount],
  )


  function selectMechPaymentMode(mode: Exclude<MechanicalPaymentModeFilter, 'all'>) {
    setMechPaymentModeFilter((prev) => (prev === mode ? 'all' : mode))
  }

  function selectBsPaymentMode(mode: Exclude<BodyshopPaymentModeFilter, 'all'>) {
    setBsPaymentModeFilter((prev) => (prev === mode ? 'all' : mode))
  }

  function flash(msg: string, ok = true) {
    setToast({ msg, ok })
    window.setTimeout(() => setToast(null), 4000)
  }

  // 300 ms debounce: one request when the user stops typing, not one per key.
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedSearch(search.trim()), 300)
    return () => window.clearTimeout(t)
  }, [search])

  const activeSaFilter = useMemo(() => {
    const options = section === 'mechanical' ? saOptions.mechanical : saOptions.bodyshop
    if (saFilter === ACCOUNTS_SA_FILTER_ALL) return ACCOUNTS_SA_FILTER_ALL
    return options.some((opt) => opt.key === saFilter) ? saFilter : ACCOUNTS_SA_FILTER_ALL
  }, [section, saFilter, saOptions])

  const mechFilter = useMemo<MechanicalFilter>(() => ({
    range: dateRange,
    status: mechStatusFilter,
    paymentMode: mechPaymentModeFilter,
    sa: activeSaFilter === ACCOUNTS_SA_FILTER_ALL ? null : activeSaFilter,
    search: debouncedSearch,
    deskStatus: mechDeskStatus,
  }), [dateRange, mechStatusFilter, mechPaymentModeFilter, activeSaFilter, debouncedSearch, mechDeskStatus])

  const bsServerFilter = useMemo<BodyshopServerFilter>(() => ({
    range: dateRange,
    status: bsFilter,
    paymentMode: bsPaymentModeFilter,
    sa: activeSaFilter === ACCOUNTS_SA_FILTER_ALL ? null : activeSaFilter,
    search: debouncedSearch,
  }), [dateRange, bsFilter, bsPaymentModeFilter, activeSaFilter, debouncedSearch])

  // Only the latest request may write state (a slow old page must not overwrite a newer one).
  const mechReq = useRef(0)
  const bsReq = useRef(0)
  const firstPaintMarked = useRef(false)
  // Any filter change goes back to page 1 (handled inside the loaders so only one request is sent).
  const lastMechFilter = useRef(mechFilter)
  const lastBsFilter = useRef(bsServerFilter)

  useEffect(() => {
    if (section !== 'mechanical') return
    if (!authReady) return
    if (lastMechFilter.current !== mechFilter) {
      lastMechFilter.current = mechFilter
      if (mechPage !== 0) {
        setMechPage(0)
        return
      }
    }
    const req = ++mechReq.current
    setLoading(true)
    setError(null)
    setMechLoadState('loading')
    void withAccountsNetworkRetry(() =>
      Promise.all([listMechanicalCasesPage(mechFilter, mechPage), getMechanicalSummary(mechFilter)]),
    )
      .then(([page, summary]) => {
        if (req !== mechReq.current) return
        setMechRows(page.rows)
        setMechPayLines(page.lines.filter((l) => String(l.payment_mode) !== 'round_off'))
        setMechTotal(page.total)
        setMechSummary(summary)
        setMechLoadState('ok')
        if (!firstPaintMarked.current) {
          firstPaintMarked.current = true
          perfMark('accounts-first-data', `${page.rows.length}/${page.total} rows`)
        }
      })
      .catch((e) => {
        if (req !== mechReq.current) return
        setMechLoadState('error')
        setError(accountsDeskLoadErrorMessage(e))
      })
      .finally(() => {
        if (req === mechReq.current) setLoading(false)
      })
  }, [section, mechFilter, mechPage, reloadTick, authReady])

  // Bodyshop data (and its insurer maps) load only once the Bodyshop tab is opened.
  useEffect(() => {
    if (section === 'bodyshop') setBodyshopOpened(true)
  }, [section])

  // Credit approvals badge: open requests (refreshed with the page and after decisions).
  useEffect(() => {
    void listCreditRequests('requested', 0, 200)
      .then((r) => {
        setApprovalsCount(r.counts.requested)
        setOpenCredits(new Map(r.rows.map((x) => [x.id, x])))
      })
      .catch(() => {})
  }, [reloadTick])

  useEffect(() => {
    if (!bodyshopOpened) return
    // BUSY insurer master is only used for Bodyshop receipts.
    void fetchBusyInsuranceMaster()
      .then((rows) => setBusyInsuranceMaster(masterRowsForTransform(rows)))
      .catch(() => {})
    void Promise.all([
      loadBodyshopInsurerIdentityMap().catch(() => new Map()),
      loadBodyshopSettlementInsurerIdentityMaps().catch(() => ({
        bySettlementId: new Map(),
        byRepairCardAccount: new Map(),
      })),
    ]).then(([cardIdentity, settlementIdentity]) => {
      setBsInsurerIdentityByCard(cardIdentity)
      setSettlementInsurerByAccount(settlementIdentity.byRepairCardAccount)
    })
  }, [bodyshopOpened, reloadTick])

  useEffect(() => {
    if (section !== 'bodyshop') return
    if (!authReady) return
    if (lastBsFilter.current !== bsServerFilter) {
      lastBsFilter.current = bsServerFilter
      if (bsPage !== 0) {
        setBsPage(0)
        return
      }
    }
    const req = ++bsReq.current
    setLoading(true)
    setError(null)
    setBsLoadState('loading')
    void withAccountsNetworkRetry(() =>
      Promise.all([listBodyshopCasesPage(bsServerFilter, bsPage), getBodyshopSummary(bsServerFilter)]),
    )
      .then(([page, summary]) => {
        if (req !== bsReq.current) return
        setBsRows(page.rows)
        setBsPayLines(page.lines)
        setBsTotal(page.total)
        setBsSummary(summary)
        setBsLoadState('ok')
      })
      .catch((e) => {
        if (req !== bsReq.current) return
        setBsLoadState('error')
        setError(accountsDeskLoadErrorMessage(e))
      })
      .finally(() => {
        if (req === bsReq.current) setLoading(false)
      })
  }, [section, bsServerFilter, bsPage, reloadTick, authReady])

  /** Re-read the current page and tiles (after a save, or the Refresh button). */
  function load() {
    setReloadTick((t) => t + 1)
  }

  useEffect(() => {
    void getAccountsSaOptions().then(setSaOptions).catch(() => {})
    void getMyAccountsPermissions().then(setPerms).catch(() => setPerms(null))
    async function checkAdmin() {
      try {
        const { data: session } = await getCachedSession()
        if (!session?.session?.user) return
        const { data: profile } = await supabase
          .from('users')
          .select('role, is_active')
          .eq('id', session.session.user.id)
          .maybeSingle()
        const role = String(profile?.role ?? '').trim().toLowerCase()
        const isActive = profile?.is_active === true
        setIsAdmin((role === 'admin' || role === 'super_admin') && isActive)
      } catch {
        setIsAdmin(false)
      }
    }
    void checkAdmin()
  }, [])

  // The server already applied period, status, payment mode, SA and search: these are the rows to show.
  const searchedMech = mechRows
  const searchedBs = bsRows

  const mechKpis = {
    count: mechSummary?.count ?? 0,
    pending: mechSummary?.pending ?? 0,
    received: mechSummary?.received ?? 0,
    billed: mechSummary?.billed ?? 0,
    remaining: mechSummary?.remaining ?? 0,
    cash: mechSummary?.cash ?? 0,
    upi: mechSummary?.upi ?? 0,
    card: mechSummary?.card ?? 0,
  }

  const bsKpis = useMemo(() => {
    const remaining = (bsSummary?.remainingCases ?? []).reduce(
      (sum, r) => sum + accountsBodyshopGrossArOutstanding(r, bsSummary?.remainingLines ?? []),
      0,
    )
    return {
      remaining,
      pending: bsSummary?.pending ?? 0,
      received: bsSummary?.received ?? 0,
      billed: bsSummary?.billed ?? 0,
      billedCount: bsSummary?.count ?? 0,
      cash: bsSummary?.cash ?? 0,
      upi: bsSummary?.upi ?? 0,
      card: bsSummary?.card ?? 0,
    }
  }, [bsSummary])

  function patchMechRow(saved: AccountsMechanicalCase) {
    setMechRows((prev) => prev.map((r) => (r.reception_entry_id === saved.reception_entry_id ? { ...r, ...saved } : r)))
    setEditRow((prev) => (prev && prev.reception_entry_id === saved.reception_entry_id ? { ...prev, ...saved } : prev))
  }

  function pendingRemarkDraftValue(row: AccountsMechanicalCase) {
    const id = row.reception_entry_id
    if (Object.prototype.hasOwnProperty.call(pendingRemarkDrafts, id)) return pendingRemarkDrafts[id]
    return row.payment_notes ?? ''
  }

  async function savePendingRemark(row: AccountsMechanicalCase) {
    if (!isMechanicalPendingRemarkEditable(row)) return
    const next = pendingRemarkDraftValue(row).trim()
    const current = mechanicalPendingRemark(row)
    if (next === current) return
    setSavingPendingRemarkId(row.reception_entry_id)
    try {
      const saved = await setAccountsMechanicalPendingRemark(row.reception_entry_id, next || null)
      patchMechRow(saved)
      setPendingRemarkDrafts((prev) => {
        const nextDrafts = { ...prev }
        delete nextDrafts[row.reception_entry_id]
        return nextDrafts
      })
      flash('Pending remark saved')
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Could not save pending remark', false)
    } finally {
      setSavingPendingRemarkId(null)
    }
  }

  async function openCapture(row: AccountsMechanicalCase) {
    setEditRow(row)
    setInvoiceNumber(row.invoice_number ?? '')
    setInvoiceDate(mechanicalInvoiceDateInputValue(row.invoice_date))
    setBilledAmount(mechanicalInvoiceAmountPrefill(row))
    setDmsLookup(null)
    setModalStatus(row.status ?? null)
    setModalLines([])
    void refreshModal(row.reception_entry_id)
    setLoadingDms(true)
    try {
      setDmsLookup(await lookupAccountsMechanicalDmsInvoice(row.jc_number))
    } catch {
      setDmsLookup({
        jc_number: row.jc_number,
        match_count: 0,
        unique: false,
        invoice_number: null,
        invoice_date: null,
        total_invoice_amount: null,
      })
    } finally {
      setLoadingDms(false)
    }
  }

  async function openCaptureById(receptionEntryId: number, jcNumber: string) {
    try {
      const page = await listMechanicalCasesPage(
        { range: { from: '', to: '' }, status: 'all', paymentMode: 'all', sa: null, search: jcNumber, deskStatus: 'all' },
        0,
        5,
      )
      const row = page.rows.find((r) => r.reception_entry_id === receptionEntryId)
      if (!row) throw new Error(`Job card ${jcNumber} not found`)
      await openCapture(row)
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Could not open the job card', false)
    }
  }

  /** Re-read the open job card's status and receipts from the server. */
  async function refreshModal(receptionEntryId: number) {
    try {
      const [st, lines] = await Promise.all([getRowStatus(receptionEntryId), listPaymentLines(receptionEntryId)])
      setModalStatus(st)
      setModalLines(lines)
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Could not load payments', false)
    }
  }

  /** After any money write: refresh the open job card and the table / tiles. */
  function afterProcessWrite(st: RowStatus) {
    setModalStatus((prev) => (prev && prev.reception_entry_id === st.reception_entry_id ? st : prev))
    if (editRow && editRow.reception_entry_id === st.reception_entry_id) void refreshModal(st.reception_entry_id)
    load()
  }

  async function reprintGatepass(gatepassId: number) {
    setReprintingId(gatepassId)
    try {
      const gp = await printAndOpenGatepass(gatepassId)
      flash(gp.is_duplicate ? `Copy ${gp.copy_no} of ${gp.gp_number} printed (DUPLICATE)` : `${gp.gp_number} printed`)
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Print failed', false)
    } finally {
      setReprintingId(null)
    }
  }

  function applyDmsToForm() {
    if (!dmsLookup?.unique || dmsLookup.invoice_number == null || dmsLookup.total_invoice_amount == null) {
      flash('No unique DMS invoice', false)
      return
    }
    setInvoiceNumber(dmsLookup.invoice_number)
    setInvoiceDate(dmsLookup.invoice_date || invoiceDate)
    setBilledAmount(String(dmsLookup.total_invoice_amount))
    flash('DMS invoice loaded. Save invoice to keep it.')
  }

  async function saveCapture() {
    if (!editRow) return
    setSaving(true)
    try {
      const saved = await upsertAccountsMechanicalInvoice({
        receptionEntryId: editRow.reception_entry_id,
        invoiceNumber: invoiceNumber.trim() || null,
        invoiceDate: invoiceDate.trim() || null,
        billedAmount: numOrNull(billedAmount),
      })
      patchMechRow(saved)
      void refreshModal(editRow.reception_entry_id)
      flash('Invoice saved')
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Save failed', false)
    } finally {
      setSaving(false)
    }
  }

  async function uploadMechanicalInvoice(file: File) {
    if (!editRow) return
    setUploadingInvoice(true)
    try {
      const res = await uploadServiceAdvisorInvoice(editRow.reception_entry_id, file)
      if (res.error || !res.data) throw new Error(res.error || 'Invoice upload failed')
      const next = {
        ...editRow,
        invoice_storage_path: res.data.invoice_storage_path,
        invoice_file_name: res.data.invoice_file_name,
        invoice_drive_url: res.data.invoice_drive_url,
      }
      patchMechRow(next)
      flash('Invoice file uploaded')
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Invoice upload failed', false)
    } finally {
      setUploadingInvoice(false)
    }
  }

  async function removeMechanicalInvoice() {
    if (!editRow) return
    if (!window.confirm('Are you sure you want to delete this uploaded invoice document?')) return
    setDeletingInvoice(true)
    try {
      await deleteAccountsMechanicalInvoiceFile(editRow.reception_entry_id, editRow.invoice_storage_path)
      const next = {
        ...editRow,
        invoice_storage_path: null,
        invoice_file_name: null,
        invoice_drive_url: null,
      }
      patchMechRow(next)
      flash('Invoice document deleted')
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Failed to delete invoice document', false)
    } finally {
      setDeletingInvoice(false)
    }
  }

  function printMechGatepass(row: AccountsMechanicalCase, st: RowStatus | null | undefined) {
    if (!st?.can_gatepass) return
    setGatepassConfirmTarget({ type: 'mechanical', mechRow: { ...row, status: st } })
  }

  function openPost(row: AccountsBodyshopCase) {
    setPostRow(row)
    setPostCard(settlementCardFromAccountsRow(row))
  }

  function printGatepass(row: AccountsBodyshopCase) {
    setGatepassConfirmTarget({ type: 'bodyshop', bsRow: row })
  }

  async function onMechanicalReceiptClick(row: AccountsMechanicalCase) {
    if (!row.status?.can_receipt) {
      flash('Receipt is available once the job card is settled and money was received', false)
      return
    }
    try {
      const busyPartyName = await resolveMechanicalReceiptBusyPartyName(row)
      const payload = buildMechanicalConsolidatedCustomerReceiptPayload({
        caseRow: row,
        allPaymentLines: mechPayLines,
        busyPartyName,
        partyGstin: null,
      })
      if (!payload) {
        flash('No customer payment posted for this case', false)
        return
      }
      openMechanicalCustomerReceiptPrint(payload)
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Could not open receipt', false)
    }
  }

  async function onBodyshopReceiptClick(row: AccountsBodyshopCase) {
    const lines = bodyshopCustomerReceiptLinesForCase(bsPayLines, row.repair_card_id)
    if (!isBodyshopConsolidatedCustomerReceiptEligible(row, lines)) {
      if (!isCustomerPaymentClosed(row)) {
        flash('Receipt is available after customer payment is fully received', false)
      } else {
        flash('No customer payment posted for this case', false)
      }
      return
    }
    try {
      const busyPartyName = await resolveBodyshopReceiptBusyPartyName(row)
      const payload = buildBodyshopConsolidatedCustomerReceiptPayload({
        caseRow: row,
        allPaymentLines: bsPayLines,
        busyPartyName,
        insurerGstin: resolveBodyshopInsurerGstin(row, busyInsuranceMaster),
        customerGstin: null,
      })
      if (!payload) {
        flash('No customer payment posted for this case', false)
        return
      }
      openBodyshopCustomerReceiptPrint(payload)
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Could not open receipt', false)
    }
  }

  async function handleConfirmIssueGatepass() {
    if (!gatepassConfirmTarget) return
    setIssuingGatepass(true)
    try {
      if (gatepassConfirmTarget.type === 'mechanical' && gatepassConfirmTarget.mechRow) {
        const row = gatepassConfirmTarget.mechRow
        const gp = await issueGatepass(row.reception_entry_id)
        try {
          await printAndOpenGatepass(gp.gatepass_id)
        } catch (e) {
          flash(e instanceof Error ? `Gatepass issued, but printing failed: ${e.message}` : 'Print failed', false)
        }
        flash(`Gatepass ${gp.gp_number} issued for ${row.reg_number || row.jc_number}`)
        load()
        if (editRow?.reception_entry_id === row.reception_entry_id) void refreshModal(row.reception_entry_id)
      } else if (gatepassConfirmTarget.type === 'bodyshop' && gatepassConfirmTarget.bsRow) {
        const row = gatepassConfirmTarget.bsRow
        const gpNo = `GP-${row.job_card_no ? row.job_card_no.replace(/[^0-9]/g, '').slice(-5) : Date.now().toString().slice(-5)}`
        await issueAccountsGatePass({
          gate_pass_no: gpNo,
          reg_number: row.reg_number || 'VEHICLE',
          customer_name: row.customer_name || 'Customer',
          customer_phone: null,
          job_card_no: row.job_card_no,
          invoice_no: row.invoice_number || `INV-${gpNo.replace('GP-', '')}`,
          invoice_date: row.invoice_date || null,
          billed_amount: Number(row.invoice_amount || row.billed_amount) || 0,
          amount_received: Number(row.customer_posted_amount || row.billed_amount) || 0,
          payment_status: 'Paid',
          issued_at: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
          issued_by: 'Accounts Desk · Dealership',
          branch: row.branch || 'Sitapura Workshop',
          qr_token: `GP_AUTH_${gpNo}_${row.reg_number}_SECURE`,
        })
        flash(`✅ Gate Pass #${gpNo} generated & sent directly to Customer App for ${row.reg_number}!`)
      }
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Failed to issue gatepass', false)
    } finally {
      setIssuingGatepass(false)
      setGatepassConfirmTarget(null)
    }
  }

  async function exportExcel() {
    if (section === 'mechanical') {
      if (exporting) return
      setExporting(true)
      try {
        // Whole filtered set from the server (not just the page on screen).
        const exp = await exportMechanicalCases(mechFilter)
        const labour = await fetchBusyLabourRowsByInvoiceNumbers(
          mechanicalExportInvoiceNumbers(exp.cases),
        )
        const { partyNameByInvoice, duplicateInvoiceKeys } = buildBusyPartyNameByInvoice(labour)
        const sheet = XLSX.utils.json_to_sheet(buildMechanicalAccountsExportRows({
          cases: exp.cases,
          lines: exp.lines,
          paymentModeFilter: mechPaymentModeFilter,
          formatWhen: fmtWhen,
          busyPartyNameByInvoice: partyNameByInvoice,
        }))
        const wb = XLSX.utils.book_new()
        XLSX.utils.book_append_sheet(wb, sheet, 'Mechanical')
        XLSX.writeFile(wb, `accounts-mechanical.xlsx`)
        if (duplicateInvoiceKeys.length > 0) {
          flash(
            `Duplicate BUSY labour invoice ${duplicateInvoiceKeys.join(', ')}; Accounts fallback used for those rows`,
            false,
          )
        }
      } catch (e) {
        flash(e instanceof Error ? e.message : 'Mechanical Excel export failed', false)
      } finally {
        setExporting(false)
      }
      return
    }
    if (exporting) return
    setExporting(true)
    let bsExport: AccountsBodyshopCase[]
    try {
      bsExport = (await exportBodyshopCases(bsServerFilter)).cases
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Bodyshop Excel export failed', false)
      setExporting(false)
      return
    }
    setExporting(false)
    const sheet = XLSX.utils.json_to_sheet(bsExport.map((r) => ({
      JC: r.job_card_no,
      VRN: r.reg_number ?? '',
      Customer: r.customer_name ?? '',
      Branch: r.branch ?? '',
      SA: r.sa_name ?? '',
      'Insurance company': bodyshopInsurerLabelForRow(r),
      'Invoice number': r.invoice_number ?? '',
      'Invoice date': r.invoice_date ?? '',
      'Billed amount': r.invoice_amount ?? r.billed_amount ?? '',
      'DO Amount (₹)': r.do_amount ?? '',
      'DO received': r.do_released_amount ?? '',
      'DO remaining': r.insurance_due_amount ?? '',
      'DO payment status': r.do_payment_status ?? '',
      'Customer diff': r.customer_diff_amount ?? '',
      Kind: r.customer_settlement_kind ?? '',
      'Customer remaining': r.customer_remaining_amount ?? '',
      'Customer discount': r.customer_discount_amount ?? 0,
      'Customer received': r.customer_posted_amount ?? 0,
      'Customer payment status': r.customer_payment_status ?? '',
      Outstanding: r.outstanding_amount ?? '',
      'Overall payment status': r.derived_payment_status ?? '',
    })))
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, sheet, 'Bodyshop')
    XLSX.writeFile(wb, `accounts-bodyshop.xlsx`)
  }

  const onDeskSection = section === 'mechanical' || section === 'bodyshop'

  const activeBusyPaymentMode: BusyPaymentMode | null =
    section === 'mechanical'
      ? (mechPaymentModeFilter === 'cash' || mechPaymentModeFilter === 'upi' || mechPaymentModeFilter === 'card'
        ? mechPaymentModeFilter
        : null)
      : (bsPaymentModeFilter === 'cash' || bsPaymentModeFilter === 'upi' || bsPaymentModeFilter === 'card'
        ? bsPaymentModeFilter
        : null)

  async function runBusyExport() {
    if (!activeBusyPaymentMode) {
      flash('Select Cash, UPI, or Card before BUSY payment export (All is not allowed).', false)
      return
    }
    if (section !== 'mechanical' && section !== 'bodyshop') return
    setBusyExporting(true)
    try {
      const { downloadBusyDeskPaymentExport } = await import('../lib/api/busyDeskPaymentExport')
      const { count } = await downloadBusyDeskPaymentExport({
        module: section,
        mode: activeBusyPaymentMode,
        mechFilter,
        bsFilter: bsServerFilter,
        branch: busyBranchFilter || null,
      })
      flash(`BUSY payment export started (${count} voucher${count === 1 ? '' : 's'}).`, true)
    } catch (e) {
      flash(e instanceof Error ? e.message : 'BUSY export failed', false)
    } finally {
      setBusyExporting(false)
    }
  }

  const visibleCount = section === 'mechanical' ? mechTotal : bsTotal
  const deskLoadOk = section === 'mechanical' ? mechLoadState === 'ok' : section === 'bodyshop' ? bsLoadState === 'ok' : false
  const pageCount = Math.max(1, Math.ceil(visibleCount / ACCOUNTS_PAGE_SIZE))
  const currentPage = section === 'mechanical' ? mechPage : bsPage
  const setCurrentPage = section === 'mechanical' ? setMechPage : setBsPage
  const pager = visibleCount > ACCOUNTS_PAGE_SIZE ? (
    <div className="acct-pager" style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'flex-end', padding: '10px 4px' }}>
      <span className="cft__label">
        {currentPage * ACCOUNTS_PAGE_SIZE + 1}–{Math.min(visibleCount, (currentPage + 1) * ACCOUNTS_PAGE_SIZE)} of {visibleCount}
      </span>
      <button type="button" className="btn" disabled={loading || currentPage === 0} onClick={() => setCurrentPage((p) => Math.max(0, p - 1))}>
        ‹ Prev
      </button>
      <button type="button" className="btn" disabled={loading || currentPage + 1 >= pageCount} onClick={() => setCurrentPage((p) => Math.min(pageCount - 1, p + 1))}>
        Next ›
      </button>
    </div>
  ) : null

  return (
    <div className={`page acct-page${section === 'busy_recon' ? ' acct-page--busy-recon' : ''}`}>
      <div className="pagehead">
        <h1>Accounts desk</h1>
        <div className="acct-pagehead-actions">
          <button type="button" className="btn" onClick={() => load()} disabled={loading}>
            {loading ? 'Loading…' : 'Refresh'}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void runBusyExport()}
            disabled={!onDeskSection || !deskLoadOk || visibleCount === 0 || !activeBusyPaymentMode || busyExporting}
            title={!onDeskSection ? 'Switch to Mechanical or Bodyshop' : !activeBusyPaymentMode ? 'Select Cash, UPI, or Card' : undefined}
          >
            {busyExporting ? 'Exporting…' : 'Busy Export'}
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => void exportExcel()}
            disabled={!onDeskSection || !deskLoadOk || visibleCount === 0 || exporting}
          >
            {exporting ? 'Exporting…' : 'Export Excel'}
          </button>
        </div>
      </div>

      {error && <div className="brx-settle-banner is-error" style={{ marginBottom: 14 }} role="alert">{error}</div>}
      {toast && (
        <div className={`brx-settle-banner ${toast.ok ? '' : 'is-error'}`} style={{ marginBottom: 14 }}>
          {toast.msg}
        </div>
      )}

      <div className="adk-tabs" role="tablist">
        {([
          [
            'mechanical',
            `Mechanical · Mark Done${
              mechLoadState === 'ok' && mechSummary
                ? ` (${mechSummary.count})`
                : mechLoadState === 'loading'
                  ? ' …'
                  : ''
            }`,
          ],
          ['bodyshop', `Bodyshop${bsSummary ? ` (${bsSummary.count})` : ''}`],
          ['payment_inbox', 'Payment Inbox'],
          ['approvals', 'Credit approvals'],
          ['ageing', 'Credit ageing'],
          ['refunds', 'Excess refunds'],
          ['audit', 'Audit log'],
          ['busy_recon', 'BUSY reconciliation'],
        ] as [Section, string][]).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={section === key}
            className={`adk-tab ${section === key ? 'is-active' : ''}`}
            onClick={() => {
              setSection(key)
              setSearch('')
              setSaFilter(ACCOUNTS_SA_FILTER_ALL)
              setMechStatusFilter('all')
              setMechDeskStatus('all')
              setMechPaymentModeFilter('all')
              setBsPaymentModeFilter('all')
            }}
          >
            {label}
            {key === 'approvals' && approvalsCount > 0 && <span className="adk-badge">{approvalsCount}</span>}
          </button>
        ))}
      </div>

      {(section === 'payment_inbox' || section === 'approvals' || section === 'ageing' || section === 'refunds' || section === 'audit') && (
        <div className="acct-section">
          {section === 'payment_inbox' && <PaymentInboxTab flash={flash} reloadKey={reloadTick} />}
          {section === 'approvals' && <CreditApprovalsTab perms={perms} flash={flash} onChanged={load} />}
          {section === 'ageing' && (
            <CreditAgeingTab
              perms={perms}
              flash={flash}
              reloadKey={reloadTick}
              onCapture={(rid, jc) => {
                const row = mechRows.find((r) => r.reception_entry_id === rid)
                void (row ? openCapture(row) : openCaptureById(rid, jc))
              }}
            />
          )}
          {section === 'refunds' && <ExcessRefundsTab flash={flash} reloadKey={reloadTick} />}
          {section === 'audit' && <AuditLogTab />}
        </div>
      )}
      {section === 'busy_recon' && perms && (
        <BusyReconciliationTab
          perms={perms}
          flash={flash}
          mechFilter={mechFilter}
          bsFilter={bsServerFilter}
          branch={busyBranchFilter}
        />
      )}
      {(section === 'mechanical' || section === 'bodyshop') && (<>
      <div className="acct-filter-strip">
        <div className="acct-filter-end">
          <div className="acct-date-range">
            <DateRangeFilter
              range={dateRange}
              onChange={setDateRange}
              label="Period:"
              includeAll
              allLabel="All"
            />
          </div>
          <div className="acct-date-range acct-sa-filter">
            <label className="cft__label" htmlFor="acct-sa-filter">
              SA:
            </label>
            <select
              id="acct-sa-filter"
              className="cft__sel acct-sa-filter__sel"
              value={activeSaFilter}
              onChange={(e) => setSaFilter(e.target.value)}
            >
              <option value={ACCOUNTS_SA_FILTER_ALL}>All SA</option>
              {(section === 'mechanical' ? saOptions.mechanical : saOptions.bodyshop).map((opt) => (
                <option key={opt.key} value={opt.key}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <div className="acct-date-range acct-sa-filter">
            <label className="cft__label" htmlFor="acct-busy-branch">
              BUSY branch:
            </label>
            <input
              id="acct-busy-branch"
              className="inp"
              style={{ maxWidth: 140 }}
              placeholder="Optional"
              value={busyBranchFilter}
              onChange={(e) => setBusyBranchFilter(e.target.value)}
            />
          </div>
          {section === 'mechanical' && (
            <div className="acct-date-range acct-sa-filter">
              <label className="cft__label" htmlFor="acct-status-filter">
                Status:
              </label>
              <select
                id="acct-status-filter"
                className="cft__sel acct-sa-filter__sel"
                value={mechDeskStatus}
                onChange={(e) => setMechDeskStatus(e.target.value as DeskStatus | 'all')}
              >
                {DESK_STATUS_FILTERS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                    {o.value !== 'all' && mechSummary
                      ? ` (${o.value === 'settled' ? mechSummary.desk.settled + mechSummary.desk.settled_round_off : mechSummary.desk[o.value]})`
                      : ''}
                  </option>
                ))}
              </select>
            </div>
          )}
          <input
            className="inp"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search JC / VRN / invoice / name"
          />
        </div>
      </div>

      {section === 'mechanical' ? (
        <div className="brx-recov-kpis acct-kpis">
          <KpiTile
            label="Mark Done"
            value={kpiCountValue(mechLoadState, mechSummary != null, mechKpis.count)}
            active={mechStatusFilter === 'all'}
            onClick={() => setMechStatusFilter('all')}
          />
          <KpiTile
            label="Pending"
            value={kpiCountValue(mechLoadState, mechSummary != null, mechKpis.pending)}
            active={mechStatusFilter === 'pending'}
            onClick={() => setMechStatusFilter('pending')}
          />
          <KpiTile
            label="Received"
            value={kpiCountValue(mechLoadState, mechSummary != null, mechKpis.received)}
            active={mechStatusFilter === 'received'}
            onClick={() => setMechStatusFilter('received')}
          />
          <KpiTile label="Billed" value={kpiMoneyValue(mechLoadState, mechSummary != null, mechKpis.billed)} />
          <KpiTile label="Customer Remaining" value={kpiMoneyValue(mechLoadState, mechSummary != null, mechKpis.remaining)} />
          <KpiTile
            label="Cash"
            value={kpiMoneyValue(mechLoadState, mechSummary != null, mechKpis.cash)}
            active={mechPaymentModeFilter === 'cash'}
            onClick={() => selectMechPaymentMode('cash')}
          />
          <KpiTile
            label="UPI"
            value={kpiMoneyValue(mechLoadState, mechSummary != null, mechKpis.upi)}
            active={mechPaymentModeFilter === 'upi'}
            onClick={() => selectMechPaymentMode('upi')}
          />
          <KpiTile
            label="Credit Card"
            value={kpiMoneyValue(mechLoadState, mechSummary != null, mechKpis.card)}
            title="Stored payment mode: card"
            active={mechPaymentModeFilter === 'card'}
            onClick={() => selectMechPaymentMode('card')}
          />
        </div>
      ) : (
        <div className="brx-recov-kpis acct-kpis">
          <KpiTile
            label="Mark Done"
            value={kpiCountValue(bsLoadState, bsSummary != null, bsKpis.billedCount)}
            active={bsFilter === 'all'}
            onClick={() => setBsFilter('all')}
          />
          <KpiTile
            label="Pending"
            value={kpiCountValue(bsLoadState, bsSummary != null, bsKpis.pending)}
            active={bsFilter === 'pending'}
            onClick={() => setBsFilter('pending')}
          />
          <KpiTile
            label="Received"
            value={kpiCountValue(bsLoadState, bsSummary != null, bsKpis.received)}
            active={bsFilter === 'received'}
            onClick={() => setBsFilter('received')}
          />
          <KpiTile label="Billed" value={kpiMoneyValue(bsLoadState, bsSummary != null, bsKpis.billed)} />
          <KpiTile
            label="Customer Remaining"
            value={kpiMoneyValue(bsLoadState, bsSummary != null, bsKpis.remaining)}
            active={bsFilter === 'remaining'}
            onClick={() => setBsFilter('remaining')}
          />
          <KpiTile
            label="Cash"
            value={kpiMoneyValue(bsLoadState, bsSummary != null, bsKpis.cash)}
            active={bsPaymentModeFilter === 'cash'}
            onClick={() => selectBsPaymentMode('cash')}
          />
          <KpiTile
            label="UPI"
            value={kpiMoneyValue(bsLoadState, bsSummary != null, bsKpis.upi)}
            active={bsPaymentModeFilter === 'upi'}
            onClick={() => selectBsPaymentMode('upi')}
          />
          <KpiTile
            label="Credit Card"
            value={kpiMoneyValue(bsLoadState, bsSummary != null, bsKpis.card)}
            title="Stored payment mode: card"
            active={bsPaymentModeFilter === 'card'}
            onClick={() => selectBsPaymentMode('card')}
          />
        </div>
      )}

      {section === 'mechanical' ? (
        <div className="brx-panel acct-table-panel">
          <div className="brx-panel-h">
            {mechStatusFilter === 'pending' && 'Mechanical · Pending'}
            {mechStatusFilter === 'received' && 'Mechanical · Received'}
            {mechStatusFilter === 'all' && 'Mechanical · Mark Done'}
            {mechPaymentModeFilter === 'cash' && ' · Cash'}
            {mechPaymentModeFilter === 'upi' && ' · UPI'}
            {mechPaymentModeFilter === 'card' && ' · Credit Card'}
          </div>
          {loading && mechRows.length === 0 ? (
            <div className="brx-settle-status">Loading Mark Done cases…</div>
          ) : mechLoadState === 'error' && mechRows.length === 0 ? (
            <div className="brx-settle-status">Cases did not load — use Refresh or check the banner above.</div>
          ) : searchedMech.length === 0 ? (
            <div className="brx-settle-status">No Mark Done mechanical cases in this view.</div>
          ) : (
            <div className="acct-table-scroll">
            <table className="brx-settle-table">
              <thead>
                <tr>
                  <th>Mark Done</th>
                  <th>JC / VRN</th>
                  <th>SA</th>
                  <th>Invoice</th>
                  <th>Billed</th>
                  <th>Received</th>
                  <th>Customer Discount</th>
                  <th>Remaining</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {searchedMech.map((r) => {
                  const st = r.status ?? null
                  const openCredit = st?.status === 'credit_requested' && st.credit_request_id ? openCredits.get(st.credit_request_id) : undefined
                  const roundOff = Number(st?.round_off ?? r.round_off_amount ?? 0)
                  const canModify = Boolean(perms?.modify || perms?.admin)
                  return (
                  <tr key={r.reception_entry_id}>
                    <td>{fmtWhen(r.invoice_done_at)}</td>
                    <td>
                      <div>{r.jc_number}</div>
                      <div style={{ color: 'var(--muted)', fontSize: 12 }}>{r.reg_number || '—'} · {r.model || '—'}</div>
                      <div style={{ color: 'var(--muted)', fontSize: 12 }}>{r.owner_name || ''}{r.service_type ? ` · ${r.service_type}` : ''}</div>
                    </td>
                    <td>
                      <div>{r.sa_display_name || r.sa_name || '—'}</div>
                      <div style={{ color: 'var(--muted)', fontSize: 12 }}>{r.branch || '—'}</div>
                    </td>
                    <td>
                      <div>{r.invoice_number || '—'}</div>
                      <div style={{ color: 'var(--muted)', fontSize: 12 }}>{fmtDate(r.invoice_date)}</div>
                      {(r.invoice_storage_path || r.invoice_drive_url) && (
                        <button
                          type="button"
                          className="linkbtn linkbtn--sm"
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginTop: 4, fontSize: 11.5 }}
                          onClick={(e) => {
                            e.stopPropagation()
                            void openMechanicalInvoiceFile(r).catch((err) => flash(err instanceof Error ? err.message : 'Could not open invoice', false))
                          }}
                          title={r.invoice_file_name || 'View invoice document'}
                        >
                          <span>👁</span> View Doc
                        </button>
                      )}
                    </td>
                    <td>{inr(r.billed_amount)}</td>
                    <td>{inr(st?.received ?? r.received_actual ?? r.amount_received)}</td>
                    <td>{inr(st?.customer_discount ?? r.customer_discount_amount ?? 0)}</td>
                    <td className="adk-remaining">
                      {(() => {
                        const rem = st
                          ? remainingAfterRoundOff(st)
                          : r.billed_amount == null
                            ? r.remaining_amount
                            : Math.round((Number(r.billed_amount) - Number(r.received_actual ?? r.amount_received ?? 0)) * 100) / 100
                        return (
                          <span style={rem != null && rem < 0 ? { color: 'var(--danger, #dc2626)', fontWeight: 600 } : undefined}>
                            {inr(rem)}
                          </span>
                        )
                      })()}
                      {roundOff > 0 && <small>{inr(roundOff)} round-off</small>}
                    </td>
                    <td className="acct-pending-remark">
                      <div style={{ marginBottom: 6 }}>
                        <StatusChip status={st?.status ?? r.desk_status} creditExpectedDate={st?.credit_expected_date} />
                        {st && st.billed === 0 && st.status !== 'no_charge' && (
                          <div className="adk-muted" style={{ marginTop: 3 }}>₹0 bill: SA must pick a No-charge reason</div>
                        )}
                        {openCredit && openCredit.can_decide && (
                          <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                            <button type="button" className="btn btn--sm btn--primary" onClick={() => setCreditDecision({ row: openCredit, kind: 'approve' })}>
                              Approve credit
                            </button>
                            <button type="button" className="btn btn--sm" onClick={() => setCreditDecision({ row: openCredit, kind: 'reject' })}>
                              Reject
                            </button>
                          </div>
                        )}
                        {openCredit && !openCredit.can_decide && openCredit.cannot_decide_reason && (
                          <div className="adk-muted" style={{ marginTop: 3 }}>Can’t approve: {openCredit.cannot_decide_reason}</div>
                        )}
                      </div>
                      {isMechanicalPendingRemarkEditable(r) ? (
                        <div className="acct-pending-remark__edit">
                          <input
                            className="inp"
                            value={pendingRemarkDraftValue(r)}
                            maxLength={240}
                            placeholder="Why still pending?"
                            aria-label={`Pending remark for ${r.jc_number}`}
                            disabled={savingPendingRemarkId === r.reception_entry_id}
                            onChange={(e) => {
                              const value = e.target.value
                              setPendingRemarkDrafts((prev) => ({ ...prev, [r.reception_entry_id]: value }))
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault()
                                void savePendingRemark(r)
                              }
                            }}
                          />
                          <button
                            type="button"
                            className="btn btn--sm btn--primary"
                            disabled={
                              savingPendingRemarkId === r.reception_entry_id
                              || pendingRemarkDraftValue(r).trim() === mechanicalPendingRemark(r)
                            }
                            onClick={() => void savePendingRemark(r)}
                          >
                            {savingPendingRemarkId === r.reception_entry_id ? '…' : 'Save'}
                          </button>
                        </div>
                      ) : (
                        <span className="acct-pending-remark__ro" title={mechanicalPendingRemark(r) || undefined}>
                          {mechanicalPendingRemark(r) || '—'}
                        </span>
                      )}
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button type="button" className="btn btn--sm btn--primary" onClick={() => void openCapture(r)}>
                          {canModify && (st?.can_capture || st?.billed == null) && !['settled', 'settled_round_off'].includes(st?.status ?? '') ? 'Capture' : 'View'}
                        </button>
                        <button
                          type="button"
                          className="btn btn--sm"
                          disabled={!st?.can_receipt}
                          title={st?.can_receipt ? 'Print consolidated customer payment receipt (PDF)' : 'Available once settled with money received'}
                          onClick={() => void onMechanicalReceiptClick(r)}
                        >
                          Receipt
                        </button>
                        {st?.can_reprint && st.gatepass_id ? (
                          <button
                            type="button"
                            className="btn btn--sm"
                            disabled={!canModify || reprintingId === st.gatepass_id}
                            title={`Reprint ${st.gp_number ?? 'gatepass'} (prints as DUPLICATE)`}
                            onClick={() => void reprintGatepass(st.gatepass_id as number)}
                          >
                            🖨️ Reprint
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn--sm btn--primary"
                            disabled={!canModify || !st?.can_gatepass}
                            title={st?.can_gatepass ? 'Issue the gatepass and print copy 1' : gatepassBlockedReason(st)}
                            onClick={() => printMechGatepass(r, st)}
                          >
                            Gatepass
                          </button>
                        )}
                        {canModify && st?.can_request_credit && (
                          <button type="button" className="btn btn--sm" onClick={() => setCreditTarget({ status: st, jc: r.jc_number, amount: Number(st.gap ?? 0) })}>
                            Request credit
                          </button>
                        )}
                        <button type="button" className="linkbtn linkbtn--sm" onClick={() => setHistoryRow({ id: r.reception_entry_id, jc: r.jc_number })}>
                          History
                        </button>
                      </div>
                      {st?.gp_number && <div className="adk-muted" style={{ marginTop: 4 }}>{st.gp_number}</div>}
                    </td>
                  </tr>
                )})}
              </tbody>
            </table>
            </div>
          )}
          {pager}
        </div>
      ) : (
        <div className="brx-panel acct-table-panel">
          <div className="brx-panel-h">
            {bsFilter === 'remaining' && 'Bodyshop · Customer remaining'}
            {bsFilter === 'all' && 'Bodyshop · Mark Done'}
            {bsFilter === 'received' && 'Bodyshop · Received'}
            {bsFilter === 'pending' && 'Bodyshop · Pending'}
            {bsPaymentModeFilter === 'cash' && ' · Cash'}
            {bsPaymentModeFilter === 'upi' && ' · UPI'}
            {bsPaymentModeFilter === 'card' && ' · Credit Card'}
          </div>
          {loading && bsRows.length === 0 ? (
            <div className="brx-settle-status">Loading billed bodyshop cases…</div>
          ) : bsLoadState === 'error' && bsRows.length === 0 ? (
            <div className="brx-settle-status">Cases did not load — use Refresh or check the banner above.</div>
          ) : searchedBs.length === 0 ? (
            <div className="brx-settle-status">No billed bodyshop cases in this view.</div>
          ) : (
            <div className="acct-table-scroll">
            <table className="brx-settle-table">
              <thead>
                <tr>
                  <th>JC / VRN</th>
                  <th>SA / Branch</th>
                  <th>Customer</th>
                  <th>Invoice</th>
                  <th>Billed</th>
                  <th>DO Amount</th>
                  <th>DO Remaining</th>
                  <th>Customer Remaining</th>
                  <th>Customer Discount</th>
                  <th>Customer Received</th>
                  <th>Outstanding</th>
                  <th>Overall Status</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {searchedBs.map((r) => {
                  const insurerLabel = bodyshopInsurerLabelForRow(r)
                  const customerReceiptLines = bodyshopCustomerReceiptLinesForCase(bsPayLines, r.repair_card_id)
                  const canPrintCustomerReceipt = isBodyshopConsolidatedCustomerReceiptEligible(r, customerReceiptLines)
                  return (
                  <tr key={r.repair_card_id}>
                    <td>
                      <div>{r.job_card_no}</div>
                      <div style={{ color: 'var(--muted)', fontSize: 12 }}>{r.reg_number || '—'}</div>
                    </td>
                    <td>
                      <div>{bodyshopAccountsSaLabel(r) || '—'}</div>
                      <div style={{ color: 'var(--muted)', fontSize: 12 }}>{r.branch || '—'}</div>
                    </td>
                    <td>
                      <div style={{ fontWeight: 600 }}>{r.customer_name || '—'}</div>
                    </td>
                    <td>
                      {insurerLabel ? (
                        <div style={{ fontWeight: 600, marginBottom: 2 }}>{insurerLabel}</div>
                      ) : null}
                      <div>{r.invoice_number || '—'}</div>
                      <div style={{ color: 'var(--muted)', fontSize: 12 }}>{fmtDate(r.invoice_date)}</div>
                    </td>
                    <td>{inr(r.invoice_amount ?? r.billed_amount)}</td>
                    <td>{inr(r.do_amount)}</td>
                    <td>{inr(r.insurance_due_amount)}</td>
                    <td>{inr(r.customer_remaining_amount)}</td>
                    <td>{inr(r.customer_discount_amount ?? 0)}</td>
                    <td style={Number(r.customer_posted_amount) > 0 ? { fontWeight: 600 } : undefined}>
                      {inr(r.customer_posted_amount ?? 0)}
                    </td>
                    <td title={`Operational net ${inr(bodyshopOutstanding(r))}`}>
                      {inr(accountsBodyshopGrossArOutstanding(r, bsPayLines))}
                    </td>
                    <td>
                      <span className={`brx-settle-pill is-${bodyshopOverallStatus(r)}`}>
                        {settlementStatusLabel(r.derived_payment_status)}
                      </span>
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button type="button" className="btn btn--sm btn--primary" onClick={() => openPost(r)}>
                          Post Payment
                        </button>
                        <button
                          type="button"
                          className="btn btn--sm"
                          disabled={!canPrintCustomerReceipt}
                          title={
                            canPrintCustomerReceipt
                              ? 'Print consolidated customer payment receipt (PDF)'
                              : isCustomerPaymentClosed(r)
                                ? 'No customer payment lines to receipt'
                                : 'Available after customer payment is fully received'
                          }
                          onClick={() => onBodyshopReceiptClick(r)}
                        >
                          Receipt
                        </button>
                        <button
                          type="button"
                          className="btn btn--sm"
                          disabled={!isCustomerPaymentClosed(r)}
                          title={isCustomerPaymentClosed(r) ? 'Print gatepass copy' : 'Available after customer payment is completed'}
                          onClick={() => openBodyshopGatepass(r, bodyshopInsurerLabelForRow(r))}
                        >
                          🖨️ Print
                        </button>
                        <button
                          type="button"
                          className="btn btn--sm btn--primary"
                          disabled={!isCustomerPaymentClosed(r)}
                          title={isCustomerPaymentClosed(r) ? 'Create and release gatepass to customer' : 'Available after customer payment is completed'}
                          onClick={() => printGatepass(r)}
                        >
                          Create Gatepass
                        </button>
                      </div>
                    </td>
                  </tr>
                  )
                })}
              </tbody>
            </table>
            </div>
          )}
          {pager}
        </div>
      )}
      </>)}

      {editRow && (() => {
        const isInvoiceLocked = Boolean((editRow.invoice_number && editRow.billed_amount != null) || modalLines.length > 0)
        const isFieldDisabled = !isAdmin && isInvoiceLocked
        const closeModal = () => { setEditRow(null); setModalStatus(null); setModalLines([]) }
        return (
          <Portal>
          <div className="modal-back" role="presentation" onClick={closeModal}>
            <div className="modal modal--xl" role="dialog" aria-modal="true" aria-label="Capture payment" onClick={(e) => e.stopPropagation()}>
              <div className="modal__head">
                <h3 style={{ wordBreak: 'break-word' }}>{editRow.invoice_number ? 'Capture payment' : 'Capture invoice'} · {editRow.jc_number}</h3>
                <button type="button" className="modal__x" onClick={closeModal} aria-label="Close">×</button>
              </div>
              <div className="modal__body">
                <p style={{ margin: '0 0 16px', color: 'var(--muted)', fontSize: 13 }}>
                  {editRow.reg_number || '—'} · {editRow.service_type || '—'} · Mark Done {fmtWhen(editRow.invoice_done_at)}
                </p>

                <div className="acct-modal-section">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
                    <p className="acct-modal-kicker" style={{ margin: 0 }}>
                      Invoice details
                    </p>
                    {isAdmin ? (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 700, color: '#1e40af', background: '#dbeafe', border: '1px solid #bfdbfe', padding: '2px 8px', borderRadius: 999 }}>
                        <span>👑</span> Admin (Editable)
                      </span>
                    ) : isInvoiceLocked ? (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 700, color: '#166534', background: '#dcfce7', border: '1px solid #bbf7d0', padding: '2px 8px', borderRadius: 999 }}>
                        <span>🔒</span> Locked (Editable once)
                      </span>
                    ) : (
                      <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                        Enter details once & save
                      </span>
                    )}
                  </div>

                  <div className="brx-form-grid-2">
                    <label className="brx-field">
                      <span className="brx-field-label">Invoice number</span>
                      <input
                        className="inp"
                        value={invoiceNumber}
                        disabled={isFieldDisabled}
                        placeholder="e.g. INV-1002"
                        onChange={(e) => setInvoiceNumber(e.target.value)}
                        style={isFieldDisabled ? { background: 'var(--canvas)', cursor: 'not-allowed', opacity: 0.85 } : undefined}
                      />
                    </label>
                    <label className="brx-field">
                      <span className="brx-field-label">Invoice date</span>
                      <input
                        className="inp"
                        type="date"
                        value={invoiceDate}
                        disabled={isFieldDisabled}
                        onChange={(e) => setInvoiceDate(e.target.value)}
                        style={isFieldDisabled ? { background: 'var(--canvas)', cursor: 'not-allowed', opacity: 0.85 } : undefined}
                      />
                    </label>
                    <label className="brx-field">
                      <span className="brx-field-label">Invoice / Billed Amount (₹)</span>
                      <input
                        className="inp"
                        type="number"
                        value={billedAmount}
                        disabled={isFieldDisabled}
                        placeholder="e.g. 2500"
                        onChange={(e) => setBilledAmount(e.target.value)}
                        style={isFieldDisabled ? { background: 'var(--canvas)', cursor: 'not-allowed', opacity: 0.85 } : undefined}
                      />
                    </label>
                    <label className="brx-field">
                      <span className="brx-field-label">Invoice file</span>
                      {editRow.invoice_storage_path || editRow.invoice_drive_url ? (
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                          <button
                            type="button"
                            className="btn btn--sm btn--primary"
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
                            onClick={() => void openMechanicalInvoiceFile(editRow).catch((e) => flash(e instanceof Error ? e.message : 'Could not open invoice', false))}
                            title={editRow.invoice_file_name || 'View uploaded invoice document'}
                          >
                            <span>👁</span> View Document
                          </button>
                          {(!isInvoiceLocked || isAdmin) && (
                            <label className="btn btn--sm" style={{ cursor: uploadingInvoice || deletingInvoice ? 'wait' : 'pointer' }}>
                              {uploadingInvoice ? 'Uploading…' : 'Replace'}
                              <input
                                type="file"
                                accept="application/pdf,image/*"
                                hidden
                                disabled={uploadingInvoice || deletingInvoice}
                                onChange={(e) => {
                                  const file = e.target.files?.[0]
                                  e.target.value = ''
                                  if (file) void uploadMechanicalInvoice(file)
                                }}
                              />
                            </label>
                          )}
                          {isAdmin && (
                            <button
                              type="button"
                              className="btn btn--sm"
                              style={{ color: '#b91c1c', borderColor: '#fca5a5', background: '#fff5f5' }}
                              disabled={uploadingInvoice || deletingInvoice}
                              onClick={() => void removeMechanicalInvoice()}
                              title="Admin only: Delete uploaded invoice document"
                            >
                              {deletingInvoice ? 'Deleting…' : '🗑 Delete (Admin)'}
                            </button>
                          )}
                        </div>
                      ) : (!isInvoiceLocked || isAdmin) ? (
                        <label className="btn btn--sm" style={{ cursor: uploadingInvoice ? 'wait' : 'pointer', width: 'fit-content' }}>
                          {uploadingInvoice ? 'Uploading…' : 'Upload invoice'}
                          <input
                            type="file"
                            accept="application/pdf,image/*"
                            hidden
                            disabled={uploadingInvoice}
                            onChange={(e) => {
                              const file = e.target.files?.[0]
                              e.target.value = ''
                              if (file) void uploadMechanicalInvoice(file)
                            }}
                          />
                        </label>
                      ) : (
                        <div style={{ fontSize: 12.5, color: 'var(--muted)', padding: '6px 0' }}>
                          No document uploaded
                        </div>
                      )}
                    </label>
                  </div>

                  {(!isInvoiceLocked || isAdmin) && (
                    <div style={{ marginTop: 14, display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
                      <button
                        type="button"
                        className="btn btn--primary"
                        disabled={saving || !invoiceNumber.trim() || !billedAmount.trim()}
                        onClick={() => void saveCapture()}
                      >
                        {saving ? 'Saving…' : (isInvoiceLocked ? 'Update invoice (Admin)' : 'Save invoice (Lock details)')}
                      </button>
                      {loadingDms ? (
                        <span style={{ color: 'var(--muted)', fontSize: 13 }}>Looking up DMS…</span>
                      ) : dmsLookup?.unique ? (
                        <button type="button" className="btn btn--sm" onClick={applyDmsToForm}>
                          Fetch from DMS
                          {dmsLookup.invoice_number ? ` · ${dmsLookup.invoice_number}` : ''}
                          {dmsLookup.total_invoice_amount != null ? ` · ${inr(dmsLookup.total_invoice_amount)}` : ''}
                        </button>
                      ) : (
                        <span style={{ color: 'var(--muted)', fontSize: 13 }}>No unique DMS invoice</span>
                      )}
                    </div>
                  )}
                </div>

                <div className="acct-modal-section">
                  <p className="acct-modal-kicker">Payments</p>
                  {modalStatus ? (
                    <CapturePanel
                      key={modalStatus.reception_entry_id}
                      status={modalStatus}
                      lines={modalLines}
                      perms={perms}
                      flash={flash}
                      onSaved={afterProcessWrite}
                      onRequestCredit={(amount) => setCreditTarget({ status: modalStatus, jc: editRow.jc_number, amount })}
                    />
                  ) : (
                    <div className="brx-settle-status">Loading payments…</div>
                  )}
                  {modalStatus && editRow && (
                    <CustomerDiscountPanel
                      source="mechanical"
                      sourceId={editRow.reception_entry_id}
                      originalPayable={modalStatus.billed}
                      received={Number(modalStatus.received ?? 0)}
                      roundOff={Number(modalStatus.round_off ?? 0)}
                      discountFromStatus={Number(modalStatus.customer_discount ?? 0)}
                      remaining={owedAfterRoundOff(modalStatus)}
                      paymentStatusLabel={
                        modalStatus.status === 'settled' || modalStatus.status === 'settled_round_off'
                          ? 'Paid / Received'
                          : DESK_STATUS_LABEL[modalStatus.status] ?? editRow.payment_status ?? 'Pending'
                      }
                      canModify={Boolean(perms?.modify || perms?.admin)}
                      flash={flash}
                      onUpdated={() => void refreshModal(editRow.reception_entry_id).then(() => load())}
                    />
                  )}
                  {modalStatus && (modalStatus.can_gatepass || (modalStatus.can_reprint && modalStatus.gatepass_id)) && (
                    <div className="acct-gp-ready" style={{ marginTop: 12 }}>
                      <span>
                        {modalStatus.can_reprint
                          ? `Gatepass ${modalStatus.gp_number ?? ''} issued. Reprints are stamped DUPLICATE.`
                          : `Ready for gatepass · ${DESK_STATUS_LABEL[modalStatus.status]}`}
                      </span>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        {modalStatus.can_reprint && modalStatus.gatepass_id ? (
                          <button
                            type="button"
                            className="btn"
                            disabled={reprintingId === modalStatus.gatepass_id || !(perms?.modify || perms?.admin)}
                            onClick={() => void reprintGatepass(modalStatus.gatepass_id as number)}
                          >
                            🖨️ Reprint gatepass
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn--primary"
                            disabled={!(perms?.modify || perms?.admin)}
                            onClick={() => printMechGatepass(editRow, modalStatus)}
                          >
                            Issue gatepass
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
                <button type="button" className="linkbtn linkbtn--sm" onClick={() => setHistoryRow({ id: editRow.reception_entry_id, jc: editRow.jc_number })}>
                  View history for this job card
                </button>
              </div>
              <div className="modal__foot">
                <button type="button" className="btn" onClick={closeModal}>Close</button>
              </div>
            </div>
          </div>
          </Portal>
        )
      })()}

      {postRow && postCard && (
        <div className="modal-back" role="presentation" onClick={() => { setPostRow(null); setPostCard(null); load() }}>
          <div className="modal modal--xl" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <div className="modal__head">
              <h3>Stage 17 · Settlement Receipt · {postRow.job_card_no}</h3>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                {isCustomerPaymentClosed({
                  customer_payment_status: postCard.customer_payment_status,
                  customer_settlement_kind: postCard.customer_settlement_kind,
                }) && (
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn--sm"
                      onClick={() => {
                        const gateRow = {
                          ...postRow,
                          customer_payment_status: postCard.customer_payment_status,
                          customer_settlement_kind: postCard.customer_settlement_kind,
                          do_amount: postCard.do_amount ?? postRow.do_amount,
                        }
                        openBodyshopGatepass(gateRow, bodyshopInsurerLabelForRow(gateRow))
                      }}
                    >
                      🖨️ Print Gatepass
                    </button>
                    <button
                      type="button"
                      className="btn btn--sm btn--primary"
                      onClick={() => printGatepass({
                        ...postRow,
                        customer_payment_status: postCard.customer_payment_status,
                        customer_settlement_kind: postCard.customer_settlement_kind,
                        do_amount: postCard.do_amount ?? postRow.do_amount,
                      })}
                    >
                      Create Gatepass
                    </button>
                  </div>
                )}
                <button type="button" className="modal__x" onClick={() => { setPostRow(null); setPostCard(null); load() }} aria-label="Close">×</button>
              </div>
            </div>
            <div className="modal__body">
              <p style={{ margin: '0 0 12px', color: 'var(--muted)' }}>
                {postRow.reg_number || '—'} · {postRow.customer_name || '—'}
              </p>
              <BodyshopSettlementPanel
                card={postCard}
                onCardChange={setPostCard}
                toast={flash}
                variant="accounts_receipt"
                accountsCanModify={Boolean(perms?.modify || perms?.admin)}
              />
            </div>
            <div className="modal__foot">
              <button type="button" className="btn" onClick={() => { setPostRow(null); setPostCard(null); load() }}>Close</button>
            </div>
          </div>
        </div>
      )}

      {gatepassConfirmTarget && (
        <Portal>
        <div className="modal-back" role="presentation" onClick={() => setGatepassConfirmTarget(null)}>
          <div
            className="modal modal--sm"
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: 480, borderRadius: 16, overflow: 'hidden' }}
          >
            <div
              className="modal__head"
              style={{
                background: 'linear-gradient(135deg, #0f172a 0%, #1e1b4b 100%)',
                color: 'white',
                padding: '16px 20px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 22 }}>🚗</span>
                <div>
                  <h3 style={{ margin: 0, color: 'white', fontSize: 16, fontWeight: 800 }}>
                    Issue Customer Gate Pass?
                  </h3>
                  <p style={{ margin: 0, fontSize: 11.5, color: '#cbd5e1' }}>
                    Confirm release of official vehicle departure pass
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="modal__x"
                style={{ color: 'white', opacity: 0.8 }}
                onClick={() => setGatepassConfirmTarget(null)}
                aria-label="Close"
              >
                ×
              </button>
            </div>

            <div className="modal__body" style={{ padding: '20px' }}>
              <div
                style={{
                  background: '#f8fafc',
                  border: '1px solid #e2e8f0',
                  borderRadius: 12,
                  padding: '14px',
                  marginBottom: '16px',
                  fontSize: '13px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: 'var(--muted)' }}>Vehicle Reg:</span>
                  <strong className="mono" style={{ fontSize: '14px', color: '#0369a1' }}>
                    {gatepassConfirmTarget.mechRow?.reg_number || gatepassConfirmTarget.bsRow?.reg_number}
                  </strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: 'var(--muted)' }}>Customer Name:</span>
                  <strong>
                    {gatepassConfirmTarget.mechRow?.owner_name || gatepassConfirmTarget.bsRow?.customer_name || 'Customer'}
                  </strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: 'var(--muted)' }}>Job Card:</span>
                  <span className="mono font-bold">
                    {gatepassConfirmTarget.mechRow?.jc_number || gatepassConfirmTarget.bsRow?.job_card_no}
                  </span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: 'var(--muted)' }}>Billed / received</span>
                  <span className="mono font-bold">
                    {gatepassConfirmTarget.type === 'mechanical'
                      ? `${inr(gatepassConfirmTarget.mechRow?.billed_amount)} / ${inr(gatepassConfirmTarget.mechRow?.status?.received ?? gatepassConfirmTarget.mechRow?.amount_received)}`
                      : inr(gatepassConfirmTarget.bsRow?.billed_amount)}
                  </span>
                </div>
                {gatepassConfirmTarget.type === 'mechanical' && gatepassConfirmTarget.mechRow?.status && (
                  <>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ color: 'var(--muted)' }}>Remaining</span>
                      <strong>
                        {inr(owedAfterRoundOff(gatepassConfirmTarget.mechRow.status))}
                        {Number(gatepassConfirmTarget.mechRow.status.round_off) > 0 && ` (${inr(gatepassConfirmTarget.mechRow.status.round_off)} round-off)`}
                      </strong>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ color: 'var(--muted)' }}>Released because</span>
                      <strong style={{ color: '#15803d', textAlign: 'right', maxWidth: '60%' }}>
                        {DESK_STATUS_LABEL[gatepassConfirmTarget.mechRow.status.status]}
                        {gatepassConfirmTarget.mechRow.status.status === 'on_credit' && gatepassConfirmTarget.mechRow.status.credit_expected_date
                          ? ` · due ${fmtDate(gatepassConfirmTarget.mechRow.status.credit_expected_date)}`
                          : ''}
                      </strong>
                    </div>
                  </>
                )}
                {gatepassConfirmTarget.type === 'bodyshop' && (
                  <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span style={{ color: 'var(--muted)' }}>Settled Amount:</span>
                    <span className="mono font-bold text-emerald-700" style={{ color: '#15803d', fontWeight: 800 }}>
                      {inr(gatepassConfirmTarget.bsRow?.billed_amount)}
                    </span>
                  </div>
                )}
              </div>

              <div
                style={{
                  background: '#ecfdf5',
                  border: '1px solid #a7f3d0',
                  borderRadius: 10,
                  padding: '10px 12px',
                  fontSize: '12px',
                  color: '#065f46',
                  lineHeight: 1.4,
                  marginBottom: '16px',
                }}
              >
                <strong>📢 Confirmation Notice:</strong>
                <div style={{ marginTop: 2 }}>
                  Are you sure you want to release this Gate Pass? Once confirmed, the Gate Pass will be <strong>instantly unlocked and downloadable</strong> in the Customer App.
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setGatepassConfirmTarget(null)}
                  disabled={issuingGatepass}
                >
                  Cancel
                </button>
                {/* Mechanical gatepasses are numbered and printed by the server on issue (copy 1); reprints come from the row. */}
                {gatepassConfirmTarget.type === 'bodyshop' && gatepassConfirmTarget.bsRow && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      const row = gatepassConfirmTarget.bsRow as AccountsBodyshopCase
                      openBodyshopGatepass(row, bodyshopInsurerLabelForRow(row))
                    }}
                    disabled={issuingGatepass}
                  >
                    🖨️ Print Copy
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn--primary"
                  style={{ background: '#16a34a', borderColor: '#15803d' }}
                  onClick={() => void handleConfirmIssueGatepass()}
                  disabled={issuingGatepass}
                >
                  {issuingGatepass ? 'Issuing…' : '✅ Confirm & Release Gate Pass'}
                </button>
              </div>
            </div>
          </div>
        </div>
        </Portal>
      )}
      {creditTarget && (
        <CreditRequestModal
          status={creditTarget.status}
          jcLabel={creditTarget.jc}
          initialAmount={creditTarget.amount}
          onClose={() => setCreditTarget(null)}
          onSaved={(st, needsSenior) => {
            setCreditTarget(null)
            flash(needsSenior ? 'Credit requested. It needs a senior manager to approve.' : 'Credit requested. Waiting for approval.')
            afterProcessWrite(st)
          }}
        />
      )}

      {creditDecision && (
        <CreditDecisionModal
          row={creditDecision.row}
          kind={creditDecision.kind}
          flash={flash}
          onClose={() => setCreditDecision(null)}
          onSaved={() => {
            setCreditDecision(null)
            load()
          }}
        />
      )}

      {historyRow && (
        <Portal>
        <div className="modal-back" role="presentation" onClick={() => setHistoryRow(null)}>
          <div className="modal modal--xl" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <div className="modal__head">
              <h3>History · {historyRow.jc}</h3>
              <button type="button" className="modal__x" aria-label="Close" onClick={() => setHistoryRow(null)}>
                ×
              </button>
            </div>
            <div className="modal__body">
              <AuditLogTab receptionEntryId={historyRow.id} />
            </div>
          </div>
        </div>
        </Portal>
      )}
    </div>
  )
}
