import { describe, expect, it, vi } from 'vitest'
import type { LawArticle } from '@shared/law/api'
import { MAX_LOOKUPS, verifyCitations } from './verify'

const article = (lawName: string, n: number, branch = 0, paragraphs = 2): LawArticle => ({
  lawId: '1', lawName, effective: '2026-01-01', promulgated: '2025-12-23', article: n, branch, title: '', articleEffective: '',
  text: `제${n}조`, url: 'https://www.law.go.kr/법령/x',
  paragraphs: Array.from({ length: paragraphs }, (_, i) => ({ number: i + 1, label: '①②③'[i], text: '', items: [{ number: 1, label: '1.', text: '', subitems: [] }] })),
})

describe('verifyCitations', () => {
  it('classifies each citation and looks each article up once', async () => {
    const lookup = vi.fn(async ({ law, article: n, branch }: { law: string; article: number; branch: number }) =>
      law === '국세기본법' && n === 45
        ? { ok: true as const, value: article(law, n, branch), fetchedAt: '2026-12-08T00:00:00Z', stale: false }
        : { ok: false as const, error: `${law}에 제${n}조가 없습니다`, code: 'not-found' as const })
    const { results } = await verifyCitations(
      '국세기본법 제45조의2 제1항 제1호, 같은 법 제45조의2 제3항. 국세기본법 제999조. 그리고 제5조.',
      lookup,
    )
    expect(results.map((r) => [r.label, r.status])).toEqual([
      ['국세기본법 제45조의2 제1항 제1호', 'verified'],
      ['국세기본법 제45조의2 제3항', 'missing-part'],
      ['국세기본법 제999조', 'not-found'],
      ['(법령명 없음) 제5조', 'unknown-law'],
    ])
    expect(results[1].detail).toBe('국세기본법 제3항이 없습니다 (현행 기준)')
    expect(lookup).toHaveBeenCalledTimes(2)
  })

  it('reports network and key errors as lookup failures, not as wrong citations', async () => {
    const { results } = await verifyCitations('소득세법 제55조', async () => ({ ok: false, error: 'OC가 없습니다', code: 'no-key' }))
    expect(results[0]).toMatchObject({ status: 'error', detail: 'OC가 없습니다' })
  })

  it('bounds the number of lookups in one run', async () => {
    const text = Array.from({ length: MAX_LOOKUPS + 3 }, (_, i) => `소득세법 제${i + 1}조`).join(', ')
    const lookup = vi.fn(async ({ law, article: n }: { law: string; article: number }) => ({ ok: true as const, value: article(law, n), fetchedAt: '', stale: false }))
    const { results, skipped } = await verifyCitations(text, lookup)
    expect(lookup).toHaveBeenCalledTimes(MAX_LOOKUPS)
    expect(skipped).toBe(3)
    expect(results.filter((r) => r.status === 'error')).toHaveLength(3)
  })
})
