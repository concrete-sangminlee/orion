/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizeCase } from '@shared/cases/model'
import { useToastStore } from '@/store/toast'
import { checkDeadlines, dueSoon, reminderMessage } from './reminders'

const NOW = new Date('2026-12-08T09:00:00')
const taxCase = (id: string, title: string, date: string, label = '제출', status = 'open') =>
  normalizeCase({ id, title, status, events: [{ kind: 'custom', date, label }] }).value

const api = { casesList: vi.fn() }
beforeEach(() => {
  localStorage.clear()
  useToastStore.setState({ toasts: [], queuedToasts: [] })
  ;(window as unknown as { api: unknown }).api = api
})

describe('deadline reminders', () => {
  it('picks past, today and this week, and summarizes them', () => {
    const cases = [taxCase('a', 'A', '2026-12-07'), taxCase('b', 'B', '2026-12-08'), taxCase('c', 'C', '2026-12-15'), taxCase('d', 'D', '2026-12-31')]
    const deadlines = cases.flatMap((c) => c.events.map((e) => ({ caseId: c.id, caseTitle: c.title, eventId: e.id, label: e.label!, date: e.date, basis: [], warnings: [] })))
    const due = dueSoon(deadlines, '2026-12-08')
    expect(due.map((d) => d.caseTitle)).toEqual(['A', 'B', 'C'])
    expect(reminderMessage(due, '2026-12-08')).toBe('기한 임박 3건: A – 제출 D+1 / B – 제출 D-day / C – 제출 D-7')
  })

  it('shows one toast a day per workspace, as an error when something is overdue', async () => {
    api.casesList.mockResolvedValue({ root: '/ws', errors: [], cases: [taxCase('a', '가나상사', '2026-12-07', '소명자료'), taxCase('z', '종결', '2026-12-08', 'x', 'closed')] })
    await checkDeadlines(NOW)
    await checkDeadlines(NOW)
    const toasts = useToastStore.getState().toasts
    expect(toasts).toHaveLength(1)
    expect(toasts[0]).toMatchObject({ type: 'error', message: '기한 임박 1건: 가나상사 – 소명자료 D+1' })
    const opened = vi.fn()
    window.addEventListener('orion:cases', opened)
    toasts[0].action!.onClick()
    expect(opened).toHaveBeenCalled()
  })

  it('stays quiet without a workspace or anything due', async () => {
    api.casesList.mockResolvedValue({ root: null, errors: [], cases: [] })
    expect(await checkDeadlines(NOW)).toEqual([])
    api.casesList.mockResolvedValue({ root: '/ws', errors: [], cases: [taxCase('a', 'A', '2027-03-01')] })
    expect(await checkDeadlines(NOW)).toEqual([])
    expect(useToastStore.getState().toasts).toHaveLength(0)
  })
})
