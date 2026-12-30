// Step 7: the invoice the AI employee makes in the Tata DMS (DBL-0372). Shows how far it is, asks what only staff knows.
import { useCallback, useEffect, useRef, useState } from 'react'
import { aiInvoiceAct, getAiInvoice, type AiInvoice } from '../../lib/api/bodyshopAiInvoice'
import type { RepairCard } from '../../lib/api/bodyshopRepair'
import { fmtDateTime, fmtRelativeDay } from './carFormat'

const TITLE: Record<AiInvoice['status'], string> = {
  waiting: 'Waiting', queued: 'Starting', working: 'Making the invoice', needs_staff: 'Needs you', checked: 'Checked only', done: 'Invoice made', manual: 'Made by staff',
}

export function AiInvoiceBox({ card, currentStep, onSaved }: { card: RepairCard; currentStep: number; onSaved: () => void }) {
  const [on, setOn] = useState(false)
  const [row, setRow] = useState<AiInvoice | null>(null)
  const [answer, setAnswer] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const last = useRef<string | null>(null)
  const atInvoice = currentStep === 7 && card.overall_status === 'active'

  const load = useCallback(async () => {
    const r = await getAiInvoice(card.id).catch(() => null)
    if (!r) return
    setOn(r.on)
    setRow(r.row)
    if (last.current && last.current !== 'done' && r.row?.status === 'done') onSaved() // the car moved on: reload the page data
    last.current = r.row?.status ?? null
  }, [card.id, onSaved])

  useEffect(() => { void load() }, [load, card.updated_at])
  const running = row?.status === 'queued' || row?.status === 'working'
  useEffect(() => {
    if (!running) return
    const t = window.setInterval(() => void load(), 5000)
    return () => window.clearInterval(t)
  }, [running, load])

  const act = async (action: 'start' | 'answer' | 'manual', text?: string) => {
    setBusy(true)
    setError(null)
    try {
      await aiInvoiceAct(card.id, action, text)
      setAnswer('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'This did not work. Please try again.')
    } finally {
      await load()
      setBusy(false)
    }
  }

  if (!row && !(on && atInvoice)) return null
  const q = row?.status === 'needs_staff' ? row.question : null
  const steps = row?.steps ?? []
  return (
    <section id="ai-invoice" className="rtc-card">
      <div className="rtc-card__head">
        <h2>AI invoice</h2>
        <span className={row?.status === 'needs_staff' ? 'rtc-warn' : row?.status === 'done' ? 'rtc-ok' : 'rtc-muted'}>{row ? TITLE[row.status] : 'Not started'}</span>
      </div>
      {q ? (
        <div className="rtc-note--warn" role="group" aria-labelledby="ai-invoice-q">
          <p id="ai-invoice-q" className="rtc-warn">{q.question}</p>
          {q.choices?.length ? (
            <div className="rtc-row rtc-wrap">
              {q.choices.map((c) => <button key={c} type="button" className="rtc-btn" disabled={busy || !atInvoice} onClick={() => void act('answer', c)}>{c}</button>)}
            </div>
          ) : (
            <div className="rtc-row">
              <input className="rtc-in" aria-label={q.question} maxLength={120} value={answer} onChange={(e) => setAnswer(e.target.value)} />
              <button type="button" className="rtc-btn rtc-btn--primary" disabled={busy || !atInvoice || answer.trim().length < 2} onClick={() => void act('answer', answer)}>Save and go on</button>
            </div>
          )}
        </div>
      ) : (
        <p className={row?.status === 'needs_staff' ? 'rtc-note--warn' : 'rtc-text'} role="status">
          {row?.message ?? 'The AI makes the invoice in the DMS, gets the IRN and uploads the copy here.'}
          {row?.status === 'waiting' && row.next_check_at ? ` It looks again ${fmtRelativeDay(row.next_check_at)}.` : ''}
        </p>
      )}
      {steps.length > 0 && (
        <details className="rtc-preview" open={running}>
          <summary>What was done</summary>
          <ol className="rtc-text">
            {steps.map((s, i) => <li key={`${s.at}${i}`}>{s.detail} <span className="rtc-muted">{fmtDateTime(s.at)}</span></li>)}
          </ol>
        </details>
      )}
      {on && atInvoice && !running && row?.status !== 'done' && (
        <div className="rtc-row">
          {!q && <button type="button" className="rtc-btn rtc-btn--primary" disabled={busy} onClick={() => void act('start')}>{busy ? 'Starting…' : row ? 'Try again' : 'Make the invoice'}</button>}
          {row && row.status !== 'manual' && <button type="button" className="rtc-btn" disabled={busy} onClick={() => void act('manual')}>I make it myself</button>}
        </div>
      )}
      {error && <p className="rtc-late" role="alert">{error}</p>}
    </section>
  )
}
