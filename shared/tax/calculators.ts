/**
 * Deterministic tax calculations with their legal basis.
 *
 * Every result lists how it was computed and on which provisions, plus
 * warnings for what it does not cover. Results are a starting point for the
 * professional's own review, not a filing.
 */
import { CORPORATE_TAX_TABLES, INCOME_TAX_TABLES, progressiveTax, tableFor, type BracketStep } from './rates'
import { addDays, daysBetween, formatKoreanDate, parseIsoDate, periodEnd, type IsoDate } from './dates'

export interface CalcLine {
  label: string
  value: string
}

export interface TaxResult {
  title: string
  /** The headline amount in 원. */
  amount: number
  lines: CalcLine[]
  basis: string[]
  warnings: string[]
}

export const DISCLAIMER = '참고용 계산입니다. 신고·불복 전 법령 원문과 사실관계를 전문가가 확인하세요.'

export class TaxInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TaxInputError'
  }
}

export const won = (n: number) => `${Math.trunc(n).toLocaleString('ko-KR')}원`

function requireAmount(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0) throw new TaxInputError(`${label}은(는) 0 이상의 금액이어야 합니다.`)
  if (!Number.isSafeInteger(Math.floor(value))) throw new TaxInputError(`${label}이(가) 너무 큽니다.`)
  return Math.floor(value)
}

const bandLine = (step: BracketStep): CalcLine => ({
  label: `${won(step.from)} 초과 ~ ${won(step.to)} 이하 × ${step.rate}%`,
  value: won(step.tax),
})

// ─── 종합소득세 ─────────────────────────────────────────────────────────────

export interface IncomeTaxInput {
  /** 귀속연도 */
  year: number
  /** 종합소득 과세표준 (원) */
  taxBase: number
}

/** 종합소득 산출세액 (기본세율) and 개인지방소득세 (소득분, 산출세액의 10% 상당). */
export function incomeTax({ year, taxBase }: IncomeTaxInput): TaxResult {
  const base = requireAmount(taxBase, '과세표준')
  const table = tableFor(INCOME_TAX_TABLES, year)
  if (!table) throw new TaxInputError(`${year}년 귀속 세율표는 등록되어 있지 않습니다 (지원: ${INCOME_TAX_TABLES.map((t) => `${t.from}~${t.to}`).join(', ')}).`)
  const { tax, steps } = progressiveTax(base, table.brackets)
  // 지방세법 제92조: 개인지방소득세 표준세율은 소득세 세율의 10% 수준의 별도 누진세율이며,
  // 과세표준이 같으면 소득세 산출세액의 1/10과 같다 (원 미만 버림).
  const localTax = Math.floor(tax / 10)
  return {
    title: `${year}년 귀속 종합소득세 산출세액`,
    amount: tax,
    lines: [
      { label: '과세표준', value: won(base) },
      ...steps.map(bandLine),
      { label: '산출세액', value: won(tax) },
      { label: '개인지방소득세 (산출세액 기준, 참고)', value: won(localTax) },
      { label: '합계 (참고)', value: won(tax + localTax) },
    ],
    basis: [table.basis, '지방세법 제92조 (개인지방소득세 표준세율)'],
    warnings: [
      '세액공제·감면, 기납부세액, 분리과세·비교과세(금융소득 등)는 반영하지 않았습니다.',
      DISCLAIMER,
    ],
  }
}

// ─── 법인세 ─────────────────────────────────────────────────────────────────

export interface CorporateTaxInput {
  /** 사업연도 개시일 (세율표를 고르는 기준) */
  fiscalYearStart: IsoDate
  /** 각 사업연도 소득에 대한 과세표준 (원) */
  taxBase: number
  /** 사업연도 월수 (1개월 미만은 1개월). 12가 아니면 법인세법 제55조 제2항에 따라 환산. */
  months?: number
}

export function corporateTax({ fiscalYearStart, taxBase, months = 12 }: CorporateTaxInput): TaxResult {
  const base = requireAmount(taxBase, '과세표준')
  parseIsoDate(fiscalYearStart)
  if (!Number.isInteger(months) || months < 1 || months > 12) throw new TaxInputError('사업연도 월수는 1~12의 정수여야 합니다.')
  const year = Number(fiscalYearStart.slice(0, 4))
  const table = tableFor(CORPORATE_TAX_TABLES, year)
  if (!table) throw new TaxInputError(`${year}년 개시 사업연도 세율표는 등록되어 있지 않습니다 (지원: ${CORPORATE_TAX_TABLES.map((t) => `${t.from}~${t.to}`).join(', ')}).`)

  const lines: CalcLine[] = [{ label: '과세표준', value: won(base) }]
  let tax: number
  if (months === 12) {
    const result = progressiveTax(base, table.brackets)
    lines.push(...result.steps.map(bandLine))
    tax = result.tax
  } else {
    // 과세표준 × 12/월수 에 세율을 적용한 금액 × 월수/12
    const annualized = Math.floor((base * 12) / months)
    const result = progressiveTax(annualized, table.brackets)
    lines.push({ label: `연환산 과세표준 (× 12 / ${months})`, value: won(annualized) })
    lines.push(...result.steps.map(bandLine))
    lines.push({ label: '연환산 세액', value: won(result.tax) })
    tax = Math.floor((result.tax * months) / 12)
    lines.push({ label: `× ${months} / 12`, value: won(tax) })
  }
  const localTax = Math.floor(tax / 10)
  lines.push({ label: '산출세액', value: won(tax) }, { label: '법인지방소득세 (산출세액 기준, 참고)', value: won(localTax) })
  return {
    title: `${formatKoreanDate(fiscalYearStart)} 개시 사업연도 법인세 산출세액`,
    amount: tax,
    lines,
    basis: [table.basis, ...(months === 12 ? [] : ['법인세법 제55조 제2항 (사업연도가 1년 미만인 경우)']), '지방세법 제103조의20 (법인지방소득세 표준세율)'],
    warnings: [
      '토지 등 양도소득·미환류소득에 대한 법인세, 세액공제·감면, 최저한세는 반영하지 않았습니다.',
      ...(year === 2026 ? ['2026년 개시 사업연도 세율은 2025. 12. 개정법에 따른 것입니다. 3월 결산 등 개시일에 주의하세요.'] : []),
      DISCLAIMER,
    ],
  }
}

// ─── 가산세 ─────────────────────────────────────────────────────────────────

export type ReportPenaltyKind = 'nonFiling' | 'underReporting'

export interface ReportPenaltyInput {
  kind: ReportPenaltyKind
  /** 무신고납부세액 또는 과소신고납부세액 (원) */
  taxAmount: number
  /** 부정행위로 인한 경우 */
  fraudulent?: boolean
  /** 법정신고기한 */
  dueDate?: IsoDate
  /** 기한후신고일(무신고) 또는 수정신고일(과소신고). 있으면 국세기본법 제48조 제2항 감면을 적용. */
  lateFilingDate?: IsoDate
}

interface Reduction {
  /** Months after the due date, inclusive upper bound. */
  withinMonths: number
  percent: number
}

/** 국세기본법 제48조 제2항 제1호 (수정신고) */
export const AMENDED_RETURN_REDUCTIONS: readonly Reduction[] = [
  { withinMonths: 1, percent: 90 },
  { withinMonths: 3, percent: 75 },
  { withinMonths: 6, percent: 50 },
  { withinMonths: 12, percent: 30 },
  { withinMonths: 18, percent: 20 },
  { withinMonths: 24, percent: 10 },
]

/** 국세기본법 제48조 제2항 제2호 (기한후신고) */
export const LATE_RETURN_REDUCTIONS: readonly Reduction[] = [
  { withinMonths: 1, percent: 50 },
  { withinMonths: 3, percent: 30 },
  { withinMonths: 6, percent: 20 },
]

/** Whether `filed` is within `months` months after `due` (기간 계산: 민법 제157조·제160조). */
function withinMonthsAfter(due: IsoDate, filed: IsoDate, months: number): boolean {
  return daysBetween(filed, periodEnd(due, months, 'months')) >= 0
}

export function reportPenalty(input: ReportPenaltyInput): TaxResult {
  const amount = requireAmount(input.taxAmount, input.kind === 'nonFiling' ? '무신고납부세액' : '과소신고납부세액')
  const rate = input.fraudulent ? 40 : input.kind === 'nonFiling' ? 20 : 10
  const penalty = Math.floor((amount * rate) / 100)
  const label = input.kind === 'nonFiling' ? '무신고가산세' : '과소신고가산세'
  const lines: CalcLine[] = [
    { label: input.kind === 'nonFiling' ? '무신고납부세액' : '과소신고납부세액', value: won(amount) },
    { label: `× ${rate}%${input.fraudulent ? ' (부정행위)' : ''}`, value: won(penalty) },
  ]
  const basis = [input.kind === 'nonFiling' ? '국세기본법 제47조의2 제1항·제2항' : '국세기본법 제47조의3 제1항·제2항']
  const warnings: string[] = [
    input.kind === 'nonFiling'
      ? '복식부기의무자·법인은 수입금액의 1만분의 7(부정행위 1만분의 14)과 비교해 큰 금액을 적용합니다. 이 계산은 세액 기준만 보여 줍니다.'
      : '부정행위로 인한 과소신고는 수입금액 기준(1만분의 14) 비교, 역외거래 부정행위는 60%가 적용될 수 있습니다.',
  ]
  if (input.fraudulent && input.kind === 'nonFiling') warnings.push('역외거래에서 발생한 부정행위는 60%가 적용됩니다.')

  let finalAmount = penalty
  if (input.lateFilingDate) {
    if (!input.dueDate) throw new TaxInputError('감면을 계산하려면 법정신고기한이 필요합니다.')
    if (daysBetween(input.dueDate, input.lateFilingDate) <= 0) throw new TaxInputError('신고일은 법정신고기한 이후여야 합니다.')
    const table = input.kind === 'nonFiling' ? LATE_RETURN_REDUCTIONS : AMENDED_RETURN_REDUCTIONS
    const reduction = table.find((r) => withinMonthsAfter(input.dueDate!, input.lateFilingDate!, r.withinMonths))
    const what = input.kind === 'nonFiling' ? '기한후신고' : '수정신고'
    if (reduction) {
      const cut = Math.floor((penalty * reduction.percent) / 100)
      finalAmount = penalty - cut
      lines.push(
        { label: `${what} 감면: 법정신고기한 후 ${reduction.withinMonths}개월 이내 → ${reduction.percent}%`, value: `−${won(cut)}` },
      )
      basis.push(`국세기본법 제48조 제2항 제${input.kind === 'nonFiling' ? 2 : 1}호`)
      warnings.push('과세관청이 경정할 것을 미리 알고 신고한 경우에는 감면되지 않습니다.')
    } else {
      lines.push({ label: `${what} 감면`, value: '해당 없음 (감면 기간 경과)' })
    }
  }
  lines.push({ label, value: won(finalAmount) })
  warnings.push(DISCLAIMER)
  return { title: label, amount: finalAmount, lines, basis, warnings }
}

/**
 * 납부지연가산세의 이자 상당액 rate per day, by period (국세기본법 시행령
 * 제27조의4). Applied to each day by the rate in force that day.
 */
export const LATE_PAYMENT_DAILY_RATES: ReadonlyArray<{ from: IsoDate; perHundredThousand: number }> = [
  { from: '2019-02-12', perHundredThousand: 25 },
  { from: '2022-02-15', perHundredThousand: 22 },
]

export interface LatePaymentInput {
  /** 미납부·과소납부세액 (원) */
  unpaidTax: number
  /** 법정납부기한 */
  dueDate: IsoDate
  /** 자진 납부일 (납부고지일 전) */
  paymentDate: IsoDate
}

/**
 * 납부지연가산세 중 법정납부기한 다음 날부터 납부일까지의 이자 상당액
 * (국세기본법 제47조의4 제1항 제1호). Only the part before a 납부고지 is
 * computed: after one, the 3% and (from 2026. 7. 1.) the monthly accrual
 * apply, which this calculation does not cover.
 */
export function latePaymentPenalty({ unpaidTax, dueDate, paymentDate }: LatePaymentInput): TaxResult {
  const amount = requireAmount(unpaidTax, '미납부세액')
  const days = daysBetween(dueDate, paymentDate)
  if (days <= 0) throw new TaxInputError('납부일은 법정납부기한 다음 날 이후여야 합니다.')
  const firstDay = addDays(dueDate, 1)
  if (daysBetween(LATE_PAYMENT_DAILY_RATES[0].from, firstDay) < 0) {
    throw new TaxInputError(`${LATE_PAYMENT_DAILY_RATES[0].from} 이전 기간은 지원하지 않습니다.`)
  }
  const lines: CalcLine[] = [{ label: '미납부세액', value: won(amount) }]
  let total = 0
  LATE_PAYMENT_DAILY_RATES.forEach((period, i) => {
    const next = LATE_PAYMENT_DAILY_RATES[i + 1]?.from
    const from = daysBetween(period.from, firstDay) > 0 ? firstDay : period.from
    const to = next && daysBetween(next, paymentDate) >= 0 ? addDays(next, -1) : paymentDate
    const n = daysBetween(from, to) + 1
    if (n <= 0) return
    // Integer arithmetic: amount × days × rate / 100,000
    const part = Math.floor((amount * n * period.perHundredThousand) / 100_000)
    total += part
    lines.push({ label: `${formatKoreanDate(from)} ~ ${formatKoreanDate(to)} ${n}일 × 10만분의 ${period.perHundredThousand}`, value: won(part) })
  })
  lines.push({ label: `납부지연가산세 (${days}일)`, value: won(total) })
  return {
    title: '납부지연가산세 (납부고지 전)',
    amount: total,
    lines,
    basis: ['국세기본법 제47조의4 제1항 제1호', '국세기본법 시행령 제27조의4'],
    warnings: [
      '납부고지 이후의 3% 가산과 지정납부기한 이후 가산분(2026. 7. 1. 이후 지정납부기한 도래분부터 월 단위)은 계산하지 않았습니다.',
      '기간 중 이자율이 바뀐 경우 각 기간의 이자율을 적용했습니다.',
      DISCLAIMER,
    ],
  }
}

/** A result as plain text for a memo or e-mail: lines, basis, then warnings. */
export function resultAsText(result: { title: string; lines: CalcLine[]; basis: string[]; warnings: string[] }): string {
  return [
    `■ ${result.title}`,
    ...result.lines.map((line) => `  - ${line.label}: ${line.value}`),
    `  근거: ${result.basis.join('; ')}`,
    ...result.warnings.map((warning) => `  ※ ${warning}`),
  ].join('\n')
}
