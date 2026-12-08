/**
 * The 국가법령정보센터 Open API (law.go.kr DRF): request URLs and tolerant
 * parsing of its JSON. The API returns a lone result as an object instead of
 * a one-element array, numbers as strings, and some texts as arrays of lines,
 * so every field is read defensively.
 */
import { articleLabel, joParameter } from './citations'

export const LAW_API_BASE = 'https://www.law.go.kr/DRF'

/** A law in search results. */
export interface LawSummary {
  /** 법령ID: stable across amendments. */
  id: string
  /** 법령일련번호 (MST): one version. */
  mst: string
  name: string
  kind: string
  ministry: string
  promulgated: string
  effective: string
  /** 현행, 연혁, 시행예정 … */
  status: string
}

export interface LawSubitem { label: string; text: string }
export interface LawItem { number: number | null; label: string; text: string; subitems: LawSubitem[] }
export interface LawParagraph { number: number | null; label: string; text: string; items: LawItem[] }

export interface LawArticle {
  lawId: string
  lawName: string
  /** 시행일자 and 공포일자 of the version returned, YYYY-MM-DD. */
  effective: string
  promulgated: string
  article: number
  branch: number
  /** 조문제목 ("경정 등의 청구"), when the article has one. */
  title: string
  /** 조문시행일자, when the article states its own. */
  articleEffective: string
  /** The article as it reads: heading, then each 항, 호 and 목 on its own line. */
  text: string
  paragraphs: LawParagraph[]
  /** The law's page on law.go.kr (no key in it). */
  url: string
}

export class LawApiError extends Error {
  constructor(message: string, readonly code: 'auth' | 'not-found' | 'format' | 'network' | 'no-key' = 'format') {
    super(message)
    this.name = 'LawApiError'
  }
}

export function searchUrl(oc: string, query: string, base = LAW_API_BASE): string {
  const params = new URLSearchParams({ OC: oc, target: 'law', type: 'JSON', query, display: '100' })
  return `${base}/lawSearch.do?${params}`
}

export function articleUrl(oc: string, lawId: string, article: number, branch = 0, base = LAW_API_BASE): string {
  const params = new URLSearchParams({ OC: oc, target: 'law', type: 'JSON', ID: lawId, JO: joParameter(article, branch) })
  return `${base}/lawService.do?${params}`
}

/** The public page for a law, for the user to read the source themselves. */
export function lawPageUrl(name: string): string {
  return `https://www.law.go.kr/법령/${encodeURIComponent(name.replace(/\s+/g, ''))}`
}

type Json = Record<string, unknown>

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : [v])
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '')
/** A text that may come as a string or as an array of lines (or of arrays). */
const text = (v: unknown): string => (Array.isArray(v) ? v.map(text).filter(Boolean).join('\n') : str(v))

export function isoDate(v: unknown): string {
  const s = str(v).replace(/\D/g, '')
  return /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : ''
}

/** The API reports a refused key as `{ result, msg }` with HTTP 200. */
function checkError(body: unknown): void {
  if (!isObject(body)) throw new LawApiError('법령정보센터 응답을 해석하지 못했습니다.')
  const result = str(body.result)
  if (result) {
    const msg = str(body.msg)
    const auth = /사용자|인증|검증|OC|IP|도메인/.test(result + msg)
    throw new LawApiError(`${result}${msg ? ` ${msg}` : ''}`, auth ? 'auth' : 'format')
  }
}

export function parseSearch(body: unknown): LawSummary[] {
  checkError(body)
  const root = isObject((body as Json).LawSearch) ? ((body as Json).LawSearch as Json) : (body as Json)
  return list(root.law).filter(isObject).map((law) => ({
    id: str(law['법령ID']),
    mst: str(law['법령일련번호']),
    name: str(law['법령명한글']),
    kind: str(law['법령구분명']),
    ministry: str(law['소관부처명']),
    promulgated: isoDate(law['공포일자']),
    effective: isoDate(law['시행일자']),
    status: str(law['현행연혁코드']),
  })).filter((law) => law.id && law.name)
}

const compact = (name: string) => name.replace(/[\s·ㆍ]/g, '')

/** The search result that is exactly the named law, preferring the version in force. */
export function pickLaw(results: LawSummary[], name: string): LawSummary | null {
  const wanted = compact(name)
  const exact = results.filter((law) => compact(law.name) === wanted)
  return exact.find((law) => law.status === '현행') ?? exact[0] ?? null
}

const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳'

/** "①" → 1, "3" → 3, "1." → 1. */
export function paragraphNumber(label: string): number | null {
  const circled = CIRCLED.indexOf(label.trim()[0] ?? '')
  if (circled >= 0) return circled + 1
  const digits = /^\s*(\d+)/.exec(label)
  return digits ? Number(digits[1]) : null
}

function parseParagraph(p: Json): LawParagraph {
  const label = str(p['항번호'])
  return {
    number: paragraphNumber(label),
    label,
    text: text(p['항내용']),
    items: list(p['호']).filter(isObject).map((h) => {
      const itemLabel = str(h['호번호'])
      return {
        number: paragraphNumber(itemLabel),
        label: itemLabel,
        text: text(h['호내용']),
        subitems: list(h['목']).filter(isObject).map((g) => ({ label: str(g['목번호']), text: text(g['목내용']) })),
      }
    }),
  }
}

/** The article's lines in reading order, without repeating a line the API nests twice. */
function articleText(heading: string, paragraphs: LawParagraph[]): string {
  const lines = heading ? [heading] : []
  const add = (text: string, indent: string) => {
    for (const line of text.split('\n')) if (line) lines.push(indent + line)
  }
  for (const p of paragraphs) {
    if (p.text && !lines.includes(p.text)) add(p.text, '')
    for (const item of p.items) {
      add(item.text, '  ')
      for (const sub of item.subitems) add(sub.text, '    ')
    }
  }
  return lines.join('\n')
}

export function parseArticle(body: unknown, article: number, branch = 0): LawArticle {
  checkError(body)
  const law = (body as Json)['법령']
  if (!isObject(law)) {
    const said = Object.values(body as Json).map(str).filter(Boolean).join(' ')
    throw new LawApiError(said || '응답에 법령 본문이 없습니다.', 'not-found')
  }
  const info = isObject(law['기본정보']) ? (law['기본정보'] as Json) : law
  const lawName = str(info['법령명_한글']) || str(info['법령명한글'])
  const units = list(isObject(law['조문']) ? (law['조문'] as Json)['조문단위'] : undefined).filter(isObject)
  const unit = units.find((u) =>
    str(u['조문여부']) === '조문' && Number(str(u['조문번호'])) === article && Number(str(u['조문가지번호']) || '0') === branch,
  )
  if (!unit) {
    throw new LawApiError(`${lawName || '이 법령'}에 ${articleLabel(article, branch)}가 없습니다 (현행 기준).`, 'not-found')
  }
  const paragraphs = list(unit['항']).filter(isObject).map(parseParagraph)
  const heading = text(unit['조문내용'])
  return {
    lawId: str(info['법령ID']),
    lawName,
    effective: isoDate(info['시행일자']),
    promulgated: isoDate(info['공포일자']),
    article,
    branch,
    title: str(unit['조문제목']),
    articleEffective: isoDate(unit['조문시행일자']),
    text: articleText(heading, paragraphs),
    paragraphs,
    url: lawPageUrl(lawName),
  }
}

/** Whether the cited 항, 호 and 목 exist in the article. Null when they do; otherwise what is missing. */
export function missingPart(a: LawArticle, c: { paragraph?: number; item?: number; subitem?: string }): string | null {
  if (!c.paragraph && !c.item) return null
  // An article without numbered 항 has its 호 directly under the single unnumbered one.
  const paragraph = c.paragraph ? a.paragraphs.find((p) => p.number === c.paragraph) : a.paragraphs.find((p) => p.number === null) ?? a.paragraphs[0]
  if (!paragraph) return `제${c.paragraph}항이 없습니다`
  if (!c.item) return null
  const item = paragraph.items.find((i) => i.number === c.item)
  if (!item) return `${c.paragraph ? `제${c.paragraph}항 ` : ''}제${c.item}호가 없습니다`
  if (c.subitem && !item.subitems.some((s) => s.label.startsWith(c.subitem!))) return `제${c.item}호 ${c.subitem}목이 없습니다`
  return null
}
