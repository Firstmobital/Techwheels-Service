import { Fragment, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  APPLIED_AUTO_ADVICE_AMOUNT_LABEL,
  fmtAppliedAutoMailOrUnverified,
  fmtAppliedAutoMailboxReceived,
  type AppliedAutoDrillRow,
} from '../lib/bodyshopRecoveryPreviewAppliedAuto'
import {
  fetchAppliedAutoAdviceHistory,
  type AppliedAutoAdviceHistoryBundle,
} from '../lib/bodyshopRecoveryPreviewAppliedAutoHistory'

function inr(v: number | null | undefined, detailed = false) {
  if (v == null || Number.isNaN(Number(v))) return '—'
  return `₹${Number(v).toLocaleString('en-IN', {
    minimumFractionDigits: detailed ? 2 : 0,
    maximumFractionDigits: detailed ? 2 : 0,
  })}`
}

function fmtApplyDateTime(iso: string | null | undefined) {
  if (!iso) return '—'
  return `${new Date(iso).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  })} IST`
}

function mailCell(first: AppliedAutoDrillRow['advice_first'] | AppliedAutoDrillRow['do_first']) {
  if (!first) return '—'
  return fmtAppliedAutoMailOrUnverified(first, fmtAppliedAutoMailboxReceived)
}

type Props = {
  rows: AppliedAutoDrillRow[]
}

export function AppliedAutoUniqueTableRows({ rows }: Props) {
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set())
  const [historyByCard, setHistoryByCard] = useState<Map<number, AppliedAutoAdviceHistoryBundle>>(() => new Map())
  const [historyLoading, setHistoryLoading] = useState<Set<number>>(() => new Set())
  const [historyErr, setHistoryErr] = useState<Map<number, string>>(() => new Map())

  const toggleHistory = async (row: AppliedAutoDrillRow) => {
    const id = row.repair_card_id
  const next = new Set(expanded)
    if (next.has(id)) {
      next.delete(id)
      setExpanded(next)
      return
    }
    next.add(id)
    setExpanded(next)
    if (!row.advice_match_key || historyByCard.has(id)) return
    const loading = new Set(historyLoading)
    loading.add(id)
    setHistoryLoading(loading)
    try {
      const bundle = await fetchAppliedAutoAdviceHistory(id, row.advice_match_key)
      if (bundle) {
        setHistoryByCard((m) => new Map(m).set(id, bundle))
      }
      setHistoryErr((m) => {
        const n = new Map(m)
        n.delete(id)
        return n
      })
    } catch (e) {
      setHistoryErr((m) => new Map(m).set(id, e instanceof Error ? e.message : String(e)))
    } finally {
      setHistoryLoading((s) => {
        const n = new Set(s)
        n.delete(id)
        return n
      })
    }
  }

  if (rows.length === 0) {
    return (
      <tr>
        <td colSpan={14}>No automatic applies in this period and filter.</td>
      </tr>
    )
  }

  return (
    <>
      {rows.map((r) => {
        const canExpand = Boolean(r.advice_match_key && r.advice_applied)
        const open = expanded.has(r.repair_card_id)
        const hist = historyByCard.get(r.repair_card_id)
        return (
          <Fragment key={r.repair_card_id}>
            <tr>
              <td title={r.job_card_no}>{r.job_card_short}</td>
              <td>{r.reg_number ?? '—'}</td>
              <td>{r.invoice_number ?? '—'}</td>
              <td>{r.insurance_company ?? '—'}</td>
              <td title={r.advice_first?.match_key ?? r.do_first?.match_key ?? undefined}>
                {r.claim_no ?? '—'}
              </td>
              <td className="num">{inr(r.do_first?.amount_inr, true)}</td>
              <td>{mailCell(r.do_first)}</td>
              <td title={r.do_first?.first_applied_at ?? undefined}>
                {fmtApplyDateTime(r.do_first?.applied_at)}
              </td>
              <td className="num">{inr(r.invoice_first?.amount_inr, true)}</td>
              <td>{fmtApplyDateTime(r.invoice_first?.applied_at)}</td>
              <td className="num" title={APPLIED_AUTO_ADVICE_AMOUNT_LABEL}>
                {inr(r.advice_first?.amount_inr, true)}
              </td>
              <td>{mailCell(r.advice_first)}</td>
              <td title={r.advice_first?.first_applied_at ?? undefined}>
                {fmtApplyDateTime(r.advice_first?.applied_at)}
              </td>
              <td>
                {canExpand ? (
                  <button type="button" className="recov-ar-linkish" onClick={() => void toggleHistory(r)}>
                    {open ? 'Hide' : 'History'}
                  </button>
                ) : (
                  '—'
                )}
                <Link
                  className="recov-ar-inv-meta"
                  to={`/bodyshop-repair/board/car/${r.repair_card_id}`}
                  style={{ display: 'block' }}
                >
                  Card
                </Link>
              </td>
            </tr>
            {open && canExpand ? (
              <tr>
                <td colSpan={14}>
                  {historyLoading.has(r.repair_card_id) ? (
                    <p className="recov-ar-inv-meta">Loading advice history…</p>
                  ) : historyErr.has(r.repair_card_id) ? (
                    <p className="recov-pagehead-hint">History load failed: {historyErr.get(r.repair_card_id)}</p>
                  ) : hist && hist.entries.length > 0 ? (
                    <div className="recov-ar-applied-auto-history">
                      <p className="recov-ar-inv-meta">
                        Advice application history · claim <strong>{r.claim_no}</strong>
                        {hist.ledger_note ? <> · {hist.ledger_note}</> : null}
                      </p>
                      <table className="brx-recov-table brx-recov-preview-table recov-ar-table">
                        <thead>
                          <tr>
                            <th className="num">Net (advice)</th>
                            <th>UTR</th>
                            <th>Advice mail</th>
                            <th>Advice apply</th>
                          </tr>
                        </thead>
                        <tbody>
                          {hist.entries.map((e) => (
                            <tr key={e.event_id}>
                              <td className="num">{inr(e.net_inr, true)}</td>
                              <td>{e.utr ?? '—'}</td>
                              <td>{e.mail_label}</td>
                              <td>{e.apply_unverified ? 'Unverified' : (e.apply_label ?? 'Unverified')}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p className="recov-ar-inv-meta">No validated payment advisory rows for linked claim.</p>
                  )}
                </td>
              </tr>
            ) : null}
          </Fragment>
        )
      })}
    </>
  )
}