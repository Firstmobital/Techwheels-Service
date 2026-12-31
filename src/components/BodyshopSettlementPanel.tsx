import { useEffect, useState } from 'react'
import type { RepairCard } from '../lib/api/bodyshopRepair'
import { DoMailLink } from './accounts/DoMailLink'
import { ACCOUNTS_PAYMENT_MODES, asiaKolkataTodayDate } from '../lib/api/accounts'
import {
  applyDmsInvoiceAndAlignPayer,
  fetchIsAdmin,
  isDoWriteOffAllowed,
  writeOffDoResidual,
  getBodyshopSettlement,
  mergeSettlementCard,
  postCustomerAmount,
  postDoRelease,
  reverseSettlementLine,
  settlementRpcError,
  upsertBodyshopSettlementHeader,
  type SettlementPayload,
} from '../lib/api/bodyshopSettlement'
import { canAttachSuggestedDmsInvoice, compareInvoiceToDms } from '../lib/invoiceDmsMatch'
import {
  CUSTOMER_DIFF_PAYMENT_MODE_REQUIRED,
  customerPaymentModeDisplay,
  validateDoPaymentCustomerMode,
} from '../lib/bodyshopDoPaymentCpMode'
import { trySyncBodyshopInvoiceFromDms } from '../lib/bodyshopDmsInvoiceSync'
import { resolveBillingCaptureStatuses } from '../lib/bodyshopDoCapture'
import {
  captureInsuranceReconDoFromMail,
  getMailboxDoOfferForCard,
  type MailboxDoOffer,
} from '../lib/insuranceReconAudit'
import { Link } from 'react-router-dom'
import { parseBodyshopBillTo } from '../lib/bodyshopInsurerIdentity'
import CustomerDiscountPanel from './accounts/CustomerDiscountPanel'

function inr(v: number | null | undefined) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '—'
  return `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function statusLabel(s: string | null | undefined) {
  const v = String(s ?? 'pending').toLowerCase()
  if (v === 'received') return 'Received'
  if (v === 'partial') return 'Partial'
  if (v === 'not_received') return 'Not received'
  return 'Pending'
}

function formatWhen(iso: string | null | undefined) {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return String(iso)
  return d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })
}

function formatTxnDateYmd(ymd: string | null | undefined) {
  const raw = String(ymd ?? '').trim().slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return '—'
  return new Date(`${raw}T00:00:00+05:30`).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  })
}

function formatLineReceivedWhen(line: { txn_date?: string | null; created_at?: string | null }) {
  const txn = String(line.txn_date ?? '').trim()
  if (/^\d{4}-\d{2}-\d{2}/.test(txn)) return formatTxnDateYmd(txn)
  return formatWhen(line.created_at)
}

function numOrNull(raw: string) {
  const t = raw.trim()
  if (!t) return null
  const n = Number(t)
  return Number.isFinite(n) ? n : null
}

function textOrNull(raw: string) {
  const t = raw.trim()
  return t || null
}

function lineRefRemark(line: { reference?: string | null; remarks?: string | null }) {
  const a = String(line.reference ?? '').trim()
  const b = String(line.remarks ?? '').trim()
  if (a && b && a !== b) return `${a} · ${b}`
  return a || b || '—'
}

function partyLabel(party: string | null | undefined) {
  const v = String(party ?? '').toLowerCase()
  if (v === 'insurance') return 'Insurance / DO'
  if (v === 'customer') return 'Customer'
  return party || '—'
}

export type DoPaymentPrefill = {
  main?: number | null
  gst?: number | null
  tds?: number | null
  reference?: string | null
}

function fmtPrefillAmount(n: number | null | undefined) {
  if (n == null || Number.isNaN(Number(n))) return ''
  const v = Number(n)
  if (v <= 0) return ''
  return String(v)
}

export function BodyshopSettlementPanel({
  card,
  onCardChange,
  toast,
  variant = 'full',
  doPaymentPrefill,
  accountsCanModify = true,
}: {
  card: RepairCard
  onCardChange: (next: RepairCard) => void
  toast: (msg: string, ok?: boolean) => void
  variant?: 'full' | 'do_payment' | 'customer_payment' | 'accounts_receipt'
  doPaymentPrefill?: DoPaymentPrefill | null
  /** Accounts desk: whether modify permission is granted (customer discount). */
  accountsCanModify?: boolean
}) {
  const doOnly = variant === 'do_payment'
  const customerOnly = variant === 'customer_payment'
  const accountsReceipt = variant === 'accounts_receipt'
  const [payload, setPayload] = useState<SettlementPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [savingHeader, setSavingHeader] = useState(false)
  const [savingDo, setSavingDo] = useState(false)
  const [savingCust, setSavingCust] = useState(false)

  const [invoiceNumber, setInvoiceNumber] = useState('')
  const [invoiceDate, setInvoiceDate] = useState('')
  const [invoiceAmount, setInvoiceAmount] = useState(card.billed_amount != null ? String(card.billed_amount) : '')
  const [invoiceReason, setInvoiceReason] = useState('')
  const [doAmount, setDoAmount] = useState(card.do_amount != null ? String(card.do_amount) : '')

  const [mainAmt, setMainAmt] = useState('')
  const [gstAmt, setGstAmt] = useState('')
  const [tdsAmt, setTdsAmt] = useState('')

  const [custAmt, setCustAmt] = useState('')
  const [cpPaymentMode, setCpPaymentMode] = useState('')
  const [custPaymentMode, setCustPaymentMode] = useState('')
  const [doReceiptAmt, setDoReceiptAmt] = useState('')
  const [mailboxDoOffer, setMailboxDoOffer] = useState<MailboxDoOffer | null>(null)
  const [applyingMailboxDo, setApplyingMailboxDo] = useState(false)
  const [doNote, setDoNote] = useState('')
  const [custNote, setCustNote] = useState('')
  const [custPaymentReceivedDate, setCustPaymentReceivedDate] = useState(() => asiaKolkataTodayDate())
  const [doError, setDoError] = useState<string | null>(null)
  const [isAdminUser, setIsAdminUser] = useState(false)
  const [custError, setCustError] = useState<string | null>(null)

  function applyPayloadToForm(next: SettlementPayload, baseCard: RepairCard) {
    const h = next.header
    const c = next.card
    const billed = c.billed_amount ?? h?.invoice_amount ?? baseCard.billed_amount
    setInvoiceNumber(h?.invoice_number ?? next.suggested_invoice?.invoice_number ?? '')
    setInvoiceDate(h?.invoice_date ?? next.suggested_invoice?.invoice_date ?? '')
    setInvoiceAmount(billed != null ? String(billed) : '')
    setInvoiceReason(h?.invoice_amount_variance_reason ?? '')
    const dAmt = c.do_amount ?? h?.do_amount ?? baseCard.do_amount
    setDoAmount(dAmt != null ? String(dAmt) : '')
  }

  async function load() {
    setLoading(true)
    try {
      const next = await getBodyshopSettlement(card.id)
      const synced = await trySyncBodyshopInvoiceFromDms(card, { existingPayload: next })
      const finalPayload = synced.payload
      const finalCard = synced.card
      setPayload(finalPayload)
      applyPayloadToForm(finalPayload, finalCard)
      onCardChange(finalCard)
      if (synced.applied) {
        toast('Invoice number and amount synced from DMS')
      } else if (synced.conflictFlagged) {
        toast('DMS invoice differs from billing — flagged for accounts review', false)
      }
    } catch (e) {
      toast(e?.message ?? 'Failed to load settlement', false)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void fetchIsAdmin().then(setIsAdminUser).catch(() => setIsAdminUser(false))
  }, [])

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card.id, card.job_card_no])

  useEffect(() => {
    let cancelled = false
    const captured =
      card.do_amount != null && Number(card.do_amount) > 0
        ? true
        : payload?.header?.do_amount != null && Number(payload.header.do_amount) > 0
    if (captured) {
      setMailboxDoOffer(null)
      return () => {
        cancelled = true
      }
    }
    void getMailboxDoOfferForCard(card.id)
      .then((offer) => {
        if (!cancelled) setMailboxDoOffer(offer)
      })
      .catch(() => {
        if (!cancelled) setMailboxDoOffer(null)
      })
    return () => {
      cancelled = true
    }
  }, [card.id, card.do_amount, payload?.header?.do_amount])

  async function applyMailboxDo() {
    if (!mailboxDoOffer) return
    setApplyingMailboxDo(true)
    try {
      await captureInsuranceReconDoFromMail(card.id, mailboxDoOffer.mailDoInr)
      toast(`Mailbox DO ${inr(mailboxDoOffer.mailDoInr)} saved on this card`, true)
      setMailboxDoOffer(null)
      await load()
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not apply mailbox DO', false)
    } finally {
      setApplyingMailboxDo(false)
    }
  }

  useEffect(() => {
    if (!doPaymentPrefill || !doOnly || loading) return
    const main = fmtPrefillAmount(doPaymentPrefill.main)
    const gst = fmtPrefillAmount(doPaymentPrefill.gst)
    const tds = fmtPrefillAmount(doPaymentPrefill.tds)
    const ref = String(doPaymentPrefill.reference ?? '').trim()
    if (main) setMainAmt(main)
    if (gst) setGstAmt(gst)
    if (tds) setTdsAmt(tds)
    if (ref) setDoNote(ref)
    if (main || gst || tds || ref) {
      toast('Prefilled from mailbox recon — review amounts and reference, then Post payment', true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card.id, doOnly, loading, doPaymentPrefill])

  useEffect(() => {
    if (accountsReceipt) setCustPaymentReceivedDate(asiaKolkataTodayDate())
  }, [accountsReceipt, card.id])

  const header = payload?.header
  const kind = header?.customer_settlement_kind ?? card.customer_settlement_kind
  const doPay = header?.do_payment_status ?? card.do_payment_status ?? 'pending'
  const custPay = header?.customer_payment_status ?? card.customer_payment_status ?? 'pending'
  const custDiff = header?.customer_diff_amount ?? card.customer_diff_amount
  const insuranceDue = header?.insurance_due_amount
  const remaining = header?.customer_remaining_amount

  const dmsAmount = payload?.suggested_invoice?.total_invoice_amount ?? null
  const dmsMatch = compareInvoiceToDms(numOrNull(invoiceAmount), dmsAmount)
  const invoiceAmountChanged = numOrNull(invoiceAmount) !== (header?.invoice_amount ?? null)

  function billingStatusFallbacks() {
    const c = payload?.card
    return {
      partsEntry: String(c?.parts_entry_status ?? card.parts_entry_status ?? 'pending'),
      doCapture: String(c?.do_status ?? header?.do_status ?? card.do_status ?? 'pending'),
    }
  }

  async function saveHeader() {
    const nextInvoiceAmt = numOrNull(invoiceAmount)
    const nextDoAmt = numOrNull(doAmount)
    const fb = billingStatusFallbacks()
    const { partsEntryStatus: nextPartsStatus, doStatus: nextDo } = resolveBillingCaptureStatuses({
      invoiceAmount: nextInvoiceAmt,
      doAmount: nextDoAmt,
      partsEntryFallback: fb.partsEntry,
      doCaptureFallback: fb.doCapture,
    })
    if (dmsMatch.status === 'differs' && invoiceAmountChanged && !invoiceReason.trim()) {
      toast('Billed amount differs from the DMS invoice. Enter the reason for the difference to save.', false)
      return
    }
    setSavingHeader(true)
    try {
      const next = await upsertBodyshopSettlementHeader({
        repairCardId: card.id,
        partsEntryStatus: nextPartsStatus,
        invoiceNumber: invoiceNumber.trim() || null,
        invoiceDate: invoiceDate.trim() || null,
        invoiceAmount: nextInvoiceAmt,
        invoiceAmountReason: dmsMatch.status === 'differs' ? invoiceReason.trim() || null : null,
        doAmount: nextDoAmt,
        doStatus: nextDo,
      })
      setPayload(next)
      onCardChange(mergeSettlementCard(card, next))
      toast('Billing saved')
    } catch (e) {
      toast(e?.message ?? 'Save failed', false)
    } finally {
      setSavingHeader(false)
    }
  }

  async function applyDmsInvoice() {
    const inv = payload?.suggested_invoice
    if (!canAttachSuggestedDmsInvoice(inv)) {
      toast(
        inv?.invoice_number?.trim()
          ? 'DMS invoice amount is missing for this job card — enter billing manually or fix DMS import'
          : 'No DMS invoice found for this job card',
        false,
      )
      return
    }
    setSavingHeader(true)
    try {
      const alignedInvoiceAmt = inv.total_invoice_amount
      const alignedDoAmt = numOrNull(doAmount)
      const fb = billingStatusFallbacks()
      const alignedStatuses = resolveBillingCaptureStatuses({
        invoiceAmount: alignedInvoiceAmt,
        doAmount: alignedDoAmt,
        partsEntryFallback: fb.partsEntry,
        doCaptureFallback: fb.doCapture,
      })
      const { payload: next, card: aligned } = await applyDmsInvoiceAndAlignPayer({
        card,
        invoice: inv,
        partsEntryStatus: alignedStatuses.partsEntryStatus,
        doAmount: alignedDoAmt,
        doStatus: alignedStatuses.doStatus,
      })
      setPayload(next)
      setInvoiceNumber(inv.invoice_number ?? '')
      setInvoiceDate(inv.invoice_date ?? '')
      setInvoiceAmount(String(inv.total_invoice_amount))
      onCardChange(aligned)
      toast(
        inv.account
          ? 'Invoice attached. DMS bill-to saved on settlement; policy insurer unchanged.'
          : `Attached invoice ${inv.invoice_number ?? ''}`.trim(),
      )
    } catch (e) {
      toast(e?.message ?? 'Could not attach DMS invoice', false)
    } finally {
      setSavingHeader(false)
    }
  }

  const writeOffAllowed = isDoWriteOffAllowed(insuranceDue, header?.do_amount ?? card.do_amount, isAdminUser)
  const writeOffHint = (() => {
    const due = Number(insuranceDue ?? 0)
    const doAmt = Number(header?.do_amount ?? card.do_amount ?? 0)
    if (!(due > 0)) return 'No insurance due left.'
    if (!(doAmt > 0)) return 'DO amount is not captured.'
    if (writeOffAllowed) return `Writes off ${inr(due)} as a non-cash adjustment. Remark required.`
    return `Remaining ${inr(due)} is above 1% of DO (${inr(doAmt)}). Post Main / GST / TDS lines instead.`
  })()

  async function writeOffRemaining() {
    const remark = textOrNull(doNote)
    if (!remark || remark.length < 3) {
      const msg = 'Enter a Reference / Remark (reason) to write off the remaining DO'
      setDoError(msg)
      toast(msg, false)
      return
    }
    setDoError(null)
    setSavingDo(true)
    try {
      const next = await writeOffDoResidual(card.id, remark)
      setPayload(next)
      onCardChange(mergeSettlementCard(card, next))
      setDoNote('')
      toast('Remaining DO written off (not cash)')
    } catch (e: unknown) {
      const msg = settlementRpcError(e)
      setDoError(msg)
      toast(msg, false)
    } finally {
      setSavingDo(false)
    }
  }

  async function saveDoPayment(postRemaining: boolean) {
    let main = numOrNull(mainAmt)
    let gst = numOrNull(gstAmt)
    let tds = numOrNull(tdsAmt)
    const cp = numOrNull(custAmt)
    if (postRemaining) {
      const due = Number(insuranceDue ?? 0)
      if (due <= 0) {
        toast('No insurance due left to post', false)
        return
      }
      if ((main ?? 0) + (gst ?? 0) + (tds ?? 0) === 0) {
        main = due
        gst = null
        tds = null
      }
    }
    const hasDo = (main ?? 0) + (gst ?? 0) + (tds ?? 0) > 0
    const hasCp = (cp ?? 0) > 0

    if (!hasDo && !hasCp) {
      toast('Enter Main, GST, TDS, or Customer Payment (CP)', false)
      setDoError('Enter Main, GST, TDS, or Customer Payment (CP)')
      return
    }
    const cpModeError = validateDoPaymentCustomerMode(cp, cpPaymentMode)
    if (cpModeError) {
      setDoError(cpModeError)
      toast(cpModeError, false)
      return
    }
    setDoError(null)
    setSavingDo(true)
    try {
      const note = textOrNull(doNote)
      let next = payload
      if (hasDo) {
        next = await postDoRelease({
          repairCardId: card.id,
          mainAmount: main,
          gstAmount: gst,
          tdsAmount: tds,
          reference: note,
          remarks: note,
        })
      }
      if (hasCp && cp != null) {
        next = await postCustomerAmount({
          repairCardId: card.id,
          amount: cp,
          reference: note,
          remarks: note,
          paymentMode: cpPaymentMode,
        })
      }
      if (next) {
        setPayload(next)
        onCardChange(mergeSettlementCard(card, next))
      }
      setMainAmt('')
      setGstAmt('')
      setTdsAmt('')
      setCustAmt('')
      setCpPaymentMode('')
      setDoNote('')
      toast(hasDo && hasCp ? 'DO and Customer payments posted' : hasCp ? 'Customer payment posted' : 'DO payment posted')
    } catch (e: unknown) {
      const msg = settlementRpcError(e)
      setDoError(msg)
      toast(msg, false)
    } finally {
      setSavingDo(false)
    }
  }

  async function saveAccountsDoReceipt(postRemaining: boolean) {
    let amt = numOrNull(doReceiptAmt)
    if (postRemaining) {
      const due = Number(insuranceDue ?? 0)
      if (due <= 0) {
        toast('No insurance due left to post', false)
        return
      }
      amt = due
    }
    if (amt === null || amt <= 0) {
      toast('Enter amount received from insurance / DO', false)
      return
    }
    setDoError(null)
    setSavingDo(true)
    try {
      const note = textOrNull(doNote)
      const next = await postDoRelease({
        repairCardId: card.id,
        mainAmount: amt,
        gstAmount: null,
        tdsAmount: null,
        reference: note,
        remarks: note,
      })
      setPayload(next)
      onCardChange(mergeSettlementCard(card, next))
      setDoReceiptAmt('')
      setDoNote('')
      toast(postRemaining ? 'Remaining DO posted as received' : 'DO receipt posted')
    } catch (e: unknown) {
      const msg = settlementRpcError(e)
      setDoError(msg)
      toast(msg, false)
    } finally {
      setSavingDo(false)
    }
  }

  async function saveCustomer(postRemaining: boolean) {
    let amt = numOrNull(custAmt)
    if (postRemaining) {
      amt = remaining != null ? Number(remaining) : amt
    }
    if (amt === null || amt <= 0) {
      toast(kind === 'refund' ? 'Enter refund amount' : 'Enter amount received from customer', false)
      return
    }
    const modeError = validateDoPaymentCustomerMode(amt, custPaymentMode, CUSTOMER_DIFF_PAYMENT_MODE_REQUIRED)
    if (modeError) {
      setCustError(modeError)
      toast(modeError, false)
      return
    }
    // A customer may pay more than is due; the extra needs a reason in Reference / Remark.
    if (kind === 'due' && !postRemaining && amt > Math.max(0, Number(remaining ?? 0)) && !textOrNull(custNote)) {
      const msg = 'Customer is paying more than is due. Enter the reason in Reference / Remark.'
      setCustError(msg)
      toast(msg, false)
      return
    }
    let txnDate: string | null = null
    if (accountsReceipt) {
      const receivedDate = custPaymentReceivedDate.trim()
      if (!/^\d{4}-\d{2}-\d{2}$/.test(receivedDate)) {
        const msg = 'Enter the payment received date.'
        setCustError(msg)
        toast(msg, false)
        return
      }
      txnDate = receivedDate
    }
    setCustError(null)
    setSavingCust(true)
    try {
      const note = textOrNull(custNote)
      const next = await postCustomerAmount({
        repairCardId: card.id,
        amount: amt,
        txnDate,
        reference: note,
        remarks: note,
        paymentMode: custPaymentMode,
      })
      setPayload(next)
      onCardChange(mergeSettlementCard(card, next))
      setCustAmt('')
      setCustPaymentMode('')
      setCustNote('')
      if (accountsReceipt) setCustPaymentReceivedDate(asiaKolkataTodayDate())
      toast(kind === 'refund' ? 'Refund posted' : 'Customer receipt posted')
    } catch (e: unknown) {
      const msg = settlementRpcError(e)
      setCustError(msg)
      toast(msg, false)
    } finally {
      setSavingCust(false)
    }
  }

  async function reverseLine(id: number) {
    try {
      const next = await reverseSettlementLine(id, 'reversed from Billing')
      setPayload(next)
      onCardChange(mergeSettlementCard(card, next))
      toast('Line reversed')
    } catch (e) {
      toast(e?.message ?? 'Reverse failed', false)
    }
  }

  if (loading && !payload) {
    return <div className="brx-panel"><div className="brx-panel-h">Loading settlement…</div></div>
  }

  const payType = String(card.payment_type ?? '').toLowerCase()
  const liabilityReady = kind === 'due' || kind === 'refund'
  const kindLabel = kind === 'refund'
    ? 'Customer Refund'
    : kind === 'none'
      ? 'Settled'
      : kind === 'due'
        ? 'Recoverable from customer'
        : payType === 'foc'
          ? 'Free of cost'
          : payType === 'cash'
            ? 'Awaiting liability calculation'
            : 'Awaiting invoice and DO'
  const lines = [...(payload?.lines ?? [])].sort((a, b) =>
    String(b.created_at).localeCompare(String(a.created_at)),
  )
  const doCaptured = (header?.do_amount ?? card.do_amount) != null
  const doReceived = String(doPay ?? '').toLowerCase() === 'received'
  const custReceived = String(custPay ?? '').toLowerCase() === 'received'
  const extraDo = Math.max(
    0,
    Math.round(
      ((Number(header?.do_released_amount ?? 0) || 0) - (Number(header?.do_amount ?? card.do_amount ?? 0) || 0)) * 100,
    ) / 100,
  )

  const canReverseLine = (line: { is_reversed: boolean; line_type: string; party: string }) => {
    if (line.is_reversed || line.line_type === 'reversal') return false
    if (accountsReceipt || (!doOnly && !customerOnly)) return true
    if (customerOnly) return line.party === 'customer'
    return (line.party === 'insurance' && (line.line_type === 'do_component' || line.line_type === 'waiver'))
      || (line.party === 'customer' && line.line_type === 'receipt')
  }

  return (
    <>
      {!doOnly && !customerOnly && !accountsReceipt && (
      <div className="brx-panel">
        <div className="brx-panel-h">Billing &amp; DO (stages 15–16)</div>
        <p style={{ margin: '0 0 12px', fontSize: '0.78rem', color: 'var(--text-2)' }}>
          Invoice and DO stages update automatically from the amounts below.
        </p>
        {payload?.payer_mismatch && (
          <div className="brx-settle-banner">
            Policy on card: {card.insurance_company || '—'} · DMS bill-to:{' '}
            {payload.suggested_invoice?.account || header?.invoice_account || '—'}
            {(() => {
              const account = payload?.suggested_invoice?.account ?? header?.invoice_account ?? null
              const parts = parseBodyshopBillTo(account)
              return parts.extracted_insurer
                ? ` · Invoice insurer (extract): ${parts.extracted_insurer}`
                : ''
            })()}
          </div>
        )}
        {doCaptured && header?.needs_accounts_review && (
          <div className="brx-settle-banner">
            Old Payment Received had no posted lines. Both payment statuses are Pending until amounts are posted.
          </div>
        )}
        <div className="brx-form-grid-2">
          <label className="brx-field">
            <span className="brx-field-label">Invoice number</span>
            <input className="inp" value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} />
          </label>
          <label className="brx-field">
            <span className="brx-field-label">Invoice date</span>
            <input className="inp" type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} />
          </label>
          <label className="brx-field">
            <span className="brx-field-label">Invoice / Billed Amount (₹)</span>
            <input className="inp" type="number" value={invoiceAmount} onChange={(e) => setInvoiceAmount(e.target.value)} />
            {dmsMatch.status === 'match' && (
              <span style={{ color: '#16a34a', fontSize: '0.78rem', marginTop: 4 }}>
                ✓ Matches DMS invoice {inr(dmsAmount)}
              </span>
            )}
            {dmsMatch.status === 'differs' && (
              <span style={{ color: '#dc2626', fontSize: '0.78rem', marginTop: 4 }}>
                ⚠ Differs from DMS invoice {inr(dmsAmount)} by {inr(Math.abs(dmsMatch.diff))}
                {dmsMatch.diff > 0 ? ' (higher)' : ' (lower)'}
              </span>
            )}
            {dmsMatch.status === 'no_dms' && (
              <span style={{ color: 'var(--text-2)', fontSize: '0.78rem', marginTop: 4 }}>
                No DMS invoice amount to compare with
              </span>
            )}
          </label>
          {dmsMatch.status === 'differs' && (
            <label className="brx-field">
              <span className="brx-field-label">
                Reason for difference from DMS<span style={{ color: '#ef4444', marginLeft: 4 }}>*</span>
              </span>
              <input
                className="inp"
                value={invoiceReason}
                onChange={(e) => setInvoiceReason(e.target.value)}
                placeholder="e.g. revised bill, DMS not yet updated"
              />
            </label>
          )}
          <label className="brx-field">
            <span className="brx-field-label">DO Amount (₹)</span>
            <input className="inp" type="number" value={doAmount} onChange={(e) => setDoAmount(e.target.value)} />
          </label>
          {doCaptured && (
          <div className="brx-field">
            <span className="brx-field-label">Customer Diff</span>
            <div className="inp" style={{ display: 'flex', alignItems: 'center', background: 'var(--bg)', color: 'var(--text-2)' }}>
              {inr(custDiff)} · {kindLabel}
            </div>
          </div>
          )}
          <div className="brx-field">
            <span className="brx-field-label">Policy company on card</span>
            <div className="inp" style={{ display: 'flex', alignItems: 'center', background: 'var(--bg)', color: 'var(--text-2)' }}>
              {card.insurance_company || '—'}
            </div>
          </div>
          <div className="brx-field">
            <span className="brx-field-label">DMS invoice</span>
            <div className="inp" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', background: 'var(--bg)' }}>
              <span>{payload?.suggested_invoice?.invoice_number ?? header?.invoice_number ?? '—'}</span>
              {(payload?.suggested_invoice?.account || header?.invoice_account) && (
                <span style={{ color: 'var(--text-2)' }}>{payload?.suggested_invoice?.account ?? header?.invoice_account}</span>
              )}
              {canAttachSuggestedDmsInvoice(payload?.suggested_invoice) && (
                <button type="button" className="btn" onClick={() => void applyDmsInvoice()} disabled={savingHeader}>
                  Use DMS invoice
                </button>
              )}
            </div>
          </div>
          <div className="brx-grid-full">
            <button className="btn btn--primary" type="button" onClick={() => void saveHeader()} disabled={savingHeader}>
              {savingHeader ? 'Saving…' : 'Save Billing & DO'}
            </button>
          </div>
        </div>
      </div>
      )}

      {(doOnly || accountsReceipt) && !doCaptured && (
        <div className="brx-panel">
          <div className="brx-panel-h">{accountsReceipt ? 'Section A · DO / Insurance Payment' : 'Stage 17 · DO Payment'}</div>
          {mailboxDoOffer ? (
            <div className="brx-settle-banner" style={{ marginBottom: 10 }}>
              <p style={{ margin: '0 0 8px' }}>
                Insurer mail has <strong>DO {inr(mailboxDoOffer.mailDoInr)}</strong>
                {mailboxDoOffer.claimRaw ? ` for claim ${mailboxDoOffer.claimRaw}` : ''}. Capture it on this card to
                enable insurance posting.
              </p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn--primary btn--sm"
                  disabled={applyingMailboxDo}
                  onClick={() => void applyMailboxDo()}
                >
                  {applyingMailboxDo ? 'Saving…' : 'Apply mailbox DO & save'}
                </button>
                <Link className="btn btn--sm" to="/bodyshop-recovery">
                  Open mailbox recon
                </Link>
              </div>
            </div>
          ) : (
            <div className="brx-settle-status">
              DO amount is not captured on this card, so insurance posting is not available. If mail already has a DO,
              use <Link to="/bodyshop-recovery">Bodyshop Recovery → Mailbox recon → DO missing</Link> or enter DO under
              Billing on the repair card.
            </div>
          )}
        </div>
      )}

      {doCaptured && accountsReceipt && (
      <div className="brx-panel">
        <div className="brx-panel-h">Section A · DO / Insurance Payment</div>
        <div className="brx-settle-status">
          <span className={`brx-settle-pill is-${String(doPay ?? 'pending').toLowerCase()}`}>{statusLabel(doPay)}</span>
          <span>DO Payment Status — auto from posted Insurance / DO receipts</span>
        </div>
        <div className="brx-form-grid-2" style={{ marginBottom: 12 }}>
          <div className="brx-field">
            <span className="brx-field-label">DO Amount</span>
            <div className="inp" style={{ display: 'flex', alignItems: 'center', background: 'var(--bg)', fontWeight: 600 }}>
              {inr(header?.do_amount ?? card.do_amount)}
            </div>
            <DoMailLink key={card.id} cardId={card.id} doAmount={header?.do_amount ?? card.do_amount} />
          </div>
          <div className="brx-field">
            <span className="brx-field-label">DO Amount Received / Released</span>
            <div className="inp" style={{ display: 'flex', alignItems: 'center', background: 'var(--bg)', fontWeight: 600 }}>
              {inr(header?.do_released_amount ?? 0)}
            </div>
          </div>
          <div className="brx-field">
            <span className="brx-field-label">Remaining DO / Insurance Due</span>
            <div className="inp" style={{ display: 'flex', alignItems: 'center', background: 'var(--bg)', fontWeight: 600 }}>
              {inr(insuranceDue)}
            </div>
          </div>
          <div className="brx-field">
            <span className="brx-field-label">DO Payment Status</span>
            <div className="inp" style={{ display: 'flex', alignItems: 'center', background: 'var(--bg)', fontWeight: 600 }}>
              {statusLabel(doPay)}
            </div>
          </div>
        </div>
        {doReceived ? (
          <div className="brx-settle-status">
            DO / insurance is fully posted. Extra amount can still be entered below. Who and when for each line are in Posted entries.
          </div>
        ) : null}
        <div className="brx-form-grid-2">
          <label className="brx-field">
            <span className="brx-field-label">Amount received from Insurance / DO (₹)</span>
            <input className="inp" type="number" value={doReceiptAmt} onChange={(e) => setDoReceiptAmt(e.target.value)} />
          </label>
          <label className="brx-field brx-grid-full">
            <span className="brx-field-label">Reference / Remark</span>
            <input
              className="inp"
              value={doNote}
              onChange={(e) => setDoNote(e.target.value)}
              placeholder="UTR, cheque, or note"
            />
          </label>
          <div className="brx-grid-full" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn btn--primary" type="button" disabled={savingDo} onClick={() => void saveAccountsDoReceipt(false)}>
              {savingDo ? 'Posting…' : 'Post DO Receipt'}
            </button>
            <button className="btn" type="button" title={writeOffHint} disabled={savingDo || !writeOffAllowed} onClick={() => void writeOffRemaining()}>
              Write off remaining DO (≤1%)
            </button>
            <span style={{ fontSize: 12, color: 'var(--muted)', alignSelf: 'center' }}>{writeOffHint}</span>
            {doError && <div className="brx-settle-error">{doError}</div>}
          </div>
        </div>
      </div>
      )}

      {doCaptured && !customerOnly && !accountsReceipt && (
      <div className="brx-panel">
        <div className="brx-panel-h">Stage 17 · DO Payment</div>
        <div className="brx-settle-status">
          <span className={`brx-settle-pill is-${String(doPay ?? 'pending').toLowerCase()}`}>{statusLabel(doPay)}</span>
          <span>Auto from posted Main + GST + TDS — not a dropdown</span>
        </div>
        <div className="brx-form-grid-2" style={{ marginBottom: 12 }}>
          <div className="brx-field">
            <span className="brx-field-label">Insurance due</span>
            <div className="inp" style={{ display: 'flex', alignItems: 'center', background: 'var(--bg)', fontWeight: 600 }}>
              {inr(insuranceDue)}
            </div>
          </div>
          <div className="brx-field">
            <span className="brx-field-label">Customer payment (CP)</span>
            <div className="inp" style={{ display: 'flex', alignItems: 'center', background: 'var(--bg)', fontWeight: 600 }}>
              {inr(header?.customer_posted_amount ?? 0)}
            </div>
          </div>
          {extraDo > 0 && (
            <div className="brx-field">
              <span className="brx-field-label">Extra over DO</span>
              <div className="inp" style={{ display: 'flex', alignItems: 'center', background: 'var(--bg)', fontWeight: 600 }}>
                {inr(extraDo)}
              </div>
            </div>
          )}
        </div>
        {doReceived ? (
          <div className="brx-settle-status" style={{ marginBottom: 12 }}>
            DO is fully posted. Extra Main / GST / TDS can still be entered. Who and when for each line are in Posted entries.
          </div>
        ) : null}
        <div className="brx-form-grid-2">
          <label className="brx-field">
            <span className="brx-field-label">Main (₹)</span>
            <input className="inp" type="number" value={mainAmt} onChange={(e) => setMainAmt(e.target.value)} />
          </label>
          <label className="brx-field">
            <span className="brx-field-label">GST (₹)</span>
            <input className="inp" type="number" value={gstAmt} onChange={(e) => setGstAmt(e.target.value)} />
          </label>
          <label className="brx-field">
            <span className="brx-field-label">TDS (₹)</span>
            <input className="inp" type="number" value={tdsAmt} onChange={(e) => setTdsAmt(e.target.value)} />
          </label>
          <label className="brx-field">
            <span className="brx-field-label">Customer payment (CP) (₹)</span>
            <input
              className="inp"
              type="number"
              value={custAmt}
              onChange={(e) => {
                setCustAmt(e.target.value)
                if (doError) setDoError(null)
              }}
              placeholder="0.00"
            />
          </label>
          <div className="brx-do-cp-note-row brx-grid-full">
            <label className="brx-field">
              <span className="brx-field-label">Reference / Remark</span>
              <input
                className="inp"
                value={doNote}
                onChange={(e) => setDoNote(e.target.value)}
                placeholder="UTR, cheque, or note"
              />
            </label>
            <label className="brx-field">
              <span className="brx-field-label">
                CP Mode of Payment
                {Number(numOrNull(custAmt) ?? 0) > 0 && <span style={{ color: '#ef4444', marginLeft: 4 }}>*</span>}
              </span>
              <select
                className="sel"
                value={cpPaymentMode}
                onChange={(e) => {
                  setCpPaymentMode(e.target.value)
                  if (doError) setDoError(null)
                }}
              >
                <option value="">Select mode</option>
                {ACCOUNTS_PAYMENT_MODES.map((m) => (
                  <option key={m.value} value={m.value}>{m.label}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="brx-grid-full" style={{ fontSize: 13, color: 'var(--muted)' }}>
            Post any combination — Main, GST, TDS, and Customer Payment (CP) can be saved separately or together. Extra over the DO amount is allowed. Each save stores who posted it, when, and this reference.
          </div>
          <div className="brx-grid-full" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button className="btn btn--primary" type="button" disabled={savingDo} onClick={() => void saveDoPayment(false)}>
              {savingDo ? 'Posting…' : 'Post payment'}
            </button>
            <button className="btn" type="button" title={writeOffHint} disabled={savingDo || !writeOffAllowed} onClick={() => void writeOffRemaining()}>
              Write off remaining DO (≤1%)
            </button>
            <span style={{ fontSize: 12, color: 'var(--muted)', alignSelf: 'center' }}>{writeOffHint}</span>
            {doError && <div className="brx-settle-error">{doError}</div>}
          </div>
        </div>
      </div>
      )}

      {(customerOnly || accountsReceipt || (!doOnly && doCaptured)) && (
      <div className="brx-panel">
        <div className="brx-panel-h">{accountsReceipt ? 'Section B · Customer Difference Payment' : 'Stage 17 · Customer Diff Payment'}</div>
        <div className="brx-settle-status">
          <span className={`brx-settle-pill is-${String(custPay ?? 'pending').toLowerCase()}`}>{statusLabel(custPay)}</span>
          <span>{kindLabel} — auto from posted amounts</span>
        </div>
        <div className="brx-form-grid-2" style={{ marginBottom: 12 }}>
          <div className="brx-field">
            <span className="brx-field-label">Customer Difference</span>
            <div className="inp" style={{ display: 'flex', alignItems: 'center', background: 'var(--bg)', fontWeight: 600 }}>
              {inr(custDiff)} · {kindLabel}
            </div>
          </div>
          <div className="brx-field">
            <span className="brx-field-label">Customer Received</span>
            <div className="inp" style={{ display: 'flex', alignItems: 'center', background: 'var(--bg)', fontWeight: 600 }}>
              {inr(header?.customer_posted_amount ?? 0)}
            </div>
          </div>
          <div className="brx-field">
            <span className="brx-field-label">Customer Remaining</span>
            <div className="inp" style={{ display: 'flex', alignItems: 'center', background: 'var(--bg)', fontWeight: 600 }}>
              {inr(remaining)}
            </div>
          </div>
          <div className="brx-field">
            <span className="brx-field-label">Customer Payment Status</span>
            <div className="inp" style={{ display: 'flex', alignItems: 'center', background: 'var(--bg)', fontWeight: 600 }}>
              {statusLabel(custPay)}
            </div>
          </div>
        </div>
        {!liabilityReady && kind !== 'none' ? (
          <div className="brx-settle-status brx-grid-full">
            {payType === 'cash'
              ? 'Customer amount is not on the ledger yet. Reload this page, or open Invoice & payment and save the invoice again.'
              : 'Customer liability is not set yet. Complete billing (invoice and DO for insurance jobs) first.'}
          </div>
        ) : kind === 'none' || (custReceived && kind !== 'due') ? (
          <div className="brx-settle-status">
            {kind === 'none' ? 'Nothing to collect or refund.' : 'Customer side is fully posted. Who and when for each line are in Posted entries.'}
          </div>
        ) : (
          <div className="brx-form-grid-2">
            {kind === 'due' && custReceived && (
              <div className="brx-settle-status brx-grid-full">
                Customer has paid in full. Post a receipt here only if the customer paid extra, with the reason in Reference / Remark.
              </div>
            )}
            {kind === 'due' && !custReceived && Number(numOrNull(custAmt) ?? 0) > Math.max(0, Number(remaining ?? 0)) && (
              <div className="brx-settle-status brx-grid-full">
                Customer is paying {inr(Number(numOrNull(custAmt) ?? 0) - Math.max(0, Number(remaining ?? 0)))} more than is due. Enter the reason in Reference / Remark.
              </div>
            )}
            <label className="brx-field">
              <span className="brx-field-label">{kind === 'refund' ? 'Amount refunded (₹)' : 'Amount received from Customer (₹)'}</span>
              <input
                className="inp"
                type="number"
                value={custAmt}
                onChange={(e) => {
                  setCustAmt(e.target.value)
                  if (custError) setCustError(null)
                }}
              />
            </label>
            <label className="brx-field">
              <span className="brx-field-label">
                Mode of Payment
                {Number(numOrNull(custAmt) ?? 0) > 0 && <span style={{ color: '#ef4444', marginLeft: 4 }}>*</span>}
              </span>
              <select
                className="sel"
                value={custPaymentMode}
                onChange={(e) => {
                  setCustPaymentMode(e.target.value)
                  if (custError) setCustError(null)
                }}
              >
                <option value="">Select mode</option>
                {ACCOUNTS_PAYMENT_MODES.map((m) => (
                  <option key={m.value} value={m.value}>{m.label}</option>
                ))}
              </select>
            </label>
            {accountsReceipt && (
              <label className="brx-field">
                <span className="brx-field-label">
                  Payment received date
                  {Number(numOrNull(custAmt) ?? 0) > 0 && <span style={{ color: '#ef4444', marginLeft: 4 }}>*</span>}
                </span>
                <input
                  className="inp"
                  type="date"
                  value={custPaymentReceivedDate}
                  required
                  onChange={(e) => {
                    setCustPaymentReceivedDate(e.target.value)
                    if (custError) setCustError(null)
                  }}
                />
              </label>
            )}
            <label className="brx-field brx-grid-full">
              <span className="brx-field-label">Reference / Remark</span>
              <input
                className="inp"
                value={custNote}
                onChange={(e) => setCustNote(e.target.value)}
                placeholder={kind === 'due' && Number(numOrNull(custAmt) ?? 0) > Math.max(0, Number(remaining ?? 0)) ? 'Reason for the extra amount (required), UTR or cheque' : 'UTR, cheque, or note'}
              />
            </label>
            <div className="brx-grid-full" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button className="btn btn--primary" type="button" disabled={savingCust} onClick={() => void saveCustomer(false)}>
                {savingCust ? 'Posting…' : kind === 'refund' ? 'Post refund' : 'Post Customer Receipt'}
              </button>
              <button className="btn" type="button" disabled={savingCust || !(Number(remaining) > 0)} onClick={() => void saveCustomer(true)}>
                Post Remaining Customer Amount as Received
              </button>
              {custError && <div className="brx-settle-error">{custError}</div>}
            </div>
          </div>
        )}
        {accountsReceipt && kind === 'due' && (
          <CustomerDiscountPanel
            source="bodyshop"
            sourceId={card.id}
            originalPayable={custDiff != null ? Math.abs(Number(custDiff)) : null}
            received={Number(header?.customer_posted_amount ?? 0)}
            discountFromStatus={Number(header?.customer_discount_amount ?? 0)}
            remaining={remaining != null ? Number(remaining) : null}
            paymentStatusLabel={statusLabel(custPay)}
            canModify={accountsCanModify}
            flash={toast}
            onUpdated={() => void load()}
          />
        )}
      </div>
      )}

      {(customerOnly || accountsReceipt || doCaptured) && (
      <>
      <div className="brx-panel">
        <div className="brx-panel-h">Settlement summary</div>
        <div className="brx-billing-summary">
          <div className="brx-billing-summary-grid brx-settle-summary-grid">
            {(accountsReceipt ? [
              ['Invoice Amount', header?.invoice_amount ?? card.billed_amount],
              ['DO Amount', header?.do_amount ?? card.do_amount],
              ['DO Received', header?.do_released_amount],
              ['DO Remaining', insuranceDue],
              ...(extraDo > 0 ? [['Extra over DO', extraDo] as const] : []),
              ['Customer Difference', custDiff],
              ['Customer Received', header?.customer_posted_amount ?? 0],
              ['Customer Discount', header?.customer_discount_amount ?? 0],
              ['Customer Remaining', remaining],
              ['Total Outstanding', header?.outstanding_amount],
            ] as const : [
              ['Invoice', header?.invoice_amount ?? card.billed_amount],
              ...(!customerOnly ? [
                ['DO', header?.do_amount ?? card.do_amount],
                ['Released', header?.do_released_amount],
                ['Insurance due', insuranceDue],
                ...(extraDo > 0 ? [['Extra over DO', extraDo] as const] : []),
              ] as const : []),
              ['Customer payment (CP)', header?.customer_posted_amount ?? 0],
              ...(!doOnly ? [
                ['Customer diff', custDiff],
                ['Remaining', remaining],
                ...(!customerOnly ? [['Outstanding', header?.outstanding_amount] as const] : []),
              ] as const : []),
            ]).map(([l, v]) => (
              <div key={String(l)}>
                <div className="brx-billing-k">{l}</div>
                <div className="brx-billing-v">{inr(v as number | null)}</div>
              </div>
            ))}
            {accountsReceipt && (
              <div>
                <div className="brx-billing-k">Overall Payment Status</div>
                <div className="brx-billing-v">
                  <span className={`brx-settle-pill is-${String(header?.derived_payment_status ?? card.payment_status ?? 'pending').toLowerCase()}`}>
                    {statusLabel(header?.derived_payment_status ?? card.payment_status)}
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="brx-panel">
        <div className="brx-panel-h">Posted entries</div>
        {lines.length === 0 ? (
          <div className="brx-settle-status">No payment lines yet.</div>
        ) : (
          <table className="brx-settle-table">
            <thead>
              <tr>
                <th>{accountsReceipt ? 'Received Date' : 'When'}</th>
                <th>Source</th>
                <th>Type</th>
                <th>Mode</th>
                <th>Amount</th>
                <th>Reference / Remark</th>
                <th>By</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => (
                <tr key={line.id} className={line.is_reversed || line.line_type === 'reversal' ? 'is-reversed' : undefined}>
                  <td>{accountsReceipt ? formatLineReceivedWhen(line) : formatWhen(line.created_at)}</td>
                  <td>{partyLabel(line.party)}</td>
                  <td>{line.component === 'WAIVER' ? 'WRITE-OFF (non-cash)' : line.component}{line.line_type === 'reversal' ? ' · reversal' : ''}{line.is_reversed ? ' · reversed' : ''}</td>
                  <td>{customerPaymentModeDisplay(line)}</td>
                  <td>{inr(line.amount)}</td>
                  <td className="brx-settle-ref">{lineRefRemark(line)}</td>
                  <td>{line.actor_email || '—'}</td>
                  <td>
                    {canReverseLine(line) && (
                      <button type="button" className="btn" onClick={() => void reverseLine(line.id)}>Reverse</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      </>
      )}
    </>
  )
}
