/**
 * Drafts of the documents a 세무사 files most: 경정청구서, 이의신청서,
 * 심판청구서 and 검토의견서. Each is plain Markdown built from the fields the
 * user fills in, with the deadline computed by shared/tax (국세기본법 제5조
 * applied) and the provisions it rests on. The 청구 취지 is phrased the way
 * these documents state it; the reasons are the user's.
 *
 * A draft is not a filing: the official 서식 (국세기본법 시행규칙 별지) and
 * the facts must be checked before anything is submitted. Each draft ends
 * with a 작성 메모 section, to be removed, that lists what was computed and
 * what to check.
 */
import { appealDeadline, correctionClaimDeadline, subsequentClaimDeadline, type DeadlineResult } from '../tax/deadlines'
import { DISCLAIMER, TaxInputError, won } from '../tax/calculators'
import { formatKoreanDate, parseIsoDate, type IsoDate } from '../tax/dates'
import type { HolidayCalendar } from '../tax/holidays'

export type DraftKind = 'correctionClaim' | 'objection' | 'tribunal' | 'opinion'

export interface DraftField {
  key: string
  label: string
  type: 'text' | 'date' | 'money' | 'multiline' | 'select'
  options?: readonly string[]
  required?: boolean
  placeholder?: string
  /** Shown only when another field has one of these values. */
  when?: { key: string; values: readonly string[] }
  group: string
}

export interface DraftContext {
  calendar: HolidayCalendar
  /** Today, for the document date and the "기한이 지났는지" check. */
  today: IsoDate
}

export interface Draft {
  title: string
  markdown: string
  /** Provisions to quote under 관련 법령 (looked up by the caller, if it can). */
  provisions: string[]
  deadline: DeadlineResult | null
  warnings: string[]
}

export interface DraftTemplate {
  kind: DraftKind
  title: string
  description: string
  fields: readonly DraftField[]
  build(values: Record<string, string>, context: DraftContext): Draft
}

export const TAX_TYPES = ['종합소득세', '양도소득세', '법인세', '부가가치세', '상속세', '증여세', '원천징수 소득세', '종합부동산세', '기타'] as const

/** "2026. 12. 8." — documents carry the date without the weekday. */
export function documentDate(value: IsoDate): string {
  const [y, m, d] = value.split('-').map(Number)
  return `${y}. ${m}. ${d}.`
}

export function parseMoney(value: string | undefined, label: string): number | null {
  const raw = (value ?? '').replace(/[,\s원]/g, '')
  if (!raw) return null
  if (!/^\d+$/.test(raw)) throw new TaxInputError(`${label}은(는) 숫자로 입력하세요.`)
  const n = Number(raw)
  if (!Number.isSafeInteger(n)) throw new TaxInputError(`${label}이(가) 너무 큽니다.`)
  return n
}

function date(values: Record<string, string>, key: string, label: string, required = true): IsoDate | null {
  const v = (values[key] ?? '').trim()
  if (!v) {
    if (required) throw new TaxInputError(`${label}을(를) 입력하세요.`)
    return null
  }
  try {
    parseIsoDate(v)
  } catch {
    throw new TaxInputError(`${label}이(가) 올바른 날짜가 아닙니다.`)
  }
  return v
}

function text(values: Record<string, string>, key: string, label: string, required = false): string {
  const v = (values[key] ?? '').trim()
  if (required && !v) throw new TaxInputError(`${label}을(를) 입력하세요.`)
  return v
}

/** A value to write in the document, or a blank to fill in by hand. */
const blank = (v: string, width = 6) => v || '○'.repeat(Math.max(3, Math.min(width, 8)))

/** Markdown table row; pipes in user text would break the table. */
const row = (...cells: string[]) => `| ${cells.map((c) => c.replace(/\|/g, '\\|').replace(/\n/g, ' ')).join(' | ')} |`

/** Numbered paragraphs from free text: blank lines separate them, and existing numbering is kept. */
export function numbered(textValue: string): string {
  const paras = textValue.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
  if (!paras.length) return '(작성)'
  if (paras.length === 1 || /^\s*(\d+\.|[가-하]\.|\(\d+\))/.test(paras[0])) return paras.join('\n\n')
  return paras.map((p, i) => `${i + 1}. ${p}`).join('\n\n')
}

function deadlineNote(deadline: DeadlineResult, today: IsoDate): string[] {
  const lines = [`- ${deadline.title}: **${formatKoreanDate(deadline.date)}**${deadline.date !== deadline.statutoryDate ? ` (법정 기한 ${formatKoreanDate(deadline.statutoryDate)}이 토·일·공휴일이어서 다음 날)` : ''}`]
  if (today > deadline.date) lines.push(`- ⚠ 오늘(${formatKoreanDate(today)}) 기준으로 **기한이 지났습니다.** 기산일과 예외 사유를 확인하세요.`)
  else {
    const days = Math.round((parseIsoDate(deadline.date).getTime() - parseIsoDate(today).getTime()) / 86_400_000)
    lines.push(`- 오늘 기준 ${days}일 남았습니다.`)
  }
  lines.push(`- 근거: ${deadline.basis.join(', ')}`)
  for (const w of deadline.warnings.filter((w) => w !== DISCLAIMER)) lines.push(`- ${w}`)
  return lines
}

function memo(lines: string[], warnings: string[]): string {
  return [
    '---',
    '',
    '## 작성 메모 (제출 전 삭제)',
    '',
    ...lines,
    ...warnings.map((w) => `- ${w}`),
    '- 제출은 국세기본법 시행규칙 별지 서식(홈택스 전자신청 포함)에 맞춰 옮겨 적고, 첨부서류와 위임장을 확인하세요.',
    `- ${DISCLAIMER}`,
    '',
  ].join('\n')
}

function signature(role: string, values: Record<string, string>, today: IsoDate, to: string): string[] {
  const agent = text(values, 'agentName', '대리인')
  return [
    '',
    `${documentDate(today)}`,
    '',
    `${role}  ${blank(text(values, 'name', '성명'), 3)}  (서명 또는 인)`,
    ...(agent ? [`대리인  세무사 ${agent}${text(values, 'agentNo', '등록번호') ? ` (등록번호 ${text(values, 'agentNo', '등록번호')})` : ''}  (서명 또는 인)`] : []),
    '',
    `**${blank(to)} 귀하**`,
  ]
}

const PERSON_FIELDS = (role: string): DraftField[] => [
  { key: 'name', label: `${role} 성명(상호)`, type: 'text', required: true, group: role },
  { key: 'idNumber', label: '주민등록번호(사업자등록번호)', type: 'text', group: role, placeholder: '제출본에만 적고 AI에는 보내지 마세요' },
  { key: 'address', label: '주소(사업장)', type: 'text', group: role },
  { key: 'phone', label: '전화번호', type: 'text', group: role },
  { key: 'agentName', label: '대리인 세무사 성명', type: 'text', group: '대리인' },
  { key: 'agentNo', label: '세무사 등록번호', type: 'text', group: '대리인' },
]

const DISPOSITION_FIELDS: DraftField[] = [
  { key: 'office', label: '처분청', type: 'text', required: true, placeholder: '○○세무서장', group: '처분' },
  { key: 'dispositionDate', label: '처분일 (고지서 발부일)', type: 'date', required: true, group: '처분' },
  { key: 'noticeDate', label: '처분 통지를 받은 날', type: 'date', required: true, group: '처분' },
  { key: 'taxType', label: '세목', type: 'select', options: TAX_TYPES, required: true, group: '처분' },
  { key: 'period', label: '귀속연도·과세기간', type: 'text', required: true, placeholder: '2024년 귀속', group: '처분' },
  { key: 'amount', label: '고지세액 (원)', type: 'money', required: true, group: '처분' },
  { key: 'disputed', label: '다투는 세액 (원, 전부면 비움)', type: 'money', group: '처분' },
]

function personTable(values: Record<string, string>, role: string): string[] {
  return [
    row('구분', '내용'),
    row('---', '---'),
    row(`${role} 성명(상호)`, blank(text(values, 'name', '성명'))),
    row('주민등록번호(사업자등록번호)', blank(text(values, 'idNumber', ''), 8)),
    row('주소(사업장)', blank(text(values, 'address', ''), 8)),
    row('전화번호', blank(text(values, 'phone', ''))),
    ...(text(values, 'agentName', '') ? [row('대리인', `세무사 ${text(values, 'agentName', '')}${text(values, 'agentNo', '') ? ` (등록번호 ${text(values, 'agentNo', '')})` : ''}`)] : []),
  ]
}

/** "○○세무서장이 2026. 3. 10. 청구인에게 한 2024년 귀속 종합소득세 12,345,000원의 부과처분은 이를 취소한다." (일부: "…부과처분 중 n원을 취소한다.") */
export function dispositionPurpose(values: Record<string, string>, party: '청구인' | '신청인'): string {
  const office = text(values, 'office', '처분청', true)
  const when = date(values, 'dispositionDate', '처분일')!
  const amount = parseMoney(values.amount, '고지세액')
  if (amount === null || amount <= 0) throw new TaxInputError('고지세액을 입력하세요.')
  const disputed = parseMoney(values.disputed, '다투는 세액')
  if (disputed !== null && disputed > amount) throw new TaxInputError('다투는 세액이 고지세액보다 큽니다.')
  const what = `${office}이 ${documentDate(when)} ${party}에게 한 ${text(values, 'period', '귀속연도', true)} ${text(values, 'taxType', '세목', true)} ${won(amount)}의 부과처분`
  return disputed !== null && disputed > 0 && disputed < amount ? `${what} 중 ${won(disputed)}을 취소한다.` : `${what}은 이를 취소한다.`
}

// ─── 경정청구서 ─────────────────────────────────────────────────────────────

const correctionClaim: DraftTemplate = {
  kind: 'correctionClaim',
  title: '경정청구서',
  description: '신고한 과세표준·세액이 많았을 때 (국세기본법 제45조의2)',
  fields: [
    ...PERSON_FIELDS('청구인'),
    { key: 'office', label: '관할 세무서장', type: 'text', required: true, placeholder: '○○세무서장', group: '청구' },
    { key: 'taxType', label: '세목', type: 'select', options: TAX_TYPES, required: true, group: '청구' },
    { key: 'period', label: '귀속연도·과세기간', type: 'text', required: true, placeholder: '2023년 귀속', group: '청구' },
    { key: 'claimType', label: '청구 유형', type: 'select', options: ['통상 경정청구', '후발적 경정청구'], required: true, group: '청구' },
    { key: 'filingDueDate', label: '법정신고기한', type: 'date', required: true, group: '청구', when: { key: 'claimType', values: ['통상 경정청구'] } },
    { key: 'knownDate', label: '후발적 사유가 생긴 것을 안 날', type: 'date', required: true, group: '청구', when: { key: 'claimType', values: ['후발적 경정청구'] } },
    { key: 'originalBase', label: '당초 신고 과세표준 (원)', type: 'money', group: '금액' },
    { key: 'claimedBase', label: '경정 청구 과세표준 (원)', type: 'money', group: '금액' },
    { key: 'originalTax', label: '당초 신고 납부세액 (원)', type: 'money', required: true, group: '금액' },
    { key: 'claimedTax', label: '경정 청구 납부세액 (원)', type: 'money', required: true, group: '금액' },
    { key: 'reasons', label: '청구 이유', type: 'multiline', required: true, group: '이유', placeholder: '빈 줄로 문단을 나누면 번호가 붙습니다.' },
    { key: 'attachments', label: '첨부서류 (한 줄에 하나)', type: 'multiline', group: '이유' },
    { key: 'refundAccount', label: '환급계좌 (은행·계좌번호·예금주)', type: 'text', group: '이유' },
  ],
  build(values, { calendar, today }) {
    const type = text(values, 'claimType', '청구 유형', true)
    const subsequent = type === '후발적 경정청구'
    const deadline = subsequent
      ? subsequentClaimDeadline({ knownDate: date(values, 'knownDate', '후발적 사유가 생긴 것을 안 날')! }, calendar)
      : correctionClaimDeadline({ filingDueDate: date(values, 'filingDueDate', '법정신고기한')! }, calendar)
    const originalTax = parseMoney(values.originalTax, '당초 신고 납부세액')
    const claimedTax = parseMoney(values.claimedTax, '경정 청구 납부세액')
    if (originalTax === null || claimedTax === null) throw new TaxInputError('당초 신고 세액과 경정 청구 세액을 입력하세요.')
    const originalBase = parseMoney(values.originalBase, '당초 신고 과세표준')
    const claimedBase = parseMoney(values.claimedBase, '경정 청구 과세표준')
    const refund = originalTax - claimedTax
    const warnings: string[] = []
    if (refund <= 0) warnings.push('경정 청구 세액이 당초 신고 세액보다 작지 않습니다. 경정청구는 감액을 구하는 절차입니다(증액은 수정신고).')
    const period = text(values, 'period', '귀속연도', true)
    const taxType = text(values, 'taxType', '세목', true)
    const provisions = [subsequent ? '국세기본법 제45조의2 제2항' : '국세기본법 제45조의2 제1항', '국세기본법 제45조의2 제3항']
    const attachments = text(values, 'attachments', '').split('\n').map((l) => l.trim()).filter(Boolean)

    const markdown = [
      `# 경정청구서 (${type})`,
      '',
      '## 청구인',
      '',
      ...personTable(values, '청구인'),
      '',
      '## 청구 취지',
      '',
      `청구인의 ${period} ${taxType} 과세표준 및 세액을 아래와 같이 경정하여${refund > 0 ? ` ${won(refund)}을 환급하여` : ''} 주시기 바랍니다.`,
      '',
      row('구분', '당초 신고', '경정 청구', '차이'),
      row('---', '---:', '---:', '---:'),
      ...(originalBase !== null || claimedBase !== null
        ? [row('과세표준', originalBase !== null ? won(originalBase) : '', claimedBase !== null ? won(claimedBase) : '', originalBase !== null && claimedBase !== null ? won(originalBase - claimedBase) : '')]
        : []),
      row('납부세액', won(originalTax), won(claimedTax), won(refund)),
      '',
      '## 청구 이유',
      '',
      numbered(text(values, 'reasons', '청구 이유', true)),
      '',
      '## 관련 법령',
      '',
      ...provisions.map((p) => `- ${p}`),
      '',
      ...(attachments.length ? ['## 첨부서류', '', ...attachments.map((a, i) => `${i + 1}. ${a}`), ''] : []),
      ...(text(values, 'refundAccount', '') ? [`환급계좌: ${text(values, 'refundAccount', '')}`, ''] : []),
      `${subsequent ? '국세기본법 제45조의2 제2항' : '국세기본법 제45조의2 제1항'}에 따라 위와 같이 경정을 청구합니다.`,
      ...signature('청구인', values, today, text(values, 'office', '관할 세무서장', true)),
      '',
      memo(deadlineNote(deadline, today), [...warnings, '세무서장은 청구를 받은 날부터 2개월 이내에 결정·경정하거나 이유가 없다는 뜻을 통지합니다(같은 조 제3항). 통지가 없으면 그 기간이 지난 날부터 불복할 수 있습니다.']),
    ].join('\n')
    return { title: `경정청구서 - ${blank(text(values, 'name', ''), 3)}`, markdown, provisions, deadline, warnings }
  },
}

// ─── 이의신청서·심판청구서 ──────────────────────────────────────────────────

function appealTemplate(kind: 'objection' | 'tribunal'): DraftTemplate {
  const objection = kind === 'objection'
  const party = objection ? '신청인' : '청구인'
  const doc = objection ? '이의신청서' : '심판청구서'
  return {
    kind,
    title: doc,
    description: objection ? '처분청 또는 지방국세청에 (국세기본법 제66조)' : '조세심판원에 (국세기본법 제68조·제69조)',
    fields: [
      ...PERSON_FIELDS(party),
      ...DISPOSITION_FIELDS,
      ...(objection
        ? [{ key: 'to', label: '제출처', type: 'select', options: ['처분청(세무서장)', '관할 지방국세청장'], required: true, group: '처분' } as DraftField]
        : [{ key: 'objectionDecisionDate', label: '이의신청 결정 통지를 받은 날 (거친 경우)', type: 'date', group: '처분' } as DraftField]),
      { key: 'reasons', label: `${objection ? '신청' : '청구'} 이유`, type: 'multiline', required: true, group: '이유', placeholder: '빈 줄로 문단을 나누면 번호가 붙습니다.' },
      { key: 'attachments', label: '증거서류·첨부 (한 줄에 하나)', type: 'multiline', group: '이유' },
    ],
    build(values, { calendar, today }) {
      const noticeDate = date(values, 'noticeDate', '처분 통지를 받은 날')!
      const decision = objection ? null : date(values, 'objectionDecisionDate', '이의신청 결정 통지일', false)
      if (decision && decision < noticeDate) throw new TaxInputError('이의신청 결정 통지일이 처분 통지일보다 앞섭니다.')
      const deadline = appealDeadline({ kind, noticeDate, ...(decision ? { objectionDecisionDate: decision } : {}) }, calendar)
      const purpose = dispositionPurpose(values, party)
      const office = text(values, 'office', '처분청', true)
      const to = objection
        ? text(values, 'to', '제출처') === '관할 지방국세청장' ? '○○지방국세청장' : office
        : '조세심판원장'
      const provisions = objection
        ? ['국세기본법 제66조', '국세기본법 제61조 제1항']
        : ['국세기본법 제68조', '국세기본법 제69조']
      const attachments = text(values, 'attachments', '').split('\n').map((l) => l.trim()).filter(Boolean)
      const warnings = [
        ...(objection ? ['이의신청은 선택 절차입니다. 거치지 않고 바로 심사·심판청구를 할 수 있고, 거친 경우 그 결정 통지를 받은 날부터 90일 안에 심사·심판청구를 합니다.'] : []),
        ...(!objection ? ['같은 처분에 심사청구와 심판청구를 중복해 제기할 수 없습니다.'] : []),
        '불복 기간 안에 청구하지 않으면 각하됩니다. 송달 기록으로 통지받은 날을 확인하세요.',
      ]
      const markdown = [
        `# ${doc}`,
        '',
        `## ${party}`,
        '',
        ...personTable(values, party),
        '',
        '## 처분',
        '',
        row('구분', '내용'),
        row('---', '---'),
        row('처분청', office),
        row('처분일', documentDate(date(values, 'dispositionDate', '처분일')!)),
        row('처분 통지를 받은 날', documentDate(noticeDate)),
        ...(decision ? [row('이의신청 결정 통지를 받은 날', documentDate(decision))] : []),
        row('세목·귀속', `${text(values, 'taxType', '세목', true)} · ${text(values, 'period', '귀속연도', true)}`),
        row('고지세액', won(parseMoney(values.amount, '고지세액') ?? 0)),
        '',
        `## ${objection ? '신청' : '청구'} 취지`,
        '',
        purpose,
        '',
        `## ${objection ? '신청' : '청구'} 이유`,
        '',
        numbered(text(values, 'reasons', '이유', true)),
        '',
        '## 관련 법령',
        '',
        ...provisions.map((p) => `- ${p}`),
        '',
        ...(attachments.length ? ['## 증거서류', '', ...attachments.map((a, i) => `${i + 1}. ${a}`), ''] : []),
        `위와 같이 ${objection ? '이의신청을 합니다' : '심판청구를 합니다'}.`,
        ...signature(party, values, today, to),
        '',
        memo(deadlineNote(deadline, today), warnings),
      ].join('\n')
      return { title: `${doc} - ${blank(text(values, 'name', ''), 3)}`, markdown, provisions, deadline, warnings }
    },
  }
}

// ─── 검토의견서 ─────────────────────────────────────────────────────────────

const opinion: DraftTemplate = {
  kind: 'opinion',
  title: '검토의견서',
  description: '사실관계·쟁점·관련 법령·검토의견·결론',
  fields: [
    { key: 'recipient', label: '수신', type: 'text', required: true, placeholder: '○○ 주식회사 대표이사', group: '머리' },
    { key: 'subject', label: '제목', type: 'text', required: true, placeholder: '○○ 거래의 부가가치세 과세 여부', group: '머리' },
    { key: 'author', label: '작성 (세무사 성명·사무소)', type: 'text', required: true, group: '머리' },
    { key: 'facts', label: '사실관계', type: 'multiline', required: true, group: '본문' },
    { key: 'issues', label: '쟁점 (한 줄에 하나)', type: 'multiline', required: true, group: '본문' },
    { key: 'law', label: '관련 법령 (예: 부가가치세법 제9조, 같은 법 시행령 제18조)', type: 'multiline', group: '본문' },
    { key: 'analysis', label: '검토의견', type: 'multiline', required: true, group: '본문' },
    { key: 'conclusion', label: '결론', type: 'multiline', required: true, group: '본문' },
  ],
  build(values, { today }) {
    const issues = text(values, 'issues', '쟁점', true).split('\n').map((l) => l.trim()).filter(Boolean)
    const law = text(values, 'law', '').split(/\n|,(?![^「]*」)/).map((l) => l.trim()).filter(Boolean)
    const markdown = [
      '# 검토의견서',
      '',
      row('구분', '내용'),
      row('---', '---'),
      row('수신', text(values, 'recipient', '수신', true)),
      row('제목', text(values, 'subject', '제목', true)),
      row('작성', `${text(values, 'author', '작성', true)} (${documentDate(today)})`),
      '',
      '## 1. 사실관계',
      '',
      numbered(text(values, 'facts', '사실관계', true)),
      '',
      '## 2. 쟁점',
      '',
      ...issues.map((issue, i) => `${i + 1}. ${issue}`),
      '',
      '## 3. 관련 법령',
      '',
      ...(law.length ? law.map((l) => `- ${l}`) : ['- (작성)']),
      '',
      '## 4. 검토의견',
      '',
      numbered(text(values, 'analysis', '검토의견', true)),
      '',
      '## 5. 결론',
      '',
      text(values, 'conclusion', '결론', true),
      '',
      `> 이 의견은 위 사실관계를 전제로 ${documentDate(today)} 현재 시행 중인 법령과 공개된 해석에 따른 것입니다. 사실관계가 다르거나 법령·해석이 바뀌면 결론이 달라질 수 있으며, 과세관청이나 법원의 판단을 보장하지 않습니다.`,
      '',
      memo([], ['관련 법령의 조문 번호는 “법령 인용 검증”으로 원문과 대조하세요.']),
    ].join('\n')
    return { title: `검토의견서 - ${text(values, 'subject', '제목', true)}`, markdown, provisions: law, deadline: null, warnings: [] }
  },
}

export const DRAFT_TEMPLATES: readonly DraftTemplate[] = [correctionClaim, appealTemplate('objection'), appealTemplate('tribunal'), opinion]

export function draftTemplate(kind: DraftKind): DraftTemplate {
  const found = DRAFT_TEMPLATES.find((t) => t.kind === kind)
  if (!found) throw new TaxInputError('알 수 없는 서식입니다.')
  return found
}

/** The fields shown for the current values (some depend on a select). */
export function visibleFields(template: DraftTemplate, values: Record<string, string>): DraftField[] {
  const valueOf = (key: string) => values[key] || template.fields.find((f) => f.key === key)?.options?.[0] || ''
  return template.fields.filter((f) => !f.when || f.when.values.includes(valueOf(f.when.key)))
}

/** Append quoted article texts at the end of the 관련 법령 section (texts looked up by the caller). */
export function withArticleTexts(markdown: string, articles: readonly { label: string; text: string; source: string }[]): string {
  if (!articles.length) return markdown
  const block = ['### 조문 원문', '', ...articles.flatMap((a) => [`**${a.label}**`, '', ...a.text.split('\n').map((l) => `> ${l}`), `> — ${a.source}`, ''])].join('\n')
  const lawAt = markdown.indexOf('\n## 관련 법령')
  if (lawAt < 0) return `${markdown.trimEnd()}\n\n${block.trimEnd()}\n`
  const next = markdown.indexOf('\n## ', lawAt + 1)
  const end = markdown.indexOf('\n---\n', lawAt + 1)
  const insertAt = [next, end].filter((i) => i >= 0).reduce((a, b) => Math.min(a, b), markdown.length)
  return `${markdown.slice(0, insertAt).trimEnd()}\n\n${block.trimEnd()}\n${markdown.slice(insertAt)}`
}

/** Build a draft; a select left empty takes its first option, as the form shows it. */
export function buildDraft(kind: DraftKind, values: Record<string, string>, context: DraftContext): Draft {
  const template = draftTemplate(kind)
  const filled = { ...values }
  for (const field of template.fields) if (field.type === 'select' && !filled[field.key]) filled[field.key] = field.options?.[0] ?? ''
  return template.build(filled, context)
}
