/**
 * 세무 › 사건·기한 관리. Cases live in the workspace (`.orion/cases/`), read
 * and written by the main process. Deadlines are derived from each case's
 * dates with shared/tax, so they follow holiday corrections. A case's AI
 * policy and mask terms are applied by the main-process privacy gate to
 * every cloud AI request while the case is open.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Briefcase, Plus, Trash2, X } from 'lucide-react'
import {
  CASE_AI_POLICY_LABELS, CASE_EVENT_LABELS, dDay, newCaseId, upcomingDeadlines, urgency,
  type CaseAiPolicy, type CaseDeadline, type CaseEvent, type CaseEventKind, type TaxCase, type Urgency,
} from '@shared/cases/model'
import { formatKoreanDate, toIsoDate } from '@shared/tax/dates'
import { createHolidayCalendar } from '@shared/tax/holidays'
import { TAX_TYPES } from '@shared/drafts/templates'
import { loadExtraHolidays } from '@/tax/holidayStore'

interface Props {
  open: boolean
  onClose: () => void
}

type Tab = 'deadlines' | 'cases'

const input: React.CSSProperties = {
  padding: '6px 8px', background: 'var(--bg-primary)', border: '1px solid var(--border)', borderRadius: 6,
  outline: 'none', fontSize: 13, color: 'var(--text-primary)', minWidth: 0, width: '100%', boxSizing: 'border-box',
}
const button: React.CSSProperties = {
  padding: '6px 14px', fontSize: 12, borderRadius: 6, border: '1px solid var(--border)',
  background: 'var(--accent-blue, #388bfd)', color: '#fff', cursor: 'pointer',
}
const quiet: React.CSSProperties = { ...button, background: 'var(--bg-tertiary)', color: 'var(--text-primary)' }

export const URGENCY_COLORS: Record<Urgency, string> = {
  overdue: 'var(--accent-red, #f85149)',
  today: 'var(--accent-red, #f85149)',
  week: 'var(--accent-orange, #d29922)',
  month: 'var(--text-primary)',
  later: 'var(--text-muted)',
}

function emptyCase(): TaxCase {
  const now = new Date()
  return {
    version: 1, id: newCaseId(now, Math.random()), title: '', client: '', taxType: TAX_TYPES[0], period: '', office: '',
    status: 'open', aiPolicy: 'inherit', maskTerms: [], events: [], notes: '', createdAt: now.toISOString(), updatedAt: now.toISOString(),
  }
}

function Labeled({ label, children, wide }: { label: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--text-secondary, var(--text-muted))', gridColumn: wide ? '1 / -1' : undefined }}>
      <span>{label}</span>
      {children}
    </label>
  )
}

function DeadlineRow({ d, today, onOpen }: { d: CaseDeadline; today: string; onOpen?: () => void }) {
  const u = urgency(d.date, today)
  return (
    <tr data-urgency={u} style={{ borderTop: '1px solid var(--border)' }}>
      <td style={{ padding: '6px 4px', color: URGENCY_COLORS[u], fontWeight: u === 'overdue' || u === 'today' ? 600 : 400, whiteSpace: 'nowrap' }}>{dDay(d.date, today)}</td>
      <td style={{ padding: '6px 4px', whiteSpace: 'nowrap' }}>{formatKoreanDate(d.date)}</td>
      <td style={{ padding: '6px 4px' }}>
        {onOpen ? <button type="button" onClick={onOpen} style={{ background: 'none', border: 'none', padding: 0, color: 'var(--accent-blue, #388bfd)', cursor: 'pointer', fontSize: 12 }}>{d.caseTitle}</button> : d.caseTitle}
      </td>
      <td style={{ padding: '6px 4px' }}>
        {d.label}
        {d.warnings.length > 0 && <div style={{ fontSize: 11, color: 'var(--accent-orange, #d29922)' }}>{d.warnings[0]}</div>}
      </td>
    </tr>
  )
}

export default function CasesDialog({ open, onClose }: Props) {
  const [tab, setTab] = useState<Tab>('deadlines')
  const [cases, setCases] = useState<TaxCase[]>([])
  const [root, setRoot] = useState<string | null>(null)
  const [loadErrors, setLoadErrors] = useState<string[]>([])
  const [editing, setEditing] = useState<TaxCase | null>(null)
  const [termsText, setTermsText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [showClosed, setShowClosed] = useState(false)
  const today = toIsoDate(new Date())
  const calendar = useMemo(() => createHolidayCalendar(loadExtraHolidays()), [])

  const reload = useCallback(async () => {
    const result = await window.api.casesList()
    setCases(result.cases)
    setRoot(result.root)
    setLoadErrors(result.errors)
  }, [])
  useEffect(() => {
    if (open) void reload()
  }, [open, reload])

  const deadlines = useMemo(() => upcomingDeadlines(cases, calendar), [cases, calendar])

  const edit = (c: TaxCase) => {
    setEditing(structuredClone(c))
    setTermsText(c.maskTerms.join('\n'))
    setError(null)
    setTab('cases')
  }

  const save = async () => {
    if (!editing) return
    const result = await window.api.casesSave({ ...editing, maskTerms: termsText.split('\n').map((t) => t.trim()).filter(Boolean) })
    if (!result.success || !result.case) {
      setError(result.error ?? '저장하지 못했습니다.')
      return
    }
    setError(null)
    setEditing(result.case)
    await reload()
  }

  const remove = async () => {
    if (!editing || !window.confirm(`사건 '${editing.title || editing.id}'을(를) 삭제할까요? 사건 파일이 지워집니다.`)) return
    const result = await window.api.casesDelete(editing.id)
    if (!result.success) {
      setError(result.error ?? '삭제하지 못했습니다.')
      return
    }
    setEditing(null)
    await reload()
  }

  const update = (patch: Partial<TaxCase>) => setEditing((c) => (c ? { ...c, ...patch } : c))
  const updateEvent = (index: number, patch: Partial<CaseEvent>) =>
    setEditing((c) => (c ? { ...c, events: c.events.map((e, i) => (i === index ? { ...e, ...patch } : e)) } : c))

  if (!open) return null
  const visibleCases = cases.filter((c) => showClosed || c.status === 'open')
  const editingDeadlines = editing ? upcomingDeadlines([{ ...editing, status: 'open' }], calendar) : []

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="사건·기한 관리"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}
    >
      <div style={{ width: 'min(900px, 95vw)', maxHeight: '90vh', display: 'flex', flexDirection: 'column', background: 'var(--bg-secondary)', border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 16px', borderBottom: '1px solid var(--border)' }}>
          <Briefcase size={16} />
          <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)', flex: 1 }}>사건·기한 관리</div>
          <button type="button" aria-label="닫기" onClick={onClose} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}><X size={16} /></button>
        </div>

        <div role="tablist" style={{ display: 'flex', gap: 2, padding: '8px 12px 0', borderBottom: '1px solid var(--border)' }}>
          {([['deadlines', '다가오는 기한'], ['cases', '사건']] as const).map(([id, label]) => (
            <button
              key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
              style={{
                padding: '6px 12px', fontSize: 12, border: 'none', cursor: 'pointer', background: 'none',
                color: tab === id ? 'var(--text-primary)' : 'var(--text-muted)',
                borderBottom: tab === id ? '2px solid var(--accent-blue, #388bfd)' : '2px solid transparent',
              }}
            >{label}</button>
          ))}
        </div>

        <div style={{ padding: 16, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
          {!root && (
            <p role="alert" style={{ fontSize: 12, color: 'var(--accent-orange, #d29922)', margin: 0 }}>
              작업공간이 열려 있지 않습니다. 사건 파일은 작업공간의 .orion/cases 폴더에 저장되므로, 고객 폴더를 먼저 여세요.
            </p>
          )}
          {loadErrors.length > 0 && (
            <p role="alert" style={{ fontSize: 12, color: 'var(--accent-orange, #d29922)', margin: 0 }}>읽지 못한 사건 파일: {loadErrors.join(' / ')}</p>
          )}

          {tab === 'deadlines' && (
            deadlines.length === 0
              ? <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: 0 }}>진행 중인 사건의 기한이 없습니다. “사건” 탭에서 사건과 처분 통지일·신고기한 등을 입력하세요.</p>
              : (
                <table data-testid="case-deadlines" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, color: 'var(--text-primary)' }}>
                  <thead>
                    <tr style={{ textAlign: 'left', color: 'var(--text-muted)' }}><th>남은 기간</th><th>기한</th><th>사건</th><th>내용</th></tr>
                  </thead>
                  <tbody>
                    {deadlines.map((d) => <DeadlineRow key={`${d.caseId}:${d.eventId}`} d={d} today={today} onOpen={() => { const c = cases.find((x) => x.id === d.caseId); if (c) edit(c) }} />)}
                  </tbody>
                </table>
              )
          )}

          {tab === 'cases' && (
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(180px, 240px) 1fr', gap: 14, alignItems: 'start' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <button type="button" style={{ ...button, display: 'flex', gap: 4, alignItems: 'center', justifyContent: 'center' }} disabled={!root} onClick={() => edit(emptyCase())}>
                  <Plus size={12} /> 새 사건
                </button>
                <label style={{ fontSize: 11, color: 'var(--text-muted)', display: 'flex', gap: 4, alignItems: 'center' }}>
                  <input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} /> 종결 사건 보기
                </label>
                {visibleCases.map((c) => (
                  <button
                    key={c.id} type="button" onClick={() => edit(c)}
                    style={{ ...quiet, textAlign: 'left', background: editing?.id === c.id ? 'var(--bg-hover, var(--bg-tertiary))' : 'var(--bg-primary)', opacity: c.status === 'closed' ? 0.6 : 1 }}
                  >
                    <div style={{ fontWeight: 600 }}>{c.title}</div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{[c.client, c.taxType, c.period].filter(Boolean).join(' · ')}{c.aiPolicy === 'block' ? ' · AI 차단' : ''}</div>
                  </button>
                ))}
              </div>

              {editing ? (
                <form style={{ display: 'flex', flexDirection: 'column', gap: 10 }} onSubmit={(e) => { e.preventDefault(); void save() }}>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 10 }}>
                    <Labeled label="사건명 *" wide><input aria-label="사건명" style={input} value={editing.title} onChange={(e) => update({ title: e.target.value })} /></Labeled>
                    <Labeled label="고객 (가림 대상)"><input aria-label="고객" style={input} value={editing.client} onChange={(e) => update({ client: e.target.value })} /></Labeled>
                    <Labeled label="세목">
                      <select aria-label="세목" style={input} value={editing.taxType} onChange={(e) => update({ taxType: e.target.value })}>
                        {TAX_TYPES.map((t) => <option key={t}>{t}</option>)}
                      </select>
                    </Labeled>
                    <Labeled label="귀속연도·과세기간"><input aria-label="귀속연도·과세기간" style={input} value={editing.period} onChange={(e) => update({ period: e.target.value })} /></Labeled>
                    <Labeled label="처분청·관할"><input aria-label="처분청·관할" style={input} value={editing.office} onChange={(e) => update({ office: e.target.value })} /></Labeled>
                    <Labeled label="상태">
                      <select aria-label="상태" style={input} value={editing.status} onChange={(e) => update({ status: e.target.value === 'closed' ? 'closed' : 'open' })}>
                        <option value="open">진행 중</option>
                        <option value="closed">종결</option>
                      </select>
                    </Labeled>
                    <Labeled label="이 사건의 클라우드 AI">
                      <select aria-label="AI 정책" style={input} value={editing.aiPolicy} onChange={(e) => update({ aiPolicy: e.target.value as CaseAiPolicy })}>
                        {(Object.keys(CASE_AI_POLICY_LABELS) as CaseAiPolicy[]).map((p) => <option key={p} value={p}>{CASE_AI_POLICY_LABELS[p]}</option>)}
                      </select>
                    </Labeled>
                  </div>
                  <p style={{ fontSize: 11, color: 'var(--text-muted)', margin: 0, lineHeight: 1.5 }}>
                    진행 중인 사건이 있는 작업공간에서는 모든 클라우드 AI 요청에 사건의 정책 중 가장 엄격한 것이 적용되고(차단 &gt; 가림), 고객명과 아래 가림 단어가 가려집니다. 이 컴퓨터의 Ollama 모델에는 적용되지 않습니다.
                  </p>
                  <Labeled label="가림 단어 (한 줄에 하나: 상호, 대표자, 주소 등)" wide>
                    <textarea aria-label="가림 단어" rows={3} style={{ ...input, resize: 'vertical' }} value={termsText} onChange={(e) => setTermsText(e.target.value)} />
                  </Labeled>

                  <fieldset style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '8px 12px 12px', margin: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <legend style={{ fontSize: 12, color: 'var(--text-secondary, var(--text-muted))', padding: '0 4px' }}>기한이 시작되는 날</legend>
                    {editing.events.map((ev, i) => (
                      <div key={ev.id} style={{ display: 'grid', gridTemplateColumns: 'minmax(170px, 1fr) 150px minmax(120px, 1fr) auto', gap: 8, alignItems: 'center' }}>
                        <select aria-label={`날짜 종류 ${i + 1}`} style={input} value={ev.kind} onChange={(e) => updateEvent(i, { kind: e.target.value as CaseEventKind })}>
                          {(Object.keys(CASE_EVENT_LABELS) as CaseEventKind[]).map((k) => <option key={k} value={k}>{CASE_EVENT_LABELS[k]}</option>)}
                        </select>
                        <input aria-label={`날짜 ${i + 1}`} type="date" style={input} value={ev.date} onChange={(e) => updateEvent(i, { date: e.target.value })} />
                        {ev.kind === 'custom'
                          ? <input aria-label={`기한 이름 ${i + 1}`} style={input} placeholder="세무조사 소명자료 제출" value={ev.label ?? ''} onChange={(e) => updateEvent(i, { label: e.target.value })} />
                          : <span />}
                        <button type="button" aria-label={`날짜 삭제 ${i + 1}`} style={{ ...quiet, padding: '4px 8px' }} onClick={() => update({ events: editing.events.filter((_, j) => j !== i) })}><Trash2 size={12} /></button>
                      </div>
                    ))}
                    <div>
                      <button type="button" style={quiet} onClick={() => update({ events: [...editing.events, { id: `e${Date.now().toString(36)}`, kind: 'notice', date: today }] })}>날짜 추가</button>
                    </div>
                    {editingDeadlines.length > 0 && (
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, color: 'var(--text-primary)' }}>
                        <tbody>{editingDeadlines.map((d) => <DeadlineRow key={d.eventId} d={d} today={today} />)}</tbody>
                      </table>
                    )}
                  </fieldset>

                  <Labeled label="메모" wide>
                    <textarea aria-label="메모" rows={4} style={{ ...input, resize: 'vertical' }} value={editing.notes} onChange={(e) => update({ notes: e.target.value })} />
                  </Labeled>
                  {error && <p role="alert" style={{ fontSize: 12, color: 'var(--accent-red, #f85149)', margin: 0 }}>{error}</p>}
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button type="submit" style={button}>저장</button>
                    {cases.some((c) => c.id === editing.id) && <button type="button" style={{ ...quiet, color: 'var(--accent-red, #f85149)' }} onClick={() => void remove()}>삭제</button>}
                  </div>
                </form>
              ) : (
                <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: 0 }}>왼쪽에서 사건을 고르거나 새 사건을 만드세요.</p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
