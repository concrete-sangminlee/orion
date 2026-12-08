/**
 * Progressive rate tables, each with the years it applies to and its legal
 * basis. Only tables confirmed against the enacted law are listed; a year
 * outside every table is reported as unsupported rather than estimated.
 */

export interface Bracket {
  /** Upper bound of the bracket in 원 (inclusive); the last bracket has none. */
  upTo: number | null
  /** Rate in percent. */
  rate: number
}

export interface RateTable {
  /** First and last year the table applies to (inclusive). `to: null` = until a change is confirmed. */
  from: number
  to: number
  brackets: readonly Bracket[]
  basis: string
}

const 억 = 100_000_000
const 만 = 10_000

/**
 * 종합소득세 기본세율 (소득세법 제55조 제1항), by 귀속연도. The 2023 table
 * (2022. 12. 31. 개정) raised the 6% and 15% bands; it is unchanged through
 * 2026 귀속.
 */
export const INCOME_TAX_TABLES: readonly RateTable[] = [
  {
    from: 2021,
    to: 2022,
    basis: '소득세법 제55조 제1항 (2020. 12. 29. 개정, 2021~2022년 귀속)',
    brackets: [
      { upTo: 1_200 * 만, rate: 6 },
      { upTo: 4_600 * 만, rate: 15 },
      { upTo: 8_800 * 만, rate: 24 },
      { upTo: 1.5 * 억, rate: 35 },
      { upTo: 3 * 억, rate: 38 },
      { upTo: 5 * 억, rate: 40 },
      { upTo: 10 * 억, rate: 42 },
      { upTo: null, rate: 45 },
    ],
  },
  {
    from: 2023,
    to: 2026,
    basis: '소득세법 제55조 제1항 (2022. 12. 31. 개정, 2023년 귀속부터)',
    brackets: [
      { upTo: 1_400 * 만, rate: 6 },
      { upTo: 5_000 * 만, rate: 15 },
      { upTo: 8_800 * 만, rate: 24 },
      { upTo: 1.5 * 억, rate: 35 },
      { upTo: 3 * 억, rate: 38 },
      { upTo: 5 * 억, rate: 40 },
      { upTo: 10 * 억, rate: 42 },
      { upTo: null, rate: 45 },
    ],
  },
]

/**
 * 법인세 세율 (법인세법 제55조 제1항), by the year the 사업연도 starts. The
 * 2022 cut (9·19·21·24%) applied to 사업연도 starting 2023. 1. 1. to
 * 2025. 12. 31.; the 2025. 12. 개정 restored 10·20·22·25% from 2026. 1. 1.
 */
export const CORPORATE_TAX_TABLES: readonly RateTable[] = [
  {
    from: 2018,
    to: 2022,
    basis: '법인세법 제55조 제1항 (2017. 12. 19. 개정, 2018. 1. 1. 이후 개시 사업연도)',
    brackets: [
      { upTo: 2 * 억, rate: 10 },
      { upTo: 200 * 억, rate: 20 },
      { upTo: 3_000 * 억, rate: 22 },
      { upTo: null, rate: 25 },
    ],
  },
  {
    from: 2023,
    to: 2025,
    basis: '법인세법 제55조 제1항 (2022. 12. 31. 개정, 2023. 1. 1. 이후 개시 사업연도)',
    brackets: [
      { upTo: 2 * 억, rate: 9 },
      { upTo: 200 * 억, rate: 19 },
      { upTo: 3_000 * 억, rate: 21 },
      { upTo: null, rate: 24 },
    ],
  },
  {
    from: 2026,
    to: 2026,
    basis: '법인세법 제55조 제1항 (2025. 12. 개정, 2026. 1. 1. 이후 개시 사업연도)',
    brackets: [
      { upTo: 2 * 억, rate: 10 },
      { upTo: 200 * 억, rate: 20 },
      { upTo: 3_000 * 억, rate: 22 },
      { upTo: null, rate: 25 },
    ],
  },
]

export function tableFor(tables: readonly RateTable[], year: number): RateTable | undefined {
  return tables.find((table) => year >= table.from && year <= table.to)
}

export interface BracketStep {
  from: number
  to: number
  rate: number
  tax: number
}

/** Tax on `base` under the brackets, band by band (원 미만 버림). */
export function progressiveTax(base: number, brackets: readonly Bracket[]): { tax: number; steps: BracketStep[] } {
  const steps: BracketStep[] = []
  let lower = 0
  let tax = 0
  for (const bracket of brackets) {
    if (base <= lower) break
    const upper = bracket.upTo === null ? base : Math.min(base, bracket.upTo)
    // Integer arithmetic: amount × rate / 100, truncated per band.
    const bandTax = Math.floor(((upper - lower) * bracket.rate) / 100)
    steps.push({ from: lower, to: upper, rate: bracket.rate, tax: bandTax })
    tax += bandTax
    lower = upper
  }
  return { tax, steps }
}

/** The 누진공제 that makes `base × rate − deduction` equal the banded tax, for each bracket. */
export function quickDeductions(brackets: readonly Bracket[]): number[] {
  const out: number[] = []
  let lower = 0
  let taxBelow = 0
  for (const bracket of brackets) {
    out.push((lower * bracket.rate) / 100 - taxBelow)
    if (bracket.upTo === null) break
    taxBelow += ((bracket.upTo - lower) * bracket.rate) / 100
    lower = bracket.upTo
  }
  return out
}
