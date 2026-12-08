/**
 * Filing and appeal deadlines, with 국세기본법 제5조 applied (a deadline on a
 * Saturday, Sunday, public holiday or 노동절 moves to the next working day).
 */
import { addDays, endOfMonth, formatKoreanDate, parseIsoDate, periodEnd, type IsoDate } from './dates'
import { adjustDeadline, type HolidayCalendar } from './holidays'
import { DISCLAIMER, TaxInputError, type CalcLine } from './calculators'

export interface DeadlineResult {
  title: string
  /** The deadline after 제5조. */
  date: IsoDate
  /** The deadline the provision itself gives, before 제5조. */
  statutoryDate: IsoDate
  lines: CalcLine[]
  basis: string[]
  warnings: string[]
}

function finish(title: string, statutoryDate: IsoDate, lines: CalcLine[], basis: string[], calendar: HolidayCalendar, extraWarnings: string[] = []): DeadlineResult {
  const adjusted = adjustDeadline(statutoryDate, calendar)
  const out: CalcLine[] = [...lines, { label: '법정 기한', value: formatKoreanDate(statutoryDate) }]
  for (const skip of adjusted.skipped) out.push({ label: `${formatKoreanDate(skip.date)}: ${skip.reason}`, value: '다음 날로' })
  out.push({ label: '기한', value: formatKoreanDate(adjusted.date) })
  const warnings = [...extraWarnings]
  if (adjusted.uncoveredYears.length) {
    warnings.unshift(`${adjusted.uncoveredYears.join(', ')}년 공휴일 표가 없어 토·일요일과 노동절만 반영했습니다. 그해 공휴일(설·추석·대체공휴일·선거일 등)을 직접 확인하거나 추가하세요.`)
  }
  warnings.push(DISCLAIMER)
  return {
    title,
    date: adjusted.date,
    statutoryDate,
    lines: out,
    basis: [...basis, ...(adjusted.skipped.length ? ['국세기본법 제5조 제1항 (기한의 특례)'] : [])],
    warnings,
  }
}

// ─── 불복 ───────────────────────────────────────────────────────────────────

export type AppealKind = 'objection' | 'review' | 'tribunal' | 'auditBoard'

const APPEALS: Record<AppealKind, { label: string; basis: string }> = {
  objection: { label: '이의신청', basis: '국세기본법 제66조 제6항, 제61조 제1항' },
  review: { label: '심사청구 (국세청)', basis: '국세기본법 제61조 제1항' },
  tribunal: { label: '심판청구 (조세심판원)', basis: '국세기본법 제68조 제1항' },
  auditBoard: { label: '심사청구 (감사원)', basis: '감사원법 제44조 제1항' },
}

export const APPEAL_LABELS: Readonly<Record<AppealKind, string>> = Object.fromEntries(
  Object.entries(APPEALS).map(([k, v]) => [k, v.label]),
) as Record<AppealKind, string>

export interface AppealInput {
  kind: AppealKind
  /** 처분이 있음을 안 날 (처분의 통지를 받은 날) */
  noticeDate: IsoDate
  /** 이의신청 결정 통지를 받은 날: 이의신청 후 심사·심판청구라면 이 날부터 기산 */
  objectionDecisionDate?: IsoDate
}

export function appealDeadline(input: AppealInput, calendar: HolidayCalendar): DeadlineResult {
  parseIsoDate(input.noticeDate)
  const appeal = APPEALS[input.kind]
  if (!appeal) throw new TaxInputError('알 수 없는 불복 유형입니다.')
  const afterObjection = input.objectionDecisionDate !== undefined && input.kind !== 'objection'
  if (afterObjection && input.kind === 'auditBoard') throw new TaxInputError('감사원 심사청구는 이의신청을 거치지 않습니다.')
  const from = afterObjection ? input.objectionDecisionDate! : input.noticeDate
  const statutory = periodEnd(from, 90, 'days')
  return finish(
    `${appeal.label} 청구기한`,
    statutory,
    [{ label: afterObjection ? '이의신청 결정 통지일' : '처분 통지일(안 날)', value: formatKoreanDate(from) }, { label: '기간', value: '그 다음 날부터 90일' }],
    [afterObjection ? (input.kind === 'tribunal' ? '국세기본법 제68조 제2항' : '국세기본법 제61조 제2항') : appeal.basis],
    calendar,
    [
      '통지를 받은 날이 불분명하면 송달 기록으로 확인하세요. 기한 계산에서 초일은 산입하지 않습니다(민법 제157조).',
      ...(afterObjection ? ['이의신청 결정기간 내에 결정 통지를 받지 못한 경우에는 결정기간이 지난 날부터 청구할 수 있습니다.'] : []),
    ],
  )
}

// ─── 경정청구 ───────────────────────────────────────────────────────────────

export interface CorrectionClaimInput {
  /** 법정신고기한 */
  filingDueDate: IsoDate
}

export function correctionClaimDeadline({ filingDueDate }: CorrectionClaimInput, calendar: HolidayCalendar): DeadlineResult {
  parseIsoDate(filingDueDate)
  return finish(
    '경정청구 기한 (통상)',
    periodEnd(filingDueDate, 5, 'years'),
    [{ label: '법정신고기한', value: formatKoreanDate(filingDueDate) }, { label: '기간', value: '법정신고기한이 지난 후 5년' }],
    ['국세기본법 제45조의2 제1항'],
    calendar,
    [
      '과세표준신고서를 법정신고기한까지 제출한 자 및 기한후과세표준신고서를 제출한 자가 대상입니다.',
      '결정·경정으로 증가된 부분은 처분이 있음을 안 날부터 90일 이내(5년 이내에 한정)입니다.',
    ],
  )
}

export interface SubsequentClaimInput {
  /** 후발적 사유(판결 확정 등)가 발생한 것을 안 날 */
  knownDate: IsoDate
}

export function subsequentClaimDeadline({ knownDate }: SubsequentClaimInput, calendar: HolidayCalendar): DeadlineResult {
  parseIsoDate(knownDate)
  return finish(
    '후발적 경정청구 기한',
    periodEnd(knownDate, 3, 'months'),
    [{ label: '사유 발생을 안 날', value: formatKoreanDate(knownDate) }, { label: '기간', value: '그 다음 날부터 3개월' }],
    ['국세기본법 제45조의2 제2항'],
    calendar,
  )
}

// ─── 신고기한 ───────────────────────────────────────────────────────────────

export interface IncomeTaxFilingInput {
  /** 귀속연도 */
  year: number
  /** 성실신고확인대상사업자로서 확인서를 제출하는 경우 */
  sincerityConfirmation?: boolean
}

export function incomeTaxFilingDeadline({ year, sincerityConfirmation }: IncomeTaxFilingInput, calendar: HolidayCalendar): DeadlineResult {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new TaxInputError('귀속연도를 확인하세요.')
  const statutory = sincerityConfirmation ? `${year + 1}-06-30` : `${year + 1}-05-31`
  return finish(
    `${year}년 귀속 종합소득세 확정신고 기한`,
    statutory,
    [{ label: '기간', value: sincerityConfirmation ? '다음 연도 5월 1일 ~ 6월 30일 (성실신고확인)' : '다음 연도 5월 1일 ~ 5월 31일' }],
    [sincerityConfirmation ? '소득세법 제70조의2 제2항' : '소득세법 제70조 제1항'],
    calendar,
  )
}

export interface CorporateFilingInput {
  /** 사업연도 종료일 */
  fiscalYearEnd: IsoDate
  /** 성실신고확인서를 제출하는 내국법인 */
  sincerityConfirmation?: boolean
}

export function corporateTaxFilingDeadline({ fiscalYearEnd, sincerityConfirmation }: CorporateFilingInput, calendar: HolidayCalendar): DeadlineResult {
  parseIsoDate(fiscalYearEnd)
  const months = sincerityConfirmation ? 4 : 3
  // 사업연도 종료일이 속하는 달의 말일부터 n개월 이내 → n개월 뒤 달의 말일
  const monthEnd = endOfMonth(fiscalYearEnd)
  const statutory = periodEnd(monthEnd, months, 'months')
  return finish(
    '법인세 과세표준 신고기한',
    statutory,
    [{ label: '사업연도 종료일', value: formatKoreanDate(fiscalYearEnd) }, { label: '기간', value: `종료일이 속하는 달의 말일부터 ${months}개월` }],
    [sincerityConfirmation ? '법인세법 제60조 제1항 단서 (성실신고확인서 제출 법인)' : '법인세법 제60조 제1항'],
    calendar,
  )
}

export type VatPeriod = 'firstPreliminary' | 'firstFinal' | 'secondPreliminary' | 'secondFinal'

const VAT_PERIODS: Record<VatPeriod, { label: string; periodEnd: (year: number) => IsoDate; basis: string }> = {
  firstPreliminary: { label: '제1기 예정신고 (1. 1. ~ 3. 31.)', periodEnd: (y) => `${y}-03-31`, basis: '부가가치세법 제48조 제1항' },
  firstFinal: { label: '제1기 확정신고 (1. 1. ~ 6. 30.)', periodEnd: (y) => `${y}-06-30`, basis: '부가가치세법 제49조 제1항' },
  secondPreliminary: { label: '제2기 예정신고 (7. 1. ~ 9. 30.)', periodEnd: (y) => `${y}-09-30`, basis: '부가가치세법 제48조 제1항' },
  secondFinal: { label: '제2기 확정신고 (7. 1. ~ 12. 31.)', periodEnd: (y) => `${y}-12-31`, basis: '부가가치세법 제49조 제1항' },
}

export const VAT_PERIOD_LABELS: Readonly<Record<VatPeriod, string>> = Object.fromEntries(
  Object.entries(VAT_PERIODS).map(([k, v]) => [k, v.label]),
) as Record<VatPeriod, string>

export function vatFilingDeadline({ year, period }: { year: number; period: VatPeriod }, calendar: HolidayCalendar): DeadlineResult {
  const spec = VAT_PERIODS[period]
  if (!spec || !Number.isInteger(year) || year < 2000 || year > 2100) throw new TaxInputError('과세기간을 확인하세요.')
  const end = spec.periodEnd(year)
  return finish(
    `${year}년 부가가치세 ${spec.label} 기한`,
    addDays(end, 25),
    [{ label: '과세기간(예정신고기간) 종료일', value: formatKoreanDate(end) }, { label: '기간', value: '종료 후 25일 이내' }],
    [spec.basis],
    calendar,
    period.endsWith('Preliminary') ? ['개인사업자는 원칙적으로 예정고지·납부 대상입니다(부가가치세법 제48조 제3항).'] : [],
  )
}
