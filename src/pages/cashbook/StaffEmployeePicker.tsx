import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { StaffOption } from '../../lib/api/cashBook'
import { formatInr } from '../../lib/cashBook/core'
import {
  filterStaffOptions,
  findStaffOption,
  normalizeStaffCode,
  staffOptionLabel,
} from '../../lib/cashBook/staffPicker'

type Props = {
  options: StaffOption[]
  value: string
  onChange: (employeeCode: string) => void
  inputId?: string
}

function optionDomId(code: string) {
  return `cb-staff-opt-${normalizeStaffCode(code).replace(/[^A-Z0-9]/g, '-')}`
}

export function StaffEmployeePicker({ options, value, onChange, inputId = 'cb-staff-member' }: Props) {
  const rootRef = useRef<HTMLDivElement>(null)
  const selected = useMemo(() => findStaffOption(options, value), [options, value])
  const selectedCode = selected ? normalizeStaffCode(selected.employee_code) : ''

  const [search, setSearch] = useState('')
  const [open, setOpen] = useState(false)
  const [highlight, setHighlight] = useState(0)

  // Keep the text field aligned when the parent sets value (e.g. Pay / advance from reports).
  useEffect(() => {
    if (selected) {
      setSearch(staffOptionLabel(selected))
    } else if (!value) {
      setSearch('')
    }
  }, [selected, value])

  const filtered = useMemo(() => filterStaffOptions(options, search), [options, search])

  useEffect(() => {
    if (!open) return
    function onPointerDown(e: PointerEvent) {
      const root = rootRef.current
      if (!root) return
      if (e.target instanceof Node && root.contains(e.target)) return
      setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  useEffect(() => {
    setHighlight(0)
  }, [search, open])

  const pick = (o: StaffOption) => {
    const code = normalizeStaffCode(o.employee_code)
    onChange(code)
    setSearch(staffOptionLabel(o))
    setOpen(false)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      if (!open) return
      e.preventDefault()
      setOpen(false)
      return
    }
    if (e.key === 'Tab') {
      setOpen(false)
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (!open) {
        setOpen(true)
        setHighlight(0)
        return
      }
      if (filtered.length === 0) return
      setHighlight((i) => (i + 1) % filtered.length)
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) {
        setOpen(true)
        setHighlight(0)
        return
      }
      if (filtered.length === 0) return
      setHighlight((i) => (i - 1 + filtered.length) % filtered.length)
      return
    }
    if (e.key === 'Enter' && open) {
      const row = filtered[highlight]
      if (!row) return
      e.preventDefault()
      pick(row)
    }
  }

  const onBlur = () => {
    window.setTimeout(() => {
      const root = rootRef.current
      if (root?.contains(document.activeElement)) return
      setOpen(false)
      // If the user typed search text but never picked, revert display to the real selection.
      if (selected) setSearch(staffOptionLabel(selected))
      else if (value) setSearch(value)
      else setSearch('')
    }, 0)
  }

  const clear = () => {
    onChange('')
    setSearch('')
    setOpen(false)
  }

  return (
    <div className="cb-staff-pick" ref={rootRef}>
      <div className="cb-staff-pick__field">
      <div className="cb-staff-pick__row">
        <input
          id={inputId}
          className="inp"
          role="combobox"
          aria-expanded={open}
          aria-controls={`${inputId}-list`}
          aria-autocomplete="list"
          aria-activedescendant={
            open && filtered[highlight] ? optionDomId(filtered[highlight].employee_code) : undefined
          }
          placeholder="Search name or code"
          autoComplete="off"
          value={search}
          onFocus={() => {
            setHighlight(0)
            setOpen(true)
          }}
          onBlur={onBlur}
          onKeyDown={onKeyDown}
          onChange={(e) => {
            const next = e.target.value
            setSearch(next)
            if (selectedCode) onChange('')
            setOpen(true)
          }}
        />
        {selected ? (
          <button type="button" className="cb-staff-pick__clear" aria-label="Clear staff selection" onClick={clear}>
            ×
          </button>
        ) : null}
      </div>
      {open ? (
        <div className="cb-staff-pick__list" id={`${inputId}-list`} role="listbox">
          {filtered.length === 0 ? (
            <div className="cb-staff-pick__empty">No matching staff. Try another name or code.</div>
          ) : (
            filtered.map((o, index) => {
              const active = index === highlight
              return (
                <button
                  key={normalizeStaffCode(o.employee_code)}
                  id={optionDomId(o.employee_code)}
                  type="button"
                  role="option"
                  aria-selected={active || normalizeStaffCode(o.employee_code) === selectedCode}
                  tabIndex={-1}
                  className={`cb-staff-pick__option${active ? ' is-active' : ''}${normalizeStaffCode(o.employee_code) === selectedCode ? ' is-selected' : ''}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(o)}
                >
                  {staffOptionLabel(o)}
                </button>
              )
            })
          )}
        </div>
      ) : null}
      </div>
      {selected ? (
        <p className="cb-staff-pick__chosen" aria-live="polite">
          Selected: <b>{selected.employee_name}</b> ({selected.employee_code})
          {selected.outstanding > 0 ? <> · advance {formatInr(selected.outstanding)}</> : null}
        </p>
      ) : null}
    </div>
  )
}