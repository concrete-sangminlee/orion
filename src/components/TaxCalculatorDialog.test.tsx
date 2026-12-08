/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import TaxCalculatorDialog, { EXTRA_HOLIDAYS_KEY, parseHolidayLines } from './TaxCalculatorDialog'

const api = { clipboardWriteText: vi.fn() }

beforeEach(() => {
  localStorage.clear()
  api.clipboardWriteText.mockReset().mockResolvedValue({ success: true })
  ;(window as unknown as { api: unknown }).api = api
})
afterEach(cleanup)

const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const tab = (name: string) => fireEvent.click(screen.getByRole('tab', { name }))
const calculate = () => fireEvent.click(screen.getByRole('button', { name: '계산' }))
const headline = () => screen.getByTestId('tax-headline').textContent
const resultText = () => screen.getByTestId('tax-result').textContent ?? ''

describe('TaxCalculatorDialog', () => {
  it('computes 종합소득세 with its basis and a disclaimer', () => {
    render(<TaxCalculatorDialog open onClose={() => {}} />)
    type('귀속연도', '2026')
    type('과세표준', '50,000,000')
    calculate()
    expect(headline()).toBe('6,240,000원')
    expect(resultText()).toContain('소득세법 제55조')
    expect(resultText()).toContain('전문가가 확인')
  })

  it('shows input errors instead of a result', () => {
    render(<TaxCalculatorDialog open onClose={() => {}} />)
    type('귀속연도', '2030')
    type('과세표준', '1000')
    calculate()
    expect(screen.queryByTestId('tax-result')).toBeNull()
    expect(screen.getByRole('alert').textContent).toContain('2030년 귀속 세율표는 등록되어 있지 않습니다')
  })

  it('computes 법인세 by the 사업연도 start', () => {
    render(<TaxCalculatorDialog open onClose={() => {}} />)
    tab('법인세')
    type('사업연도 개시일', '2026-01-01')
    type('과세표준', '500000000')
    calculate()
    expect(headline()).toBe('80,000,000원')
  })

  it('reduces a late-return penalty', () => {
    render(<TaxCalculatorDialog open onClose={() => {}} />)
    tab('신고 가산세')
    type('납부세액', '1000000')
    type('법정신고기한', '2026-05-31')
    type('신고일', '2026-06-30')
    calculate()
    expect(headline()).toBe('100,000원')
  })

  it('computes 납부지연가산세', () => {
    render(<TaxCalculatorDialog open onClose={() => {}} />)
    tab('납부지연가산세')
    type('미납부세액', '10000000')
    type('법정납부기한', '2026-05-31')
    type('납부일', '2026-06-30')
    calculate()
    expect(headline()).toBe('66,000원')
  })

  it('gives an appeal deadline moved past the election day', () => {
    render(<TaxCalculatorDialog open onClose={() => {}} />)
    tab('불복·경정 기한')
    type('기산일', '2026-03-05')
    calculate()
    expect(headline()).toBe('2026. 6. 4.(목)')
    expect(resultText()).toContain('제9회 전국동시지방선거')
  })

  it('uses holidays the user adds for years without a table, and keeps them', () => {
    render(<TaxCalculatorDialog open onClose={() => {}} />)
    tab('불복·경정 기한')
    fireEvent.change(screen.getByLabelText('불복 종류'), { target: { value: 'correction' } })
    type('기산일', '2022-02-08')
    calculate()
    // 2027. 2. 8.(월): no 2027 table yet
    expect(headline()).toBe('2027. 2. 8.(월)')
    expect(resultText()).toContain('2027년 공휴일 표가 없어')

    tab('공휴일')
    type('추가 공휴일', '2027-02-08 설날 연휴\n2027-02-09 설날 대체공휴일\n2027-13-01 잘못')
    expect(screen.getByRole('alert').textContent).toContain('2027-13-01 잘못')
    expect(localStorage.getItem(EXTRA_HOLIDAYS_KEY)).toContain('2027-02-09')

    tab('불복·경정 기한')
    fireEvent.change(screen.getByLabelText('불복 종류'), { target: { value: 'correction' } })
    type('기산일', '2022-02-08')
    calculate()
    expect(headline()).toBe('2027. 2. 10.(수)')
  })

  it('copies the result as a memo', async () => {
    render(<TaxCalculatorDialog open onClose={() => {}} />)
    tab('신고 기한')
    type('연도', '2025')
    calculate()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /메모로 복사/ }))
    })
    const text = api.clipboardWriteText.mock.calls[0][0] as string
    expect(text.startsWith('■ 2025년 귀속 종합소득세 확정신고 기한')).toBe(true)
    expect(text).toContain('기한: 2026. 6. 1.(월)')
    expect(text).toContain('근거: 소득세법 제70조 제1항')
    expect(screen.getByRole('button', { name: /복사됨/ })).toBeTruthy()
  })

  it('renders nothing when closed and closes from its button', () => {
    const onClose = vi.fn()
    const { container, rerender } = render(<TaxCalculatorDialog open={false} onClose={onClose} />)
    expect(container.innerHTML).toBe('')
    rerender(<TaxCalculatorDialog open onClose={onClose} />)
    fireEvent.click(screen.getByRole('button', { name: '닫기' }))
    expect(onClose).toHaveBeenCalled()
  })
})

describe('parseHolidayLines', () => {
  it('reads dates with optional names and reports the rest', () => {
    expect(parseHolidayLines('2027-02-08 설날\n\n 2027-09-15\nfoo')).toEqual({
      holidays: [{ date: '2027-02-08', name: '설날' }, { date: '2027-09-15', name: '공휴일' }],
      invalid: ['foo'],
    })
  })
})
