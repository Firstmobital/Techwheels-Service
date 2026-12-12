import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as XLSX from 'xlsx'
import { BodyshopSettlementPanel } from '../components/BodyshopSettlementPanel'
import DateRangeFilter, { getRange, type DateRange } from '../components/DateRangeFilter'
import {
  ACCOUNTS_PAYMENT_MODES,
  addAccountsMechanicalPayment,
  deleteAccountsMechanicalPayment,
  updateAccountsMechanicalPayment,
  buildBodyshopBusyPaymentExportRows,
  bodyshopAccountsInsurerLabel,
  buildMechanicalAccountsExportRows,
  buildMechanicalBusyPaymentExportRows,
  BUSY_PAYMENT_EXPORT_HEADERS,
  isBusyPaymentExportBlocked,
  uniqueDmsInvoiceDateByJc,
  mechanicalExportJcNumbers,
  mechanicalExportRegNumbers,
  deleteAccountsMechanicalInvoiceFile,
  isCustomerPaymentClosed,
  isMechanicalGatepassEligible,
  isMechanicalKeepOnCreditValid,
  isMechanicalPaymentClosed,
  isMechanicalPendingRemarkEditable,
  mechanicalPendingRemark,
  setAccountsMechanicalPendingRemark,
  listAccountsMechanicalPayments,
  lookupAccountsMechanicalDmsInvoice,
  mechanicalGatepassEligibility,
  mechanicalGatepassReasonDetail,
  mechanicalGatepassReasonLabel,
  mechanicalInvoiceAmountPrefill,
  asiaKolkataTodayDate,
  mechanicalActualReceivedAmountByCase,
  mechanicalInvoiceDateInputValue,
  mechanicalPaymentReceivedDate,
  mechanicalPaymentVoucherEditWarning,
  mechanicalRemaining,
  mechanicalExportInvoiceNumbers,
  openBodyshopGatepass,
  openMechanicalGatepass,
  openMechanicalInvoiceFile,
  paymentModeLabel,
  setAccountsMechanicalKeepOnCredit,
  canAccountsMechanicalKeepOnCredit,
  issueMechanicalAccountsGatePass,
  settlementCardFromAccountsRow,
  accountsBodyshopGrossArOutstanding,
  upsertAccountsMechanicalInvoice,
  type AccountsBodyshopCase,
  type AccountsBodyshopPaymentLine,
  type AccountsMechanicalCase,
  type AccountsMechanicalPayment,
  type AccountsPaymentMode,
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
  isMechanicalConsolidatedCustomerReceiptEligible,
  mechanicalCustomerReceiptLinesForCase,
  resolveMechanicalReceiptBusyPartyName,
} from '../lib/accounts/mechanicalCustomerReceipt'
import { openMechanicalCustomerReceiptPrint } from '../lib/accounts/mechanicalCustomerReceiptPrint'
import { uploadServiceAdvisorInvoice } from '../lib/api/reception'
import { supabase } from '../lib/supabase'
import type { RepairCard } from '../lib/api/bodyshopRepair'
import { settlementStatusLabel } from '../lib/api/bodyshopSettlement'
import { issueAccountsGatePass, rememberIssuedGatePass } from '../lib/gatepass'
import {
  buildBusyPartyNameByInvoice,
  buildBusyPartyNameByJobCard,
  buildBusyPartyNameByVehicleRegistration,
  dedupeBusyLabourRows,
  fetchBusyLabourRowsByInvoiceNumbers,
  fetchBusyLabourRowsByJobCardNumbers,
  fetchBusyLabourRowsByVehicleRegistrationNumbers,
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

type Section = 'mechanical' | 'bodyshop'
type BodyshopFilter = 'remaining' | 'all' | 'received' | 'pending'

const ACCOUNTS_SA_FILTER_ALL = 'all'

function bodyshopAccountsSaLabel(row: Pick<AccountsBodyshopCase, 'sa_name'>): string {
  return String(row.sa_name ?? '').trim()
}

type MechanicalPaymentDraft = {
  key: string
  amount: string
  paymentMode: AccountsPaymentMode
  paymentReceivedDate: string
  paymentReference: string
  paymentRemark: string
}

type MechanicalReceiptEdit = {
  paymentLineId: number
  amount: string
  paymentMode: AccountsPaymentMode
  paymentReceivedDate: string
  paymentReference: string
  paymentRemark: string
  voucherNo: string | null
}

let paymentDraftSeq = 0

function emptyMechanicalPaymentDraft(): MechanicalPaymentDraft {
  paymentDraftSeq += 1
  return {
    key: `pay-${paymentDraftSeq}`,
    amount: '',
    paymentMode: 'cash',
    paymentReceivedDate: asiaKolkataTodayDate(),
    paymentReference: '',
    paymentRemark: '',
  }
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

function kindLabel(kind: string | null | undefined) {
  const v = String(kind ?? '').toLowerCase()
  if (v === 'refund') return 'Refund'
  if (v === 'none') return 'Settled'
  if (v === 'due') return 'Due'
  return '—'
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
  const [paymentDrafts, setPaymentDrafts] = useState<MechanicalPaymentDraft[]>(() => [emptyMechanicalPaymentDraft()])
  const [payLines, setPayLines] = useState<AccountsMechanicalPayment[]>([])
  const [saving, setSaving] = useState(false)
  const [postingPay, setPostingPay] = useState(false)
  const [uploadingInvoice, setUploadingInvoice] = useState(false)
  const [deletingInvoice, setDeletingInvoice] = useState(false)
  const [payError, setPayError] = useState<string | null>(null)
  const [receiptEdit, setReceiptEdit] = useState<MechanicalReceiptEdit | null>(null)
  const [savingReceiptEdit, setSavingReceiptEdit] = useState(false)
  const [receiptEditError, setReceiptEditError] = useState<string | null>(null)
  const [receiptDeleteTarget, setReceiptDeleteTarget] = useState<AccountsMechanicalPayment | null>(null)
  const [deletingReceipt, setDeletingReceipt] = useState(false)
  const [receiptDeleteError, setReceiptDeleteError] = useState<string | null>(null)
  const [dmsLookup, setDmsLookup] = useState<MechanicalDmsInvoiceLookup | null>(null)
  const [loadingDms, setLoadingDms] = useState(false)
  const [isAdmin, setIsAdmin] = useState(false)
  const [canKeepOnCredit, setCanKeepOnCredit] = useState(false)
  const [savingKeepOnCredit, setSavingKeepOnCredit] = useState(false)
  const [keepOnCreditDraft, setKeepOnCreditDraft] = useState(false)
  const [keepOnCreditReasonDraft, setKeepOnCreditReasonDraft] = useState('')
  const [postRow, setPostRow] = useState<AccountsBodyshopCase | null>(null)
  const [postCard, setPostCard] = useState<RepairCard | null>(null)
  const [gatepassConfirmTarget, setGatepassConfirmTarget] = useState<{
    type: 'mechanical' | 'bodyshop'
    mechRow?: AccountsMechanicalCase
    bsRow?: AccountsBodyshopCase
  } | null>(null)
  const [issuingGatepass, setIssuingGatepass] = useState(false)
  const [exporting, setExporting] = useState(false)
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
  }), [dateRange, mechStatusFilter, mechPaymentModeFilter, activeSaFilter, debouncedSearch])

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
    void Promise.all([listMechanicalCasesPage(mechFilter, mechPage), getMechanicalSummary(mechFilter)])
      .then(([page, summary]) => {
        if (req !== mechReq.current) return
        setMechRows(page.rows)
        setMechPayLines(page.lines)
        setMechTotal(page.total)
        setMechSummary(summary)
        if (!firstPaintMarked.current) {
          firstPaintMarked.current = true
          perfMark('accounts-first-data', `${page.rows.length}/${page.total} rows`)
        }
      })
      .catch((e) => {
        if (req === mechReq.current) setError(e instanceof Error ? e.message : 'Failed to load Accounts')
      })
      .finally(() => {
        if (req === mechReq.current) setLoading(false)
      })
  }, [section, mechFilter, mechPage, reloadTick])

  // Bodyshop data (and its insurer maps) load only once the Bodyshop tab is opened.
  useEffect(() => {
    if (section === 'bodyshop') setBodyshopOpened(true)
  }, [section])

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
    void Promise.all([listBodyshopCasesPage(bsServerFilter, bsPage), getBodyshopSummary(bsServerFilter)])
      .then(([page, summary]) => {
        if (req !== bsReq.current) return
        setBsRows(page.rows)
        setBsPayLines(page.lines)
        setBsTotal(page.total)
        setBsSummary(summary)
      })
      .catch((e) => {
        if (req === bsReq.current) setError(e instanceof Error ? e.message : 'Failed to load Accounts')
      })
      .finally(() => {
        if (req === bsReq.current) setLoading(false)
      })
  }, [section, bsServerFilter, bsPage, reloadTick])

  /** Re-read the current page and tiles (after a save, or the Refresh button). */
  function load() {
    setReloadTick((t) => t + 1)
  }

  useEffect(() => {
    void getAccountsSaOptions().then(setSaOptions).catch(() => {})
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
        try {
          setCanKeepOnCredit(await canAccountsMechanicalKeepOnCredit())
        } catch {
          setCanKeepOnCredit(false)
        }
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

  const mechReceivedByCase = useMemo(
    () => mechanicalActualReceivedAmountByCase(mechPayLines),
    [mechPayLines],
  )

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
    setPaymentDrafts([emptyMechanicalPaymentDraft()])
    setPayError(null)
    setReceiptEdit(null)
    setReceiptEditError(null)
    setPayLines([])
    setDmsLookup(null)
    setKeepOnCreditDraft(Boolean(row.keep_on_credit))
    setKeepOnCreditReasonDraft(row.keep_on_credit_reason ?? '')
    try {
      const lines = await listAccountsMechanicalPayments(row.reception_entry_id)
      setPayLines(lines)
    } catch {
      setPayLines([])
    }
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
      flash('Invoice saved')
    } catch (e) {
      flash(e instanceof Error ? e.message : 'Save failed', false)
    } finally {
      setSaving(false)
    }
  }

  function updatePaymentDraft(key: string, patch: Partial<MechanicalPaymentDraft>) {
    setPaymentDrafts((prev) => prev.map((draft) => (draft.key === key ? { ...draft, ...patch } : draft)))
    setPayError(null)
  }

  function addPaymentDraft() {
    setPaymentDrafts((prev) => [...prev, emptyMechanicalPaymentDraft()])
    setPayError(null)
  }

  function removePaymentDraft(key: string) {
    setPaymentDrafts((prev) => {
      if (prev.length <= 1) return prev
      const index = prev.findIndex((draft) => draft.key === key)
      if (index <= 0) return prev
      return prev.filter((draft) => draft.key !== key)
    })
    setPayError(null)
  }

  async function refreshMechanicalPayLines(receptionEntryId: number) {
    const lines = await listAccountsMechanicalPayments(receptionEntryId)
    setPayLines(lines)
    setMechPayLines((prev) => [
      ...prev.filter((line) => line.reception_entry_id !== receptionEntryId),
      ...lines,
    ])
    return lines
  }

  function beginReceiptEdit(line: AccountsMechanicalPayment) {
    setReceiptEdit({
      paymentLineId: line.id,
      amount: String(line.amount),
      paymentMode: line.payment_mode,
      paymentReceivedDate: mechanicalPaymentReceivedDate(line) ?? asiaKolkataTodayDate(),
      paymentReference: line.reference ?? '',
      paymentRemark: line.remark ?? '',
      voucherNo: line.voucher_no ?? null,
    })
    setReceiptEditError(null)
    setPayError(null)
  }

  function cancelReceiptEdit() {
    setReceiptEdit(null)
    setReceiptEditError(null)
  }

  function patchReceiptEdit(patch: Partial<MechanicalReceiptEdit>) {
    setReceiptEdit((prev) => (prev ? { ...prev, ...patch } : prev))
    setReceiptEditError(null)
  }

  function beginReceiptDelete(line: AccountsMechanicalPayment) {
    setReceiptDeleteTarget(line)
    setReceiptDeleteError(null)
    setPayError(null)
  }

  function cancelReceiptDelete() {
    if (deletingReceipt) return
    setReceiptDeleteTarget(null)
    setReceiptDeleteError(null)
  }

  async function confirmReceiptDelete() {
    if (!editRow || !receiptDeleteTarget) return
    setDeletingReceipt(true)
    setReceiptDeleteError(null)
    try {
      const saved = await deleteAccountsMechanicalPayment(receiptDeleteTarget.id)
      patchMechRow(saved)
      await refreshMechanicalPayLines(editRow.reception_entry_id)
      if (receiptEdit?.paymentLineId === receiptDeleteTarget.id) {
        setReceiptEdit(null)
        setReceiptEditError(null)
      }
      setReceiptDeleteTarget(null)
      flash('Payment receipt deleted')
    } catch (e) {
      setReceiptDeleteError(e instanceof Error ? e.message : 'Receipt delete failed')
    } finally {
      setDeletingReceipt(false)
    }
  }

  async function saveReceiptEdit() {
    if (!editRow || !receiptEdit) return
    const amount = numOrNull(receiptEdit.amount)
    const receivedDate = receiptEdit.paymentReceivedDate.trim()
    if (amount == null || amount <= 0) {
      setReceiptEditError('Enter a receipt amount greater than 0.')
      return
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(receivedDate)) {
      setReceiptEditError('Enter the payment received date.')
      return
    }

    setSavingReceiptEdit(true)
    setReceiptEditError(null)
    try {
      const saved = await updateAccountsMechanicalPayment({
        paymentLineId: receiptEdit.paymentLineId,
        amount,
        paymentMode: receiptEdit.paymentMode,
        reference: receiptEdit.paymentReference.trim() || null,
        paymentReceivedDate: receivedDate,
        remark: receiptEdit.paymentRemark.trim() || null,
      })
      patchMechRow(saved)
      await refreshMechanicalPayLines(editRow.reception_entry_id)
      const voucherWarning = mechanicalPaymentVoucherEditWarning(receiptEdit.voucherNo, receiptEdit.paymentMode)
      setReceiptEdit(null)
      flash(voucherWarning ? `Receipt updated. ${voucherWarning}` : 'Receipt updated')
    } catch (e) {
      setReceiptEditError(e instanceof Error ? e.message : 'Receipt update failed')
    } finally {
      setSavingReceiptEdit(false)
    }
  }

  async function postMechanicalReceipt() {
    if (!editRow) return
    const remaining = mechanicalRemaining(editRow)
    if (editRow.billed_amount == null || remaining == null) {
      setPayError('Save invoice number and billed amount first, then post the receipt.')
      return
    }
    if (remaining <= 0) {
      setPayError('Nothing remaining to post.')
      return
    }

    const payments: Array<{
      key: string
      amount: number
      paymentMode: AccountsPaymentMode
      reference: string | null
      paymentReceivedDate: string
      remark: string | null
    }> = []

    for (let i = 0; i < paymentDrafts.length; i++) {
      const draft = paymentDrafts[i]
      const amount = numOrNull(draft.amount)
      const reference = draft.paymentReference.trim()
      const remark = draft.paymentRemark.trim()
      const receivedDate = draft.paymentReceivedDate.trim()
      const emptyExtra = i > 0 && amount == null && !reference && !remark
      if (emptyExtra) continue
      if (amount == null || amount <= 0) {
        setPayError(paymentDrafts.length > 1 ? `Enter the amount for Payment ${i + 1}.` : 'Enter this receipt amount.')
        return
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(receivedDate)) {
        setPayError(paymentDrafts.length > 1 ? `Enter the payment received date for Payment ${i + 1}.` : 'Enter the payment received date.')
        return
      }
      payments.push({
        key: draft.key,
        amount,
        paymentMode: draft.paymentMode,
        reference: reference || null,
        paymentReceivedDate: receivedDate,
        remark: remark || null,
      })
    }

    if (payments.length === 0) {
      setPayError('Enter this receipt amount.')
      return
    }

    setPayError(null)
    setPostingPay(true)
    const postedKeys = new Set<string>()
    try {
      let saved = editRow
      for (const payment of payments) {
        saved = await addAccountsMechanicalPayment({
          receptionEntryId: editRow.reception_entry_id,
          amount: payment.amount,
          paymentMode: payment.paymentMode,
          reference: payment.reference,
          paymentReceivedDate: payment.paymentReceivedDate,
          remark: payment.remark,
        })
        postedKeys.add(payment.key)
        patchMechRow(saved)
      }
      setPaymentDrafts([emptyMechanicalPaymentDraft()])
      await refreshMechanicalPayLines(editRow.reception_entry_id)
      flash(
        isMechanicalPaymentClosed(saved)
          ? 'Payment completed'
          : payments.length > 1
            ? 'Receipts posted'
            : 'Receipt posted',
      )
    } catch (e) {
      setPaymentDrafts((prev) => {
        const leftover = prev.filter((draft) => !postedKeys.has(draft.key))
        return leftover.length > 0 ? leftover : [emptyMechanicalPaymentDraft()]
      })
      try {
        await refreshMechanicalPayLines(editRow.reception_entry_id)
      } catch {
        // keep last patched row / history if refresh fails
      }
      setPayError(e instanceof Error ? e.message : 'Receipt failed')
    } finally {
      setPostingPay(false)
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

  function printMechGatepass(row: AccountsMechanicalCase) {
    if (!isMechanicalGatepassEligible(row)) return
    setGatepassConfirmTarget({ type: 'mechanical', mechRow: row })
  }

  async function toggleKeepOnCredit(next: boolean) {
    if (!editRow) return
    if (next) {
      const reason = keepOnCreditReasonDraft.trim()
      if (!reason) {
        setPayError('Reason for keeping on credit is required')
        return
      }
    }
    setSavingKeepOnCredit(true)
    setPayError(null)
    try {
      const saved = await setAccountsMechanicalKeepOnCredit(
        editRow.reception_entry_id,
        next,
        next ? keepOnCreditReasonDraft : null,
      )
      patchMechRow(saved)
      setKeepOnCreditDraft(Boolean(saved.keep_on_credit))
      setKeepOnCreditReasonDraft(saved.keep_on_credit_reason ?? '')
      flash(next ? 'Keep on Credit approved' : 'Keep on Credit revoked')
    } catch (e) {
      setKeepOnCreditDraft(Boolean(editRow.keep_on_credit))
      setKeepOnCreditReasonDraft(editRow.keep_on_credit_reason ?? '')
      setPayError(e instanceof Error ? e.message : 'Keep on Credit update failed')
    } finally {
      setSavingKeepOnCredit(false)
    }
  }

  function openPost(row: AccountsBodyshopCase) {
    setPostRow(row)
    setPostCard(settlementCardFromAccountsRow(row))
  }

  function printGatepass(row: AccountsBodyshopCase) {
    setGatepassConfirmTarget({ type: 'bodyshop', bsRow: row })
  }

  async function onMechanicalReceiptClick(row: AccountsMechanicalCase) {
    const lines = mechanicalCustomerReceiptLinesForCase(mechPayLines, row.reception_entry_id)
    if (!isMechanicalConsolidatedCustomerReceiptEligible(row, lines)) {
      if (!isMechanicalPaymentClosed(row)) {
        flash('Receipt is available after customer payment is fully received', false)
      } else {
        flash('No customer payment posted for this case', false)
      }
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
        const issued = await issueMechanicalAccountsGatePass(row.reception_entry_id)
        rememberIssuedGatePass(issued)
        patchMechRow({
          ...row,
          amount_received: issued.amount_received ?? row.amount_received,
          remaining_amount: issued.remaining_amount ?? row.remaining_amount,
          keep_on_credit: issued.keep_on_credit ?? row.keep_on_credit,
          keep_on_credit_reason: issued.keep_on_credit_reason ?? row.keep_on_credit_reason,
          keep_on_credit_approved_by: issued.keep_on_credit_approved_by ?? row.keep_on_credit_approved_by,
          keep_on_credit_approved_at: issued.keep_on_credit_approved_at ?? row.keep_on_credit_approved_at,
        })
        flash(`✅ Gate Pass #${issued.gate_pass_no} generated & sent directly to Customer App for ${issued.reg_number}!`)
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
      'Customer received': r.customer_posted_amount ?? 0,
      'Customer payment status': r.customer_payment_status ?? '',
      Outstanding: r.outstanding_amount ?? '',
      'Overall payment status': r.derived_payment_status ?? '',
    })))
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, sheet, 'Bodyshop')
    XLSX.writeFile(wb, `accounts-bodyshop.xlsx`)
  }

  async function exportBusyPayments() {
    if (exporting) return
    const isMech = section === 'mechanical'
    setExporting(true)
    try {
      // Whole filtered set from the server. Bodyshop BUSY uses the receipt-date period, as before.
      const mechExport = isMech ? await exportMechanicalCases(mechFilter) : null
      const bsExport = isMech ? null : await exportBodyshopCases(bsServerFilter, false)
      const exportCases = mechExport
        ? mechExport.cases
        : (bsExport?.cases ?? []).map((row) => ({
            invoice_number: row.invoice_number,
            jc_number: row.job_card_no,
            reg_number: row.reg_number,
          }))
      const [labourByInvoice, labourByJc, labourByVrn] = await Promise.all([
        fetchBusyLabourRowsByInvoiceNumbers(mechanicalExportInvoiceNumbers(exportCases)),
        fetchBusyLabourRowsByJobCardNumbers(mechanicalExportJcNumbers(exportCases)),
        fetchBusyLabourRowsByVehicleRegistrationNumbers(mechanicalExportRegNumbers(exportCases)),
      ])
      const labour = dedupeBusyLabourRows([...labourByInvoice, ...labourByJc, ...labourByVrn])
      const { partyNameByInvoice, invoiceDateByInvoice } = buildBusyPartyNameByInvoice(labour)
      const { partyNameByJc } = buildBusyPartyNameByJobCard(labour)
      const { partyNameByVrn } = buildBusyPartyNameByVehicleRegistration(labour)
      const result = isMech
        ? buildMechanicalBusyPaymentExportRows({
            cases: mechExport?.cases ?? [],
            lines: mechExport?.lines ?? [],
            paymentModeFilter: mechPaymentModeFilter,
            busyPartyNameByInvoice: partyNameByInvoice,
            busyPartyNameByJc: partyNameByJc,
            busyPartyNameByVrn: partyNameByVrn,
            dmsInvoiceDateByInvoice: invoiceDateByInvoice,
            dmsInvoiceDateByJc: uniqueDmsInvoiceDateByJc(labour),
          })
        : buildBodyshopBusyPaymentExportRows({
            cases: bsExport?.cases ?? [],
            lines: bsExport?.lines ?? [],
            range: dateRange,
            paymentModeFilter: bsPaymentModeFilter,
            busyPartyNameByInvoice: partyNameByInvoice,
            busyPartyNameByJc: partyNameByJc,
            busyPartyNameByVrn: partyNameByVrn,
            dmsInvoiceDateByInvoice: invoiceDateByInvoice,
            dmsInvoiceDateByJc: uniqueDmsInvoiceDateByJc(labour),
          })
      if (isBusyPaymentExportBlocked(result)) {
        flash(
          isMech
            ? `BUSY export blocked: ${result.missingEligibleVoucherCount} cash/UPI/card receipt(s) eligible for RApp/JApp have no persisted voucher_no. Capture the invoice date or wait for unique DMS labour, then Refresh.`
            : `BUSY export blocked: ${result.missingEligibleVoucherCount} Bodyshop cash/UPI/card receipt(s) eligible for RApp/JApp have no persisted voucher_no. Refresh after the receipt is posted with a supported mode, or wait for the invoice date / unique DMS labour.`,
          false,
        )
        return
      }
      if (result.rows.length === 0) {
        const notices: string[] = []
        if (result.missingDateCount > 0) {
          notices.push(
            `Skipped ${result.missingDateCount} receipt(s) with no payment_received_date, invoice_date, or DMS invoice date`,
          )
        }
        if (result.skippedUnsupportedCount > 0) {
          notices.push(
            `Skipped ${result.skippedUnsupportedCount} cheque/bank/other receipt(s) with no BUSY Account DR mapping.`,
          )
        }
        flash(
          notices.length > 0
            ? notices.join(' ')
            : 'No cash, UPI, or card receipts in the current view.',
          false,
        )
        return
      }
      const sheet = XLSX.utils.json_to_sheet(result.rows, {
        header: [...BUSY_PAYMENT_EXPORT_HEADERS],
      })
      const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(wb, sheet, 'Payments')
      XLSX.writeFile(wb, isMech ? 'accounts-mechanical-busy-payments.xlsx' : 'accounts-bodyshop-busy-payments.xlsx')
      const notices: string[] = []
      if (result.unresolvedAccountCrCount > 0) {
        notices.push(
          `Account CR left blank for ${result.unresolvedAccountCrCount} receipt(s); no unique BUSY party name by vehicle registration, invoice, or job card`,
        )
      }
      if (result.skippedUnsupportedCount > 0) {
        notices.push(
          `Skipped ${result.skippedUnsupportedCount} cheque/bank/other receipt(s); no BUSY Account DR mapping`,
        )
      }
      if (result.missingDateCount > 0) {
        notices.push(
          `Skipped ${result.missingDateCount} receipt(s) with no payment_received_date, invoice_date, or DMS invoice date`,
        )
      }
      if (notices.length > 0) flash(notices.join(' · '), false)
    } catch (e) {
      flash(e instanceof Error ? e.message : 'BUSY payment export failed', false)
    } finally {
      setExporting(false)
    }
  }

  const visibleCount = section === 'mechanical' ? mechTotal : bsTotal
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
    <div className="page acct-page">
      <div className="pagehead">
        <h1>Accounts desk</h1>
        <div className="acct-pagehead-actions">
          <button type="button" className="btn" onClick={() => load()} disabled={loading}>
            {loading ? 'Loading…' : 'Refresh'}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void exportBusyPayments()}
            disabled={visibleCount === 0 || exporting}
          >
            {exporting ? 'Exporting…' : 'Busy Export'}
          </button>
          <button type="button" className="btn btn--primary" onClick={() => void exportExcel()} disabled={visibleCount === 0 || exporting}>
            {exporting ? 'Exporting…' : 'Export Excel'}
          </button>
        </div>
      </div>

      {error && <div className="brx-settle-banner" style={{ marginBottom: 14 }}>{error}</div>}
      {toast && (
        <div className={`brx-settle-banner ${toast.ok ? '' : 'is-error'}`} style={{ marginBottom: 14 }}>
          {toast.msg}
        </div>
      )}

      <div className="acct-filter-strip">
        <div className="brx-pipeline">
          <button
            type="button"
            className={`brx-pipe-pill ${section === 'mechanical' ? 'is-active' : ''}`}
            onClick={() => { setSection('mechanical'); setSearch(''); setSaFilter(ACCOUNTS_SA_FILTER_ALL); setMechStatusFilter('all'); setMechPaymentModeFilter('all'); setBsPaymentModeFilter('all') }}
          >
            <span className="brx-pipe-pill__n">{mechSummary ? mechSummary.count : '—'}</span>
            <span className="brx-pipe-pill__l">Mechanical<small>Mark Done</small></span>
          </button>
          <button
            type="button"
            className={`brx-pipe-pill ${section === 'bodyshop' ? 'is-active' : ''}`}
            onClick={() => { setSection('bodyshop'); setSearch(''); setSaFilter(ACCOUNTS_SA_FILTER_ALL); setMechStatusFilter('all'); setMechPaymentModeFilter('all'); setBsPaymentModeFilter('all') }}
          >
            <span className="brx-pipe-pill__n">{bsSummary ? bsSummary.count : '—'}</span>
            <span className="brx-pipe-pill__l">Bodyshop<small>Invoice + billed</small></span>
          </button>
        </div>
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
            value={mechKpis.count}
            active={mechStatusFilter === 'all'}
            onClick={() => setMechStatusFilter('all')}
          />
          <KpiTile
            label="Pending"
            value={mechKpis.pending}
            active={mechStatusFilter === 'pending'}
            onClick={() => setMechStatusFilter('pending')}
          />
          <KpiTile
            label="Received"
            value={mechKpis.received}
            active={mechStatusFilter === 'received'}
            onClick={() => setMechStatusFilter('received')}
          />
          <KpiTile label="Billed" value={inrKpi(mechKpis.billed)} />
          <KpiTile label="Customer Remaining" value={inrKpi(mechKpis.remaining)} />
          <KpiTile
            label="Cash"
            value={inrKpi(mechKpis.cash)}
            active={mechPaymentModeFilter === 'cash'}
            onClick={() => selectMechPaymentMode('cash')}
          />
          <KpiTile
            label="UPI"
            value={inrKpi(mechKpis.upi)}
            active={mechPaymentModeFilter === 'upi'}
            onClick={() => selectMechPaymentMode('upi')}
          />
          <KpiTile
            label="Credit Card"
            value={inrKpi(mechKpis.card)}
            title="Stored payment mode: card"
            active={mechPaymentModeFilter === 'card'}
            onClick={() => selectMechPaymentMode('card')}
          />
        </div>
      ) : (
        <div className="brx-recov-kpis acct-kpis">
          <KpiTile
            label="Mark Done"
            value={bsKpis.billedCount}
            active={bsFilter === 'all'}
            onClick={() => setBsFilter('all')}
          />
          <KpiTile
            label="Pending"
            value={bsKpis.pending}
            active={bsFilter === 'pending'}
            onClick={() => setBsFilter('pending')}
          />
          <KpiTile
            label="Received"
            value={bsKpis.received}
            active={bsFilter === 'received'}
            onClick={() => setBsFilter('received')}
          />
          <KpiTile label="Billed" value={inrKpi(bsKpis.billed)} />
          <KpiTile
            label="Customer Remaining"
            value={inrKpi(bsKpis.remaining)}
            active={bsFilter === 'remaining'}
            onClick={() => setBsFilter('remaining')}
          />
          <KpiTile
            label="Cash"
            value={inrKpi(bsKpis.cash)}
            active={bsPaymentModeFilter === 'cash'}
            onClick={() => selectBsPaymentMode('cash')}
          />
          <KpiTile
            label="UPI"
            value={inrKpi(bsKpis.upi)}
            active={bsPaymentModeFilter === 'upi'}
            onClick={() => selectBsPaymentMode('upi')}
          />
          <KpiTile
            label="Credit Card"
            value={inrKpi(bsKpis.card)}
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
          ) : searchedMech.length === 0 ? (
            <div className="brx-settle-status">No Mark Done mechanical cases in this view.</div>
          ) : (
            <div className="acct-table-scroll">
            <table className="brx-settle-table">
              <thead>
                <tr>
                  <th>Mark Done</th>
                  <th>JC / VRN</th>
                  <th>Service</th>
                  <th>SA / Branch</th>
                  <th>Owner</th>
                  <th>Invoice</th>
                  <th>Billed</th>
                  <th>Received Amount</th>
                  <th>Remaining</th>
                  <th>Pending Remark</th>
                  <th>Status</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {searchedMech.map((r) => {
                  const mechanicalReceiptLines = mechanicalCustomerReceiptLinesForCase(mechPayLines, r.reception_entry_id)
                  const canPrintMechanicalReceipt = isMechanicalConsolidatedCustomerReceiptEligible(r, mechanicalReceiptLines)
                  return (
                  <tr key={r.reception_entry_id}>
                    <td>{fmtWhen(r.invoice_done_at)}</td>
                    <td>
                      <div>{r.jc_number}</div>
                      <div style={{ color: 'var(--muted)', fontSize: 12 }}>{r.reg_number || '—'} · {r.model || '—'}</div>
                    </td>
                    <td>{r.service_type || '—'}</td>
                    <td>
                      <div>{r.sa_display_name || r.sa_name || '—'}</div>
                      <div style={{ color: 'var(--muted)', fontSize: 12 }}>{r.branch || '—'}</div>
                    </td>
                    <td>{r.owner_name || '—'}</td>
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
                    <td>{inr(mechReceivedByCase.get(r.reception_entry_id) ?? 0)}</td>
                    <td>{inr(mechanicalRemaining(r))}</td>
                    <td className="acct-pending-remark">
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
                      <span className={`brx-settle-pill is-${String(r.payment_status ?? 'pending').toLowerCase()}`}>
                        {settlementStatusLabel(r.payment_status)}
                      </span>
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button type="button" className="btn btn--sm btn--primary" onClick={() => void openCapture(r)}>
                          {r.invoice_number ? 'Payments' : 'Capture'}
                        </button>
                        <button
                          type="button"
                          className="btn btn--sm"
                          disabled={!canPrintMechanicalReceipt}
                          title={
                            canPrintMechanicalReceipt
                              ? 'Print consolidated customer payment receipt (PDF)'
                              : isMechanicalPaymentClosed(r)
                                ? 'No customer payment lines to receipt'
                                : 'Receipt is available after customer payment is fully received'
                          }
                          onClick={() => void onMechanicalReceiptClick(r)}
                        >
                          Receipt
                        </button>
                        <button
                          type="button"
                          className="btn btn--sm"
                          disabled={!isMechanicalGatepassEligible(r)}
                          title={
                            isMechanicalGatepassEligible(r)
                              ? `Print gatepass copy · ${mechanicalGatepassReasonDetail(mechanicalGatepassEligibility(r).reason) || mechanicalGatepassReasonLabel(mechanicalGatepassEligibility(r).reason)}`
                              : 'Available when remaining is ₹0, within 2% of billed, or Keep on Credit is approved'
                          }
                          onClick={() => openMechanicalGatepass(r)}
                        >
                          🖨️ Print
                        </button>
                        <button
                          type="button"
                          className="btn btn--sm btn--primary"
                          disabled={!isMechanicalGatepassEligible(r)}
                          title={
                            isMechanicalGatepassEligible(r)
                              ? `Create and release gatepass · ${mechanicalGatepassReasonDetail(mechanicalGatepassEligibility(r).reason) || mechanicalGatepassReasonLabel(mechanicalGatepassEligibility(r).reason)}`
                              : 'Available when remaining is ₹0, within 2% of billed, or Keep on Credit is approved'
                          }
                          onClick={() => printMechGatepass(r)}
                        >
                          Create Gatepass
                        </button>
                      </div>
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
                  <th>Diff / Kind</th>
                  <th>Customer Remaining</th>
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
                    <td>
                      <div>{inr(r.customer_diff_amount)}</div>
                      <div style={{ color: 'var(--muted)', fontSize: 12 }}>{kindLabel(r.customer_settlement_kind)}</div>
                    </td>
                    <td>{inr(r.customer_remaining_amount)}</td>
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

      {editRow && (() => {
        const isInvoiceLocked = Boolean((editRow.invoice_number && editRow.billed_amount != null) || payLines.length > 0)
        const isFieldDisabled = !isAdmin && isInvoiceLocked
        const gatepass = mechanicalGatepassEligibility(editRow)
        const creditPersisted = isMechanicalKeepOnCreditValid(editRow)
        return (
          <div className="modal-back" role="presentation" onClick={() => { setEditRow(null); cancelReceiptEdit(); cancelReceiptDelete() }}>
            <div className="modal modal--md" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
              <div className="modal__head">
                <h3 style={{ wordBreak: 'break-word' }}>{editRow.invoice_number ? 'Mechanical payment' : 'Capture invoice'} · {editRow.jc_number}</h3>
                <button type="button" className="modal__x" onClick={() => { setEditRow(null); cancelReceiptEdit(); cancelReceiptDelete() }} aria-label="Close">×</button>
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
                  <p className="acct-modal-kicker">Payment status (automatic)</p>
                  <div className="acct-modal-summary">
                    <div>
                      <span>Received</span>
                      <strong>{inr(editRow.amount_received)}</strong>
                    </div>
                    <div>
                      <span>Remaining</span>
                      <strong>{inr(mechanicalRemaining(editRow))}</strong>
                    </div>
                    <div>
                      <span>Status</span>
                      <strong>{settlementStatusLabel(editRow.payment_status)}</strong>
                    </div>
                  </div>
                  <label className="acct-credit">
                    <input
                      type="checkbox"
                      checked={keepOnCreditDraft}
                      disabled={!canKeepOnCredit || savingKeepOnCredit || editRow.billed_amount == null}
                      onChange={(e) => {
                        const next = e.target.checked
                        if (!next) {
                          if (creditPersisted) {
                            void toggleKeepOnCredit(false)
                          } else {
                            setKeepOnCreditDraft(false)
                            setPayError(null)
                          }
                          return
                        }
                        setKeepOnCreditDraft(true)
                        setPayError(null)
                      }}
                    />
                    <span>
                      <strong>Keep on Credit</strong>
                      {creditPersisted ? (
                        <span className="acct-credit__hint">Persisted override. Uncheck to revoke.</span>
                      ) : canKeepOnCredit ? (
                        <span className="acct-credit__hint">Checking this does not release Gatepass until the reason is saved</span>
                      ) : (
                        <span className="acct-credit__hint">Requires Admin, GM, or Accounts Keep on Credit grant</span>
                      )}
                    </span>
                  </label>
                  {keepOnCreditDraft && (
                    <div className="acct-credit-fields">
                      <label className="brx-field">
                        <span className="brx-field-label">Reason for keeping on credit</span>
                        <textarea
                          className="inp"
                          rows={2}
                          value={keepOnCreditReasonDraft}
                          disabled={!canKeepOnCredit || savingKeepOnCredit || creditPersisted}
                          onChange={(e) => setKeepOnCreditReasonDraft(e.target.value)}
                          placeholder="e.g. Insurance payment pending"
                        />
                      </label>
                      {creditPersisted ? (
                        <div className="acct-credit-meta">
                          <div><span>Approved by</span><strong>{editRow.keep_on_credit_approved_by || '—'}</strong></div>
                          <div><span>Approved at</span><strong>{fmtWhen(editRow.keep_on_credit_approved_at)}</strong></div>
                        </div>
                      ) : canKeepOnCredit ? (
                        <button
                          type="button"
                          className="btn btn--sm btn--primary"
                          disabled={savingKeepOnCredit || !keepOnCreditReasonDraft.trim()}
                          onClick={() => void toggleKeepOnCredit(true)}
                        >
                          {savingKeepOnCredit ? 'Saving…' : 'Approve Keep on Credit'}
                        </button>
                      ) : null}
                    </div>
                  )}
                  {payError && (
                    <div className="brx-settle-banner is-error" style={{ marginBottom: 12 }}>{payError}</div>
                  )}
                  {gatepass.eligible && (
                    <div className="acct-gp-ready">
                      <span>
                        {mechanicalGatepassReasonDetail(gatepass.reason) || mechanicalGatepassReasonLabel(gatepass.reason)}
                      </span>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <button type="button" className="btn" onClick={() => openMechanicalGatepass(editRow)}>
                          🖨️ Print Gatepass
                        </button>
                        <button type="button" className="btn btn--primary" onClick={() => printMechGatepass(editRow)}>
                          Create Gatepass
                        </button>
                      </div>
                    </div>
                  )}
                  {!isMechanicalPaymentClosed(editRow) && (
                    <div>
                      {paymentDrafts.map((draft, index) => (
                          <div key={draft.key} className="acct-pay-draft">
                            <div className="acct-pay-draft__title">
                              <span>Payment {index + 1}</span>
                              <div className="acct-pay-draft__actions">
                                {index === 0 && (
                                  <button
                                    type="button"
                                    className="btn btn--sm acct-pay-add"
                                    onClick={addPaymentDraft}
                                    disabled={postingPay}
                                    title="Add another payment"
                                    aria-label="Add another payment"
                                  >
                                    +
                                  </button>
                                )}
                                {index > 0 && (
                                  <button
                                    type="button"
                                    className="modal__x acct-pay-remove"
                                    onClick={() => removePaymentDraft(draft.key)}
                                    disabled={postingPay}
                                    title="Remove this payment"
                                    aria-label={`Remove payment ${index + 1}`}
                                  >
                                    ×
                                  </button>
                                )}
                              </div>
                            </div>
                            <div className="acct-pay-draft__row3">
                              <label className="brx-field">
                                <span className="brx-field-label">Amount received</span>
                                <input
                                  className="inp"
                                  type="number"
                                  value={draft.amount}
                                  onChange={(e) => updatePaymentDraft(draft.key, { amount: e.target.value })}
                                  placeholder="₹ 0.00"
                                />
                              </label>
                              <label className="brx-field">
                                <span className="brx-field-label">Payment mode</span>
                                <select
                                  className="sel"
                                  value={draft.paymentMode}
                                  onChange={(e) => updatePaymentDraft(draft.key, { paymentMode: e.target.value as AccountsPaymentMode })}
                                >
                                  {ACCOUNTS_PAYMENT_MODES.map((m) => (
                                    <option key={m.value} value={m.value}>{m.label}</option>
                                  ))}
                                </select>
                              </label>
                              <label className="brx-field">
                                <span className="brx-field-label">Payment received date</span>
                                <input
                                  className="inp"
                                  type="date"
                                  value={draft.paymentReceivedDate}
                                  required
                                  onChange={(e) => updatePaymentDraft(draft.key, { paymentReceivedDate: e.target.value })}
                                />
                              </label>
                            </div>
                            <div className="acct-pay-draft__row2">
                              <label className="brx-field">
                                <span className="brx-field-label">Reference no.</span>
                                <input
                                  className="inp"
                                  value={draft.paymentReference}
                                  onChange={(e) => updatePaymentDraft(draft.key, { paymentReference: e.target.value })}
                                  placeholder="UTR, cheque no. or note"
                                />
                              </label>
                              <label className="brx-field">
                                <span className="brx-field-label">Remark</span>
                                <input
                                  className="inp"
                                  value={draft.paymentRemark}
                                  onChange={(e) => updatePaymentDraft(draft.key, { paymentRemark: e.target.value })}
                                  placeholder="Enter remark..."
                                />
                              </label>
                            </div>
                          </div>
                      ))}
                      <div className="brx-field">
                        <button
                          type="button"
                          className="btn btn--primary"
                          disabled={postingPay || editRow.billed_amount == null || receiptEdit != null}
                          onClick={() => void postMechanicalReceipt()}
                        >
                          {postingPay ? 'Posting…' : 'Post payment'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {payLines.length > 0 && (
                  <div className="acct-modal-section">
                    <p className="acct-modal-kicker">Receipts</p>
                    <div className="acct-pay-hist-wrap">
                    <table className="acct-pay-hist">
                      <thead>
                        <tr>
                          <th>Received Date</th>
                          <th>Mode</th>
                          <th>Amount</th>
                          <th>Reference no.</th>
                          <th>Remark</th>
                          {isAdmin && <th>Action</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {payLines.map((l) => {
                          const draft = isAdmin && receiptEdit?.paymentLineId === l.id ? receiptEdit : null
                          return (
                            <tr key={l.id}>
                              <td>
                                {draft ? (
                                  <input
                                    className="inp"
                                    type="date"
                                    value={draft.paymentReceivedDate}
                                    required
                                    disabled={savingReceiptEdit}
                                    onChange={(e) => patchReceiptEdit({ paymentReceivedDate: e.target.value })}
                                  />
                                ) : (
                                  fmtDate(mechanicalPaymentReceivedDate(l))
                                )}
                              </td>
                              <td>
                                {draft ? (
                                  <select
                                    className="sel"
                                    value={draft.paymentMode}
                                    disabled={savingReceiptEdit}
                                    onChange={(e) => patchReceiptEdit({ paymentMode: e.target.value as AccountsPaymentMode })}
                                  >
                                    {ACCOUNTS_PAYMENT_MODES.map((m) => (
                                      <option key={m.value} value={m.value}>{m.label}</option>
                                    ))}
                                  </select>
                                ) : (
                                  paymentModeLabel(l.payment_mode)
                                )}
                              </td>
                              <td>
                                {draft ? (
                                  <input
                                    className="inp"
                                    type="number"
                                    min="0.01"
                                    step="0.01"
                                    value={draft.amount}
                                    disabled={savingReceiptEdit}
                                    onChange={(e) => patchReceiptEdit({ amount: e.target.value })}
                                  />
                                ) : (
                                  inr(l.amount)
                                )}
                              </td>
                              <td>
                                {draft ? (
                                  <input
                                    className="inp"
                                    value={draft.paymentReference}
                                    disabled={savingReceiptEdit}
                                    onChange={(e) => patchReceiptEdit({ paymentReference: e.target.value })}
                                    placeholder="UTR, cheque no. or note"
                                  />
                                ) : (
                                  l.reference || '—'
                                )}
                              </td>
                              <td>
                                {draft ? (
                                  <input
                                    className="inp"
                                    value={draft.paymentRemark}
                                    disabled={savingReceiptEdit}
                                    onChange={(e) => patchReceiptEdit({ paymentRemark: e.target.value })}
                                    placeholder="Enter remark..."
                                  />
                                ) : (
                                  (l.remark && l.remark.trim()) || '—'
                                )}
                              </td>
                              {isAdmin && (
                                <td>
                                  {draft ? (
                                    <div className="acct-pay-hist__actions">
                                      <button
                                        type="button"
                                        className="btn btn--sm btn--primary"
                                        disabled={savingReceiptEdit}
                                        onClick={() => void saveReceiptEdit()}
                                      >
                                        {savingReceiptEdit ? 'Saving…' : 'Save'}
                                      </button>
                                      <button
                                        type="button"
                                        className="btn btn--sm"
                                        disabled={savingReceiptEdit}
                                        onClick={cancelReceiptEdit}
                                      >
                                        Cancel
                                      </button>
                                    </div>
                                  ) : (
                                    <div className="acct-pay-hist__actions">
                                      <button
                                        type="button"
                                        className="linkbtn linkbtn--sm"
                                        disabled={savingReceiptEdit || receiptEdit != null || deletingReceipt || receiptDeleteTarget != null}
                                        onClick={() => beginReceiptEdit(l)}
                                      >
                                        Edit
                                      </button>
                                      <span aria-hidden="true" style={{ color: 'var(--muted)' }}>|</span>
                                      <button
                                        type="button"
                                        className="linkbtn linkbtn--sm linkbtn--danger"
                                        disabled={savingReceiptEdit || receiptEdit != null || deletingReceipt || receiptDeleteTarget != null}
                                        onClick={() => beginReceiptDelete(l)}
                                      >
                                        Delete
                                      </button>
                                    </div>
                                  )}
                                </td>
                              )}
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                    </div>
                    {receiptEdit && receiptEditError && (
                      <p className="acct-pay-hist__error">{receiptEditError}</p>
                    )}
                    {receiptEdit && mechanicalPaymentVoucherEditWarning(receiptEdit.voucherNo, receiptEdit.paymentMode) && (
                      <p className="acct-pay-hist__hint">
                        {mechanicalPaymentVoucherEditWarning(receiptEdit.voucherNo, receiptEdit.paymentMode)}
                      </p>
                    )}
                  </div>
                )}
              </div>
              <div className="modal__foot">
                <button type="button" className="btn" onClick={() => { setEditRow(null); cancelReceiptEdit(); cancelReceiptDelete() }}>Close</button>
              </div>
            </div>
          </div>
        )
      })()}

      {receiptDeleteTarget && (
        <div className="modal-back" role="presentation" onClick={() => cancelReceiptDelete()}>
          <div
            className="modal modal--sm"
            role="dialog"
            aria-modal="true"
            aria-labelledby="receipt-delete-title"
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: 440 }}
          >
            <div className="modal__head">
              <h3 id="receipt-delete-title" style={{ margin: 0 }}>Delete payment receipt?</h3>
              <button
                type="button"
                className="modal__x"
                onClick={() => cancelReceiptDelete()}
                disabled={deletingReceipt}
                aria-label="Close"
              >
                ×
              </button>
            </div>
            <div className="modal__body">
              <div
                style={{
                  background: '#f8fafc',
                  border: '1px solid #e2e8f0',
                  borderRadius: 12,
                  padding: '14px',
                  fontSize: '13px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                  <span style={{ color: 'var(--muted)' }}>Amount</span>
                  <strong className="mono">{inr(receiptDeleteTarget.amount)}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                  <span style={{ color: 'var(--muted)' }}>Date</span>
                  <strong>{fmtDate(mechanicalPaymentReceivedDate(receiptDeleteTarget))}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                  <span style={{ color: 'var(--muted)' }}>Mode</span>
                  <strong>{paymentModeLabel(receiptDeleteTarget.payment_mode)}</strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                  <span style={{ color: 'var(--muted)' }}>Reference</span>
                  <strong className="mono">{receiptDeleteTarget.reference?.trim() || '—'}</strong>
                </div>
              </div>
              <p style={{ margin: '14px 0 0', fontSize: 13, color: 'var(--muted)', lineHeight: 1.45 }}>
                This payment entry will be removed and the payment totals will be recalculated.
              </p>
              {receiptDeleteError && (
                <p className="acct-pay-hist__error" style={{ marginTop: 12 }}>{receiptDeleteError}</p>
              )}
            </div>
            <div className="modal__foot" style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button type="button" className="btn" disabled={deletingReceipt} onClick={() => cancelReceiptDelete()}>
                Cancel
              </button>
              <button
                type="button"
                className="tbtn tbtn--danger"
                disabled={deletingReceipt}
                onClick={() => void confirmReceiptDelete()}
              >
                {deletingReceipt ? 'Deleting…' : 'Delete payment'}
              </button>
            </div>
          </div>
        </div>
      )}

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
              />
            </div>
            <div className="modal__foot">
              <button type="button" className="btn" onClick={() => { setPostRow(null); setPostCard(null); load() }}>Close</button>
            </div>
          </div>
        </div>
      )}

      {gatepassConfirmTarget && (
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
                      ? `${inr(gatepassConfirmTarget.mechRow?.billed_amount)} / ${inr(gatepassConfirmTarget.mechRow?.amount_received)}`
                      : inr(gatepassConfirmTarget.bsRow?.billed_amount)}
                  </span>
                </div>
                {gatepassConfirmTarget.type === 'mechanical' && gatepassConfirmTarget.mechRow && (
                  <>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ color: 'var(--muted)' }}>Remaining</span>
                      <strong>{inr(mechanicalRemaining(gatepassConfirmTarget.mechRow))}</strong>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span style={{ color: 'var(--muted)' }}>Gatepass clearance</span>
                      <strong style={{ color: '#15803d', textAlign: 'right', maxWidth: '60%' }}>
                        {mechanicalGatepassReasonDetail(mechanicalGatepassEligibility(gatepassConfirmTarget.mechRow).reason)
                          || mechanicalGatepassReasonLabel(mechanicalGatepassEligibility(gatepassConfirmTarget.mechRow).reason)
                          || '—'}
                      </strong>
                    </div>
                    {mechanicalGatepassEligibility(gatepassConfirmTarget.mechRow).reason === 'keep_on_credit' && (
                      <>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                          <span style={{ color: 'var(--muted)' }}>Credit reason</span>
                          <strong style={{ textAlign: 'right' }}>{gatepassConfirmTarget.mechRow.keep_on_credit_reason || '—'}</strong>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span style={{ color: 'var(--muted)' }}>Approved by</span>
                          <strong>{gatepassConfirmTarget.mechRow.keep_on_credit_approved_by || '—'}</strong>
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span style={{ color: 'var(--muted)' }}>Approved at</span>
                          <strong>{fmtWhen(gatepassConfirmTarget.mechRow.keep_on_credit_approved_at)}</strong>
                        </div>
                      </>
                    )}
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
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    if (gatepassConfirmTarget.type === 'mechanical' && gatepassConfirmTarget.mechRow) {
                      openMechanicalGatepass(gatepassConfirmTarget.mechRow)
                    } else if (gatepassConfirmTarget.type === 'bodyshop' && gatepassConfirmTarget.bsRow) {
                      const row = gatepassConfirmTarget.bsRow
                      openBodyshopGatepass(row, bodyshopInsurerLabelForRow(row))
                    }
                  }}
                  disabled={issuingGatepass}
                >
                  🖨️ Print Copy
                </button>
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
      )}
    </div>
  )
}
