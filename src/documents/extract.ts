/**
 * Extract the text of a workspace document for review, locally. The bytes
 * come from the main process (workspace-checked); nothing leaves the machine.
 */
import { DocumentFormatError, extractDocx, extractHwpx, extractXlsx, formatExtractedDocument, type ExtractedDocument } from '@shared/documents/office'
import type { InflateRaw } from '@shared/documents/zip'

export const EXTRACTABLE_EXTENSIONS = ['pdf', 'docx', 'hwpx', 'xlsx'] as const

export function extensionOf(path: string): string {
  return /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase() ?? ''
}

export function isExtractable(path: string): boolean {
  return (EXTRACTABLE_EXTENSIONS as readonly string[]).includes(extensionOf(path))
}

/** Inflate with the browser's DecompressionStream, stopping past `maxBytes`. */
export const browserInflateRaw: InflateRaw = async (data, maxBytes) => {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (total > maxBytes) {
      await reader.cancel()
      throw new DocumentFormatError('압축을 푼 내용이 너무 큽니다.')
    }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

function base64Bytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

export async function extractBytes(path: string, bytes: Uint8Array, inflateRaw: InflateRaw = browserInflateRaw): Promise<ExtractedDocument> {
  switch (extensionOf(path)) {
    case 'docx': return extractDocx(bytes, inflateRaw)
    case 'hwpx': return extractHwpx(bytes, inflateRaw)
    case 'xlsx': return extractXlsx(bytes, inflateRaw)
    case 'pdf': return (await import('./pdf')).extractPdf(bytes)
    default: throw new DocumentFormatError('PDF, DOCX, HWPX, XLSX 파일만 추출할 수 있습니다. (HWP는 한글에서 HWPX로 저장해 주세요.)')
  }
}

/** Read a workspace file through the main process and return its text as Markdown. */
export async function extractWorkspaceDocument(path: string): Promise<{ markdown: string; document: ExtractedDocument }> {
  const read = await window.api.fileReadBinary(path)
  if (!read?.success || typeof read.data !== 'string') throw new Error(read?.error || '파일을 읽지 못했습니다.')
  const document = await extractBytes(path, base64Bytes(read.data))
  const name = path.replace(/\\/g, '/').split('/').pop() ?? path
  return { markdown: formatExtractedDocument(name, document), document }
}
