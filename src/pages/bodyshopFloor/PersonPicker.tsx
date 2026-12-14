// Searchable person picker for the floor car page: only the job's profiles are listed
// (src/lib/bodyshopFloor/people.ts), with a type-to-search box and a fallback to all bodyshop staff.
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { FloorEmployee } from '../../lib/api/bodyshopFloor'
import { personName } from '../../lib/bodyshopFloor/board'
import { filterGroups, matchesPerson, otherPeople, pickGroups, type PickSlot } from '../../lib/bodyshopFloor/people'

/** A non-person choice such as "No helper" or "Not needed (give reason)". */
export type PickerExtra = { value: string; label: string }

type Props = {
  slot: PickSlot
  employees: FloorEmployee[]
  value: string
  onChange: (value: string) => void
  ariaLabel: string
  placeholder: string
  /** Shown on top as "Suggested" (e.g. the denting worker, for fitting). */
  suggested?: string | null
  /** Extra choices listed after the people, e.g. "Not needed (give reason)". */
  extras?: PickerExtra[]
  /** Extra choices listed before the people, e.g. "No helper". */
  leading?: PickerExtra[]
  className?: string
}

type Row = { kind: 'head'; label: string } | { kind: 'pick'; value: string; label: string; sub?: string }

export function PersonPicker({ slot, employees, value, onChange, ariaLabel, placeholder, suggested, extras = [], leading = [], className }: Props) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [showAll, setShowAll] = useState(false)
  const [active, setActive] = useState(0)
  const boxRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const listId = useId()

  const groups = useMemo(() => pickGroups(employees, slot, suggested), [employees, slot, suggested])
  const others = useMemo(() => otherPeople(employees, slot, suggested), [employees, slot, suggested])

  const label = (e: FloorEmployee) => personName(e.employee_name) || e.employee_code
  const sub = (e: FloorEmployee) => e.location ?? undefined

  const rows = useMemo<Row[]>(() => {
    const out: Row[] = []
    const q = query.trim()
    for (const x of leading) if (!q) out.push({ kind: 'pick', value: x.value, label: x.label })
    for (const g of filterGroups(groups, q)) {
      out.push({ kind: 'head', label: g.label })
      for (const e of g.people) out.push({ kind: 'pick', value: e.employee_code, label: label(e), sub: sub(e) })
    }
    if (showAll) {
      const rest = others.filter((e) => matchesPerson(e, q))
      if (rest.length) {
        out.push({ kind: 'head', label: 'Other bodyshop staff' })
        for (const e of rest) out.push({ kind: 'pick', value: e.employee_code, label: label(e), sub: sub(e) })
      }
    }
    for (const x of extras) if (!q) out.push({ kind: 'pick', value: x.value, label: x.label })
    return out
  }, [groups, others, query, showAll, leading, extras])

  const picks = rows.flatMap((r, i) => (r.kind === 'pick' ? [i] : []))

  // Text on the closed control.
  const current = useMemo(() => {
    const x = [...leading, ...extras].find((e) => e.value === value)
    if (x) return x.label
    const e = employees.find((p) => p.employee_code === value)
    return e ? label(e) : value || ''
  }, [value, employees, leading, extras])

  useEffect(() => {
    if (!open) return
    const onDoc = (ev: MouseEvent) => { if (boxRef.current && !boxRef.current.contains(ev.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])

  useEffect(() => { setActive(picks[0] ?? 0) }, [query, showAll, open]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return
    listRef.current?.querySelector<HTMLElement>(`[data-row="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [active, open])

  const choose = (v: string) => { onChange(v); setOpen(false); setQuery('') }
  const openPicker = () => { setOpen(true); setQuery(''); setShowAll(false); setTimeout(() => inputRef.current?.focus(), 0) }

  const onKey = (ev: React.KeyboardEvent) => {
    if (ev.key === 'Escape') { setOpen(false); return }
    if (!picks.length) return
    const at = Math.max(0, picks.indexOf(active))
    if (ev.key === 'ArrowDown') { ev.preventDefault(); setActive(picks[Math.min(picks.length - 1, at + 1)]) }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); setActive(picks[Math.max(0, at - 1)]) }
    else if (ev.key === 'Enter') {
      ev.preventDefault()
      const r = rows[active]
      if (r && r.kind === 'pick') choose(r.value)
    }
  }

  const hasPeople = rows.some((r) => r.kind === 'pick' && !leading.concat(extras).some((x) => x.value === r.value))

  return (
    <div className={`fl-pp${className ? ` ${className}` : ''}`} ref={boxRef}>
      <button
        type="button"
        className="rtc-in fl-pick fl-pp__btn"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : openPicker())}
      >
        <span className={current ? undefined : 'fl-pp__ph'}>{current || placeholder}</span>
        <span aria-hidden="true" className="fl-pp__chev">▾</span>
      </button>
      {open && (
        <div className="fl-pp__pop">
          <input
            ref={inputRef}
            className="rtc-in fl-pp__search"
            type="search"
            role="combobox"
            aria-label={`Search ${ariaLabel.toLowerCase()}`}
            aria-controls={listId}
            aria-expanded="true"
            aria-activedescendant={rows[active]?.kind === 'pick' ? `${listId}-${active}` : undefined}
            placeholder="Type a name, e.g. Bhag"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKey}
          />
          <ul className="fl-pp__list" role="listbox" id={listId} ref={listRef} aria-label={ariaLabel}>
            {rows.map((r, i) =>
              r.kind === 'head' ? (
                <li key={`h-${r.label}-${i}`} className="fl-pp__head" role="presentation">{r.label}</li>
              ) : (
                <li
                  key={`p-${r.value}-${i}`}
                  id={`${listId}-${i}`}
                  data-row={i}
                  role="option"
                  aria-selected={r.value === value}
                  className={`fl-pp__opt${i === active ? ' fl-pp__opt--active' : ''}${r.value === value ? ' fl-pp__opt--sel' : ''}`}
                  onMouseEnter={() => setActive(i)}
                  onMouseDown={(e) => { e.preventDefault(); choose(r.value) }}
                >
                  <span>{r.label}</span>
                  {r.sub && <span className="fl-pp__sub">{r.sub}</span>}
                </li>
              ),
            )}
            {!hasPeople && (
              <li className="fl-pp__empty" role="presentation">
                {query.trim() ? `No one matches "${query.trim()}"${showAll ? '' : ' in this job’s list'}.` : 'No one with this job in their profile.'}
              </li>
            )}
          </ul>
          {!showAll && others.length > 0 && (
            <button type="button" className="fl-linkbtn fl-pp__all" onMouseDown={(e) => e.preventDefault()} onClick={() => { setShowAll(true); inputRef.current?.focus() }}>
              Not in the list? Show all bodyshop staff
            </button>
          )}
        </div>
      )}
    </div>
  )
}
