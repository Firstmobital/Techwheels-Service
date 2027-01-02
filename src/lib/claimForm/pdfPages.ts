import type { PagePixels, PageText } from './scan'

export type RenderedPage = { image: string; width: number; height: number; pixels: PagePixels; texts: PageText[] }

const SCALE = 2

/** Pages of a PDF as pictures with their text. Loaded only when somebody opens the form setup. */
export async function renderPdf(bytes: Uint8Array): Promise<RenderedPage[]> {
  const pdfjs = await import('pdfjs-dist')
  pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default
  const task = pdfjs.getDocument({ data: bytes.slice() })
  const doc = await task.promise
  try {
    const pages: RenderedPage[] = []
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n)
      if (page.rotate || page.view[0] || page.view[1]) throw new Error('This PDF has turned or cut pages. Open it, choose Print, Save as PDF, and upload the new file.')
      const viewport = page.getViewport({ scale: SCALE })
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(viewport.width)
      canvas.height = Math.round(viewport.height)
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) throw new Error('This browser cannot show the form.')
      await page.render({ canvas, canvasContext: ctx, viewport }).promise
      const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data
      const grey = new Uint8Array(canvas.width * canvas.height)
      for (let i = 0; i < grey.length; i++) grey[i] = rgba[i * 4] * 0.299 + rgba[i * 4 + 1] * 0.587 + rgba[i * 4 + 2] * 0.114
      const height = viewport.height / SCALE
      const texts: PageText[] = []
      for (const t of (await page.getTextContent()).items) {
        if (!('str' in t) || !t.str.trim() || Math.abs(t.transform[1]) > 0.01) continue
        texts.push({ str: t.str, x: t.transform[4], y: height - t.transform[5], w: t.width, h: t.height || Math.abs(t.transform[3]) })
      }
      pages.push({ image: canvas.toDataURL('image/png'), width: viewport.width / SCALE, height, pixels: { grey, width: canvas.width, height: canvas.height, scale: SCALE }, texts })
    }
    return pages
  } finally {
    void task.destroy()
  }
}
