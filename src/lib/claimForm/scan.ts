/**
 * Finds the places to write on a blank claim form: lines, table cells, letter boxes and tick boxes.
 * Input is the rendered page (grey values) and its text; all results are in PDF points from the top left.
 */
export type PageText = { str: string; x: number; y: number; w: number; h: number } // y = baseline
export type Slot =
  | { id: number; page: number; kind: 'text'; x: number; y: number; width: number }
  | { id: number; page: number; kind: 'boxes'; y: number; edges: number[] }
  | { id: number; page: number; kind: 'tick'; x: number; y: number }
  | { id: number; page: number; kind: 'ampm'; x: number; y: number; x2: number }

export type PagePixels = { grey: Uint8Array | Uint8ClampedArray; width: number; height: number; scale: number }

const DARK = 232
const MIN_TEXT_WIDTH = 24
type Rule = { a: number; b: number; y: number; dashed?: boolean }

/** `1`, `D`, `Y` and the like are samples printed inside a box; longer text is a label. */
const isLabel = (s: string) => /[\p{L}\p{N}]/u.test(s) && !/^[\sDMYH/:.]*$/i.test(s)

/** Place of each word, so that a gap inside a long text piece counts as free space. */
function words(texts: PageText[]): PageText[] {
  const out: PageText[] = []
  for (const t of texts) {
    const unit = t.w / Math.max(1, t.str.length)
    for (const m of t.str.matchAll(/[^\s_.…]+(?:[ .][^\s_.…]+)*/g)) out.push({ ...t, str: m[0], x: t.x + m.index * unit, w: m[0].length * unit })
  }
  return out
}

/** Horizontal lines: runs of dark pixels with light pixels above. */
function rules(p: PagePixels, labels: PageText[]): Rule[] {
  const min = 5 * p.scale
  const gap = 3.5 * p.scale
  const out: Rule[] = []
  for (let y = 2; y < p.height; y++) {
    const row = y * p.width
    let start = -1
    for (let x = 0; x <= p.width; x++) {
      const on = x < p.width && p.grey[row + x] < DARK
      if (on && start < 0) start = x
      if (on || start < 0) continue
      if (x - start >= min) {
        let light = 0
        for (let i = start; i < x; i++) if (p.grey[row - 2 * p.width + i] >= DARK) light++
        if (light > (x - start) * 0.6) out.push({ a: start, b: x, y })
      }
      start = -1
    }
    // dashed or dotted: short thin pieces with small gaps, and no text standing on them
    const thin = (x: number) => p.grey[row + x] < DARK && p.grey[row - 2 * p.width + x] >= DARK && (y + 2 >= p.height || p.grey[row + 2 * p.width + x] >= DARK)
    let first = -1, last = -1, count = 0
    for (let x = 0; x <= p.width + gap; x++) {
      if (x < p.width && thin(x)) { if (first < 0) first = x; last = x; count++; continue }
      if (first < 0 || x - last <= gap) continue
      const a = first / p.scale, b = last / p.scale, at = y / p.scale
      if (last - first >= 30 * p.scale && count > (last - first) * 0.3 && !labels.some((t) => t.y > at - 2 && t.y - t.h < at + 1 && t.x < b && t.x + t.w > a)) {
        out.push({ a: first, b: last, y, dashed: true })
      }
      first = -1; count = 0
    }
  }
  // the same line, one pixel lower, or a line drawn in pieces
  const merged: Rule[] = []
  for (const r of out) {
    const same = merged.find((m) => Math.abs(m.y - r.y) <= 2 && r.a <= m.b + 4 && r.b >= m.a - 4)
    if (same) { same.a = Math.min(same.a, r.a); same.b = Math.max(same.b, r.b); if (!r.dashed) same.dashed = false } else merged.push({ ...r })
  }
  return merged
}

/** Vertical lines standing on a rule. */
function uprights(p: PagePixels, r: Rule, height: number, clear: (x: number) => boolean): number[] {
  const out: number[] = []
  for (let x = Math.max(0, r.a - 3); x < Math.min(p.width, r.b + 3); x++) {
    let dark = 0
    const reach = r.dashed ? 12 * p.scale : height
    for (let i = 2; i < reach; i++) if (p.grey[(r.y - i) * p.width + x] < DARK) dark++
    if (dark >= (reach - 2) * (r.dashed ? 0.3 : 0.85) && (!r.dashed || clear(x)) && (!out.length || x - out[out.length - 1] > 3 * p.scale)) out.push(x)
  }
  return out
}

function findSlots(p: PagePixels, texts: PageText[], page: number): Slot[] {
  const s = p.scale
  const labels = words(texts)
  const real = labels.filter((t) => isLabel(t.str))
  const slots: Slot[] = []
  const add = (slot: object) => slots.push({ id: 0, page, ...slot } as Slot)
  const seen: Array<{ x: number; y: number }> = []
  const busy = (x: number, y: number) => seen.some((q) => Math.abs(q.x - x) < 4 && Math.abs(q.y - y) < 5)

  /** Free parts of a row between two sides, right of the labels in it. */
  const textSlots = (from: number, to: number, base: number, room: number, lift: number) => {
    const inRow = real.filter((t) => t.y > base - room && t.y < base + 2.5 && t.x < to - 2 && t.x + t.w > from + 1).sort((a, b) => a.x - b.x)
    let x = from
    for (const t of [...inRow, { x: to, w: 0 }]) {
      if (t.x - x >= MIN_TEXT_WIDTH && !busy(x, base)) {
        seen.push({ x, y: base })
        add({ kind: 'text', x: x + 3, y: base - Math.min(3, lift), width: t.x - x - 5 })
      }
      x = Math.max(x, t.x + t.w)
    }
  }

  const all = rules(p, real).sort((a, b) => a.y - b.y || a.a - b.a)
  for (const r of all) {
    if (r.y < 12 * s) continue
    const base = r.y / s
    const ups = uprights(p, r, Math.round(Math.min(5.5, (r.b - r.a) / s * 0.75) * s),
      (x) => !labels.some((t) => t.y > base - 13 && t.y < base + 2 && t.x - 1 < x / s && t.x + t.w + 1 > x / s)).map((x) => x / s)
    const sides = ups.length ? ups : []
    const closedLeft = sides.length > 0 && Math.abs(sides[0] - r.a / s) < 3
    const edges = [...(closedLeft ? [] : [r.a / s]), ...sides]
    if (r.b / s - edges[edges.length - 1] > 4) edges.push(r.b / s)
    const above = all.filter((q) => q !== r && q.y < r.y - 5 * s && q.a <= r.a + 4 && q.b >= r.b - 4).pop()
    const room = Math.min(above ? (r.y - above.y) / s : 14, 170)

    // the gap between two boxes is not a place to write: this line is the top of the next box
    const writable = room >= 8
    const lift = Math.min(3.5, Math.max(1.8, (Math.min(room, 14) - 6.1) / 2))

    let i = 0
    while (i < edges.length - 1) {
      const w = edges[i + 1] - edges[i]
      const covered = (a: number, b: number) => real.some((t) => t.y > base - 11 && t.y < base + 2 && t.x < b - 2 && t.x + t.w > a + 2)
      if (w < 26 && !covered(edges[i], edges[i + 1])) {
        let j = i + 1
        while (j < edges.length - 1 && edges[j + 1] - edges[j] < 26 && edges[j + 1] - edges[j] > 7 && !covered(edges[j], edges[j + 1])) j++
        const count = j - i
        if (count >= 2 && w > 7) {
          if (writable && !busy(edges[i], base)) { seen.push({ x: edges[i], y: base }); add({ kind: 'boxes', y: base - lift, edges: edges.slice(i, j + 1) }) }
        } else if (w >= 5 && w <= 24 && ups.length >= 2) {
          const h = boxHeight(p, edges[i] * s, edges[i + 1] * s, r.y) / s
          if (h >= w * 0.35 && h <= w * 1.5 && !busy(edges[i], base)) { seen.push({ x: edges[i], y: base }); add({ kind: 'tick', x: edges[i] + w / 2, y: base - h / 2 }) }
        }
        i = j
        continue
      }
      if (writable && w >= MIN_TEXT_WIDTH) {
        // a high cell has room for several lines
        const rows = ups.length >= 2 && room >= 25 ? Math.floor((room - 1) / 13) : 1
        for (let k = 0; k < rows; k++) textSlots(edges[i], edges[i + 1], base - k * 13, Math.min(room, 11), lift)
      }
      i++
    }
  }

  for (const t of texts) {
    const unit = t.w / Math.max(1, t.str.length)
    // dotted lines are text, not lines
    for (const m of t.str.matchAll(/[.…]{6,}/g)) {
      const x = t.x + m.index * unit
      if (m[0].length * unit >= MIN_TEXT_WIDTH && !busy(x, t.y)) { seen.push({ x, y: t.y }); add({ kind: 'text', x: x + 2, y: t.y - 2, width: m[0].length * unit - 4 }) }
    }
    const ap = /a\.?\s*m\.?\s*\/\s*p\.?\s*m/i.exec(t.str)
    if (ap) add({ kind: 'ampm', x: t.x + (ap.index + ap[0].length * 0.2) * unit, y: t.y - t.h * 0.3, x2: t.x + (ap.index + ap[0].length * 0.8) * unit })
  }
  // letter boxes win over a line found at their edge
  const rows = slots.filter((q) => q.kind === 'boxes')
  return slots.filter((t) => t.kind !== 'text' || !rows.some((q) => Math.abs(q.y - t.y) < 8 &&
    Math.min(q.edges[q.edges.length - 1], t.x + t.width) - Math.max(q.edges[0], t.x) > t.width * 0.5))
}

/** How far up the side of a small box goes. */
function boxHeight(p: PagePixels, a: number, b: number, y: number): number {
  const mid = Math.round((a + b) / 2)
  for (let i = Math.round(4 * p.scale); i < 30 * p.scale && y - i > 0; i++) {
    let dark = 0
    for (let x = mid - 3; x <= mid + 3; x++) if (p.grey[(y - i) * p.width + x] < DARK) dark++
    if (dark >= 6) return i
  }
  return 0
}

/** All places on all pages, numbered from the top. */
export function scanForm(pages: Array<{ pixels: PagePixels; texts: PageText[] }>): Slot[] {
  const slots = pages.flatMap((p, i) => findSlots(p.pixels, p.texts, i))
  const left = (s: Slot) => (s.kind === 'boxes' ? s.edges[0] : s.x)
  slots.sort((a, b) => a.page - b.page || a.y - b.y || left(a) - left(b))
  slots.forEach((s, i) => { s.id = i + 1 })
  return slots
}

/** The form as text for the AI: every line from left to right, with the places to write as [number:kind]. */
export function layoutText(pages: Array<{ texts: PageText[] }>, slots: Slot[]): string {
  return pages.map((p, page) => {
    const bits = [
      ...words(p.texts).filter((t) => /[\p{L}\p{N}/]/u.test(t.str)).map((t) => ({ x: t.x, y: t.y, s: t.str })),
      ...slots.filter((s) => s.page === page).map((s) => ({
        x: s.kind === 'boxes' ? s.edges[0] : s.kind === 'tick' ? s.x - 4 : s.kind === 'ampm' ? s.x - 1 : s.x,
        y: s.kind === 'tick' ? s.y + 3 : s.kind === 'ampm' ? s.y + 2 : s.y + 1,
        s: s.kind === 'boxes' ? `[${s.id}:${s.edges.length - 1} boxes]` : s.kind === 'text' ? `[${s.id}:line ${Math.round(s.width)}]` : `[${s.id}:${s.kind}]`,
      })),
    ].sort((a, b) => a.y - b.y)
    const lines: Array<typeof bits> = []
    for (const b of bits) {
      const line = lines[lines.length - 1]
      if (line && b.y - line[0].y < 5) line.push(b); else lines.push([b])
    }
    return `--- page ${page + 1}\n${lines.map((l) => l.sort((a, b) => a.x - b.x).map((b) => b.s).join(' ')).join('\n')}`
  }).join('\n')
}
