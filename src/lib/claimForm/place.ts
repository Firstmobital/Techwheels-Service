import type { ClaimFormItem } from '../../../supabase/functions/_shared/claimFormMaps.ts'
import type { PageText, Slot } from './scan'

type TextItem = Extract<ClaimFormItem, { kind: 'text' }>

const LONG = new Set(['cause', 'address', 'owner_and_address', 'driver_address', 'accident_place', 'damage', 'garage_full', 'garage_address', 'tp_details', 'tp_injured', 'police_details'])
/** Same detail, written without "/" or ":" for letter boxes. */
const FOR_BOXES: Record<string, string> = {
  accident_date: 'accident_ddmmyyyy', dl_valid_till: 'dl_ddmmyyyy', fir_date: 'fir_ddmmyyyy', today: 'today_ddmmyyyy', reg_date: 'reg_ddmmyyyy',
  driver_dob: 'driver_dob_ddmmyyyy', owner_dob: 'owner_dob_ddmmyyyy', accident_time12: 'accident_hhmm', accident_time_ampm: 'accident_hhmm',
}
const FOR_LINE = Object.fromEntries(Object.entries(FOR_BOXES).filter(([k]) => k !== 'accident_time12').map(([line, boxes]) => [boxes, line]))

/** Turns "this detail belongs in that place" into positions to print at. Lines of one long answer become one item. */
export function placeDetails(slots: Slot[], places: Record<string, string>, texts: PageText[][]): ClaimFormItem[] {
  const items: ClaimFormItem[] = []
  let open: { item: TextItem; y: number } | null = null
  for (const slot of slots) {
    const key = places[slot.id]
    if (!key) continue
    const { page } = slot
    if (slot.kind === 'ampm') {
      items.push({ page, key: 'is_am', kind: 'circle', x: slot.x, y: slot.y }, { page, key: 'is_pm', kind: 'circle', x: slot.x2, y: slot.y })
    } else if (slot.kind === 'tick') {
      items.push({ page, key, kind: 'tick', x: slot.x, y: slot.y })
    } else if (slot.kind === 'boxes' && !LONG.has(key)) {
      items.push({ page, key: FOR_BOXES[key] ?? key, kind: 'cells', y: slot.y, edges: slot.edges })
    } else {
      const row: [number, number, number] = slot.kind === 'boxes'
        ? [slot.edges[0] + 3, slot.y, slot.edges[slot.edges.length - 1] - slot.edges[0] - 6]
        : [slot.x, slot.y, slot.width]
      if (open && open.item.page === page && open.item.key === (FOR_LINE[key] ?? key) && LONG.has(key) && slot.y - open.y < 32) {
        if (slot.y - open.y < 7) continue // the border of the same line
        open.item.rows.push(row)
        open.y = slot.y
        continue
      }
      // a sample such as DD/MM/YYYY printed on the line would show through
      const cover = texts[page].some((t) => /^[\sDMYH/:.-]{4,}(am\/pm)?$/i.test(t.str) && /[DMYH]/i.test(t.str) && Math.abs(t.y - slot.y) < 7 && t.x + t.w > row[0] && t.x < row[0] + row[2])
      const item: TextItem = { page, key: FOR_LINE[key] ?? key, kind: 'text', rows: [row], ...(cover ? { cover } : {}) }
      items.push(item)
      open = { item, y: slot.y }
    }
  }
  return items
}

/** Positions of a stored form in PDF points. */
export function inPoints(items: ClaimFormItem[], unit: number): ClaimFormItem[] {
  if (unit === 1) return items
  return items.map((i) => {
    switch (i.kind) {
      case 'text': return { ...i, rows: i.rows.map(([x, y, w]) => [x * unit, y * unit, w * unit] as [number, number, number]) }
      case 'boxes': return { ...i, x: i.x * unit, y: i.y * unit, pitch: i.pitch * unit }
      case 'cells': return { ...i, y: i.y * unit, edges: i.edges.map((e) => e * unit) }
      default: return { ...i, x: i.x * unit, y: i.y * unit }
    }
  })
}

export function moveItem(i: ClaimFormItem, dx: number, dy: number): ClaimFormItem {
  switch (i.kind) {
    case 'text': return { ...i, rows: i.rows.map(([x, y, w]) => [x + dx, y + dy, w] as [number, number, number]) }
    case 'cells': return { ...i, y: i.y + dy, edges: i.edges.map((e) => e + dx) }
    default: return { ...i, x: i.x + dx, y: i.y + dy }
  }
}

/** Makes an item wider or narrower, from its left side. */
export function resizeItem(i: ClaimFormItem, dx: number): ClaimFormItem {
  switch (i.kind) {
    case 'text': return { ...i, rows: i.rows.map(([x, y, w]) => [x, y, Math.max(12, w + dx)] as [number, number, number]) }
    case 'boxes': return { ...i, pitch: Math.max(4, i.pitch + dx / i.count) }
    case 'cells': {
      const left = i.edges[0]
      const width = i.edges[i.edges.length - 1] - left
      const f = Math.max(4 * i.edges.length, width + dx) / width
      return { ...i, edges: i.edges.map((e) => left + (e - left) * f) }
    }
    default: return i
  }
}
