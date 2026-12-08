import { describe, expect, it } from 'vitest'
import { createHolidayCalendar } from '../tax/holidays'
import { CaseFormatError, caseDeadlines, casePrivacy, dDay, newCaseId, normalizeCase, upcomingDeadlines, urgency, type TaxCase } from './model'

const calendar = createHolidayCalendar()

function makeCase(over: Partial<TaxCase> = {}): TaxCase {
  return normalizeCase({ id: 'c1', title: '가나상사 종소세 불복', client: '홍길동', events: [], ...over }, '2026-12-08T00:00:00.000Z').value
}

describe('normalizeCase', () => {
  it('keeps known fields, drops bad events and reports them', () => {
    const { value, dropped } = normalizeCase({
      id: 'c1', title: ' 사건 ', status: 'closed', aiPolicy: 'block', maskTerms: ['가나상사', 'x', '가나상사'], evil: 1,
      events: [{ kind: 'notice', date: '2026-11-05' }, { kind: 'nope', date: '2026-01-01' }, { kind: 'custom', date: '2026-12-31' }, { kind: 'custom', date: '2026-12-31', label: '소명자료' }],
    })
    expect(value).toMatchObject({ id: 'c1', title: '사건', status: 'closed', aiPolicy: 'block', maskTerms: ['가나상사'] })
    expect(value.events.map((e) => e.kind)).toEqual(['notice', 'custom'])
    expect(dropped).toHaveLength(2)
    expect('evil' in value).toBe(false)
  })

  it('refuses bad IDs and missing titles', () => {
    expect(() => normalizeCase({ id: '../x', title: 't' })).toThrow(CaseFormatError)
    expect(() => normalizeCase({ id: 'ok', title: '' })).toThrow('사건명')
    expect(() => normalizeCase('x')).toThrow(CaseFormatError)
  })

  it('makes IDs the format accepts', () => {
    const id = newCaseId(new Date('2026-12-08T00:00:00Z'), 0.5)
    expect(id).toMatch(/^2026-1208-[a-z0-9]{4}$/)
    expect(() => normalizeCase({ id, title: 't' })).not.toThrow()
  })
})

describe('case deadlines', () => {
  it('derives each deadline from its date, with 제5조', () => {
    const c = makeCase({ events: [
      { id: 'n', kind: 'notice', date: '2026-11-05' },
      { id: 'f', kind: 'filingDue', date: '2024-05-31' },
      { id: 'k', kind: 'knownDate', date: '2026-02-28' },
      { id: 'd', kind: 'objectionDecision', date: '2026-12-01' },
      { id: 'x', kind: 'custom', date: '2026-12-26', label: '소명자료 제출' },
    ] })
    expect(caseDeadlines(c, calendar).map((d) => [d.label, d.date])).toEqual([
      ['이의신청·심사·심판청구 기한', '2027-02-03'],
      ['경정청구 기한 (통상)', '2029-05-31'],
      ['후발적 경정청구 기한', '2026-06-01'],
      ['심사·심판청구 기한 (이의신청 결정 후)', '2027-03-01'],
      // 2026-12-26 is a Saturday.
      ['소명자료 제출', '2026-12-28'],
    ])
  })

  it('lists open cases\' deadlines soonest first, and grades urgency', () => {
    const open = makeCase({ id: 'a', title: 'A', events: [{ id: '1', kind: 'custom', date: '2026-12-10', label: '제출' }] })
    const closed = makeCase({ id: 'b', title: 'B', status: 'closed', events: [{ id: '1', kind: 'custom', date: '2026-12-09', label: '제출' }] })
    const later = makeCase({ id: 'c', title: 'C', events: [{ id: '1', kind: 'notice', date: '2026-11-05' }] })
    expect(upcomingDeadlines([later, closed, open], calendar).map((d) => d.caseTitle)).toEqual(['A', 'C'])
    expect([urgency('2026-12-07', '2026-12-08'), urgency('2026-12-08', '2026-12-08'), urgency('2026-12-15', '2026-12-08'), urgency('2027-01-07', '2026-12-08'), urgency('2027-03-01', '2026-12-08')])
      .toEqual(['overdue', 'today', 'week', 'month', 'later'])
    expect([dDay('2026-12-11', '2026-12-08'), dDay('2026-12-08', '2026-12-08'), dDay('2026-12-06', '2026-12-08')]).toEqual(['D-3', 'D-day', 'D+2'])
  })
})

describe('casePrivacy', () => {
  it('collects open cases\' terms and client names, and the strictest policy', () => {
    const p = casePrivacy([
      makeCase({ id: 'a', title: 'A', aiPolicy: 'mask', maskTerms: ['가나상사'] }),
      makeCase({ id: 'b', title: 'B', aiPolicy: 'block', client: '김철수' }),
      makeCase({ id: 'c', title: 'C', aiPolicy: 'block', status: 'closed', maskTerms: ['비밀'] }),
    ])
    expect(p.policy).toBe('block')
    expect(p.policyCase).toBe('B')
    expect(p.terms.sort()).toEqual(['가나상사', '김철수', '홍길동'].sort())
    expect(casePrivacy([])).toEqual({ policy: null, policyCase: null, terms: [] })
  })
})
