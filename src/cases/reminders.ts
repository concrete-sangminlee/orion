/**
 * Deadline reminders: when a workspace with cases is open, a toast lists the
 * open cases' deadlines that are past, today, or within a week. Shown once a
 * day per workspace, and again when the workspace changes; checked again
 * every few hours while the app stays open.
 */
import { dDay, upcomingDeadlines, urgency, type CaseDeadline } from '@shared/cases/model'
import { toIsoDate } from '@shared/tax/dates'
import { createHolidayCalendar } from '@shared/tax/holidays'
import { useFileStore } from '@/store/files'
import { useToastStore } from '@/store/toast'
import { loadExtraHolidays } from '@/tax/holidayStore'

export const REMINDED_KEY = 'orion.cases.remindedOn'
export const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000

/** The deadlines worth interrupting for: past, today, or within 7 days. */
export function dueSoon(deadlines: readonly CaseDeadline[], today: string): CaseDeadline[] {
  return deadlines.filter((d) => ['overdue', 'today', 'week'].includes(urgency(d.date, today)))
}

export function reminderMessage(due: readonly CaseDeadline[], today: string): string {
  const shown = due.slice(0, 3).map((d) => `${d.caseTitle} – ${d.label} ${dDay(d.date, today)}`)
  return `기한 임박 ${due.length}건: ${shown.join(' / ')}${due.length > 3 ? ` 외 ${due.length - 3}건` : ''}`
}

function alreadyReminded(key: string): boolean {
  try {
    return localStorage.getItem(REMINDED_KEY) === key
  } catch {
    return false
  }
}

function markReminded(key: string): void {
  try {
    localStorage.setItem(REMINDED_KEY, key)
  } catch {
    // Without storage the reminder may repeat; better than missing one.
  }
}

export async function checkDeadlines(now = new Date()): Promise<CaseDeadline[]> {
  const result = await window.api.casesList()
  if (!result.root || !result.cases.length) return []
  const today = toIsoDate(now)
  const due = dueSoon(upcomingDeadlines(result.cases, createHolidayCalendar(loadExtraHolidays())), today)
  const key = `${result.root}|${today}|${due.length}`
  if (!due.length || alreadyReminded(key)) return due
  markReminded(key)
  useToastStore.getState().addToast({
    type: due.some((d) => urgency(d.date, today) === 'overdue') ? 'error' : 'warning',
    message: reminderMessage(due, today),
    duration: 15_000,
    action: { label: '사건·기한 열기', onClick: () => window.dispatchEvent(new CustomEvent('orion:cases')) },
  })
  return due
}

/** Check now, when the workspace changes, and every few hours. Returns the unsubscribe. */
export function startDeadlineReminders(): () => void {
  const run = () => void checkDeadlines().catch(() => {})
  const first = setTimeout(run, 2_000)
  const timer = setInterval(run, CHECK_INTERVAL_MS)
  let root = useFileStore.getState().rootPath
  const unsubscribe = useFileStore.subscribe((state) => {
    if (state.rootPath !== root) {
      root = state.rootPath
      if (root) setTimeout(run, 1_000)
    }
  })
  return () => {
    clearTimeout(first)
    clearInterval(timer)
    unsubscribe()
  }
}
