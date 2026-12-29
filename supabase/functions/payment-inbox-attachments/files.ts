/** Turns one mail attachment into tables or text. The payments in them are picked out in the database (DBL-0342). */
import * as XLSX from 'npm:xlsx@0.18.5'
import JSZip from 'npm:jszip@3.10.1'
import { extractText, getDocumentProxy } from 'npm:unpdf@0.12.1'

export type Sheet = { name: string; rows: string[][] }
export type ReadFile = {
  /** "report.zip › advice.pdf" for a file inside a zip. */
  name: string
  size: number
  status: 'read' | 'locked' | 'unsupported' | 'error'
  sheets?: Sheet[]
  text?: string
  error?: string
}

const MAX_FILE = 6 * 1024 * 1024
const MAX_ROWS = 3000
const MAX_COLS = 80

const starts = (b: Uint8Array, ...sig: number[]) => sig.every((x, i) => b[i] === x)

/** A number format that shows a date or time, such as "dd-mmm-yy" (words in quotes and colours do not count). */
const isDate = (format: unknown) => /[dmyh]/i.test(String(format ?? '').replace(/"[^"]*"|\[[^\]]*\]|\\.|General/gi, ''))

/** The stored figure, not the shown one: ICICI shows whole rupees of an amount that has paise. */
function cellText(c: XLSX.CellObject | undefined): string {
  if (!c || c.v == null) return ''
  const plain = c.t === 'n' && !isDate(c.z)
  return String(plain ? Math.round(Number(c.v) * 10000) / 10000 : (c.w ?? c.v)).replace(/\s+/g, ' ').trim()
}

function sheets(bytes: Uint8Array): Sheet[] {
  // Insurers send web pages and text files named .xls: those are read as text, so that long claim nos. keep every digit.
  const wb = XLSX.read(bytes, { type: 'array', raw: true, cellNF: true })
  return wb.SheetNames.map((name: string) => {
    const ws = wb.Sheets[name]
    const rows: string[][] = []
    if (ws['!ref']) {
      const area = XLSX.utils.decode_range(ws['!ref'])
      for (let r = area.s.r; r <= Math.min(area.e.r, area.s.r + MAX_ROWS); r++) {
        const row: string[] = []
        for (let c = area.s.c; c <= Math.min(area.e.c, area.s.c + MAX_COLS); c++) row.push(cellText(ws[XLSX.utils.encode_cell({ r, c })]))
        if (row.some(Boolean)) rows.push(row)
      }
    }
    return { name, rows }
  }).filter((s: Sheet) => s.rows.length > 0)
}

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  const parts: Uint8Array[] = []
  let size = 0
  for await (const p of new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'))) {
    size += p.length
    if (size > MAX_FILE) throw new Error('too large')
    parts.push(p)
  }
  return new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer())
}

export async function readFile(name: string, bytes: Uint8Array, depth = 0): Promise<ReadFile[]> {
  const base = { name, size: bytes.length }
  if (bytes.length > MAX_FILE) return [{ ...base, status: 'unsupported', error: 'too large' }]
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? ''
  try {
    if (starts(bytes, 0x1f, 0x8b)) {
      // HDFC ERGO sends one gzipped workbook under the name .zip
      if (depth > 0) return [{ ...base, status: 'unsupported', error: 'zip inside a zip' }]
      return await readFile(/\.zip$/i.test(name) ? name.replace(/\.zip$/i, '.xlsx') : name.replace(/\.gz$/i, ''), await gunzip(bytes), depth + 1)
    }
    if (starts(bytes, 0x25, 0x50, 0x44, 0x46)) {
      const pdf = await getDocumentProxy(bytes.slice())
      const { text } = await extractText(pdf, { mergePages: false })
      const joined = (text as string[]).join('\n\f\n').trim()
      return [joined ? { ...base, status: 'read', text: joined } : { ...base, status: 'unsupported', error: 'the PDF is a picture' }]
    }
    if (ext === 'zip' || (starts(bytes, 0x50, 0x4b, 3, 4) && !/^xls/.test(ext))) {
      if (depth > 0) return [{ ...base, status: 'unsupported', error: 'zip inside a zip' }]
      const zip = await JSZip.loadAsync(bytes)
      const out: ReadFile[] = []
      for (const f of Object.values(zip.files).filter((x) => !x.dir).slice(0, 20)) {
        // A small zip can hold a huge file.
        const real = (f as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0
        if (real > MAX_FILE) {
          out.push({ name: `${name} › ${f.name}`, size: real, status: 'unsupported', error: 'too large' })
          continue
        }
        out.push(...await readFile(`${name} › ${f.name}`, await f.async('uint8array'), depth + 1))
      }
      return out
    }
    if (/^(xlsx?|xlsb|csv|tsv|txt)$/.test(ext)) return [{ ...base, status: 'read', sheets: sheets(bytes) }]
    return [{ ...base, status: 'unsupported', error: ext || 'unknown kind' }]
  } catch (e) {
    const message = e instanceof Error ? `${e.name}: ${e.message}` : String(e)
    return [{ ...base, status: /password|encrypt/i.test(message) ? 'locked' : 'error', error: message.slice(0, 200) }]
  }
}
