import { describe, expect, it } from 'vitest'
import { articleLabel, citationLabel, findCitations, joParameter, lawNameAtEnd } from './citations'
import { LawApiError, articleUrl, isoDate, missingPart, paragraphNumber, parseArticle, parseSearch, pickLaw, searchUrl } from './api'

const cite = (text: string) => findCitations(text).map((c) => [c.law, c.article, c.branch, c.paragraph ?? null, c.item ?? null, c.subitem ?? null, c.text])

describe('findCitations', () => {
  it('reads law, article, 조의, 항, 호 and 목', () => {
    expect(cite('국세기본법 제45조의2 제1항 제1호에 따라')).toEqual([['국세기본법', 45, 2, 1, 1, null, '국세기본법 제45조의2 제1항 제1호']])
    expect(cite('법인세법 시행령 제92조의2 제2항 제1호 가목')).toEqual([['법인세법 시행령', 92, 2, 2, 1, '가', '법인세법 시행령 제92조의2 제2항 제1호 가목']])
  })

  it('takes the law name from the end of the preceding words', () => {
    expect(cite('이에 따른 소득세법 제55조')[0][0]).toBe('소득세법')
    expect(cite('조세특례제한법 시행령제106조')[0][0]).toBe('조세특례제한법 시행령')
  })

  it('knows the tax statutes whose names have spaces', () => {
    expect(cite('상속세 및 증여세법 제60조 제2항')[0][0]).toBe('상속세 및 증여세법')
    expect(cite('구 국제조세조정에 관한 법률 제8조')[0][0]).toBe('국제조세조정에 관한 법률')
    expect(cite('조세범 처벌법 제3조')[0][0]).toBe('조세범 처벌법')
    expect(lawNameAtEnd('가나다에 관한 법률 시행령')).toBe('가나다에 관한 법률 시행령')
  })

  it('reads 「」 names exactly', () => {
    expect(cite('「소득세법 시행령」 제10조')).toEqual([['소득세법 시행령', 10, 0, null, null, null, '「소득세법 시행령」 제10조']])
  })

  it('resolves 같은 법, 같은 영, 동법 시행령 to the law cited last', () => {
    expect(cite('소득세법 시행령 제10조, 같은 법 제55조').map((c) => c[0])).toEqual(['소득세법 시행령', '소득세법'])
    expect(cite('상속세 및 증여세법 제60조와 같은 영 제49조').map((c) => c[0])).toEqual(['상속세 및 증여세법', '상속세 및 증여세법 시행령'])
    expect(cite('법인세법 제55조, 동법 시행령 제92조').map((c) => c[0])).toEqual(['법인세법', '법인세법 시행령'])
    expect(cite('같은 법 제55조')[0][0]).toBeNull()
  })

  it('carries the law across a list, but not across a sentence', () => {
    expect(cite('국세기본법 제45조 및 제45조의2, 제46조').map((c) => c[0])).toEqual(['국세기본법', '국세기본법', '국세기본법'])
    expect(cite('국세기본법 제45조. 다음으로 제46조').map((c) => c[0])).toEqual(['국세기본법', null])
  })

  it('does not take ordinary words ending in 법 for laws', () => {
    expect(cite('그 방법 제2조')).toEqual([[null, 2, 0, null, null, null, '제2조']])
    expect(cite('세법 제5조')[0][0]).toBeNull()
  })

  it('formats labels and the API article parameter', () => {
    expect(articleLabel(45, 2)).toBe('제45조의2')
    expect(joParameter(45, 2)).toBe('004502')
    expect(joParameter(2)).toBe('000200')
    expect(citationLabel({ law: '국세기본법', article: 45, branch: 2, paragraph: 1, item: 3 })).toBe('국세기본법 제45조의2 제1항 제3호')
  })
})

// Shapes follow the open.law.go.kr guides (lsNwListGuide, lsNwInfoGuide).
const SEARCH = {
  LawSearch: {
    target: 'law', totalCnt: '2', page: '1',
    law: [
      { 법령일련번호: '270001', 현행연혁코드: '현행', 법령명한글: '국세기본법', 법령ID: '001586', 공포일자: '20251223', 시행일자: '20260101', 법령구분명: '법률', 소관부처명: '기획재정부' },
      { 법령일련번호: '270002', 현행연혁코드: '현행', 법령명한글: '국세기본법 시행령', 법령ID: '002389', 공포일자: '20260228', 시행일자: '20260301', 법령구분명: '대통령령', 소관부처명: '기획재정부' },
    ],
  },
}

const ARTICLE = {
  법령: {
    기본정보: { 법령ID: '001586', 법령명_한글: '국세기본법', 공포일자: '20251223', 시행일자: '20260101' },
    조문: {
      조문단위: [
        { 조문번호: '45', 조문여부: '전문', 조문내용: '제4장 과세' },
        {
          조문번호: '45', 조문가지번호: '2', 조문여부: '조문', 조문제목: '경정 등의 청구', 조문시행일자: '20260101',
          조문내용: '제45조의2(경정 등의 청구)',
          항: [
            { 항번호: '①', 항내용: '① 과세표준신고서를 법정신고기한까지 제출한 자는 … 청구할 수 있다.', 호: [
              { 호번호: '1.', 호내용: '1. 과세표준 및 세액이 세법에 따라 신고하여야 할 금액을 초과할 때' },
              { 호번호: '2.', 호내용: ['2. 결손금액 또는 환급세액이', '   미달할 때'], 목: { 목번호: '가.', 목내용: '가. 예시' } },
            ] },
            { 항번호: '②', 항내용: '② 후발적 사유 …' },
          ],
        },
      ],
    },
  },
}

describe('law API parsing', () => {
  it('builds request URLs', () => {
    expect(searchUrl('me', '국세기본법')).toBe('https://www.law.go.kr/DRF/lawSearch.do?OC=me&target=law&type=JSON&query=%EA%B5%AD%EC%84%B8%EA%B8%B0%EB%B3%B8%EB%B2%95&display=100')
    expect(articleUrl('me', '001586', 45, 2)).toContain('ID=001586&JO=004502')
  })

  it('parses search results, and a lone result given as an object', () => {
    expect(parseSearch(SEARCH).map((l) => [l.name, l.id, l.effective])).toEqual([['국세기본법', '001586', '2026-01-01'], ['국세기본법 시행령', '002389', '2026-03-01']])
    expect(parseSearch({ LawSearch: { totalCnt: '1', law: SEARCH.LawSearch.law[0] } })).toHaveLength(1)
    expect(parseSearch({ LawSearch: { totalCnt: '0' } })).toEqual([])
  })

  it('picks the exact law, ignoring spacing, preferring the version in force', () => {
    const results = parseSearch(SEARCH)
    expect(pickLaw(results, '국세기본법')?.id).toBe('001586')
    expect(pickLaw(results, '국세기본법시행령')?.id).toBe('002389')
    expect(pickLaw(results, '국세징수법')).toBeNull()
  })

  it('reports a refused key as an auth error', () => {
    const refused = { result: '사용자 정보 검증에 실패하였습니다.', msg: 'OPEN API 호출 시 사용자 검증을 위하여 정확한 서버장비의 IP주소 및 도메인주소를 등록해 주세요.' }
    expect(() => parseSearch(refused)).toThrow(LawApiError)
    try {
      parseSearch(refused)
    } catch (err) {
      expect((err as LawApiError).code).toBe('auth')
    }
  })

  it('parses one article with its 항, 호 and 목, skipping heading units', () => {
    const a = parseArticle(ARTICLE, 45, 2)
    expect([a.lawName, a.lawId, a.effective, a.title, a.articleEffective]).toEqual(['국세기본법', '001586', '2026-01-01', '경정 등의 청구', '2026-01-01'])
    expect(a.paragraphs.map((p) => p.number)).toEqual([1, 2])
    expect(a.paragraphs[0].items.map((i) => i.number)).toEqual([1, 2])
    expect(a.text.split('\n')).toEqual([
      '제45조의2(경정 등의 청구)',
      '① 과세표준신고서를 법정신고기한까지 제출한 자는 … 청구할 수 있다.',
      '  1. 과세표준 및 세액이 세법에 따라 신고하여야 할 금액을 초과할 때',
      '  2. 결손금액 또는 환급세액이',
      '  미달할 때',
      '    가. 예시',
      '② 후발적 사유 …',
    ])
    expect(a.url).toBe('https://www.law.go.kr/법령/%EA%B5%AD%EC%84%B8%EA%B8%B0%EB%B3%B8%EB%B2%95')
  })

  it('says when the article does not exist', () => {
    expect(() => parseArticle(ARTICLE, 45, 3)).toThrow('국세기본법에 제45조의3가 없습니다')
    expect(() => parseArticle({ Law: '일치하는 법령이 없습니다.' }, 1)).toThrow('일치하는 법령이 없습니다.')
  })

  it('checks that the cited 항, 호 and 목 exist', () => {
    const a = parseArticle(ARTICLE, 45, 2)
    expect(missingPart(a, { paragraph: 1, item: 2, subitem: '가' })).toBeNull()
    expect(missingPart(a, { paragraph: 3 })).toBe('제3항이 없습니다')
    expect(missingPart(a, { paragraph: 2, item: 1 })).toBe('제2항 제1호가 없습니다')
    expect(missingPart(a, { paragraph: 1, item: 2, subitem: '나' })).toBe('제2호 나목이 없습니다')
  })

  it('reads numbers and dates', () => {
    expect(['①', '⑩', '3', '1.', '가.'].map(paragraphNumber)).toEqual([1, 10, 3, 1, null])
    expect([isoDate('20260101'), isoDate(20251223), isoDate('')]).toEqual(['2026-01-01', '2025-12-23', ''])
  })
})
