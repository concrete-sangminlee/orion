/**
 * Text from DOCX, HWPX and XLSX, with the positions a reviewer cites:
 * numbered paragraphs (¶) for documents, cell references for spreadsheets.
 * Formatting, images and layout are dropped; page numbers do not exist in
 * these formats until a word processor lays them out.
 */
import { readZipTexts, type InflateRaw } from './zip'

export interface DocumentSection {
  /** Where the text is, as a reviewer cites it: "p.3", "구역 1", "시트 '매출'". */
  label: string
  /** Paragraphs or rows, in order. */
  items: string[]
}

export interface ExtractedDocument {
  kind: 'pdf' | 'docx' | 'hwpx' | 'xlsx' | 'text'
  sections: DocumentSection[]
  warnings: string[]
}

export class DocumentFormatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DocumentFormatError'
  }
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }

export function decodeXmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (match, entity: string) => {
    if (entity[0] !== '#') return ENTITIES[entity]
    const code = entity[1] === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
  })
}

interface Tag {
  closing: boolean
  name: string
  attributes: string
  selfClosing: boolean
}

/** Walk XML as tags and text runs (no DTDs, comments or CDATA in these formats' text parts). */
function* tokens(xml: string): Generator<Tag | string> {
  const pattern = /<(\/?)([A-Za-z_][\w.:-]*)([^>]*?)(\/?)>|<[?!][^>]*>|([^<]+)/g
  for (const match of xml.matchAll(pattern)) {
    if (match[5] !== undefined) yield decodeXmlEntities(match[5])
    else if (match[2]) yield { closing: match[1] === '/', name: match[2], attributes: match[3], selfClosing: match[4] === '/' }
  }
}

function attribute(attributes: string, name: string): string | undefined {
  const match = new RegExp(`(?:^|\\s)${name.replace(/[:.]/g, '\\$&')}\\s*=\\s*"([^"]*)"`).exec(attributes)
  return match ? decodeXmlEntities(match[1]) : undefined
}

interface ParagraphSyntax {
  paragraph: string
  text: string
  tab: readonly string[]
  lineBreak: readonly string[]
  cellEnd?: string
  rowEnd?: string
}

/** Paragraph texts from a word-processing XML part. Nested paragraphs (table cells) come out on their own. */
function paragraphs(xml: string, syntax: ParagraphSyntax): string[] {
  const out: string[] = []
  const stack: string[] = []
  let inText = 0
  for (const token of tokens(xml)) {
    if (typeof token === 'string') {
      if (inText > 0 && stack.length) stack[stack.length - 1] += token
      continue
    }
    const { name, closing, selfClosing } = token
    if (name === syntax.paragraph) {
      if (selfClosing) continue
      if (!closing) stack.push('')
      else {
        const text = (stack.pop() ?? '').replace(/[ \t]+$/g, '')
        if (text.trim()) out.push(text)
      }
    } else if (name === syntax.text) {
      if (!selfClosing) inText += closing ? -1 : 1
    } else if (!closing && stack.length && syntax.tab.includes(name)) {
      stack[stack.length - 1] += '\t'
    } else if (!closing && stack.length && syntax.lineBreak.includes(name)) {
      stack[stack.length - 1] += '\n'
    }
  }
  return out
}

const DOCX: ParagraphSyntax = { paragraph: 'w:p', text: 'w:t', tab: ['w:tab'], lineBreak: ['w:br', 'w:cr'] }
const HWPX: ParagraphSyntax = { paragraph: 'hp:p', text: 'hp:t', tab: ['hp:tab'], lineBreak: ['hp:lineBreak'] }

export async function extractDocx(bytes: Uint8Array, inflateRaw: InflateRaw): Promise<ExtractedDocument> {
  const parts = await readZipTexts(bytes, (name) => name === 'word/document.xml' || /^word\/(footnotes|endnotes)\.xml$/.test(name), inflateRaw)
  const body = parts.get('word/document.xml')
  if (body === undefined) throw new DocumentFormatError('DOCX 본문(word/document.xml)이 없습니다.')
  const sections: DocumentSection[] = [{ label: '본문', items: paragraphs(body, DOCX) }]
  for (const [name, label] of [['word/footnotes.xml', '각주'], ['word/endnotes.xml', '미주']] as const) {
    const xml = parts.get(name)
    if (xml) {
      const items = paragraphs(xml, DOCX)
      if (items.length) sections.push({ label, items })
    }
  }
  return { kind: 'docx', sections, warnings: [] }
}

export async function extractHwpx(bytes: Uint8Array, inflateRaw: InflateRaw): Promise<ExtractedDocument> {
  const parts = await readZipTexts(bytes, (name) => /^Contents\/section\d+\.xml$/.test(name), inflateRaw)
  if (parts.size === 0) throw new DocumentFormatError('HWPX 본문(Contents/section*.xml)이 없습니다.')
  const sections = [...parts.entries()]
    .map(([name, xml]) => ({ n: Number(/section(\d+)/.exec(name)![1]), xml }))
    .sort((a, b) => a.n - b.n)
    .map(({ n, xml }) => ({ label: `구역 ${n + 1}`, items: paragraphs(xml, HWPX) }))
  return { kind: 'hwpx', sections, warnings: [] }
}

/** Column letters of a cell reference ("AB12" → "AB"), and its row. */
function splitRef(ref: string): { column: string; row: number } | null {
  const match = /^([A-Z]+)(\d+)$/.exec(ref)
  return match ? { column: match[1], row: Number(match[2]) } : null
}

export async function extractXlsx(bytes: Uint8Array, inflateRaw: InflateRaw): Promise<ExtractedDocument> {
  const parts = await readZipTexts(
    bytes,
    (name) => name === 'xl/workbook.xml' || name === 'xl/_rels/workbook.xml.rels' || name === 'xl/sharedStrings.xml' || /^xl\/worksheets\/[^/]+\.xml$/.test(name),
    inflateRaw,
  )
  const workbook = parts.get('xl/workbook.xml')
  if (workbook === undefined) throw new DocumentFormatError('XLSX 통합문서(xl/workbook.xml)가 없습니다.')

  const shared: string[] = []
  let current: string | null = null
  let inT = 0
  for (const token of tokens(parts.get('xl/sharedStrings.xml') ?? '')) {
    if (typeof token === 'string') {
      if (current !== null && inT > 0) current += token
    } else if (token.name === 'si') {
      if (!token.closing && !token.selfClosing) current = ''
      else if (token.closing) {
        shared.push(current ?? '')
        current = null
      } else shared.push('')
    } else if (token.name === 't' && !token.selfClosing) inT += token.closing ? -1 : 1
  }

  const targets = new Map<string, string>()
  for (const token of tokens(parts.get('xl/_rels/workbook.xml.rels') ?? '')) {
    if (typeof token === 'string' || token.name !== 'Relationship') continue
    const id = attribute(token.attributes, 'Id')
    const target = attribute(token.attributes, 'Target')
    if (id && target) targets.set(id, target.replace(/^\/?(xl\/)?/, 'xl/'))
  }

  const sections: DocumentSection[] = []
  const warnings: string[] = []
  for (const token of tokens(workbook)) {
    if (typeof token === 'string' || token.name !== 'sheet' || token.closing) continue
    const sheetName = attribute(token.attributes, 'name') ?? '시트'
    const target = targets.get(attribute(token.attributes, 'r:id') ?? '')
    const xml = target ? parts.get(target) : undefined
    if (xml === undefined) {
      warnings.push(`시트 '${sheetName}'의 내용을 찾지 못했습니다.`)
      continue
    }
    const rows = new Map<number, string[]>()
    let cell: { ref: string; type: string } | null = null
    let value = ''
    let capture = 0
    for (const t of tokens(xml)) {
      if (typeof t === 'string') {
        if (cell && capture > 0) value += t
        continue
      }
      if (t.name === 'c') {
        if (!t.closing && !t.selfClosing) {
          cell = { ref: attribute(t.attributes, 'r') ?? '', type: attribute(t.attributes, 't') ?? 'n' }
          value = ''
        } else if (t.closing && cell) {
          const text = cell.type === 's' ? shared[Number(value)] ?? '' : cell.type === 'b' ? (value === '1' ? 'TRUE' : 'FALSE') : value
          const at = splitRef(cell.ref)
          if (at && text.trim()) {
            const list = rows.get(at.row) ?? []
            list.push(`${cell.ref}=${text}`)
            rows.set(at.row, list)
          }
          cell = null
        }
      } else if ((t.name === 'v' || t.name === 't') && !t.selfClosing && cell) {
        capture += t.closing ? -1 : 1
      }
    }
    const items = [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([row, cells]) => `${row}행: ${cells.join(' | ')}`)
    sections.push({ label: `시트 '${sheetName}'`, items })
  }
  warnings.push('수식은 마지막으로 저장된 계산값으로 표시됩니다. 날짜는 엑셀 일련번호로 보일 수 있습니다.')
  return { kind: 'xlsx', sections, warnings }
}

/** The extracted text as Markdown, each section headed by its citation label and paragraphs numbered (¶). */
export function formatExtractedDocument(fileName: string, doc: ExtractedDocument): string {
  const numbered = doc.kind === 'docx' || doc.kind === 'hwpx'
  let paragraph = 0
  const out = [`# ${fileName} — 추출 텍스트`, '']
  if (doc.warnings.length) out.push(...doc.warnings.map((w) => `> ${w}`), '')
  for (const section of doc.sections) {
    out.push(`## ${section.label}`, '')
    if (!section.items.length) out.push('(텍스트 없음)', '')
    for (const item of section.items) {
      out.push(numbered ? `[¶${++paragraph}] ${item}` : item, '')
    }
  }
  return out.join('\n').replace(/\n+$/, '\n')
}
