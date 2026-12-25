import type { OpenedFile } from './insurers.ts'

const MAX_BYTES = 5 * 1024 * 1024
const MAX_ROWS = 2000

/** Opens a spreadsheet or PDF. HDFC's ".zip" is a gzipped .xlsx whose sheet claims a million rows. */
export async function openFile(name: string, bytes: Uint8Array): Promise<OpenedFile> {
  if (bytes.length > MAX_BYTES) throw new Error('attachment too large to read')
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const plain = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'))
    const parts: Uint8Array[] = []
    let size = 0
    for await (const p of plain as unknown as AsyncIterable<Uint8Array>) {
      size += p.length
      if (size > MAX_BYTES) throw new Error('attachment too large to read')
      parts.push(p)
    }
    bytes = new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer())
  }
  if (String.fromCharCode(...bytes.subarray(0, 5)) === '%PDF-') {
    const { extractText, getDocumentProxy } = await import('npm:unpdf@1.4.0')
    const { text } = await extractText(await getDocumentProxy(bytes), { mergePages: true })
    return { name, text }
  }
  const XLSX = await import('npm:xlsx@0.18.5')
  const book = XLSX.read(bytes, { type: 'array', sheetRows: MAX_ROWS, cellFormula: false, cellHTML: false })
  return { name, rows: XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1, raw: true, blankrows: false }) }
}
