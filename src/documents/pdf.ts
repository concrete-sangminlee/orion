/**
 * PDF text, page by page, with Mozilla pdf.js running in a worker. Nothing is
 * fetched: the CMaps that Korean PDFs with predefined CID encodings need
 * (Adobe-Korea1, KSC, UniKS) are bundled and handed to pdf.js from memory,
 * because the packaged app is loaded from file:// where fetch is unavailable.
 * WebAssembly stays off, as the Content-Security-Policy requires (pdf.js 6
 * no longer evaluates code).
 */
import type { DocumentSection, ExtractedDocument } from '@shared/documents/office'

const KOREAN_CMAPS = import.meta.glob('../../node_modules/pdfjs-dist/cmaps/{Adobe-Korea1,KSC,UniKS}*.bcmap', { query: '?inline', import: 'default' }) as Record<string, () => Promise<string>>

function dataUrlBytes(dataUrl: string): Uint8Array {
  const binary = atob(dataUrl.slice(dataUrl.indexOf(',') + 1))
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

/** pdf.js asks this for CMap files by name; only the bundled Korean ones exist. */
class BundledCMapFactory {
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    const load = kind === 'cMapUrl' ? KOREAN_CMAPS[`../../node_modules/pdfjs-dist/cmaps/${filename}`] : undefined
    if (!load) throw new Error(`CMap ${filename} is not bundled`)
    return dataUrlBytes(await load())
  }
}

let workerReady: Promise<void> | null = null

async function loadPdfjs() {
  const pdfjs = await import('pdfjs-dist')
  workerReady ??= import('pdfjs-dist/build/pdf.worker.mjs?worker').then(({ default: PdfWorker }) => {
    pdfjs.GlobalWorkerOptions.workerPort = new PdfWorker()
  })
  await workerReady
  return pdfjs
}

export const MAX_PDF_PAGES = 2_000

export async function extractPdf(bytes: Uint8Array): Promise<ExtractedDocument> {
  const pdfjs = await loadPdfjs()
  const task = pdfjs.getDocument({
    data: bytes,
    useWasm: false,
    useWorkerFetch: false,
    // Any URL ending in a slash: the factory ignores it and serves bundled files.
    cMapUrl: 'bundled:/',
    cMapPacked: true,
    BinaryDataFactory: BundledCMapFactory,
    stopAtErrors: false,
  })
  const doc = await task.promise
  try {
    const sections: DocumentSection[] = []
    const warnings: string[] = []
    const pages = Math.min(doc.numPages, MAX_PDF_PAGES)
    if (doc.numPages > MAX_PDF_PAGES) warnings.push(`${doc.numPages}쪽 중 앞 ${MAX_PDF_PAGES}쪽만 추출했습니다.`)
    let empty = 0
    for (let n = 1; n <= pages; n++) {
      const page = await doc.getPage(n)
      const content = await page.getTextContent()
      let text = ''
      for (const item of content.items) {
        if (!('str' in item)) continue
        text += item.str
        if (item.hasEOL) text += '\n'
      }
      const lines = text.split('\n').map((line) => line.replace(/\s+$/, '')).filter((line) => line.trim())
      if (!lines.length) empty++
      sections.push({ label: `p.${n}`, items: lines.length ? [lines.join('\n')] : [] })
      page.cleanup()
    }
    if (empty === pages && pages > 0) warnings.push('텍스트 층이 없는 PDF입니다(스캔 이미지). OCR이 필요합니다.')
    else if (empty) warnings.push(`${empty}쪽은 텍스트가 없습니다(스캔 이미지일 수 있음).`)
    return { kind: 'pdf', sections, warnings }
  } finally {
    await task.destroy()
  }
}
