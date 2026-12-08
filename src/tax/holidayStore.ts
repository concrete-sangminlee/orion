/**
 * Holidays the user adds for years the built-in table does not cover. Kept
 * in localStorage (no client data); shared by the calculator and the drafts.
 */
import { parseIsoDate } from '@shared/tax/dates'
import type { Holiday } from '@shared/tax/holidays'

export const EXTRA_HOLIDAYS_KEY = 'orion.tax.extraHolidays'

/** Lines of `YYYY-MM-DD 이름`; invalid lines are reported, not dropped silently. */
export function parseHolidayLines(text: string): { holidays: Holiday[]; invalid: string[] } {
  const holidays: Holiday[] = []
  const invalid: string[] = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    const match = /^(\d{4}-\d{2}-\d{2})\s*(.*)$/.exec(line)
    try {
      if (!match) throw new Error()
      parseIsoDate(match[1])
      holidays.push({ date: match[1], name: match[2].trim() || '공휴일' })
    } catch {
      invalid.push(line)
    }
  }
  return { holidays, invalid }
}

export function loadHolidayText(): string {
  try {
    return localStorage.getItem(EXTRA_HOLIDAYS_KEY) ?? ''
  } catch {
    return ''
  }
}

export function saveHolidayText(text: string): void {
  try {
    localStorage.setItem(EXTRA_HOLIDAYS_KEY, text)
  } catch {
    // Storage unavailable: the holidays apply for this session only.
  }
}

export function loadExtraHolidays(): Holiday[] {
  return parseHolidayLines(loadHolidayText()).holidays
}
