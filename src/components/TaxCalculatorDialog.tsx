/**
 * 세무 계산기: income and corporate tax, penalties, and filing and appeal
 * deadlines, each with its legal basis. Everything runs locally from the
 * tables in shared/tax; nothing is sent anywhere.
 */
import { useMemo, useState } from 'react'
import { Calculator, Copy, X } from 'lucide-react'
import {
  TaxInputError, corporateTax, incomeTax, latePaymentPenalty, reportPenalty, resultAsText,
  type CalcLine,
} from '@shared/tax/calculators'
import {
  APPEAL_LABELS, VAT_PERIOD_LABELS, appealDeadline, corporateTaxFilingDeadline, correctionClaimDeadline,
  incomeTaxFilingDeadline, subsequentClaimDeadline, vatFilingDeadline, type AppealKind, type VatPeriod,
} from '@shared/tax/deadlines'
import { createHolidayCalendar, type Holiday } from '@shared/tax/holidays'
import { parseIsoDate } from '@shared/tax/dates'

interface Props {
  open: boolean
  onClose: () => void
}

type Tab = 'income' | 'corporate' | 'report' | 'late' | 'appeal' | 'filing' | 'holidays'

const TABS: { id: Tab; label: string }[] = [
  { id: 'income', label: '종합소득세' },
  { id: 'corporate', label: '법인세' },
  { id: 'report', label: '신고 가산세' },
  { id: 'late', label: '납부지연가산세' },
  { id: 'appeal', label: '불복·경정 기한' },
  { id: 'filing', label: '신고 기한' },
  { id: 'holidays', label: '공휴일' },
]

export const EXTRA_HOLIDAYS_KEY = 'orion.tax.extraHolidays'

/** Lines of `YYYY-MM-DD 이름`; invalid lines are reported, not dropped silently. */
export function parseHolidayLines(text: string): { holidays: Holiday[]; invalid: string[] } {
  const holidays: Holiday[] = []
  const invalid: string[] = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    const match = /^(\d{4}-\d{2}-\d{2})\s*(.*)$/.exec(line)
    try {
      if (!match) throw new Error()
      parseIsoDate(match[1])
      holidays.push({ date: match[1], name: match[2].trim() || '공휴일' })
    } catch {
      invalid.push(line)
    }
  }
  return { holidays, invalid }
}

function loadHolidayText(): string {
  try {
    return localStorage.getItem(EXTRA_HOLIDAYS_KEY) ?? ''
  } catch {
    return ''
  }
}

const toNumber = (value: string) => Number(value.replace(/[,\s원]/g, ''))

interface Shown {
  title: string
  headline: string
  lines: CalcLine[]
  basis: string[]
  warnings: string[]
}

const input: React.CSSProperties = {
  padding: '6px 8px', background: 'var(--bg-primary)', border: '1px solid var(--border)', borderRadius: 6,
  outline: 'none', fontSize: 13, color: 'var(--text-primary)', minWidth: 0,
}
const button: React.CSSProperties = {
  padding: '6px 14px', fontSize: 12, borderRadius: 6, border: '1px solid var(--border)',
  background: 'var(--accent-blue, #388bfd)', color: '#fff', cursor: 'pointer',
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--text-secondary, var(--text-muted))' }}>
      {label}
      {children}
    </label>
  )
}

export default function TaxCalculatorDialog({ open, onClose }: Props) {
  const [tab, setTab] = useState<Tab>('income')
  const [shown, setShown] = useState<Shown | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [holidayText, setHolidayText] = useState(loadHolidayText)
  const parsedHolidays = useMemo(() => parseHolidayLines(holidayText), [holidayText])
  const calendar = useMemo(() => createHolidayCalendar(parsedHolidays.holidays), [parsedHolidays])

  // Form state, one field each, kept across tabs.
  const [year, setYear] = useState('2025')
  const [taxBase, setTaxBase] = useState('')
  const [fyStart, setFyStart] = useState('2026-01-01')
  const [months, setMonths] = useState('12')
  const [penaltyKind, setPenaltyKind] = useState<'nonFiling' | 'underReporting'>('nonFiling')
  const [penaltyBase, setPenaltyBase] = useState('')
  const [fraudulent, setFraudulent] = useState(false)
  const [dueDate, setDueDate] = useState('')
  const [lateDate, setLateDate] = useState('')
  const [unpaid, setUnpaid] = useState('')
  const [paymentDate, setPaymentDate] = useState('')
  const [appealKind, setAppealKind] = useState<AppealKind | 'correction' | 'subsequent'>('tribunal')
  const [noticeDate, setNoticeDate] = useState('')
  const [decisionDate, setDecisionDate] = useState('')
  const [filingKind, setFilingKind] = useState<'income' | 'corporate' | VatPeriod>('income')
  const [sincerity, setSincerity] = useState(false)
  const [fyEnd, setFyEnd] = useState('2025-12-31')

  if (!open) return null

  const run = (compute: () => Shown) => {
    setCopied(false)
    try {
      setShown(compute())
      setError(null)
    } catch (err) {
      setShown(null)
      setError(err instanceof TaxInputError || err instanceof RangeError ? err.message : `계산할 수 없습니다: ${String(err)}`)
    }
  }

  const money = (result: { title: string; amount: number; lines: CalcLine[]; basis: string[]; warnings: string[] }): Shown => ({
    ...result, headline: `${result.amount.toLocaleString('ko-KR')}원`,
  })
  const deadline = (result: { title: string; date: string; lines: CalcLine[]; basis: string[]; warnings: string[] }): Shown => ({
    ...result, headline: result.lines.at(-1)?.value ?? result.date,
  })

  const calculate = () => {
    switch (tab) {
      case 'income':
        return run(() => money(incomeTax({ year: Number(year), taxBase: toNumber(taxBase) })))
      case 'corporate':
        return run(() => money(corporateTax({ fiscalYearStart: fyStart, taxBase: toNumber(taxBase), months: Number(months) })))
      case 'report':
        return run(() => money(reportPenalty({
          kind: penaltyKind, taxAmount: toNumber(penaltyBase), fraudulent,
          dueDate: dueDate || undefined, lateFilingDate: lateDate || undefined,
        })))
      case 'late':
        return run(() => money(latePaymentPenalty({ unpaidTax: toNumber(unpaid), dueDate, paymentDate })))
      case 'appeal':
        return run(() => {
          if (appealKind === 'correction') return deadline(correctionClaimDeadline({ filingDueDate: noticeDate }, calendar))
          if (appealKind === 'subsequent') return deadline(subsequentClaimDeadline({ knownDate: noticeDate }, calendar))
          return deadline(appealDeadline({ kind: appealKind, noticeDate, objectionDecisionDate: decisionDate || undefined }, calendar))
        })
      case 'filing':
        return run(() => {
          if (filingKind === 'income') return deadline(incomeTaxFilingDeadline({ year: Number(year), sincerityConfirmation: sincerity }, calendar))
          if (filingKind === 'corporate') return deadline(corporateTaxFilingDeadline({ fiscalYearEnd: fyEnd, sincerityConfirmation: sincerity }, calendar))
          return deadline(vatFilingDeadline({ year: Number(year), period: filingKind }, calendar))
        })
      default:
        return undefined
    }
  }

  const copy = async () => {
    if (!shown) return
    const result = await window.api.clipboardWriteText(resultAsText(shown))
    setCopied(Boolean(result?.success))
  }

  const saveHolidays = (text: string) => {
    setHolidayText(text)
    try {
      localStorage.setItem(EXTRA_HOLIDAYS_KEY, text)
    } catch {
      // Storage unavailable: the list still applies for this session.
    }
  }

  const appealLabel = appealKind === 'correction' ? '법정신고기한' : appealKind === 'subsequent' ? '사유 발생을 안 날' : '처분 통지를 받은 날'

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="세무 계산기"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}
    >
      <div style={{ width: 'min(760px, 94vw)', maxHeight: '88vh', display: 'flex', flexDirection: 'column', background: 'var(--bg-secondary)', border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 16px', borderBottom: '1px solid var(--border)' }}>
          <Calculator size={16} />
          <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)', flex: 1 }}>세무 계산기</div>
          <button type="button" aria-label="닫기" onClick={onClose} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}><X size={16} /></button>
        </div>

        <div role="tablist" style={{ display: 'flex', gap: 2, padding: '8px 12px 0', borderBottom: '1px solid var(--border)', flexWrap: 'wrap' }}>
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              type="button"
              aria-selected={tab === t.id}
              onClick={() => { setTab(t.id); setShown(null); setError(null) }}
              style={{
                padding: '6px 10px', fontSize: 12, border: 'none', borderBottom: `2px solid ${tab === t.id ? 'var(--accent-blue, #388bfd)' : 'transparent'}`,
                background: 'none', color: tab === t.id ? 'var(--text-primary)' : 'var(--text-muted)', cursor: 'pointer',
              }}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div style={{ padding: 16, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 10 }}>
            {tab === 'income' && (<>
              <Field label="귀속연도"><input aria-label="귀속연도" style={input} value={year} onChange={(e) => setYear(e.target.value)} inputMode="numeric" /></Field>
              <Field label="과세표준 (원)"><input aria-label="과세표준" style={input} value={taxBase} onChange={(e) => setTaxBase(e.target.value)} inputMode="numeric" placeholder="50,000,000" /></Field>
            </>)}
            {tab === 'corporate' && (<>
              <Field label="사업연도 개시일"><input aria-label="사업연도 개시일" type="date" style={input} value={fyStart} onChange={(e) => setFyStart(e.target.value)} /></Field>
              <Field label="사업연도 월수"><input aria-label="사업연도 월수" style={input} value={months} onChange={(e) => setMonths(e.target.value)} inputMode="numeric" /></Field>
              <Field label="과세표준 (원)"><input aria-label="과세표준" style={input} value={taxBase} onChange={(e) => setTaxBase(e.target.value)} inputMode="numeric" /></Field>
            </>)}
            {tab === 'report' && (<>
              <Field label="종류">
                <select aria-label="가산세 종류" style={input} value={penaltyKind} onChange={(e) => setPenaltyKind(e.target.value as typeof penaltyKind)}>
                  <option value="nonFiling">무신고가산세</option>
                  <option value="underReporting">과소신고가산세</option>
                </select>
              </Field>
              <Field label={penaltyKind === 'nonFiling' ? '무신고납부세액 (원)' : '과소신고납부세액 (원)'}><input aria-label="납부세액" style={input} value={penaltyBase} onChange={(e) => setPenaltyBase(e.target.value)} inputMode="numeric" /></Field>
              <Field label="법정신고기한 (감면 계산 시)"><input aria-label="법정신고기한" type="date" style={input} value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></Field>
              <Field label={penaltyKind === 'nonFiling' ? '기한후신고일' : '수정신고일'}><input aria-label="신고일" type="date" style={input} value={lateDate} onChange={(e) => setLateDate(e.target.value)} /></Field>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, color: 'var(--text-primary)' }}>
                <input type="checkbox" checked={fraudulent} onChange={(e) => setFraudulent(e.target.checked)} /> 부정행위
              </label>
            </>)}
            {tab === 'late' && (<>
              <Field label="미납부세액 (원)"><input aria-label="미납부세액" style={input} value={unpaid} onChange={(e) => setUnpaid(e.target.value)} inputMode="numeric" /></Field>
              <Field label="법정납부기한"><input aria-label="법정납부기한" type="date" style={input} value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></Field>
              <Field label="납부일"><input aria-label="납부일" type="date" style={input} value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} /></Field>
            </>)}
            {tab === 'appeal' && (<>
              <Field label="종류">
                <select aria-label="불복 종류" style={input} value={appealKind} onChange={(e) => setAppealKind(e.target.value as typeof appealKind)}>
                  {(Object.entries(APPEAL_LABELS) as Array<[AppealKind, string]>).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                  <option value="correction">경정청구 (통상, 5년)</option>
                  <option value="subsequent">후발적 경정청구 (3개월)</option>
                </select>
              </Field>
              <Field label={appealLabel}><input aria-label="기산일" type="date" style={input} value={noticeDate} onChange={(e) => setNoticeDate(e.target.value)} /></Field>
              {(appealKind === 'review' || appealKind === 'tribunal') && (
                <Field label="이의신청 결정 통지일 (거친 경우)"><input aria-label="이의신청 결정 통지일" type="date" style={input} value={decisionDate} onChange={(e) => setDecisionDate(e.target.value)} /></Field>
              )}
            </>)}
            {tab === 'filing' && (<>
              <Field label="세목">
                <select aria-label="세목" style={input} value={filingKind} onChange={(e) => setFilingKind(e.target.value as typeof filingKind)}>
                  <option value="income">종합소득세 확정신고</option>
                  <option value="corporate">법인세</option>
                  {(Object.entries(VAT_PERIOD_LABELS) as Array<[VatPeriod, string]>).map(([k, label]) => <option key={k} value={k}>부가가치세 {label}</option>)}
                </select>
              </Field>
              {filingKind === 'corporate'
                ? <Field label="사업연도 종료일"><input aria-label="사업연도 종료일" type="date" style={input} value={fyEnd} onChange={(e) => setFyEnd(e.target.value)} /></Field>
                : <Field label={filingKind === 'income' ? '귀속연도' : '과세연도'}><input aria-label="연도" style={input} value={year} onChange={(e) => setYear(e.target.value)} inputMode="numeric" /></Field>}
              {(filingKind === 'income' || filingKind === 'corporate') && (
                <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, color: 'var(--text-primary)' }}>
                  <input type="checkbox" checked={sincerity} onChange={(e) => setSincerity(e.target.checked)} /> 성실신고확인 대상
                </label>
              )}
            </>)}
          </div>

          {tab === 'holidays' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <p style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.5, margin: 0 }}>
                2025·2026년 공휴일은 내장되어 있습니다. 다른 해의 기한을 계산하려면 그해 공휴일(설·추석·대체공휴일·선거일 등)을 한 줄에 하나씩 <code>YYYY-MM-DD 이름</code>으로 입력하세요. 한 해의 공휴일을 하나라도 입력하면 그해 전체를 입력한 것으로 봅니다.
              </p>
              <textarea aria-label="추가 공휴일" rows={8} style={{ ...input, fontFamily: 'var(--font-mono, monospace)' }} value={holidayText} onChange={(e) => saveHolidays(e.target.value)} placeholder={'2027-02-06 설날 연휴\n2027-02-08 설날 연휴\n2027-02-09 설날 대체공휴일'} />
              {parsedHolidays.invalid.length > 0 && (
                <p role="alert" style={{ fontSize: 12, color: 'var(--accent-orange, #d29922)', margin: 0 }}>인식하지 못한 줄: {parsedHolidays.invalid.join(', ')}</p>
              )}
            </div>
          ) : (
            <div><button type="button" style={button} onClick={calculate}>계산</button></div>
          )}

          {error && <p role="alert" style={{ fontSize: 12, color: 'var(--accent-red, #f85149)', margin: 0 }}>{error}</p>}

          {shown && (
            <section data-testid="tax-result" style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                <div style={{ fontSize: 12, color: 'var(--text-muted)', flex: 1 }}>{shown.title}</div>
                <button type="button" onClick={() => void copy()} style={{ ...button, background: 'var(--bg-tertiary)', color: 'var(--text-primary)', display: 'flex', gap: 4, alignItems: 'center' }}>
                  <Copy size={12} /> {copied ? '복사됨' : '메모로 복사'}
                </button>
              </div>
              <div data-testid="tax-headline" style={{ fontSize: 20, fontWeight: 600, color: 'var(--text-primary)' }}>{shown.headline}</div>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, color: 'var(--text-primary)' }}>
                <tbody>
                  {shown.lines.map((line, i) => (
                    <tr key={i} style={{ borderTop: '1px solid var(--border)' }}>
                      <td style={{ padding: '4px 0' }}>{line.label}</td>
                      <td style={{ padding: '4px 0', textAlign: 'right', whiteSpace: 'nowrap' }}>{line.value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>근거: {shown.basis.join(' · ')}</div>
              <ul style={{ margin: 0, paddingLeft: 16, fontSize: 11, color: 'var(--accent-orange, #d29922)' }}>
                {shown.warnings.map((w) => <li key={w}>{w}</li>)}
              </ul>
            </section>
          )}
        </div>
      </div>
    </div>
  )
}
