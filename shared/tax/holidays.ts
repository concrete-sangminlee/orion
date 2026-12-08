/**
 * Days on which a tax deadline cannot fall (국세기본법 제5조): 공휴일,
 * 토요일·일요일, and 근로자의 날 (노동절). A deadline that lands on one moves
 * to the next day that is none of these.
 *
 * Only years whose public holidays were checked against published calendars
 * are built in. Lunar holidays, substitute holidays and one-off holidays
 * (elections, 임시공휴일) change every year, so for any other year the
 * calculator says the table is missing instead of guessing, and the user can
 * add the year's holidays themselves.
 */
import { addDays, weekday, type IsoDate } from './dates'

export interface Holiday {
  date: IsoDate
  name: string
}

/**
 * 2025: 설 연휴(1.28–30) and 임시공휴일 1.27, 삼일절 대체 3.3, 어린이날·부처님오신날
 * (5.5) 대체 5.6, 제21대 대통령선거 6.3, 추석(10.5–7) 대체 10.8.
 * 2026: 설 연휴(2.16–18), 삼일절 대체 3.2, 노동절 5.1, 부처님오신날 대체 5.25,
 * 제9회 지방선거 6.3, 제헌절 7.17 (공휴일 재지정, 2026. 5. 11. 시행), 광복절
 * 대체 8.17, 추석(9.24–26), 개천절 대체 10.5.
 */
export const BUILT_IN_HOLIDAYS: Readonly<Record<number, readonly Holiday[]>> = {
  2025: [
    { date: '2025-01-01', name: '신정' },
    { date: '2025-01-27', name: '임시공휴일' },
    { date: '2025-01-28', name: '설날 연휴' },
    { date: '2025-01-29', name: '설날' },
    { date: '2025-01-30', name: '설날 연휴' },
    { date: '2025-03-01', name: '삼일절' },
    { date: '2025-03-03', name: '삼일절 대체공휴일' },
    { date: '2025-05-01', name: '근로자의 날' },
    { date: '2025-05-05', name: '어린이날·부처님오신날' },
    { date: '2025-05-06', name: '대체공휴일' },
    { date: '2025-06-03', name: '제21대 대통령선거' },
    { date: '2025-06-06', name: '현충일' },
    { date: '2025-08-15', name: '광복절' },
    { date: '2025-10-03', name: '개천절' },
    { date: '2025-10-05', name: '추석 연휴' },
    { date: '2025-10-06', name: '추석' },
    { date: '2025-10-07', name: '추석 연휴' },
    { date: '2025-10-08', name: '추석 대체공휴일' },
    { date: '2025-10-09', name: '한글날' },
    { date: '2025-12-25', name: '기독탄신일' },
  ],
  2026: [
    { date: '2026-01-01', name: '신정' },
    { date: '2026-02-16', name: '설날 연휴' },
    { date: '2026-02-17', name: '설날' },
    { date: '2026-02-18', name: '설날 연휴' },
    { date: '2026-03-01', name: '삼일절' },
    { date: '2026-03-02', name: '삼일절 대체공휴일' },
    { date: '2026-05-01', name: '노동절' },
    { date: '2026-05-05', name: '어린이날' },
    { date: '2026-05-24', name: '부처님오신날' },
    { date: '2026-05-25', name: '부처님오신날 대체공휴일' },
    { date: '2026-06-03', name: '제9회 전국동시지방선거' },
    { date: '2026-06-06', name: '현충일' },
    { date: '2026-07-17', name: '제헌절' },
    { date: '2026-08-15', name: '광복절' },
    { date: '2026-08-17', name: '광복절 대체공휴일' },
    { date: '2026-09-24', name: '추석 연휴' },
    { date: '2026-09-25', name: '추석' },
    { date: '2026-09-26', name: '추석 연휴' },
    { date: '2026-10-03', name: '개천절' },
    { date: '2026-10-05', name: '개천절 대체공휴일' },
    { date: '2026-10-09', name: '한글날' },
    { date: '2026-12-25', name: '기독탄신일' },
  ],
}

export interface HolidayCalendar {
  /** The holiday on `date`, if any (weekends are not listed). */
  holiday(date: IsoDate): Holiday | undefined
  /** Whether the year's public holidays are known (built in or added by the user). */
  covers(year: number): boolean
}

/**
 * Built-in years plus holidays the user added. Adding any holiday for a year
 * marks that year as covered: the user is taken to have entered all of it.
 */
export function createHolidayCalendar(extra: readonly Holiday[] = []): HolidayCalendar {
  const byDate = new Map<IsoDate, Holiday>()
  const years = new Set<number>(Object.keys(BUILT_IN_HOLIDAYS).map(Number))
  for (const list of Object.values(BUILT_IN_HOLIDAYS)) for (const h of list) byDate.set(h.date, h)
  for (const h of extra) {
    byDate.set(h.date, h)
    years.add(Number(h.date.slice(0, 4)))
  }
  return {
    // 근로자의 날 (5월 1일) is named in 국세기본법 제5조 itself, so it holds for every year.
    holiday: (date) => byDate.get(date) ?? (date.endsWith('-05-01') ? { date, name: '노동절(근로자의 날)' } : undefined),
    covers: (year) => years.has(year),
  }
}

export interface DeadlineAdjustment {
  /** The deadline after 국세기본법 제5조. */
  date: IsoDate
  /** Each day skipped and why, in order. */
  skipped: Array<{ date: IsoDate; reason: string }>
  /** Years crossed whose public holidays are not known. */
  uncoveredYears: number[]
}

/** Move a deadline past Saturdays, Sundays and public holidays (국세기본법 제5조). */
export function adjustDeadline(date: IsoDate, calendar: HolidayCalendar): DeadlineAdjustment {
  const skipped: DeadlineAdjustment['skipped'] = []
  const uncovered = new Set<number>()
  let current = date
  for (;;) {
    const year = Number(current.slice(0, 4))
    if (!calendar.covers(year)) uncovered.add(year)
    const day = weekday(current)
    const holiday = calendar.holiday(current)
    const reason = holiday ? holiday.name : day === 6 ? '토요일' : day === 0 ? '일요일' : null
    if (!reason) break
    skipped.push({ date: current, reason })
    current = addDays(current, 1)
  }
  return { date: current, skipped, uncoveredYears: [...uncovered].sort() }
}
