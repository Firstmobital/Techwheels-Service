// Bank Statement tab, laid out like Ops Billing → Payment Inbox: every credit from the bank (via the
// Payment Inbox sync) in one list, with the renewal customer it is probably for. Accounts confirm a sure
// match in one click, check a likely one in the side panel, find the case for an unknown one, or mark the
// money as not from a customer. Matching goes through ira_allocate; nothing here changes the Payment Inbox.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  allocate, balanceDue, bestMatchForTxns, classifyTxn, fetchLedger, fetchLedgerByIds, fetchTxns, suggestForTxn, syncPaymentInbox,
  type BankTxn, type BestMatch, type LedgerRow, type Suggestion,
} from '../../lib/api/insuranceRenewalAccounts'
import { NON_INSURANCE_KINDS, addDays, errText, fmtDate, inr, todayYmd, type ViewProps } from './shared'

type Lane = 'sure' | 'check' | 'unknown' | 'not_customer' | 'done'
type Chip = 'all' | Lane
const LOOKBACK_DAYS = 45

/** Sure = exact UTR or a strong score well ahead of the next case; Likely = some case fits; else not known. */
function tier(m: BestMatch | undefined): 'sure' | 'likely' | 'none' {
  if (!m || !m.renewal_id || m.score === null) return 'none'
  const gap = m.runner_up === null ? Infinity : m.score - m.runner_up
  if (m.reasons.includes('Exact UTR from payment proof') && gap > 0) return 'sure'
  if (m.score >= 60 && gap >= 20) return 'sure'
  return 'likely'
}

function laneOf(t: BankTxn, m: BestMatch | undefined): Lane {
  if (t.category === 'non_insurance') return 'not_customer'
  if (t.unallocated <= 0.5) return 'done'
  const k = tier(m)
  return k === 'sure' ? 'sure' : k === 'likely' ? 'check' : 'unknown'
}

/** "BANK · NEFT · HDFC · ••1234 · INSURANCE_RENEWAL" → source word and via text. */
function sourceOf(t: BankTxn) {
  const parts = (t.narration ?? '').split(' · ')
  const src = t.source === 'statement' ? 'Bank statement' : ({ BANK: 'Bank', CARD_POS: 'Card machine', RAZORPAY: 'Razorpay' } as Record<string, string>)[parts[0]] ?? (parts[0] || 'Bank')
  return { src, via: [t.method, parts[2]].filter(Boolean).join(', ') }
}

const CHIPS: Array<{ id: Chip; label: string }> = [
  { id: 'all', label: 'All' }, { id: 'sure', label: 'Ready to confirm' }, { id: 'check', label: 'Needs checking' },
  { id: 'unknown', label: 'Not known' }, { id: 'not_customer', label: 'Not from a customer' }, { id: 'done', label: 'Matched' },
]

export function PaymentInboxView({ notify, refresh, refreshKey, openCase }: ViewProps) {
  const [rows, setRows] = useState<BankTxn[]>([])
  const [matches, setMatches] = useState<Map<number, BestMatch>>(new Map())
  const [cases, setCases] = useState<Map<number, LedgerRow>>(new Map())
  const [loading, setLoading] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [chip, setChip] = useState<Chip>('all')
  const [search, setSearch] = useState('')
  const [source, setSource] = useState('')
  const [days, setDays] = useState<'' | '0' | '7' | '30'>('')
  const [sel, setSel] = useState<number | null>(null)
  const [busyId, setBusyId] = useState<number | null>(null)
  const synced = useRef(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const txns = (await fetchTxns({ creditsOnly: true, from: addDays(todayYmd(), -LOOKBACK_DAYS) }))
        .sort((a, b) => `${b.txn_date} ${b.txn_time ?? ''}`.localeCompare(`${a.txn_date} ${a.txn_time ?? ''}`))
      const open = txns.filter((t) => t.unallocated > 0.5 && t.category !== 'non_insurance').map((t) => t.id)
      const best: BestMatch[] = []
      for (let i = 0; i < open.length; i += 500) best.push(...await bestMatchForTxns(open.slice(i, i + 500)))
      const ids = [...new Set(best.map((b) => b.renewal_id).filter((x): x is number => !!x))]
      const ledger = await fetchLedgerByIds(ids)
      setRows(txns)
      setMatches(new Map(best.map((b) => [b.txn_id, b])))
      setCases(new Map(ledger.map((l) => [l.id, l])))
    } catch (e) { notify(errText(e, 'Could not load bank payments'), false) } finally { setLoading(false) }
  }, [notify])

  // Bring the latest bank credits in from the Payment Inbox once when the screen opens, then list them.
  useEffect(() => {
    if (synced.current) { void load(); return }
    synced.current = true
    setSyncing(true)
    syncPaymentInbox(addDays(todayYmd(), -LOOKBACK_DAYS))
      .catch((e) => notify(`Payment Inbox not refreshed: ${errText(e, 'sync failed')}`, false))
      .finally(() => { setSyncing(false); void load() })
  }, [refreshKey, load, notify])

  const sync = () => {
    setSyncing(true)
    syncPaymentInbox(addDays(todayYmd(), -LOOKBACK_DAYS))
      .then((r) => refresh(`Payment Inbox: ${r.new ?? 0} new payment(s)`))
      .catch((e) => notify(errText(e, 'Sync failed'), false))
      .finally(() => setSyncing(false))
  }

  const sources = useMemo(() => [...new Set(rows.map((t) => sourceOf(t).src))].sort(), [rows])
  const filtered = useMemo(() => {
    const s = search.trim().toLowerCase()
    const sinceDay = days === '' ? '' : addDays(todayYmd(), -Number(days))
    return rows.filter((t) => {
      if (source && sourceOf(t).src !== source) return false
      if (sinceDay && t.txn_date < sinceDay) return false
      if (!s) return true
      const c = cases.get(matches.get(t.id)?.renewal_id ?? -1)
      return [t.payer_name, t.payer_vpa, t.utr, t.narration, String(t.credit), c?.customer_name, c?.mobile, c?.reg_no, c?.renewal_no, c?.policy_no]
        .some((v) => v && String(v).toLowerCase().includes(s))
    })
  }, [rows, search, source, days, cases, matches])
  const counts = useMemo(() => {
    const n: Record<Chip, number> = { all: filtered.length, sure: 0, check: 0, unknown: 0, not_customer: 0, done: 0 }
    for (const t of filtered) n[laneOf(t, matches.get(t.id))]++
    return n
  }, [filtered, matches])
  const shown = chip === 'all' ? filtered : filtered.filter((t) => laneOf(t, matches.get(t.id)) === chip)
  const selected = rows.find((t) => t.id === sel) ?? null

  const confirm = async (t: BankTxn, renewal: LedgerRow, amount: number, m?: { score: number | null; reasons: string[]; claim_id: number | null }) => {
    if (!(amount > 0 && amount <= t.unallocated + 0.001)) { notify(`Amount must be between 1 and ${inr(t.unallocated, 2)}`, false); return }
    const due = Math.max(0, renewal.outstanding)
    if (amount > due + 0.5 && !window.confirm(`${inr(amount, 2)} is more than ${renewal.renewal_no}'s balance (${inr(due, 2)}). The extra becomes excess on the case. Confirm?`)) return
    setBusyId(t.id)
    try {
      await allocate(t.id, [{ renewal_id: renewal.id, amount, score: m?.score ?? null, reasons: m?.reasons ?? ['Matched by accounts'], claim_id: m?.claim_id ?? null }])
      setSel(null)
      refresh(`${inr(amount, 2)} matched to ${renewal.renewal_no} · ${renewal.customer_name ?? ''}`)
    } catch (e) { notify(errText(e, 'Could not match'), false) } finally { setBusyId(null) }
  }

  const classify = async (t: BankTxn, category: 'non_insurance' | 'unidentified' | 'unclassified', kind: string | null) => {
    setBusyId(t.id)
    try { await classifyTxn(t.id, category, kind, null); refresh(category === 'non_insurance' ? 'Marked not from a customer' : 'Saved') }
    catch (e) { notify(errText(e, 'Could not save'), false) } finally { setBusyId(null) }
  }

  return (
    <div>
      <div className="ira-pi-bar">
        {CHIPS.map((c) => (
          <button key={c.id} type="button" className={`ira-pi-chip ${chip === c.id ? 'is-on' : ''}`} onClick={() => setChip(c.id)}>{c.label} {counts[c.id]}</button>
        ))}
        <input className="inp ira-bar__grow" placeholder="Search name, mobile, amount, txn no, IR no." value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className="inp inp--compact" value={source} onChange={(e) => setSource(e.target.value)} aria-label="Source">
          <option value="">All sources</option>{sources.map((s) => <option key={s}>{s}</option>)}
        </select>
        <select className="inp inp--compact" value={days} onChange={(e) => setDays(e.target.value as '' | '0' | '7' | '30')} aria-label="Dates">
          <option value="">All dates</option><option value="0">Today</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option>
        </select>
        <button type="button" className="btn btn--sm btn--ghost" disabled={syncing} onClick={sync}>{syncing ? 'Syncing…' : 'Sync'}</button>
      </div>

      <div className="ira-pi">
        <div className="tbl-wrap">
          <table className="tbl ira-tbl ira-pi-tbl">
            <thead><tr><th>Received</th><th className="num">Amount</th><th>From</th><th>Probably for</th><th className="num">Action</th></tr></thead>
            <tbody>
              {shown.map((t) => {
                const m = matches.get(t.id)
                const lane = laneOf(t, m)
                const c = m?.renewal_id ? cases.get(m.renewal_id) : undefined
                const { src, via } = sourceOf(t)
                return (
                  <tr key={t.id} className={`ira-click ${sel === t.id ? 'is-sel' : ''}`} onClick={() => setSel(t.id)}>
                    <td>{t.txn_time ?? fmtDate(t.txn_date)}<span className="ira-sub">{t.txn_time ? `${fmtDate(t.txn_date)} · ` : ''}{src}</span></td>
                    <td className="num"><strong>{inr(t.credit, t.credit % 1 ? 2 : 0)}</strong>{t.allocated > 0 && t.unallocated > 0.5 ? <span className="ira-sub">{inr(t.unallocated, 2)} left</span> : null}</td>
                    <td><strong>{t.payer_name ?? 'Payer not shown'}</strong>
                      {t.utr ? <span className="ira-sub">Txn {t.utr}</span> : <span className="ira-sub ira-pi-warn">No transaction number</span>}
                      <span className="ira-sub">{via || t.payer_vpa || ''}</span></td>
                    <td>
                      {lane === 'done' ? <span className="pill g">Matched</span>
                        : lane === 'not_customer' ? <><span>{t.non_insurance_kind ?? 'Not from a customer'}</span><span className="ira-sub"><span className="pill">Not from a customer</span></span></>
                        : c ? <><strong>{c.customer_name ?? '—'}</strong>
                            <span className="ira-sub">{c.renewal_no} · {c.reg_no ?? c.policy_no ?? ''}{m && m.candidates > 1 ? ` · ${m.candidates} renewals could fit` : ''}</span>
                            <span className="ira-sub"><span className={`pill ${lane === 'sure' ? 'g' : 'w'}`}>{lane === 'sure' ? 'Sure' : 'Likely'}</span> <span className="pill b">Insurance renewal</span></span></>
                        : <><span>Not known</span><span className="ira-sub"><span className="pill r">Not known</span></span></>}
                    </td>
                    <td className="num" onClick={(e) => e.stopPropagation()}>
                      {lane === 'sure' && c ? (
                        <button type="button" className="btn btn--sm btn--primary" disabled={busyId === t.id}
                          onClick={() => void confirm(t, c, Math.min(t.unallocated, c.outstanding > 0 ? c.outstanding : t.unallocated), m)}>Confirm</button>
                      ) : lane === 'check' ? <button type="button" className="btn btn--sm btn--ghost" onClick={() => setSel(t.id)}>Check</button>
                        : lane === 'unknown' ? <button type="button" className="btn btn--sm btn--ghost" onClick={() => setSel(t.id)}>Find</button>
                        : <button type="button" className="btn btn--sm btn--ghost" onClick={() => setSel(t.id)}>View</button>}
                    </td>
                  </tr>
                )
              })}
              {!shown.length ? <tr><td colSpan={5} className="ira-muted">{loading || syncing ? 'Loading bank payments…' : 'No payments here.'}</td></tr> : null}
            </tbody>
          </table>
        </div>
        {selected ? (
          <Detail key={selected.id} t={selected} match={matches.get(selected.id)} cases={cases} busy={busyId === selected.id}
            onConfirm={confirm} onClassify={classify} openCase={openCase} notify={notify} />
        ) : (
          <div className="ira-pi-detail ira-muted">Choose a payment to see who it is probably for.</div>
        )}
      </div>
      <p className="ira-note">Credits of the last {LOOKBACK_DAYS} days from Ops Billing → Payment Inbox (bank SMS, email and card machine), refreshed when this screen opens. Matched money reduces the renewal's bank-verified balance. Nothing is changed in the Payment Inbox.</p>
    </div>
  )
}

function Detail({ t, match, cases, busy, onConfirm, onClassify, openCase, notify }: {
  t: BankTxn; match: BestMatch | undefined; cases: Map<number, LedgerRow>; busy: boolean
  onConfirm: (t: BankTxn, c: LedgerRow, amount: number, m?: { score: number | null; reasons: string[]; claim_id: number | null }) => Promise<void>
  onClassify: (t: BankTxn, category: 'non_insurance' | 'unidentified' | 'unclassified', kind: string | null) => Promise<void>
  openCase: (id: number) => void; notify: ViewProps['notify']
}) {
  const [sugg, setSugg] = useState<Suggestion[]>([])
  const [extra, setExtra] = useState<Map<number, LedgerRow>>(new Map())
  const [pick, setPick] = useState<number | null>(match?.renewal_id ?? null)
  const [other, setOther] = useState(false)
  const [q, setQ] = useState('')
  const [found, setFound] = useState<LedgerRow[]>([])
  const [amount, setAmount] = useState('')
  const [money, setMoney] = useState<'renewal' | 'not_customer'>(t.category === 'non_insurance' ? 'not_customer' : 'renewal')
  const open = t.unallocated > 0.5 && t.category !== 'non_insurance'
  const { src, via } = sourceOf(t)

  useEffect(() => {
    if (!open) return
    suggestForTxn(t.id, 5).then(async (s) => {
      setSugg(s)
      const missing = s.map((x) => x.renewal_id).filter((id) => !cases.has(id))
      if (missing.length) { const l = await fetchLedgerByIds(missing); setExtra(new Map(l.map((r) => [r.id, r]))) }
    }).catch(() => setSugg([]))
  }, [t.id, open, cases])
  useEffect(() => {
    if (!other || q.trim().length < 3) { setFound([]); return }
    const h = setTimeout(() => { fetchLedger({ search: q, status: 'open', limit: 20 }).then(setFound).catch((e) => notify(errText(e, 'Search failed'), false)) }, 300)
    return () => clearTimeout(h)
  }, [q, other, notify])

  const caseOf = (id: number | null) => (id ? cases.get(id) ?? extra.get(id) ?? found.find((f) => f.id === id) : undefined)
  const c = caseOf(pick)
  const s = sugg.find((x) => x.renewal_id === pick) ?? (match?.renewal_id === pick ? match : undefined)
  const defaultAmt = c ? Math.min(t.unallocated, c.outstanding > 0 ? c.outstanding : t.unallocated) : t.unallocated
  const amt = Number(amount || defaultAmt)

  return (
    <div className="ira-pi-detail">
      <div className="ira-pi-head">
        <div className="ira-pi-amt">{inr(t.credit, t.credit % 1 ? 2 : 0)}</div>
        <div className="ira-muted">{fmtDate(t.txn_date)}{t.txn_time ? `, ${t.txn_time}` : ''}</div>
      </div>
      <div><strong>{t.payer_name ?? 'Payer not shown'}</strong></div>
      <div className="ira-muted">{src}{via ? ` (${via})` : ''}{t.utr ? ` · Txn ${t.utr}` : ' · no transaction number'}</div>
      {t.payer_vpa ? <div className="ira-muted">{t.payer_vpa}</div> : null}
      {t.allocated > 0 ? <div className="ira-ok" style={{ marginTop: 8 }}>{inr(t.allocated, 2)} already matched{t.unallocated > 0.5 ? ` · ${inr(t.unallocated, 2)} left` : ''}</div> : null}

      {open ? (
        <>
          <div className="ira-pi-sec"><span>Customer</span>
            <button type="button" className="ira-link" onClick={() => { setOther((v) => !v); setQ('') }}>{other ? 'Back to suggestions' : 'Someone else'}</button>
          </div>
          {other ? (
            <div>
              <input className="inp" autoFocus placeholder="Customer, mobile, reg. no., policy or IR no." value={q} onChange={(e) => setQ(e.target.value)} />
              {found.map((f) => (
                <button key={f.id} type="button" className={`ira-pi-pick ${pick === f.id ? 'is-on' : ''}`} onClick={() => { setPick(f.id); setOther(false); setAmount(''); setMoney('renewal') }}>
                  <strong>{f.customer_name}</strong> · {f.renewal_no}<span className="ira-sub">{f.reg_no ?? ''} · {f.insurer_name} · balance {inr(balanceDue(f))}</span>
                </button>
              ))}
              {q.trim().length >= 3 && !found.length ? <p className="ira-muted">No open renewal found.</p> : null}
            </div>
          ) : c ? (
            <div className="ira-pi-card">
              <div className="ira-pi-sec" style={{ margin: 0 }}><strong>{c.customer_name}</strong><button type="button" className="ira-link" onClick={() => openCase(c.id)}>{c.renewal_no}</button></div>
              <div className="ira-muted">{[c.mobile, c.reg_no, c.insurer_name].filter(Boolean).join(' · ')}</div>
              <div className="ira-pi-kv">
                <span>Policy {inr(c.expected)}</span><span>Received {inr(c.reported)}</span>
                <span>Verified {inr(c.verified_total)}</span><span>Balance {inr(balanceDue(c))}</span>
              </div>
            </div>
          ) : <p className="ira-muted">No renewal fits this payment. Use “Someone else” to find the customer, or mark the money below.</p>}

          {!other && s?.reasons?.length ? (
            <ul className="ira-pi-reasons">{s.reasons.map((r) => <li key={r} className={/different|more than/i.test(r) ? 'is-bad' : ''}>{r}</li>)}</ul>
          ) : null}
          {!other && sugg.length > 1 ? (
            <div style={{ marginTop: 6 }}>
              <span className="ira-muted">Other renewals that could fit:</span>
              {sugg.filter((x) => x.renewal_id !== pick).map((x) => {
                const o = caseOf(x.renewal_id)
                return <button key={x.renewal_id} type="button" className="ira-pi-pick" onClick={() => { setPick(x.renewal_id); setAmount(''); setMoney('renewal') }}>
                  <strong>{o?.customer_name ?? `Case ${x.renewal_id}`}</strong> · {o?.renewal_no}<span className="ira-sub">score {x.score} · balance {inr(x.outstanding)}</span></button>
              })}
            </div>
          ) : null}

          <div className="ira-pi-sec"><span>This money is</span></div>
          <div className="ira-pi-seg">
            <button type="button" className={money === 'renewal' ? 'is-on' : ''} onClick={() => setMoney('renewal')}>Insurance renewal</button>
            <button type="button" className={money === 'not_customer' ? 'is-on' : ''} onClick={() => setMoney('not_customer')}>Not from a customer</button>
          </div>
          {money === 'renewal' ? (
            <div className="ira-pi-confirm">
              <label className="ira-muted">Amount for this renewal
                <input className="inp" inputMode="decimal" placeholder={String(defaultAmt)} value={amount} onChange={(e) => setAmount(e.target.value)} />
              </label>
              <button type="button" className="btn btn--primary" disabled={busy || !c} onClick={() => c && void onConfirm(t, c, amt, s ? { score: s.score, reasons: s.reasons, claim_id: s.claim_id } : undefined)}>
                {c ? `Confirm ${inr(amt, 2)} for ${c.customer_name ?? c.renewal_no}` : 'Choose the customer first'}
              </button>
              {t.category !== 'unidentified' ? <button type="button" className="btn btn--sm btn--ghost" disabled={busy} onClick={() => void onClassify(t, 'unidentified', null)}>Can't tell yet: mark unidentified</button> : null}
            </div>
          ) : (
            <div className="ira-pi-seg ira-pi-seg--wrap">
              {NON_INSURANCE_KINDS.map((k) => <button key={k} type="button" disabled={busy} onClick={() => void onClassify(t, 'non_insurance', k)}>{k}</button>)}
            </div>
          )}
        </>
      ) : t.category === 'non_insurance' ? (
        <>
          <div className="ira-pi-sec"><span>This money is</span></div>
          <p>Not from a customer · <strong>{t.non_insurance_kind ?? '—'}</strong></p>
          <button type="button" className="btn btn--sm btn--ghost" disabled={busy} onClick={() => void onClassify(t, 'unclassified', null)}>It is a renewal payment: back to matching</button>
        </>
      ) : <p className="ira-muted" style={{ marginTop: 10 }}>Fully matched. Open the renewal from All Renewals to see or reverse the match.</p>}
    </div>
  )
}
