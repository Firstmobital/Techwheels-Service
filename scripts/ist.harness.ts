// Checks that dates follow India time at the hours where UTC or the device zone is on another day.
// Run: npx tsx scripts/ist.harness.ts   (repeat with TZ=UTC and TZ=America/New_York)
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as XLSX from 'xlsx'
import { excelCellDateYmd, excelCellIso, textIso } from '../src/lib/excelDate'
import { addDaysYmd, istInputValue, istWallClock, istYmd, parseIst, textDateYmd, weekdayOfYmd } from '../src/lib/ist'

// Supabase settings only need to exist; nothing is requested.
Object.assign(process.env, { VITE_SUPABASE_URL: 'http://localhost', VITE_SUPABASE_ANON_KEY: 'x' })

const RealDate = Date
function at<T>(iso: string, run: () => T): T {
  const fixed = new RealDate(iso).getTime()
  globalThis.Date = class extends RealDate {
    constructor(...args: unknown[]) {
      super(...((args.length ? args : [fixed]) as [number]))
    }
    static now() {
      return fixed
    }
  } as DateConstructor
  try {
    return run()
  } finally {
    globalThis.Date = RealDate
  }
}

const helper = readFileSync('src/lib/ist.ts', 'utf8')
for (const copy of ['mobile/src/lib/ist.ts', 'supabase/functions/_shared/ist.ts']) {
  assert.equal(readFileSync(copy, 'utf8'), helper, `${copy} differs from src/lib/ist.ts`)
}

// 00:30 IST on Saturday 26 Dec is still 25 Dec in UTC and New York.
const justAfterMidnight = '2026-12-25T19:00:00Z'
assert.equal(at(justAfterMidnight, () => istYmd()), '2026-12-26')
assert.equal(istInputValue(justAfterMidnight), '2026-12-26T00:30')
assert.equal(parseIst(istInputValue(justAfterMidnight)).toISOString(), '2026-12-25T19:00:00.000Z')
assert.equal(parseIst('2026-12-26T00:00:00Z').toISOString(), '2026-12-26T00:00:00.000Z')
const wall = istWallClock(justAfterMidnight)
assert.deepEqual([wall.getFullYear(), wall.getMonth(), wall.getDate(), wall.getHours()], [2026, 11, 26, 0])
assert.equal(addDaysYmd('2026-12-31', 1), '2027-01-01')
assert.equal(weekdayOfYmd('2026-12-27'), 0)
for (const text of ['26 Dec 2026', '2026-12-26', '2026-12-26T00:10:00+05:30', '12/26/2026']) assert.equal(textDateYmd(text), '2026-12-26', text)
assert.equal(textDateYmd('nonsense'), null)

// A date cell in an Excel file keeps its own day.
const sheet = XLSX.utils.aoa_to_sheet([[46382], [46382.99]])
sheet.A1.z = sheet.A2.z = 'yyyy-mm-dd'
const book = XLSX.utils.book_new()
XLSX.utils.book_append_sheet(book, sheet, 'a')
const read = XLSX.read(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }), { type: 'buffer', cellDates: true })
for (const cell of ['A1', 'A2']) assert.equal(excelCellDateYmd(read.Sheets.a[cell].v), '2026-12-26', cell)

assert.equal(excelCellIso(read.Sheets.a.A1.v), '2026-12-25T18:30:00.000Z')
for (const text of ['12/26/2026 05:00:00 PM', '2026-12-26T11:30:00Z', '2026-12-26 17:00', '2026-12-26T17:00:00+05:30']) assert.equal(textIso(text), '2026-12-26T11:30:00.000Z', text)
assert.equal(textIso('26-Dec-2026'), '2026-12-25T18:30:00.000Z')
assert.equal(textIso('nonsense'), null)

async function main() {
  const { getDateRangeBounds, getDateRangeInclusiveYmd } = await import('../src/lib/reportQueries')
  const { getRange } = await import('../src/components/DateRangeFilter')
  type Filter = Parameters<typeof getDateRangeBounds>[0]
  const days = (filter: Partial<Filter>, now = justAfterMidnight) =>
    at(now, () => {
      const { from, to } = getDateRangeInclusiveYmd(filter as Filter)
      return `${from}..${to}`
    })
  assert.deepEqual(at(justAfterMidnight, () => getDateRangeBounds({ preset: 'today' } as Filter)), {
    from: '2026-12-25T18:30:00.000Z',
    toExclusive: '2026-12-26T18:30:00.000Z',
  })
  assert.equal(days({ preset: 'today' }), '2026-12-26..2026-12-26')
  assert.equal(days({ preset: 'this-week' }), '2026-12-21..2026-12-26')
  assert.equal(days({ preset: 'this-month' }, '2026-12-31T19:00:00Z'), '2027-01-01..2027-01-01')
  assert.equal(days({ preset: 'last-month' }, '2026-12-31T19:00:00Z'), '2026-12-01..2026-12-31')
  assert.equal(days({ preset: 'this-financial-year' }, '2027-03-31T19:00:00Z'), '2027-04-01..2027-04-01')
  assert.equal(days({ preset: 'last-financial-year' }), '2025-04-01..2026-03-31')
  assert.equal(days({ preset: 'custom', customFrom: '2026-12-01', customTo: '2026-12-05' }), '2026-12-01..2026-12-05')
  assert.deepEqual(at('2026-12-31T19:00:00Z', () => getRange('last-month', { from: '', to: '' })), { from: '2026-12-01', to: '2026-12-31' })
  assert.deepEqual(at(justAfterMidnight, () => getRange('last-7', { from: '', to: '' })), { from: '2026-12-20', to: '2026-12-26' })
  console.log(`IST harness passed (TZ=${process.env.TZ ?? 'system'})`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
