import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import Icon from '../Icon'
import {
  openClaimForm, readClaimForm, saveClaimForm, testPrintClaimForm,
  type ClaimFormItem, type ClaimFormStatus, type OpenedClaimForm,
} from '../../lib/api/claimFormSetup'
import { layoutText, scanForm } from '../../lib/claimForm/scan'
import { inPoints, moveItem, placeDetails, resizeItem } from '../../lib/claimForm/place'
import { renderPdf, type RenderedPage } from '../../lib/claimForm/pdfPages'

const ZOOM = 1.4
const button = 'inline-flex items-center justify-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50'

/** Under the uploaded PDF in the list: does this form fill by itself? */
export function ClaimFormStatusLine({ status, onOpen }: { status?: ClaimFormStatus; onOpen: () => void }) {
  if (!status) return null
  const ready = status === 'ready'
  const words = { ready: 'Fills by itself', draft: 'Not approved yet: prints blank', blank: 'Not ready: prints blank', error: 'The PDF cannot be opened' }[status]
  return (
    <div className="flex w-full items-center gap-2">
      <span className={`text-[11px] font-semibold ${ready ? 'text-emerald-700' : 'text-amber-700'}`}>{words}</span>
      {status !== 'error' && (
        <button type="button" onClick={onOpen} className="text-[11px] font-semibold text-blue-700 underline">{ready ? 'Check positions' : 'Set up'}</button>
      )}
    </div>
  )
}

type Placed = { id: number; item: ClaimFormItem }
type Props = { companyId: number; insurer: string; readAtOnce: boolean; onClose: () => void; onSaved: () => void }

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

export function ClaimFormSetup({ companyId, insurer, readAtOnce, onClose, onSaved }: Props) {
  const [form, setForm] = useState<OpenedClaimForm | null>(null)
  const [pages, setPages] = useState<RenderedPage[]>([])
  const [placed, setPlaced] = useState<Placed[]>([])
  const [size, setSize] = useState(8.5)
  const [selected, setSelected] = useState<number | null>(null)
  const [adding, setAdding] = useState('')
  const [busy, setBusy] = useState('Opening the form...')
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [changed, setChanged] = useState(false)
  const [tested, setTested] = useState(false)
  const nextId = useRef(1)
  const started = useRef(false)

  const withIds = (items: ClaimFormItem[]) => items.map((item) => ({ id: nextId.current++, item }))
  const edit = (change: (old: Placed[]) => Placed[]) => {
    setPlaced(change)
    setChanged(true)
    setTested(false)
  }

  async function read(from: RenderedPage[]) {
    setError('')
    setNote('')
    if (!from.some((p) => p.texts.length)) {
      setNote('This PDF is a scanned picture, so the AI cannot read it. Choose a detail on the left and click its place on the form.')
      return
    }
    setBusy('The AI is reading the form. This can take a minute...')
    try {
      const slots = scanForm(from)
      const items = placeDetails(slots, await readClaimForm(layoutText(from, slots)), from.map((p) => p.texts))
      setSelected(null)
      edit(() => withIds(items))
      setNote(items.length
        ? `The AI placed ${items.length} details. Check every one: drag what is in the wrong place, remove what does not belong.`
        : 'The AI found no place for the details. Choose a detail on the left and click its place on the form.')
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy('')
    }
  }

  useEffect(() => {
    if (started.current) return
    started.current = true
    void (async () => {
      try {
        const opened = await openClaimForm(companyId)
        const rendered = await renderPdf(opened.pdf)
        setForm(opened)
        setPages(rendered)
        if (opened.map) {
          setPlaced(withIds(inPoints(opened.map.items, opened.map.unit)))
          setSize(opened.map.size)
        }
        setBusy('')
        if (!opened.map && readAtOnce) await read(rendered)
      } catch (e) {
        setError(message(e))
        setBusy('')
      }
    })()
    // opened once for this company
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const close = () => {
    if (!changed || window.confirm('Close without saving the changes?')) onClose()
  }

  const labels = useMemo(() => new Map(form?.keys.map((k) => [k.key, k.label])), [form])
  const current = placed.find((p) => p.id === selected)
  const places = () => ({ sha256: form?.sha256 ?? '', size, items: placed.map((p) => p.item) })

  async function run(words: string, work: () => Promise<void>) {
    setError('')
    setNote('')
    setBusy(words)
    try { await work() } catch (e) { setError(message(e)) } finally { setBusy('') }
  }

  const test = () => {
    // opened before the request: a browser blocks a window that opens later
    const view = window.open('', '_blank')
    void run('Making the test print...', async () => {
      try {
        const pdf = await testPrintClaimForm(companyId, places())
        const url = URL.createObjectURL(new Blob([pdf as BlobPart], { type: 'application/pdf' }))
        if (view) view.location.href = url; else window.location.assign(url)
        setTested(true)
      } catch (e) {
        view?.close()
        throw e
      }
    })
  }

  const save = (approve: boolean) => {
    if (approve && !tested && !window.confirm('You did not open the test print for these positions. Approve anyway?')) return
    void run('Saving...', async () => {
      await saveClaimForm(companyId, places(), approve)
      setChanged(false)
      onSaved()
      if (approve) onClose()
      else {
        setForm((f) => f && { ...f, status: 'draft' })
        setNote('Saved. The form prints blank until you approve it.')
      }
    })
  }

  const addAt = (page: number, e: ReactPointerEvent<HTMLDivElement>) => {
    if (!adding) { setSelected(null); return }
    const box = e.currentTarget.getBoundingClientRect()
    const x = (e.clientX - box.left) / ZOOM
    const y = (e.clientY - box.top) / ZOOM
    const isTick = form?.keys.find((k) => k.key === adding)?.kind === 'tick'
    const item: ClaimFormItem = isTick
      ? { page, key: adding, kind: 'tick', x, y }
      : { page, key: adding, kind: 'text', rows: [[x, y + size * 0.35, Math.max(30, Math.min(140, pages[page].width - x - 10))]] }
    const id = nextId.current++
    edit((old) => [...old, { id, item }])
    setSelected(id)
    setAdding('')
  }

  const drag = (id: number, e: ReactPointerEvent<HTMLElement>, change: (item: ClaimFormItem, dx: number, dy: number) => ClaimFormItem) => {
    if (adding) return
    e.stopPropagation()
    e.preventDefault()
    setSelected(id)
    const from = placed.find((p) => p.id === id)?.item
    if (!from) return
    const { clientX, clientY } = e
    const move = (m: PointerEvent) => {
      const dx = (m.clientX - clientX) / ZOOM
      const dy = (m.clientY - clientY) / ZOOM
      if (Math.abs(dx) + Math.abs(dy) > 1) edit((old) => old.map((p) => (p.id === id ? { id, item: change(from, dx, dy) } : p)))
    }
    const stop = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
  }

  const change = (item: ClaimFormItem) => edit((old) => old.map((p) => (p.id === selected ? { ...p, item } : p)))
  const options = (kind: 'text' | 'tick') => form?.keys.filter((k) => k.kind === kind).map((k) => <option key={k.key} value={k.key}>{k.label}</option>)
  const mark = current?.item.kind === 'tick' || current?.item.kind === 'circle'

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-gray-100" role="dialog" aria-modal="true" aria-label={`Claim form of ${insurer}`}>
      <header className="flex flex-wrap items-center gap-2 border-b border-gray-200 bg-white px-4 py-3">
        <div className="mr-auto">
          <h2 className="text-sm font-semibold text-gray-900">Claim form: {insurer}</h2>
          <p className="text-xs text-gray-500">
            {form?.status === 'approved' && !changed ? 'This form fills by itself.' : 'The form prints blank until you approve the positions.'} The blue words are invented.
          </p>
        </div>
        <button type="button" onClick={test} disabled={Boolean(busy) || !placed.length} className={`${button} border-gray-300 bg-white text-gray-700`}>Open test print</button>
        {form?.status !== 'approved' && (
          <button type="button" onClick={() => save(false)} disabled={Boolean(busy) || !placed.length || !changed} className={`${button} border-gray-300 bg-white text-gray-700`}>Save for later</button>
        )}
        <button type="button" onClick={() => save(true)} disabled={Boolean(busy) || !placed.length || (form?.status === 'approved' && !changed)} className={`${button} border-blue-600 bg-blue-600 text-white`}>Approve</button>
        <button type="button" onClick={close} className={`${button} border-gray-300 bg-white text-gray-700`}>Close</button>
      </header>

      {(busy || error || note) && (
        <p role="status" className={`border-b px-4 py-2 text-xs font-medium ${error ? 'border-rose-200 bg-rose-50 text-rose-700' : 'border-blue-200 bg-blue-50 text-blue-800'}`}>
          {busy ? <span className="inline-flex items-center gap-1"><Icon name="spinner" size={13} className="animate-spin" />{busy}</span> : error || note}
        </p>
      )}

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <aside className="max-h-56 w-full shrink-0 space-y-4 overflow-y-auto border-b border-gray-200 bg-white p-4 text-xs md:max-h-none md:w-72 md:border-b-0 md:border-r">
          <label className="block">
            <span className="mb-1 block font-semibold text-gray-700">Add a detail</span>
            <select value={adding} disabled={!form || Boolean(busy)} onChange={(e) => { setAdding(e.target.value); setSelected(null) }} className="w-full rounded border border-gray-300 px-2 py-1.5">
              <option value="">Choose a detail</option>
              <optgroup label="Text">{options('text')}</optgroup>
              <optgroup label="Ticks">{options('tick')}</optgroup>
            </select>
            {adding && <span className="mt-1 block font-semibold text-blue-700">Now click its place on the form.</span>}
          </label>

          {current && (
            <div className="space-y-2 rounded-lg border border-blue-200 bg-blue-50 p-3">
              <label className="block">
                <span className="mb-1 block font-semibold text-gray-700">Selected detail</span>
                <select value={current.item.key} onChange={(e) => change({ ...current.item, key: e.target.value })} className="w-full rounded border border-gray-300 bg-white px-2 py-1.5">
                  {!labels.has(current.item.key) && <option value={current.item.key}>{current.item.key.replace(/_/g, ' ')}</option>}
                  {options(mark ? 'tick' : 'text')}
                </select>
              </label>
              {current.item.kind === 'text' && (
                <div className="flex items-center justify-between">
                  <span className="text-gray-700">Lines: {current.item.rows.length}</span>
                  <span className="flex gap-1">
                    <button type="button" aria-label="One line less" disabled={current.item.rows.length < 2} onClick={() => current.item.kind === 'text' && change({ ...current.item, rows: current.item.rows.slice(0, -1) })} className={`${button} border-gray-300 bg-white`}>−</button>
                    <button type="button" aria-label="One line more" disabled={current.item.rows.length > 9} onClick={() => {
                      if (current.item.kind !== 'text') return
                      const { rows } = current.item
                      const [x, y, w] = rows[rows.length - 1]
                      const step = rows.length > 1 ? y - rows[rows.length - 2][1] : size + 4
                      change({ ...current.item, rows: [...rows, [x, y + step, w]] })
                    }} className={`${button} border-gray-300 bg-white`}>+</button>
                  </span>
                </div>
              )}
              <div className="flex items-center justify-between">
                <span className="text-gray-700">Move a little</span>
                <span className="flex gap-1">
                  {([['←', -1, 0, 'left'], ['→', 1, 0, 'right'], ['↑', 0, -1, 'up'], ['↓', 0, 1, 'down']] as const).map(([sign, dx, dy, name]) => (
                    <button key={name} type="button" aria-label={`Move ${name}`} onClick={() => change(moveItem(current.item, dx, dy))} className={`${button} border-gray-300 bg-white !px-2`}>{sign}</button>
                  ))}
                </span>
              </div>
              <button type="button" onClick={() => { edit((old) => old.filter((p) => p.id !== selected)); setSelected(null) }} className={`${button} w-full border-rose-200 bg-white text-rose-700`}>Remove</button>
            </div>
          )}

          <label className="block">
            <span className="mb-1 block font-semibold text-gray-700">Letter size: {size.toFixed(1)}</span>
            <input type="range" min={6} max={16} step={0.5} value={size} onChange={(e) => { setSize(Number(e.target.value)); setChanged(true); setTested(false) }} className="w-full" />
          </label>

          <button type="button" disabled={!pages.length || Boolean(busy)} onClick={() => {
            if (!placed.length || window.confirm('The AI starts again and replaces all positions on this screen. Continue?')) void read(pages)
          }} className={`${button} w-full border-gray-300 bg-white text-gray-700`}>Let the AI read the form</button>

          <p className="text-gray-500">Drag a blue detail to move it. Drag its right edge to make it wider. Bank details and signatures always stay blank.</p>
        </aside>

        <div className="min-h-0 flex-1 space-y-4 overflow-auto p-4">
          {pages.map((p, n) => (
            <div key={n} onPointerDown={(e) => addAt(n, e)} className={`relative mx-auto bg-white shadow ${adding ? 'cursor-crosshair' : ''}`} style={{ width: p.width * ZOOM, height: p.height * ZOOM }}>
              <img src={p.image} alt={`Page ${n + 1}`} draggable={false} className="pointer-events-none absolute inset-0 h-full w-full" />
              {placed.filter((q) => q.item.page === n).map((q) => (
                <PlacedItem key={q.id} item={q.item} size={size} value={form?.sample[q.item.key] ?? q.item.key} label={labels.get(q.item.key) ?? q.item.key} active={q.id === selected} passive={Boolean(adding)}
                  onMove={(e) => drag(q.id, e, moveItem)} onResize={(e) => drag(q.id, e, resizeItem)} />
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

function PlacedItem({ item, size, value, label, active, passive, onMove, onResize }: {
  item: ClaimFormItem; size: number; value: string; label: string; active: boolean; passive: boolean
  onMove: (e: ReactPointerEvent<HTMLElement>) => void; onResize: (e: ReactPointerEvent<HTMLElement>) => void
}) {
  const look = `absolute touch-none select-none ${passive ? 'pointer-events-none' : 'cursor-move'} ${active ? 'bg-blue-300/50 outline-2 outline-blue-600' : 'bg-blue-200/30 outline outline-1 outline-blue-300 hover:bg-blue-200/60'}`
  if (item.kind === 'tick' || item.kind === 'circle') {
    const r = (item.kind === 'circle' ? 7 : 5) * ZOOM
    return (
      <div title={label} onPointerDown={onMove} className={`${look} flex items-center justify-center font-bold leading-none text-blue-900 ${item.kind === 'circle' ? 'rounded-full outline-blue-900' : ''}`}
        style={{ left: item.x * ZOOM - r, top: item.y * ZOOM - r, width: r * 2, height: r * 2, fontSize: 9 * ZOOM }}>{item.kind === 'tick' ? '✕' : ''}</div>
    )
  }
  const font = { fontSize: size * ZOOM, lineHeight: 1, fontFamily: 'Helvetica, Arial, sans-serif', fontWeight: 700 }
  const handle = <span onPointerDown={onResize} className="absolute -right-1 top-0 h-full w-2 cursor-ew-resize" />
  const top = (y: number) => (y - size * 0.85) * ZOOM
  const height = size * 1.15 * ZOOM
  if (item.kind === 'text') {
    return <>{item.rows.map(([x, y, w], n) => (
      <div key={n} title={label} onPointerDown={onMove} className={`${look} whitespace-nowrap text-blue-900`} style={{ left: x * ZOOM, top: top(y), width: w * ZOOM, height, ...font }}>
        <span className="block h-full w-full overflow-hidden">{n === 0 ? value : item.rows.length > 1 ? `${label} (line ${n + 1})` : ''}</span>
        {handle}
      </div>
    ))}</>
  }
  const edges = item.kind === 'cells' ? item.edges : Array.from({ length: item.count + 1 }, (_, i) => item.x + i * item.pitch)
  const fits = value.length < edges.length
  return (
    <div title={label} onPointerDown={onMove} className={`${look} text-blue-900`} style={{ left: edges[0] * ZOOM, top: top(item.y), width: (edges[edges.length - 1] - edges[0]) * ZOOM, height, ...font }}>
      {fits
        ? [...value].map((c, i) => <span key={i} className="absolute text-center" style={{ left: (edges[i] - edges[0]) * ZOOM, width: (edges[i + 1] - edges[i]) * ZOOM }}>{c}</span>)
        : <span className="block h-full overflow-hidden whitespace-nowrap">{value}</span>}
      {handle}
    </div>
  )
}
