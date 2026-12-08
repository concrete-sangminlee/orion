/**
 * 사건 (tax cases) and their deadlines. A case is a small JSON file in the
 * workspace (`.orion/cases/<id>.json`): who, which tax, which disposition,
 * the dates that start deadlines running, and how AI may be used on it.
 * Deadlines are derived from those dates with shared/tax, never stored, so
 * a holiday added later or a corrected date updates every deadline.
 */
import { appealDeadline, correctionClaimDeadline, subsequentClaimDeadline, type DeadlineResult } from '../tax/deadlines'
import { DISCLAIMER } from '../tax/calculators'
import { parseIsoDate, type IsoDate } from '../tax/dates'
import { adjustDeadline, type HolidayCalendar } from '../tax/holidays'

export type CaseStatus = 'open' | 'closed'
/** How cloud AI may be used while this case is open in the workspace. Stricter than the global setting wins. */
export type CaseAiPolicy = 'inherit' | 'mask' | 'block'
export type CaseEventKind = 'notice' | 'objectionDecision' | 'filingDue' | 'knownDate' | 'custom'

export interface CaseEvent {
  id: string
  kind: CaseEventKind
  date: IsoDate
  /** For 'custom': what the date is the deadline for (e.g. 세무조사 소명자료 제출). */
  label?: string
}

export interface TaxCase {
  version: 1
  id: string
  title: string
  client: string
  taxType: string
  period: string
  office: string
  status: CaseStatus
  aiPolicy: CaseAiPolicy
  /** Names and other words to mask before any cloud AI request (client name, company, address). */
  maskTerms: string[]
  events: CaseEvent[]
  notes: string
  createdAt: string
  updatedAt: string
}

export const CASE_EVENT_LABELS: Record<CaseEventKind, string> = {
  notice: '처분 통지를 받은 날',
  objectionDecision: '이의신청 결정 통지를 받은 날',
  filingDue: '법정신고기한 (경정청구 기산)',
  knownDate: '후발적 사유를 안 날',
  custom: '기타 기한',
}

export const CASE_AI_POLICY_LABELS: Record<CaseAiPolicy, string> = {
  inherit: '전체 설정을 따름',
  mask: '가림 후 전송',
  block: '클라우드 AI 차단',
}

export class CaseFormatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CaseFormatError'
  }
}

export const CASE_ID = /^[a-z0-9][a-z0-9-]{0,39}$/
const MAX_TEXT = 200
const MAX_NOTES = 20_000
const MAX_EVENTS = 100
const MAX_TERMS = 100

const str = (v: unknown, max = MAX_TEXT): string => (typeof v === 'string' ? v.trim().slice(0, max) : '')

function isoOrNull(v: unknown): IsoDate | null {
  if (typeof v !== 'string') return null
  try {
    parseIsoDate(v)
    return v
  } catch {
    return null
  }
}

/** Validate a case from disk or from the renderer. Unknown fields are dropped; bad events are dropped and reported. */
export function normalizeCase(raw: unknown, now = new Date().toISOString()): { value: TaxCase; dropped: string[] } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new CaseFormatError('사건 정보는 객체여야 합니다.')
  const r = raw as Record<string, unknown>
  const id = str(r.id, 40)
  if (!CASE_ID.test(id)) throw new CaseFormatError('사건 ID는 영문 소문자·숫자·하이픈 40자 이하입니다.')
  const title = str(r.title)
  if (!title) throw new CaseFormatError('사건명을 입력하세요.')
  const dropped: string[] = []
  const events: CaseEvent[] = []
  for (const e of Array.isArray(r.events) ? r.events.slice(0, MAX_EVENTS) : []) {
    const ev = (e ?? {}) as Record<string, unknown>
    const kind = ev.kind as CaseEventKind
    const date = isoOrNull(ev.date)
    if (!(kind in CASE_EVENT_LABELS) || !date) {
      dropped.push(`알 수 없는 날짜 항목 (${JSON.stringify(e).slice(0, 60)})`)
      continue
    }
    const label = str(ev.label)
    if (kind === 'custom' && !label) {
      dropped.push(`이름 없는 기타 기한 (${date})`)
      continue
    }
    events.push({ id: str(ev.id, 40) || `${kind}-${events.length + 1}`, kind, date, ...(label ? { label } : {}) })
  }
  const terms = Array.isArray(r.maskTerms) ? r.maskTerms.map((t) => str(t, 100)).filter((t) => t.length >= 2) : []
  const status: CaseStatus = r.status === 'closed' ? 'closed' : 'open'
  const aiPolicy: CaseAiPolicy = r.aiPolicy === 'mask' || r.aiPolicy === 'block' ? r.aiPolicy : 'inherit'
  return {
    value: {
      version: 1,
      id,
      title,
      client: str(r.client),
      taxType: str(r.taxType),
      period: str(r.period),
      office: str(r.office),
      status,
      aiPolicy,
      maskTerms: [...new Set(terms)].slice(0, MAX_TERMS),
      events,
      notes: str(r.notes, MAX_NOTES),
      createdAt: str(r.createdAt, 40) || now,
      updatedAt: now,
    },
    dropped,
  }
}

/** A new case ID from the title's ASCII and the time ("2026-1208-1a2b"). */
export function newCaseId(now: Date, random: number): string {
  const stamp = now.toISOString().slice(0, 10).replace(/-/g, '').slice(0, 8)
  return `${stamp.slice(0, 4)}-${stamp.slice(4)}-${Math.floor(random * 36 ** 4).toString(36).padStart(4, '0')}`
}

export interface CaseDeadline {
  caseId: string
  caseTitle: string
  eventId: string
  label: string
  date: IsoDate
  basis: string[]
  warnings: string[]
}

function fromResult(c: TaxCase, e: CaseEvent, label: string, result: DeadlineResult): CaseDeadline {
  return { caseId: c.id, caseTitle: c.title, eventId: e.id, label, date: result.date, basis: result.basis, warnings: result.warnings.filter((w) => w !== DISCLAIMER) }
}

/** The deadlines a case's dates start, each moved past weekends and holidays (국세기본법 제5조). */
export function caseDeadlines(c: TaxCase, calendar: HolidayCalendar): CaseDeadline[] {
  const out: CaseDeadline[] = []
  for (const e of c.events) {
    switch (e.kind) {
      case 'notice':
        out.push(fromResult(c, e, '이의신청·심사·심판청구 기한', appealDeadline({ kind: 'objection', noticeDate: e.date }, calendar)))
        break
      case 'objectionDecision':
        out.push(fromResult(c, e, '심사·심판청구 기한 (이의신청 결정 후)', appealDeadline({ kind: 'tribunal', noticeDate: e.date, objectionDecisionDate: e.date }, calendar)))
        break
      case 'filingDue':
        out.push(fromResult(c, e, '경정청구 기한 (통상)', correctionClaimDeadline({ filingDueDate: e.date }, calendar)))
        break
      case 'knownDate':
        out.push(fromResult(c, e, '후발적 경정청구 기한', subsequentClaimDeadline({ knownDate: e.date }, calendar)))
        break
      case 'custom': {
        const adjusted = adjustDeadline(e.date, calendar)
        out.push({
          caseId: c.id, caseTitle: c.title, eventId: e.id, label: e.label ?? '기타 기한', date: adjusted.date,
          basis: adjusted.skipped.length ? ['국세기본법 제5조 제1항 (기한의 특례)'] : [],
          warnings: adjusted.uncoveredYears.length ? [`${adjusted.uncoveredYears.join(', ')}년 공휴일 표가 없어 토·일요일과 노동절만 반영했습니다.`] : [],
        })
        break
      }
    }
  }
  return out
}

export type Urgency = 'overdue' | 'today' | 'week' | 'month' | 'later'

export function daysUntil(date: IsoDate, today: IsoDate): number {
  return Math.round((parseIsoDate(date).getTime() - parseIsoDate(today).getTime()) / 86_400_000)
}

export function urgency(date: IsoDate, today: IsoDate): Urgency {
  const d = daysUntil(date, today)
  return d < 0 ? 'overdue' : d === 0 ? 'today' : d <= 7 ? 'week' : d <= 30 ? 'month' : 'later'
}

/** "D-3", "D-day", "D+2" */
export function dDay(date: IsoDate, today: IsoDate): string {
  const d = daysUntil(date, today)
  return d === 0 ? 'D-day' : d > 0 ? `D-${d}` : `D+${-d}`
}

/** Deadlines of open cases, soonest first. */
export function upcomingDeadlines(cases: readonly TaxCase[], calendar: HolidayCalendar): CaseDeadline[] {
  return cases
    .filter((c) => c.status === 'open')
    .flatMap((c) => caseDeadlines(c, calendar))
    .sort((a, b) => a.date.localeCompare(b.date) || a.caseTitle.localeCompare(b.caseTitle))
}

export interface CasePrivacy {
  /** The strictest policy of the open cases, or null when none sets one. */
  policy: Exclude<CaseAiPolicy, 'inherit'> | null
  /** The case that set it, for the message. */
  policyCase: string | null
  terms: string[]
}

/** What the open cases in a workspace ask of the privacy gate. */
export function casePrivacy(cases: readonly TaxCase[]): CasePrivacy {
  let policy: CasePrivacy['policy'] = null
  let policyCase: string | null = null
  const terms = new Set<string>()
  for (const c of cases) {
    if (c.status !== 'open') continue
    for (const t of c.maskTerms) terms.add(t)
    if (c.client.length >= 2) terms.add(c.client)
    if (c.aiPolicy === 'block' && policy !== 'block') {
      policy = 'block'
      policyCase = c.title
    } else if (c.aiPolicy === 'mask' && !policy) {
      policy = 'mask'
      policyCase = c.title
    }
  }
  return { policy, policyCase, terms: [...terms] }
}
