/**
 * Statute citations in Korean legal text: "국세기본법 제45조의2 제1항 제1호",
 * "「소득세법 시행령」 제10조", "같은 법 제47조의3", "제45조의2 및 제45조의3".
 * Found locally; only the law name and article number are ever looked up.
 */

export interface Citation {
  /** The law as written, normalized ("소득세법 시행령"), or null when the text does not say which. */
  law: string | null
  article: number
  /** 조의N (가지번호), 0 when none. */
  branch: number
  paragraph?: number
  item?: number
  /** 목: 가, 나, 다 … */
  subitem?: string
  /** Where the citation is in the text. */
  index: number
  length: number
  /** The citation as written. */
  text: string
}

/** Words ending in 법 that are not law names. */
const NOT_LAWS = new Set(['방법', '입법', '위법', '적법', '불법', '편법', '해법', '세법', '사법', '본법', '동법', '해당법', '관계법', '특별법', '일반법', '개별법', '하위법', '상위법', '법률'])

/**
 * Tax statutes whose names have spaces. Other names of the "…에 관한 법률"
 * shape are taken from the word ending in 에; write them in 「」 to be exact.
 */
export const MULTIWORD_LAWS = [
  '상속세 및 증여세법',
  '조세범 처벌법',
  '조세범 처벌절차법',
  '국제조세조정에 관한 법률',
  '부동산 가격공시에 관한 법률',
  '부동산 실권리자명의 등기에 관한 법률',
  '주식회사 등의 외부감사에 관한 법률',
  '자본시장과 금융투자업에 관한 법률',
  '공익법인의 설립ㆍ운영에 관한 법률',
  '금융실명거래 및 비밀보장에 관한 법률',
  '특정 금융거래정보의 보고 및 이용 등에 관한 법률',
]

const DECREE = String.raw`(?:\s?시행령|\s?시행규칙)?`
const LAW_NAME = String.raw`(?:「\s*([^」]{2,80}?)\s*」|((?:[가-힣·ㆍ]+\s){0,6}[가-힣·ㆍ]{0,40}(?:법률|법)${DECREE}))`
const SAME_LAW = String.raw`(같은\s?(?:법|영|규칙)|동법|동령|이\s?법)`
const ARTICLE = String.raw`제\s?(\d{1,4})\s?조(?:\s?의\s?(\d{1,3}))?(?:\s?제\s?(\d{1,3})\s?항)?(?:\s?제\s?(\d{1,3})\s?호)?(?:\s?([가-하])\s?목)?`
const PATTERN = new RegExp(String.raw`(?:${LAW_NAME}|${SAME_LAW})?\s*${ARTICLE}`, 'g')
const SAME_AT_END = /(?:같은 ?(?:법|영|규칙)|동법|동령|이 ?법)(?: (?:시행령|시행규칙))?$/
/** What may stand between two citations of the same law ("제45조 및 제46조"). */
const JOINER = /^\s*(?:및|,|또는|·|ㆍ|와|과|내지|~|부터)?\s*$/

function normalizeLaw(name: string): string {
  return name.replace(/\s+/g, ' ').replace(/\s?(시행령|시행규칙)$/, ' $1').trim()
}

function withoutDecree(law: string): string {
  return law.replace(/ (시행령|시행규칙)$/, '')
}

/**
 * The law name at the end of a run of words ("이에 따른 국세기본법 시행령" →
 * "국세기본법 시행령"), or null when the words end in something like 방법.
 */
export function lawNameAtEnd(raw: string): string | null {
  const text = normalizeLaw(raw)
  const decree = / (시행령|시행규칙)$/.exec(text)?.[1]
  const body = decree ? text.slice(0, -decree.length - 1) : text
  const suffix = decree ? ` ${decree}` : ''
  for (const known of MULTIWORD_LAWS) {
    if (body === known || body.endsWith(` ${known}`)) return known + suffix
  }
  const words = body.split(' ')
  let name = words[words.length - 1]
  if (name === '법률') {
    // "…에 관한 법률": from the word ending in 에.
    let at = -1
    for (let i = words.length - 3; i >= 0 && at < 0; i--) if (words[i].endsWith('에')) at = i
    if (at < 0 || words[words.length - 2] !== '관한') return null
    name = words.slice(at).join(' ')
  } else if (words.length >= 3 && words[words.length - 2] === '및') {
    name = words.slice(-3).join(' ')
  }
  if (NOT_LAWS.has(name) || name.length < 3) return null
  return name + suffix
}

export function findCitations(text: string): Citation[] {
  const out: Citation[] = []
  let lastLaw: string | null = null
  let lastEnd = -1
  for (const m of text.matchAll(PATTERN)) {
    const [whole, bracketed, plain, same, article, branch, paragraph, item, subitem] = m
    const articleAt = m.index + whole.search(/제\s?\d/)
    let law: string | null = null
    let start = articleAt
    if (bracketed) {
      law = normalizeLaw(bracketed)
      start = m.index
    } else if (plain) {
      law = lawNameAtEnd(plain)
      if (law) start = m.index + whole.lastIndexOf(law.split(' ')[0], plain.length)
    }
    // "같은 법", "동법 시행령", "같은 영": the law cited last.
    const sameRef = same ?? (plain && !law ? SAME_AT_END.exec(normalizeLaw(plain))?.[0] : undefined)
    if (sameRef && lastLaw) {
      const base = withoutDecree(lastLaw)
      const kind = sameRef.replace(/\s/g, '')
      law = /(영|동령|시행령)$/.test(kind) ? `${base} 시행령` : /(규칙|시행규칙)$/.test(kind) ? `${base} 시행규칙` : base
      start = m.index + whole.lastIndexOf(sameRef.split(' ')[0])
    }
    if (!law && !sameRef && lastLaw && JOINER.test(text.slice(lastEnd, start))) law = lastLaw
    const end = m.index + whole.length
    out.push({
      law,
      article: Number(article),
      branch: branch ? Number(branch) : 0,
      ...(paragraph ? { paragraph: Number(paragraph) } : {}),
      ...(item ? { item: Number(item) } : {}),
      ...(subitem ? { subitem } : {}),
      index: start,
      length: end - start,
      text: text.slice(start, end),
    })
    if (law) lastLaw = law
    lastEnd = end
  }
  return out
}

/** "제45조의2" */
export function articleLabel(article: number, branch = 0): string {
  return `제${article}조${branch ? `의${branch}` : ''}`
}

/** The API's JO parameter: 4-digit article and 2-digit branch ("004502"). */
export function joParameter(article: number, branch = 0): string {
  return `${String(article).padStart(4, '0')}${String(branch).padStart(2, '0')}`
}

export function citationLabel(c: Pick<Citation, 'law' | 'article' | 'branch' | 'paragraph' | 'item' | 'subitem'>): string {
  return [
    c.law ?? '(법령명 없음)',
    articleLabel(c.article, c.branch),
    c.paragraph ? `제${c.paragraph}항` : '',
    c.item ? `제${c.item}호` : '',
    c.subitem ? `${c.subitem}목` : '',
  ].filter(Boolean).join(' ')
}
