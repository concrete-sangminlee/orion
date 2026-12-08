/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import PrivacySettingsPanel, { formatCounts } from './PrivacySettingsPanel'
import { PII_KINDS } from '@shared/pii'
import type { PrivacySettings } from '@shared/privacy'

let stored: PrivacySettings
const api = {
  privacyGetSettings: vi.fn(),
  privacySetSettings: vi.fn(),
  privacyRecentTransmissions: vi.fn(),
  privacyPreview: vi.fn(),
}

async function renderPanel() {
  await act(async () => {
    render(<PrivacySettingsPanel />)
  })
}

beforeEach(() => {
  stored = { cloudAi: 'mask', kinds: PII_KINDS.filter((k) => k !== 'custom'), customTerms: [] }
  Object.values(api).forEach((fn) => fn.mockReset())
  api.privacyGetSettings.mockImplementation(async () => stored)
  api.privacySetSettings.mockImplementation(async (next: PrivacySettings) => {
    stored = { ...next, customTerms: next.customTerms.map((t) => t.trim()).filter((t) => t.length >= 2) }
    return stored
  })
  api.privacyRecentTransmissions.mockResolvedValue([])
  api.privacyPreview.mockResolvedValue({ text: '[주민등록번호-1]', counts: { rrn: 1 } })
  ;(window as unknown as { api: unknown }).api = api
})

afterEach(cleanup)

describe('PrivacySettingsPanel', () => {
  it('shows the stored policy and saves a new one in the main process', async () => {
    await renderPanel()
    expect((screen.getByRole('radio', { name: /가린 뒤 전송/ }) as HTMLInputElement).checked).toBe(true)
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: /차단/ }))
    })
    expect(api.privacySetSettings).toHaveBeenCalledWith(expect.objectContaining({ cloudAi: 'block' }))
    expect((screen.getByRole('radio', { name: /차단/ }) as HTMLInputElement).checked).toBe(true)
    // Masking options only matter when masking.
    expect(screen.queryByRole('checkbox', { name: '주민등록번호' })).toBeNull()
  })

  it('turns a kind off and saves the client names line by line', async () => {
    await renderPanel()
    await act(async () => {
      fireEvent.click(screen.getByRole('checkbox', { name: '이메일' }))
    })
    expect(stored.kinds).not.toContain('email')

    fireEvent.change(screen.getByLabelText('항상 가릴 단어'), { target: { value: '홍길동\n 오리온상사 \nx' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '단어 목록 저장' }))
    })
    expect(stored.customTerms).toEqual(['홍길동', '오리온상사'])
    expect((screen.getByLabelText('항상 가릴 단어') as HTMLTextAreaElement).value).toBe('홍길동\n오리온상사')
  })

  it('previews masking locally', async () => {
    await renderPanel()
    fireEvent.change(screen.getByLabelText('미리보기 입력'), { target: { value: '900101-1234568' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '가림 결과 보기' }))
    })
    expect(api.privacyPreview).toHaveBeenCalledWith('900101-1234568')
    expect(screen.getByTestId('privacy-preview').textContent).toContain('[주민등록번호-1]')
    expect(screen.getByTestId('privacy-preview').textContent).toContain('주민등록번호 1')
  })

  it('lists transmissions without content', async () => {
    api.privacyRecentTransmissions.mockResolvedValue([
      { at: '2026-12-08T10:00:00.000Z', feature: 'chat', provider: 'anthropic', model: 'claude-opus-5-5', policy: 'mask', outcome: 'sent', chars: 1234, masked: { rrn: 2 } },
      { at: '2026-12-08T10:01:00.000Z', feature: 'inline-edit', provider: 'anthropic', model: 'claude-opus-5-5', policy: 'block', outcome: 'blocked', chars: 0, masked: {} },
    ])
    await renderPanel()
    const log = screen.getByTestId('privacy-log')
    expect(log.textContent).toContain('가려서 전송')
    expect(log.textContent).toContain('주민등록번호 2')
    expect(log.textContent).toContain('차단')
    expect(log.textContent).toContain('1,234')
  })
})

describe('formatCounts', () => {
  it('names each masked kind in Korean', () => {
    expect(formatCounts({ rrn: 2, email: 1 })).toBe('주민등록번호 2, 이메일 1')
    expect(formatCounts({})).toBe('없음')
  })
})
