import { describe, expect, it } from 'vitest'
import { createHolidayCalendar } from '../tax/holidays'
import { TaxInputError } from '../tax/calculators'
import { buildDraft, dispositionPurpose, documentDate, draftTemplate, numbered, parseMoney, visibleFields, withArticleTexts } from './templates'

const context = { calendar: createHolidayCalendar(), today: '2026-12-08' }

const person = { name: '홍길동', idNumber: '900101-1234568', address: '서울특별시 ○○구', phone: '010-0000-0000', agentName: '김세무', agentNo: '12345' }

describe('draft helpers', () => {
  it('formats document dates, money and paragraphs', () => {
    expect(documentDate('2026-03-01')).toBe('2026. 3. 1.')
    expect(parseMoney('12,345,000원', 'x')).toBe(12_345_000)
    expect(parseMoney('', 'x')).toBeNull()
    expect(() => parseMoney('12만', '세액')).toThrow(TaxInputError)
    expect(numbered('첫째\n\n둘째')).toBe('1. 첫째\n\n2. 둘째')
    expect(numbered('1. 이미\n\n2. 번호')).toBe('1. 이미\n\n2. 번호')
    expect(numbered('한 문단\n이어짐')).toBe('한 문단\n이어짐')
  })

  it('phrases the 청구 취지 for all or part of a disposition', () => {
    const base = { office: '강남세무서장', dispositionDate: '2026-03-10', period: '2024년 귀속', taxType: '종합소득세', amount: '12,345,000' }
    expect(dispositionPurpose(base, '청구인')).toBe('강남세무서장이 2026. 3. 10. 청구인에게 한 2024년 귀속 종합소득세 12,345,000원의 부과처분은 이를 취소한다.')
    expect(dispositionPurpose({ ...base, disputed: '5,000,000' }, '신청인')).toBe('강남세무서장이 2026. 3. 10. 신청인에게 한 2024년 귀속 종합소득세 12,345,000원의 부과처분 중 5,000,000원을 취소한다.')
    expect(() => dispositionPurpose({ ...base, disputed: '99,999,999' }, '청구인')).toThrow('다투는 세액이 고지세액보다 큽니다')
  })

  it('shows the date field that matches the claim type', () => {
    const t = draftTemplate('correctionClaim')
    expect(visibleFields(t, {}).map((f) => f.key)).toContain('filingDueDate')
    expect(visibleFields(t, {}).map((f) => f.key)).not.toContain('knownDate')
    expect(visibleFields(t, { claimType: '후발적 경정청구' }).map((f) => f.key)).toContain('knownDate')
  })
})

describe('경정청구서', () => {
  const values = {
    ...person, office: '강남세무서장', taxType: '종합소득세', period: '2023년 귀속', filingDueDate: '2024-05-31',
    originalBase: '80,000,000', claimedBase: '60,000,000', originalTax: '15,000,000', claimedTax: '9,000,000',
    reasons: '필요경비 누락\n\n인적공제 누락', attachments: '경비 증빙\n가족관계증명서',
  }

  it('computes the refund and the 5-year deadline after 제5조', () => {
    const draft = buildDraft('correctionClaim', values, context)
    expect(draft.markdown).toContain('경정하여 6,000,000원을 환급하여 주시기 바랍니다.')
    expect(draft.markdown).toContain('| 납부세액 | 15,000,000원 | 9,000,000원 | 6,000,000원 |')
    expect(draft.markdown).toContain('1. 필요경비 누락\n\n2. 인적공제 누락')
    expect(draft.markdown).toContain('**강남세무서장 귀하**')
    expect(draft.markdown).toContain('대리인  세무사 김세무 (등록번호 12345)')
    // 2024. 5. 31. + 5년 = 2029. 5. 31. (2029 holidays are not built in: the memo says so)
    expect(draft.deadline?.statutoryDate).toBe('2029-05-31')
    expect(draft.markdown).toContain('## 작성 메모 (제출 전 삭제)')
    expect(draft.provisions).toEqual(['국세기본법 제45조의2 제1항', '국세기본법 제45조의2 제3항'])
  })

  it('uses the 3-month deadline for a 후발적 claim, and flags an expired one', () => {
    const draft = buildDraft('correctionClaim', { ...values, claimType: '후발적 경정청구', knownDate: '2026-02-28' }, context)
    expect(draft.deadline?.statutoryDate).toBe('2026-05-31')
    expect(draft.deadline?.date).toBe('2026-06-01')
    expect(draft.markdown).toContain('기한이 지났습니다')
  })

  it('warns when the claim is not a reduction, and requires the amounts', () => {
    expect(buildDraft('correctionClaim', { ...values, claimedTax: '16,000,000' }, context).warnings[0]).toContain('수정신고')
    expect(() => buildDraft('correctionClaim', { ...values, originalTax: '' }, context)).toThrow(TaxInputError)
    expect(() => buildDraft('correctionClaim', { ...values, filingDueDate: '2024-02-30' }, context)).toThrow('올바른 날짜가 아닙니다')
  })

  it('keeps table cells intact when the user types a pipe', () => {
    expect(buildDraft('correctionClaim', { ...values, address: 'A | B' }, context).markdown).toContain('| 주소(사업장) | A \\| B |')
  })
})

describe('이의신청서·심판청구서', () => {
  const values = {
    ...person, office: '강남세무서장', dispositionDate: '2026-11-02', noticeDate: '2026-11-05', taxType: '종합소득세',
    period: '2024년 귀속', amount: '12,345,000', reasons: '사실관계를 오인한 처분입니다.',
  }

  it('drafts an 이의신청서 to the 처분청 with the 90-day deadline', () => {
    const draft = buildDraft('objection', values, context)
    expect(draft.markdown).toContain('# 이의신청서')
    expect(draft.markdown).toContain('## 신청 취지\n\n강남세무서장이 2026. 11. 2. 신청인에게 한')
    expect(draft.markdown).toContain('**강남세무서장 귀하**')
    expect(draft.deadline?.statutoryDate).toBe('2027-02-03')
    expect(draft.markdown).toContain('공휴일 표가 없어')
  })

  it('drafts a 심판청구서 to 조세심판원장, counting from the 이의신청 decision when given', () => {
    const direct = buildDraft('tribunal', values, context)
    expect(direct.markdown).toContain('**조세심판원장 귀하**')
    expect(direct.deadline?.statutoryDate).toBe('2027-02-03')
    const after = buildDraft('tribunal', { ...values, objectionDecisionDate: '2026-12-01' }, context)
    expect(after.deadline?.statutoryDate).toBe('2027-03-01')
    expect(after.deadline?.basis).toContain('국세기본법 제68조 제2항')
    expect(() => buildDraft('tribunal', { ...values, objectionDecisionDate: '2026-10-01' }, context)).toThrow('앞섭니다')
  })
})

describe('검토의견서', () => {
  it('numbers issues and lists the provisions, with the reliance notice', () => {
    const draft = buildDraft('opinion', {
      recipient: '○○ 주식회사', subject: '용역 공급의 과세 여부', author: '김세무 세무사',
      facts: '갑은 을에게 용역을 공급하였다.', issues: '과세 대상인지\n공급시기', law: '부가가치세법 제9조, 같은 법 시행령 제18조',
      analysis: '검토 내용', conclusion: '과세 대상입니다.',
    }, context)
    expect(draft.markdown).toContain('1. 과세 대상인지\n2. 공급시기')
    expect(draft.provisions).toEqual(['부가가치세법 제9조', '같은 법 시행령 제18조'])
    expect(draft.markdown).toContain('2026. 12. 8. 현재 시행 중인 법령')
  })
})

describe('withArticleTexts', () => {
  it('quotes the articles at the end of 관련 법령, before the next section', () => {
    const md = '# 문서\n\n## 관련 법령\n\n- 국세기본법 제66조\n\n## 증거서류\n\n1. 고지서\n'
    const out = withArticleTexts(md, [{ label: '국세기본법 제66조(이의신청)', text: '① 이의신청은 …\n② …', source: '국가법령정보센터, 시행 2026-01-01' }])
    expect(out).toBe('# 문서\n\n## 관련 법령\n\n- 국세기본법 제66조\n\n### 조문 원문\n\n**국세기본법 제66조(이의신청)**\n\n> ① 이의신청은 …\n> ②…'.replace('> ②…', '> ② …') + '\n> — 국가법령정보센터, 시행 2026-01-01\n\n## 증거서류\n\n1. 고지서\n')
  })
})
