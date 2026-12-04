import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '../../../lib/supabase'
import { useDashboard } from '../useAccidentalDashboard'
import { buildCardListDrill } from '../drill'
import { buildActionTasks, buildAiSnapshot, focusAreas, type ActionPriority, type ActionTask } from '../data/actionEngine'
import { dashboard360Period } from '../data/dashboardFilters'
import { todayIstYmd } from '../data/timeUtils'
import {
  askAiCoach,
  clearActionTaskStatus,
  latestAiBrief,
  listActionTaskStatus,
  setActionTaskStatus,
  type ActionTaskStatus,
  type AiCoachResult,
} from '../../../lib/api/bodyshopDashboard360'

type View = 'actions' | 'ai'
type Filter = ActionPriority | 'all' | 'done'

const PRIO_LABEL: Record<ActionPriority, string> = { now: 'Now', today: 'Today', week: 'This week' }
const PRIO_CLASS: Record<ActionPriority, string> = { now: 'bs360-pill--bad', today: 'bs360-pill--warn', week: 'bs360-pill--muted' }

function timeAgo(iso: string): string {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000))
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  return h < 24 ? `${h} h ago` : new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
}

export function ActionDesk({ onClose }: { onClose: () => void }) {
  const { dataset, filters, openDrill, dataLoading } = useDashboard()
  const [view, setView] = useState<View>('actions')
  const [filter, setFilter] = useState<Filter>('all')
  const today = filters.reportingDate || todayIstYmd()
  const branch = filters.branch || 'all'

  const tasks = useMemo(() => (dataLoading ? [] : buildActionTasks(dataset, filters)), [dataset, filters, dataLoading])
  const focus = useMemo(() => focusAreas(tasks), [tasks])

  // Done / snoozed state (shared by everyone, per day + branch).
  const [status, setStatus] = useState<Record<string, ActionTaskStatus>>({})
  const [statusErr, setStatusErr] = useState<string | null>(null)
  const loadStatus = useCallback(() => {
    listActionTaskStatus(today, branch)
      .then((rows) => { setStatus(Object.fromEntries(rows.map((r) => [r.task_key, r]))); setStatusErr(null) })
      .catch((e) => setStatusErr(e instanceof Error ? e.message : 'Could not load task status'))
  }, [today, branch])
  useEffect(() => {
    loadStatus()
    const ch = supabase.channel(`bs360-action-desk-${branch}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'bodyshop_action_task_status' }, () => loadStatus())
      .subscribe()
    return () => { void supabase.removeChannel(ch) }
  }, [loadStatus, branch])

  const mark = async (t: ActionTask, s: 'done' | 'snoozed' | null) => {
    const prev = status
    setStatus((x) => {
      const n = { ...x }
      if (s) n[t.key] = { task_key: t.key, status: s, done_by_name: 'You', done_at: new Date().toISOString() }
      else delete n[t.key]
      return n
    })
    try {
      if (s) await setActionTaskStatus({ task_date: today, branch, task_key: t.key, status: s, done_by_name: null })
      else await clearActionTaskStatus(today, branch, t.key)
    } catch (e) {
      setStatus(prev)
      setStatusErr(e instanceof Error ? e.message : 'Could not save')
    }
  }

  const open = tasks.filter((t) => !status[t.key])
  const done = tasks.filter((t) => status[t.key])
  const shown = filter === 'done' ? done : open.filter((t) => filter === 'all' || t.priority === filter)
  const counts = { now: open.filter((t) => t.priority === 'now').length, today: open.filter((t) => t.priority === 'today').length, week: open.filter((t) => t.priority === 'week').length }

  // AI coach
  const [ai, setAi] = useState<{ result: AiCoachResult; at: string; by: string | null } | null>(null)
  const [aiBusy, setAiBusy] = useState(false)
  const [aiErr, setAiErr] = useState<string | null>(null)
  const [question, setQuestion] = useState('')
  const [answer, setAnswer] = useState<{ q: string; a: string } | null>(null)
  useEffect(() => {
    let cancelled = false
    latestAiBrief(branch).then((b) => { if (!cancelled && b) setAi({ result: b.result, at: b.created_at, by: b.created_by_name }) }).catch(() => {})
    return () => { cancelled = true }
  }, [branch])

  const runAi = async (q?: string) => {
    setAiBusy(true)
    setAiErr(null)
    try {
      const p = dashboard360Period(filters)
      const snapshot = buildAiSnapshot(dataset, filters, open)
      const res = await askAiCoach({ snapshot, question: q, branch, period_from: p.isAll ? undefined : p.from, period_to: p.isAll ? undefined : p.to })
      if (q) setAnswer({ q, a: res.result.answer || 'No answer.' })
      else setAi({ result: res.result, at: res.brief?.created_at ?? new Date().toISOString(), by: res.brief?.created_by_name ?? null })
      if (q) setQuestion('')
    } catch (e) {
      setAiErr(e instanceof Error ? e.message : 'AI request failed')
    } finally {
      setAiBusy(false)
    }
  }

  const drill = (t: ActionTask) => openDrill(buildCardListDrill(dataset, t.title, `${t.owner} · ${t.why}`, t.cards))

  return (
    <aside className="bs360-desk" aria-label="Action desk">
      <div className="bs360-desk__head">
        <div>
          <h2>Action desk</h2>
          <p>{open.length} open · {done.length} done today</p>
        </div>
        <button type="button" className="bs360-btn" onClick={onClose} aria-label="Close action desk">Close</button>
      </div>

      <div className="bs360-desk__section">
        <div className="bs360-desk__label">Focus now</div>
        {dataLoading ? <p className="bs360-empty">Loading data…</p> : focus.length === 0 ? <p className="bs360-empty">Nothing urgent. Good day.</p> : (
          <ol className="bs360-focus">
            {focus.map((f, i) => (
              <li key={f.area}>
                <span className="bs360-focus__n">{i + 1}</span>
                <div>
                  <strong>{f.area}</strong>
                  <div className="bs360-sub">{f.tasks} task{f.tasks > 1 ? 's' : ''} · {f.vehicles} vehicle{f.vehicles === 1 ? '' : 's'}</div>
                  <div className="bs360-focus__head">{f.headline}</div>
                </div>
              </li>
            ))}
          </ol>
        )}
      </div>

      <div className="bs360-drawer__tabs bs360-desk__tabs" role="tablist">
        <button type="button" role="tab" aria-selected={view === 'actions'} className="bs360-drawer__tab" onClick={() => setView('actions')}>Actions ({open.length})</button>
        <button type="button" role="tab" aria-selected={view === 'ai'} className="bs360-drawer__tab" onClick={() => setView('ai')}>AI coach</button>
      </div>

      {view === 'actions' ? (
        <div className="bs360-desk__body">
          <div className="bs360-desk__filters" role="group" aria-label="Filter actions">
            {([['all', `All ${open.length}`], ['now', `Now ${counts.now}`], ['today', `Today ${counts.today}`], ['week', `Week ${counts.week}`], ['done', `Done ${done.length}`]] as const).map(([k, l]) => (
              <button key={k} type="button" className={`bs360-chip${filter === k ? ' is-on' : ''}`} aria-pressed={filter === k} onClick={() => setFilter(k)}>{l}</button>
            ))}
          </div>
          {statusErr ? <div className="bs360-banner">{/relation|does not exist|schema cache/i.test(statusErr) ? 'Ticking tasks needs the latest database update.' : statusErr}</div> : null}
          {shown.length === 0 ? <p className="bs360-empty">{filter === 'done' ? 'Nothing ticked off yet today.' : 'No open actions here.'}</p> : shown.map((t) => {
            const st = status[t.key]
            return (
              <article key={t.key} className={`bs360-task${st ? ' is-done' : ''}`}>
                <div className="bs360-task__top">
                  <span className={`bs360-pill ${PRIO_CLASS[t.priority]}`}>{PRIO_LABEL[t.priority]}</span>
                  <span className="bs360-sub">{t.area}</span>
                </div>
                <div className="bs360-task__title">{t.title}</div>
                <div className="bs360-task__why">{t.why}</div>
                <div className="bs360-task__owner">Owner: <strong>{t.owner}</strong></div>
                <div className="bs360-task__actions">
                  {t.cards.length ? <button type="button" className="bs360-link" onClick={() => drill(t)}>See {t.cards.length} vehicle{t.cards.length > 1 ? 's' : ''}</button> : <span />}
                  {st ? (
                    <span className="bs360-sub">{st.status === 'done' ? 'Done' : 'Snoozed'} by {st.done_by_name || 'someone'} · {timeAgo(st.done_at)} · <button type="button" className="bs360-link" onClick={() => mark(t, null)}>Undo</button></span>
                  ) : (
                    <span className="bs360-task__btns">
                      <button type="button" className="bs360-btn bs360-btn--sm" onClick={() => mark(t, 'snoozed')}>Snooze</button>
                      <button type="button" className="bs360-btn bs360-btn--sm bs360-btn--primary" onClick={() => mark(t, 'done')}>Done</button>
                    </span>
                  )}
                </div>
              </article>
            )
          })}
          <p className="bs360-note">Tasks come from live dashboard rules and refresh with the data. Done and snoozed reset each day.</p>
        </div>
      ) : (
        <div className="bs360-desk__body">
          <button type="button" className="bs360-btn bs360-btn--primary" disabled={aiBusy || dataLoading} onClick={() => runAi()}>
            {aiBusy ? 'Thinking…' : ai ? 'Refresh AI suggestions' : 'Get AI suggestions'}
          </button>
          {aiErr ? <div className="bs360-banner" role="alert">{aiErr}</div> : null}
          {ai ? (
            <>
              <p className="bs360-sub">Generated {timeAgo(ai.at)}{ai.by ? ` by ${ai.by}` : ''}. Based on numbers only, no customer details.</p>
              {ai.result.summary ? <p className="bs360-ai__summary">{ai.result.summary}</p> : null}
              {ai.result.focus?.length ? (
                <>
                  <div className="bs360-desk__label">Where to focus</div>
                  <ol className="bs360-focus">
                    {ai.result.focus.map((f, i) => (
                      <li key={i}><span className="bs360-focus__n">{i + 1}</span><div><strong>{f.area}</strong><div className="bs360-task__why">{f.why}</div>{f.target ? <div className="bs360-sub">Target: {f.target}</div> : null}</div></li>
                    ))}
                  </ol>
                </>
              ) : null}
              {ai.result.actions?.length ? (
                <>
                  <div className="bs360-desk__label">Actions</div>
                  {ai.result.actions.map((a, i) => (
                    <article key={i} className="bs360-task">
                      <div className="bs360-task__top"><span className={`bs360-pill ${PRIO_CLASS[a.priority] ?? 'bs360-pill--muted'}`}>{PRIO_LABEL[a.priority] ?? a.priority}</span></div>
                      <div className="bs360-task__title">{a.title}</div>
                      <div className="bs360-task__why">{a.why}{a.impact ? ` · ${a.impact}` : ''}</div>
                      <div className="bs360-task__owner">Owner: <strong>{a.owner}</strong></div>
                    </article>
                  ))}
                </>
              ) : null}
              {ai.result.floor_manager_notes?.length ? (
                <>
                  <div className="bs360-desk__label">Floor manager review</div>
                  {ai.result.floor_manager_notes.map((n, i) => (
                    <p key={i} className="bs360-task__why"><strong>{n.floor}{n.manager ? ` · ${n.manager}` : ''}:</strong> {n.note}</p>
                  ))}
                </>
              ) : null}
            </>
          ) : !aiBusy ? <p className="bs360-empty">Press the button to get today's focus areas and actions from the AI coach.</p> : null}

          <form className="bs360-ask" onSubmit={(e) => { e.preventDefault(); if (question.trim()) void runAi(question.trim()) }}>
            <label className="bs360-desk__label" htmlFor="bs360-ask">Ask about this data</label>
            <textarea id="bs360-ask" rows={2} value={question} maxLength={600} onChange={(e) => setQuestion(e.target.value)} placeholder="e.g. Why is 3rd floor slow this month? Which advisor needs help?" />
            <button type="submit" className="bs360-btn" disabled={aiBusy || !question.trim()}>{aiBusy ? 'Thinking…' : 'Ask'}</button>
          </form>
          {answer ? <div className="bs360-ai__answer"><div className="bs360-sub">{answer.q}</div><p>{answer.a}</p></div> : null}
        </div>
      )}
    </aside>
  )
}
