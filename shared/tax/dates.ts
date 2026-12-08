/**
 * Calendar dates (no time zone) and the deadline rules tax law relies on.
 *
 * Dates are ISO strings `YYYY-MM-DD`, compared and stepped in UTC so that the
 * machine's time zone and daylight saving never shift a day.
 */

export type IsoDate = string

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/

export function parseIsoDate(value: string): Date {
  const match = ISO.exec(value)
  if (!match) throw new RangeError(`날짜 형식이 아닙니다: ${value} (YYYY-MM-DD)`)
  const [, y, m, d] = match.map(Number)
  const date = new Date(Date.UTC(y, m - 1, d))
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    throw new RangeError(`없는 날짜입니다: ${value}`)
  }
  return date
}

export function toIsoDate(date: Date): IsoDate {
  return date.toISOString().slice(0, 10)
}

export function addDays(value: IsoDate, days: number): IsoDate {
  const date = parseIsoDate(value)
  date.setUTCDate(date.getUTCDate() + days)
  return toIsoDate(date)
}

/** Days from `from` to `to` (positive when `to` is later). */
export function daysBetween(from: IsoDate, to: IsoDate): number {
  return Math.round((parseIsoDate(to).getTime() - parseIsoDate(from).getTime()) / 86_400_000)
}

function lastDayOfMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate()
}

/**
 * The same day of the month `months` later, or the month's last day when it
 * has no such day (31 January + 1 month → 28/29 February).
 */
export function addMonths(value: IsoDate, months: number): IsoDate {
  const date = parseIsoDate(value)
  const total = date.getUTCMonth() + months
  const year = date.getUTCFullYear() + Math.floor(total / 12)
  const month = ((total % 12) + 12) % 12
  const day = Math.min(date.getUTCDate(), lastDayOfMonth(year, month))
  return toIsoDate(new Date(Date.UTC(year, month, day)))
}

export function addYears(value: IsoDate, years: number): IsoDate {
  return addMonths(value, years * 12)
}

export function endOfMonth(value: IsoDate): IsoDate {
  const date = parseIsoDate(value)
  return toIsoDate(new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), lastDayOfMonth(date.getUTCFullYear(), date.getUTCMonth()))))
}

/** 0 = Sunday … 6 = Saturday */
export function weekday(value: IsoDate): number {
  return parseIsoDate(value).getUTCDay()
}

export const WEEKDAY_LABELS = ['일', '월', '화', '수', '목', '금', '토'] as const

export function formatKoreanDate(value: IsoDate): string {
  const [y, m, d] = value.split('-').map(Number)
  return `${y}. ${m}. ${d}.(${WEEKDAY_LABELS[weekday(value)]})`
}

/**
 * Last day of a period that runs "from" an event, as 민법 제157조·제160조
 * count it (국세기본법 제4조 applies them to tax deadlines):
 *
 * - The event day itself is not counted; the period starts the next day.
 * - `n` days: ends on the event date plus `n`.
 * - `n` months or years: ends the day before the day in the last month that
 *   corresponds to the start day; if that month has no such day, on its
 *   last day. (So 2월 28일 + 1개월 → 3월 31일, but 1월 30일 + 1개월 → 2월 말일.)
 */
export function periodEnd(eventDate: IsoDate, amount: number, unit: 'days' | 'months' | 'years'): IsoDate {
  if (unit === 'days') return addDays(eventDate, amount)
  const months = unit === 'months' ? amount : amount * 12
  const start = parseIsoDate(addDays(eventDate, 1))
  const total = start.getUTCMonth() + months
  const year = start.getUTCFullYear() + Math.floor(total / 12)
  const month = ((total % 12) + 12) % 12
  const day = start.getUTCDate()
  if (day > lastDayOfMonth(year, month)) return toIsoDate(new Date(Date.UTC(year, month, lastDayOfMonth(year, month))))
  return addDays(toIsoDate(new Date(Date.UTC(year, month, day))), -1)
}
