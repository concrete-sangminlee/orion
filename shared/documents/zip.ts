/**
 * A minimal ZIP reader for office documents (DOCX, XLSX, HWPX are ZIP
 * containers of XML). Reads the central directory, then inflates only the
 * entries asked for. Stored and deflate entries are supported; ZIP64,
 * encryption and multi-disk archives are refused.
 *
 * Inflate is injected (zlib in Node, DecompressionStream in the browser), so
 * the module runs in either process. Sizes are capped so a crafted archive
 * cannot exhaust memory.
 */

/** Inflate raw deflate data, failing once the output would exceed `maxBytes`. */
export type InflateRaw = (data: Uint8Array, maxBytes: number) => Promise<Uint8Array>

export class ZipError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ZipError'
  }
}

export interface ZipEntry {
  name: string
  method: number
  compressedSize: number
  size: number
  localHeaderOffset: number
  flags: number
}

export const MAX_ENTRIES = 20_000
export const MAX_ENTRY_BYTES = 64 * 1024 * 1024

const EOCD = 0x06054b50
const CENTRAL = 0x02014b50
const LOCAL = 0x04034b50

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

export function listZipEntries(bytes: Uint8Array): ZipEntry[] {
  const dv = view(bytes)
  // The end-of-central-directory record is in the last 22 + 65,535 bytes.
  let eocd = -1
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (dv.getUint32(i, true) === EOCD) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new ZipError('ZIP 형식이 아닙니다 (끝 레코드 없음).')
  const count = dv.getUint16(eocd + 10, true)
  const dirSize = dv.getUint32(eocd + 12, true)
  const dirOffset = dv.getUint32(eocd + 16, true)
  if (count === 0xffff || dirOffset === 0xffffffff) throw new ZipError('ZIP64 문서는 지원하지 않습니다.')
  if (count > MAX_ENTRIES) throw new ZipError('ZIP 항목이 너무 많습니다.')
  if (dirOffset + dirSize > bytes.length) throw new ZipError('ZIP 목차가 파일 범위를 벗어납니다.')

  const decoder = new TextDecoder()
  const entries: ZipEntry[] = []
  let p = dirOffset
  for (let n = 0; n < count; n++) {
    if (p + 46 > bytes.length || dv.getUint32(p, true) !== CENTRAL) throw new ZipError('ZIP 목차가 손상되었습니다.')
    const flags = dv.getUint16(p + 8, true)
    const method = dv.getUint16(p + 10, true)
    const compressedSize = dv.getUint32(p + 20, true)
    const size = dv.getUint32(p + 24, true)
    const nameLength = dv.getUint16(p + 28, true)
    const extraLength = dv.getUint16(p + 30, true)
    const commentLength = dv.getUint16(p + 32, true)
    const localHeaderOffset = dv.getUint32(p + 42, true)
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLength))
    entries.push({ name, method, compressedSize, size, localHeaderOffset, flags })
    p += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

export async function readZipEntry(bytes: Uint8Array, entry: ZipEntry, inflateRaw: InflateRaw): Promise<Uint8Array> {
  if (entry.flags & 0x1) throw new ZipError('암호화된 문서는 열 수 없습니다.')
  if (entry.size > MAX_ENTRY_BYTES || entry.compressedSize > MAX_ENTRY_BYTES) throw new ZipError(`${entry.name}이(가) 너무 큽니다.`)
  const dv = view(bytes)
  const h = entry.localHeaderOffset
  if (h + 30 > bytes.length || dv.getUint32(h, true) !== LOCAL) throw new ZipError(`${entry.name}의 헤더가 손상되었습니다.`)
  const start = h + 30 + dv.getUint16(h + 26, true) + dv.getUint16(h + 28, true)
  const end = start + entry.compressedSize
  if (end > bytes.length) throw new ZipError(`${entry.name}이(가) 파일 범위를 벗어납니다.`)
  const data = bytes.subarray(start, end)
  if (entry.method === 0) return data
  if (entry.method !== 8) throw new ZipError(`${entry.name}: 지원하지 않는 압축 방식(${entry.method})입니다.`)
  const out = await inflateRaw(data, MAX_ENTRY_BYTES)
  if (out.length > MAX_ENTRY_BYTES) throw new ZipError(`${entry.name}이(가) 너무 큽니다.`)
  return out
}

/** The named entries' text (UTF-8), by name. Missing names are absent from the map. */
export async function readZipTexts(bytes: Uint8Array, names: (name: string) => boolean, inflateRaw: InflateRaw): Promise<Map<string, string>> {
  const decoder = new TextDecoder()
  const out = new Map<string, string>()
  for (const entry of listZipEntries(bytes)) {
    if (!names(entry.name)) continue
    out.set(entry.name, decoder.decode(await readZipEntry(bytes, entry, inflateRaw)))
  }
  return out
}
