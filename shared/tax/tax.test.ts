import { describe, expect, it } from 'vitest'
import { addMonths, daysBetween, formatKoreanDate, parseIsoDate, periodEnd } from './dates'
import { adjustDeadline, createHolidayCalendar, BUILT_IN_HOLIDAYS } from './holidays'
import { CORPORATE_TAX_TABLES, INCOME_TAX_TABLES, progressiveTax, quickDeductions } from './rates'
import { TaxInputError, corporateTax, incomeTax, latePaymentPenalty, reportPenalty } from './calculators'
import {
  appealDeadline,
  corporateTaxFilingDeadline,
  correctionClaimDeadline,
  incomeTaxFilingDeadline,
  subsequentClaimDeadline,
  vatFilingDeadline,
} from './deadlines'

const calendar = createHolidayCalendar()

describe('dates', () => {
  it('rejects malformed and impossible dates', () => {
    expect(() => parseIsoDate('2026-2-1')).toThrow(RangeError)
    expect(() => parseIsoDate('2026-02-30')).toThrow(RangeError)
    expect(() => parseIsoDate('2024-02-29')).not.toThrow()
  })

  it('counts periods the way 민법 제157조·제160조 do', () => {
    expect(periodEnd('2026-01-15', 90, 'days')).toBe('2026-04-15')
    expect(periodEnd('2026-01-15', 3, 'months')).toBe('2026-04-15')
    // The start day (2.1) has a counterpart in March, so the period ends the day before it.
    expect(periodEnd('2026-01-31', 1, 'months')).toBe('2026-02-28')
    expect(periodEnd('2025-02-28', 1, 'months')).toBe('2025-03-31')
    // No 31st in February: the month's last day.
    expect(periodEnd('2024-01-30', 1, 'months')).toBe('2024-02-29')
    expect(periodEnd('2021-05-31', 5, 'years')).toBe('2026-05-31')
    expect(periodEnd('2026-12-31', 3, 'months')).toBe('2027-03-31')
  })

  it('formats dates with the weekday', () => {
    expect(formatKoreanDate('2026-12-08')).toBe('2026. 12. 8.(화)')
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28')
    expect(daysBetween('2026-05-31', '2026-06-30')).toBe(30)
  })
})

describe('holidays and 국세기본법 제5조', () => {
  it('lists only dates that exist, sorted, inside their year', () => {
    for (const [year, list] of Object.entries(BUILT_IN_HOLIDAYS)) {
      const dates = list.map((h) => h.date)
      expect(dates).toEqual([...dates].sort())
      for (const date of dates) {
        expect(() => parseIsoDate(date)).not.toThrow()
        expect(date.startsWith(year)).toBe(true)
      }
    }
  })

  it('moves a deadline past weekends and holidays, naming each', () => {
    // 2026. 5. 23.(토) → 24.(일, 부처님오신날) → 25.(월, 대체공휴일) → 26.(화)
    const result = adjustDeadline('2026-05-23', calendar)
    expect(result.date).toBe('2026-05-26')
    expect(result.skipped.map((s) => s.reason)).toEqual(['토요일', '부처님오신날', '부처님오신날 대체공휴일'])
    expect(result.uncoveredYears).toEqual([])
    // 2026 설 연휴: 2. 14.(토) → 2. 19.(목)
    expect(adjustDeadline('2026-02-14', calendar).date).toBe('2026-02-19')
    // 2026 추석: 9. 24.(목) ~ 27.(일) → 28.(월)
    expect(adjustDeadline('2026-09-24', calendar).date).toBe('2026-09-28')
    expect(adjustDeadline('2026-06-03', calendar).date).toBe('2026-06-04')
    expect(adjustDeadline('2026-07-17', calendar).date).toBe('2026-07-20')
  })

  it('treats 5월 1일 as a non-working day in any year, as 제5조 names it', () => {
    // 2028. 5. 1. is a Monday
    expect(adjustDeadline('2028-05-01', calendar).date).toBe('2028-05-02')
  })

  it('says when a year has no holiday table, and uses holidays the user adds', () => {
    expect(adjustDeadline('2027-02-08', calendar)).toMatchObject({ date: '2027-02-08', uncoveredYears: [2027] })
    const withUser = createHolidayCalendar([{ date: '2027-02-08', name: '설날 연휴' }, { date: '2027-02-09', name: '설날 대체공휴일' }])
    expect(adjustDeadline('2027-02-08', withUser)).toMatchObject({ date: '2027-02-10', uncoveredYears: [] })
  })
})

describe('rate tables', () => {
  it('have contiguous, increasing brackets ending open, and non-overlapping years', () => {
    for (const tables of [INCOME_TAX_TABLES, CORPORATE_TAX_TABLES]) {
      tables.forEach((table, i) => {
        if (i > 0) expect(table.from).toBe(tables[i - 1].to + 1)
        const bounds = table.brackets.map((b) => b.upTo)
        expect(bounds.at(-1)).toBeNull()
        expect(bounds.slice(0, -1)).toEqual([...bounds.slice(0, -1)].sort((a, b) => a! - b!))
      })
    }
  })

  it('reproduce the published 누진공제 of the 2023~ income tax table', () => {
    const table = INCOME_TAX_TABLES.find((t) => t.from === 2023)!
    expect(quickDeductions(table.brackets)).toEqual([0, 1_260_000, 5_760_000, 15_440_000, 19_940_000, 25_940_000, 35_940_000, 65_940_000])
    const old = INCOME_TAX_TABLES.find((t) => t.from === 2021)!
    expect(quickDeductions(old.brackets)).toEqual([0, 1_080_000, 5_220_000, 14_900_000, 19_400_000, 25_400_000, 35_400_000, 65_400_000])
  })

  it('agrees with base × rate − 누진공제 at every bracket edge and in between', () => {
    const table = INCOME_TAX_TABLES.find((t) => t.from === 2023)!
    const deductions = quickDeductions(table.brackets)
    for (const base of [0, 1, 14_000_000, 14_000_001, 50_000_000, 88_000_000, 123_456_789, 150_000_000, 1_000_000_000, 3_210_987_654]) {
      const i = table.brackets.findIndex((b) => b.upTo === null || base <= b.upTo)
      const quick = Math.floor((base * table.brackets[i].rate) / 100 - deductions[i])
      expect(Math.abs(progressiveTax(base, table.brackets).tax - quick)).toBeLessThanOrEqual(1)
    }
  })
})

describe('incomeTax', () => {
  it('computes 산출세액 and the local income tax for 2026 귀속', () => {
    const result = incomeTax({ year: 2026, taxBase: 50_000_000 })
    // 14,000,000 × 6% + 36,000,000 × 15% = 840,000 + 5,400,000
    expect(result.amount).toBe(6_240_000)
    expect(result.lines.find((l) => l.label.startsWith('개인지방소득세'))?.value).toBe('624,000원')
    expect(result.basis[0]).toContain('소득세법 제55조')
  })

  it('uses the 2022 table for 2022 귀속', () => {
    // 12,000,000 × 6% + 34,000,000 × 15% + 4,000,000 × 24%
    expect(incomeTax({ year: 2022, taxBase: 50_000_000 }).amount).toBe(6_780_000)
  })

  it('refuses years without a confirmed table and invalid amounts', () => {
    expect(() => incomeTax({ year: 2027, taxBase: 1 })).toThrow(TaxInputError)
    expect(() => incomeTax({ year: 2026, taxBase: -1 })).toThrow(TaxInputError)
    expect(() => incomeTax({ year: 2026, taxBase: Number.NaN })).toThrow(TaxInputError)
  })
})

describe('corporateTax', () => {
  it('picks the table by the year the 사업연도 starts', () => {
    // 2억 × 9% + 3억 × 19% = 18,000,000 + 57,000,000
    expect(corporateTax({ fiscalYearStart: '2025-01-01', taxBase: 500_000_000 }).amount).toBe(75_000_000)
    // 2억 × 10% + 3억 × 20%
    expect(corporateTax({ fiscalYearStart: '2026-01-01', taxBase: 500_000_000 }).amount).toBe(80_000_000)
    // A March year-end company whose year started 2025. 4. 1. still uses the 2025 table.
    expect(corporateTax({ fiscalYearStart: '2025-04-01', taxBase: 500_000_000 }).amount).toBe(75_000_000)
    expect(corporateTax({ fiscalYearStart: '2022-01-01', taxBase: 500_000_000 }).amount).toBe(80_000_000)
  })

  it('annualizes a short 사업연도 (법인세법 제55조 제2항)', () => {
    // 6 months, 1억: 연환산 2억 × 10% = 2천만 → × 6/12 = 1천만
    const result = corporateTax({ fiscalYearStart: '2026-07-01', taxBase: 100_000_000, months: 6 })
    expect(result.amount).toBe(10_000_000)
    expect(result.basis).toContain('법인세법 제55조 제2항 (사업연도가 1년 미만인 경우)')
    expect(() => corporateTax({ fiscalYearStart: '2026-01-01', taxBase: 1, months: 13 })).toThrow(TaxInputError)
  })
})

describe('reportPenalty', () => {
  it('applies 20% / 10% / 40% (부정행위)', () => {
    expect(reportPenalty({ kind: 'nonFiling', taxAmount: 1_000_000 }).amount).toBe(200_000)
    expect(reportPenalty({ kind: 'underReporting', taxAmount: 1_000_000 }).amount).toBe(100_000)
    expect(reportPenalty({ kind: 'underReporting', taxAmount: 1_000_000, fraudulent: true }).amount).toBe(400_000)
  })

  it('reduces the penalty for a late or amended return by how soon it was filed', () => {
    const due = '2026-05-31'
    // 기한후신고 1개월 이내(6. 30.까지) 50%
    expect(reportPenalty({ kind: 'nonFiling', taxAmount: 1_000_000, dueDate: due, lateFilingDate: '2026-06-30' }).amount).toBe(100_000)
    // 7. 1.은 1개월 초과 → 3개월 이내 30%
    expect(reportPenalty({ kind: 'nonFiling', taxAmount: 1_000_000, dueDate: due, lateFilingDate: '2026-07-01' }).amount).toBe(140_000)
    // 6개월 초과 → 감면 없음
    expect(reportPenalty({ kind: 'nonFiling', taxAmount: 1_000_000, dueDate: due, lateFilingDate: '2026-12-01' }).amount).toBe(200_000)
    // 수정신고 1개월 이내 90%, 2년 이내 10%, 2년 초과 없음
    expect(reportPenalty({ kind: 'underReporting', taxAmount: 1_000_000, dueDate: due, lateFilingDate: '2026-06-15' }).amount).toBe(10_000)
    expect(reportPenalty({ kind: 'underReporting', taxAmount: 1_000_000, dueDate: due, lateFilingDate: '2028-05-31' }).amount).toBe(90_000)
    expect(reportPenalty({ kind: 'underReporting', taxAmount: 1_000_000, dueDate: due, lateFilingDate: '2028-06-01' }).amount).toBe(100_000)
  })

  it('needs the due date for a reduction and a filing date after it', () => {
    expect(() => reportPenalty({ kind: 'nonFiling', taxAmount: 1, lateFilingDate: '2026-06-01' })).toThrow(TaxInputError)
    expect(() => reportPenalty({ kind: 'nonFiling', taxAmount: 1, dueDate: '2026-05-31', lateFilingDate: '2026-05-31' })).toThrow(TaxInputError)
  })
})

describe('latePaymentPenalty', () => {
  it('charges 10만분의 22 per day after the due date up to the payment date', () => {
    // 2026. 6. 1. ~ 6. 30.: 30일
    const result = latePaymentPenalty({ unpaidTax: 10_000_000, dueDate: '2026-05-31', paymentDate: '2026-06-30' })
    expect(result.amount).toBe(66_000) // 10,000,000 × 30 × 22 / 100,000
  })

  it('splits a period across the 2022. 2. 15. rate change', () => {
    // 2022. 2. 1. ~ 2. 14. (14일 × 25) + 2. 15. ~ 2. 28. (14일 × 22)
    const result = latePaymentPenalty({ unpaidTax: 1_000_000, dueDate: '2022-01-31', paymentDate: '2022-02-28' })
    expect(result.amount).toBe(3_500 + 3_080)
    expect(result.lines.filter((l) => l.label.includes('10만분의'))).toHaveLength(2)
  })

  it('refuses periods before 2019. 2. 12. and payment on or before the due date', () => {
    expect(() => latePaymentPenalty({ unpaidTax: 1, dueDate: '2019-01-31', paymentDate: '2019-03-01' })).toThrow(TaxInputError)
    expect(() => latePaymentPenalty({ unpaidTax: 1, dueDate: '2026-05-31', paymentDate: '2026-05-31' })).toThrow(TaxInputError)
  })
})

describe('deadlines', () => {
  it('gives 90 days from the notice for an appeal, moved past holidays', () => {
    // 통지 2026. 3. 5. → 90일 = 6. 3.(지방선거일) → 6. 4.(목)
    const result = appealDeadline({ kind: 'tribunal', noticeDate: '2026-03-05' }, calendar)
    expect(result.statutoryDate).toBe('2026-06-03')
    expect(result.date).toBe('2026-06-04')
    expect(result.basis).toEqual(['국세기본법 제68조 제1항', '국세기본법 제5조 제1항 (기한의 특례)'])
  })

  it('counts from the objection decision for a later review or tribunal appeal', () => {
    const result = appealDeadline({ kind: 'review', noticeDate: '2026-01-02', objectionDecisionDate: '2026-04-10' }, calendar)
    expect(result.statutoryDate).toBe('2026-07-09')
    expect(result.basis[0]).toBe('국세기본법 제61조 제2항')
    expect(() => appealDeadline({ kind: 'auditBoard', noticeDate: '2026-01-02', objectionDecisionDate: '2026-04-10' }, calendar)).toThrow(TaxInputError)
  })

  it('gives five years from the filing due date for a correction claim', () => {
    // 2021년 귀속 종합소득세: 2022. 5. 31. → 2027. 5. 31.(월)
    const result = correctionClaimDeadline({ filingDueDate: '2022-05-31' }, calendar)
    expect(result.date).toBe('2027-05-31')
    expect(result.warnings[0]).toContain('2027년 공휴일 표가 없어')
  })

  it('gives three months from knowing of a subsequent ground', () => {
    // 기산일 3. 1. → 6. 1.의 전날
    expect(subsequentClaimDeadline({ knownDate: '2026-02-28' }, calendar).statutoryDate).toBe('2026-05-31')
    expect(subsequentClaimDeadline({ knownDate: '2026-01-15' }, calendar).statutoryDate).toBe('2026-04-15')
  })

  it('gives the filing due dates', () => {
    // 2025년 귀속: 2026. 5. 31.(일) → 6. 1.(월)
    expect(incomeTaxFilingDeadline({ year: 2025 }, calendar).date).toBe('2026-06-01')
    expect(incomeTaxFilingDeadline({ year: 2025, sincerityConfirmation: true }, calendar).date).toBe('2026-06-30')
    // 12월 결산: 3. 31.; 6월 결산: 9. 30.; 성실신고확인: 4개월
    expect(corporateTaxFilingDeadline({ fiscalYearEnd: '2025-12-31' }, calendar).date).toBe('2026-03-31')
    expect(corporateTaxFilingDeadline({ fiscalYearEnd: '2026-06-30' }, calendar).date).toBe('2026-09-30')
    expect(corporateTaxFilingDeadline({ fiscalYearEnd: '2025-12-31', sincerityConfirmation: true }, calendar).date).toBe('2026-04-30')
    // 2026 제1기 확정: 7. 25.(토) → 7. 27.(월)
    expect(vatFilingDeadline({ year: 2026, period: 'firstFinal' }, calendar).date).toBe('2026-07-27')
    expect(vatFilingDeadline({ year: 2025, period: 'secondFinal' }, calendar).date).toBe('2026-01-26')
  })
})
