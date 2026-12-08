/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useEditorStore } from '@/store/editor'
import DraftDialog from './DraftDialog'

const api = { lawGetKeyStatus: vi.fn(), lawArticle: vi.fn() }

beforeEach(() => {
  localStorage.clear()
  api.lawGetKeyStatus.mockReset().mockResolvedValue({ configured: false, encryptionAvailable: true })
  api.lawArticle.mockReset()
  ;(window as unknown as { api: unknown }).api = api
  useEditorStore.setState({ openFiles: [], activeFilePath: null })
})
afterEach(cleanup)

const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

function fillObjection() {
  fireEvent.click(screen.getByRole('tab', { name: '이의신청서' }))
  type('신청인 성명(상호)', '홍길동')
  type('처분청', '강남세무서장')
  type('처분일 (고지서 발부일)', '2026-11-02')
  type('처분 통지를 받은 날', '2026-11-05')
  type('귀속연도·과세기간', '2024년 귀속')
  type('고지세액 (원)', '12,345,000')
  type('신청 이유', '사실관계를 오인한 처분입니다.')
}

describe('DraftDialog', () => {
  it('opens the draft in a new Markdown tab and closes', async () => {
    const onClose = vi.fn()
    render(<DraftDialog open onClose={onClose} />)
    fillObjection()
    fireEvent.click(screen.getByRole('button', { name: '초안 만들기' }))
    await waitFor(() => expect(useEditorStore.getState().openFiles).toHaveLength(1))
    const tab = useEditorStore.getState().openFiles[0]
    expect(tab.name).toBe('이의신청서 - 홍길동.md')
    expect(tab.language).toBe('markdown')
    expect(tab.content).toContain('강남세무서장이 2026. 11. 2. 신청인에게 한 2024년 귀속 종합소득세 12,345,000원의 부과처분은 이를 취소한다.')
    expect(onClose).toHaveBeenCalled()
  })

  it('shows what is missing instead of a draft', async () => {
    render(<DraftDialog open onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: '초안 만들기' }))
    expect((await screen.findByRole('alert')).textContent).toContain('입력하세요')
    expect(useEditorStore.getState().openFiles).toHaveLength(0)
  })

  it('switches the date field with the claim type', () => {
    render(<DraftDialog open onClose={() => {}} />)
    expect(screen.queryByLabelText('법정신고기한')).not.toBeNull()
    fireEvent.change(screen.getByLabelText('청구 유형'), { target: { value: '후발적 경정청구' } })
    expect(screen.queryByLabelText('법정신고기한')).toBeNull()
    expect(screen.queryByLabelText('후발적 사유가 생긴 것을 안 날')).not.toBeNull()
  })

  it('quotes the cited articles when the OC is set, and lists lookups that failed', async () => {
    api.lawGetKeyStatus.mockResolvedValue({ configured: true, encryptionAvailable: true })
    api.lawArticle.mockImplementation(async ({ article }: { article: number }) => article === 66
      ? { ok: true, stale: false, fetchedAt: '', value: { lawName: '국세기본법', article: 66, branch: 0, title: '이의신청', effective: '2026-01-01', text: '제66조(이의신청)\n① 이의신청은 …' } }
      : { ok: false, code: 'network', error: '연결 실패' })
    render(<DraftDialog open onClose={() => {}} />)
    fillObjection()
    const box = await screen.findByRole('checkbox')
    await waitFor(() => expect((box as HTMLInputElement).disabled).toBe(false))
    fireEvent.click(box)
    fireEvent.click(screen.getByRole('button', { name: '초안 만들기' }))
    await waitFor(() => expect(useEditorStore.getState().openFiles).toHaveLength(1))
    const content = useEditorStore.getState().openFiles[0].content
    expect(content).toContain('**국세기본법 제66조(이의신청)**\n\n> 제66조(이의신청)\n> ① 이의신청은 …\n> — 국가법령정보센터, 현행 시행 2026-01-01')
    expect(content).toContain('조문 원문을 가져오지 못한 인용: 국세기본법 제61조: 연결 실패')
  })
})
