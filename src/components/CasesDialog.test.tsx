/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizeCase, type TaxCase } from '@shared/cases/model'
import CasesDialog from './CasesDialog'

let stored: TaxCase[] = []
const api = {
  casesList: vi.fn(async () => ({ root: '/ws', errors: [], cases: stored })),
  casesSave: vi.fn(async (c: TaxCase) => {
    const value = normalizeCase(c).value
    stored = [...stored.filter((x) => x.id !== value.id), value]
    return { success: true, case: value }
  }),
  casesDelete: vi.fn(async (id: string) => {
    stored = stored.filter((x) => x.id !== id)
    return { success: true }
  }),
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-08T09:00:00'))
  stored = [normalizeCase({ id: 'a', title: '가나상사 불복', client: '홍길동', events: [{ id: 'n', kind: 'notice', date: '2026-09-10' }] }).value]
  ;(window as unknown as { api: unknown }).api = api
  api.casesSave.mockClear()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('CasesDialog', () => {
  it('lists the open cases\' deadlines with D-day', async () => {
    render(<CasesDialog open onClose={() => {}} />)
    const table = await screen.findByTestId('case-deadlines')
    // 2026-09-10 + 90일 = 2026-12-09 (수)
    expect(table.textContent).toContain('D-1')
    expect(table.textContent).toContain('2026. 12. 9.(수)')
    expect(table.textContent).toContain('이의신청·심사·심판청구 기한')
    expect(table.querySelector('[data-urgency]')?.getAttribute('data-urgency')).toBe('week')
  })

  it('creates a case with a custom deadline and an AI policy', async () => {
    render(<CasesDialog open onClose={() => {}} />)
    fireEvent.click(screen.getByRole('tab', { name: '사건' }))
    await waitFor(() => expect((screen.getByRole('button', { name: /새 사건/ }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: /새 사건/ }))
    fireEvent.change(screen.getByLabelText('사건명'), { target: { value: '세무조사 대응' } })
    fireEvent.change(screen.getByLabelText('AI 정책'), { target: { value: 'block' } })
    fireEvent.change(screen.getByLabelText('가림 단어'), { target: { value: '(주)다라\n서울 ○○구' } })
    fireEvent.click(screen.getByRole('button', { name: '날짜 추가' }))
    fireEvent.change(screen.getByLabelText('날짜 종류 1'), { target: { value: 'custom' } })
    fireEvent.change(screen.getByLabelText('날짜 1'), { target: { value: '2026-12-12' } })
    fireEvent.change(screen.getByLabelText('기한 이름 1'), { target: { value: '소명자료 제출' } })
    fireEvent.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(api.casesSave).toHaveBeenCalled())
    const saved = api.casesSave.mock.calls[0][0] as TaxCase
    expect(saved).toMatchObject({ title: '세무조사 대응', aiPolicy: 'block', maskTerms: ['(주)다라', '서울 ○○구'] })
    expect(saved.events[0]).toMatchObject({ kind: 'custom', date: '2026-12-12', label: '소명자료 제출' })
    // 2026-12-12 is a Saturday: the deadline moves to Monday.
    await waitFor(() => expect(screen.getByText('2026. 12. 14.(월)')).not.toBeNull())
  })

  it('shows save errors from the main process', async () => {
    api.casesSave.mockResolvedValueOnce({ success: false, error: '사건명을 입력하세요.' } as never)
    render(<CasesDialog open onClose={() => {}} />)
    fireEvent.click(screen.getByRole('tab', { name: '사건' }))
    fireEvent.click(await screen.findByRole('button', { name: /가나상사 불복/ }))
    fireEvent.click(screen.getByRole('button', { name: '저장' }))
    expect((await screen.findByRole('alert')).textContent).toContain('사건명을 입력하세요')
  })
})
