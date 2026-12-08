/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LawArticle } from '@shared/law/api'
import LawLookupDialog, { articleAsText } from './LawLookupDialog'

const ARTICLE: LawArticle = {
  lawId: '001586', lawName: '국세기본법', effective: '2026-01-01', promulgated: '2025-12-23', article: 45, branch: 2,
  title: '경정 등의 청구', articleEffective: '', text: '제45조의2(경정 등의 청구)\n① 청구할 수 있다.',
  paragraphs: [{ number: 1, label: '①', text: '① 청구할 수 있다.', items: [] }],
  url: 'https://www.law.go.kr/법령/국세기본법',
}

const api = {
  lawGetKeyStatus: vi.fn(),
  lawSetKey: vi.fn(),
  lawArticle: vi.fn(),
  clipboardWriteText: vi.fn(),
  shellOpenExternal: vi.fn(),
}

beforeEach(() => {
  api.lawGetKeyStatus.mockReset().mockResolvedValue({ configured: true, encryptionAvailable: true })
  api.lawSetKey.mockReset().mockResolvedValue({ success: true, configured: true, persisted: true })
  api.lawArticle.mockReset().mockResolvedValue({ ok: true, value: ARTICLE, fetchedAt: '2026-12-08T00:00:00Z', stale: false })
  api.clipboardWriteText.mockReset().mockResolvedValue({ success: true })
  ;(window as unknown as { api: unknown }).api = api
})
afterEach(cleanup)

describe('LawLookupDialog', () => {
  it('looks up an article and shows it with its version', async () => {
    render(<LawLookupDialog open onClose={() => {}} />)
    fireEvent.change(screen.getByLabelText('조'), { target: { value: '45' } })
    fireEvent.change(screen.getByLabelText('가지번호'), { target: { value: '2' } })
    fireEvent.click(screen.getByRole('button', { name: '조회' }))
    const shown = await screen.findByTestId('law-article')
    expect(api.lawArticle).toHaveBeenCalledWith({ law: '국세기본법', article: 45, branch: 2 })
    expect(shown.textContent).toContain('국세기본법 제45조의2(경정 등의 청구)')
    expect(shown.textContent).toContain('현행 시행일 2026-01-01')
    fireEvent.click(screen.getByRole('button', { name: /인용문 복사/ }))
    await waitFor(() => expect(api.clipboardWriteText).toHaveBeenCalledWith(articleAsText(ARTICLE)))
    expect(articleAsText(ARTICLE).split('\n')[0]).toBe('국세기본법 제45조의2(경정 등의 청구) [시행 2026-01-01, 공포 2025-12-23]')
  })

  it('shows API errors, and a stale copy with a warning', async () => {
    api.lawArticle.mockResolvedValueOnce({ ok: false, error: '사용자 정보 검증에 실패하였습니다.', code: 'auth' })
    render(<LawLookupDialog open onClose={() => {}} />)
    fireEvent.change(screen.getByLabelText('조'), { target: { value: '1' } })
    fireEvent.click(screen.getByRole('button', { name: '조회' }))
    expect((await screen.findByRole('alert')).textContent).toContain('사용자 정보 검증')
    api.lawArticle.mockResolvedValueOnce({ ok: true, value: ARTICLE, fetchedAt: '2026-01-01T00:00:00Z', stale: true })
    fireEvent.click(screen.getByRole('button', { name: '조회' }))
    expect((await screen.findByRole('alert')).textContent).toContain('저장된 사본')
  })

  it('asks for the OC when none is set, and saves it', async () => {
    api.lawGetKeyStatus.mockResolvedValue({ configured: false, encryptionAvailable: true })
    render(<LawLookupDialog open onClose={() => {}} />)
    fireEvent.change(await screen.findByLabelText('OC'), { target: { value: 'myid' } })
    fireEvent.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(api.lawSetKey).toHaveBeenCalledWith('myid'))
  })

  it('opens on 인용 검증 with the given text and checks it', async () => {
    render(<LawLookupDialog open onClose={() => {}} initialText={'국세기본법 제45조의2 제1항, 같은 법 제45조의2 제5항'} />)
    expect(screen.getByRole('tab', { name: '인용 검증' }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: '인용 검증' }))
    const section = await screen.findByTestId('law-verify')
    expect(section.textContent).toContain('인용 2개: 조문 확인 1 · 항·호 없음 1')
    expect([...section.querySelectorAll('[data-status]')].map((n) => n.getAttribute('data-status'))).toEqual(['verified', 'missing-part'])
    expect(api.lawArticle).toHaveBeenCalledTimes(1)
  })
})
