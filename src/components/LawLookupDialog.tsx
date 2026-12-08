/**
 * 세무 › 법령 조회·인용 검증. Reads statutes from the 국가법령정보센터 Open
 * API through the main process, and checks the citations in a text (an AI
 * answer, a draft) against the source. Only law names and article numbers
 * leave the machine; the text being checked does not.
 */
import { useCallback, useEffect, useState } from 'react'
import { BookOpen, Copy, ExternalLink, KeyRound, X } from 'lucide-react'
import type { LawArticle } from '@shared/law/api'
import { articleLabel } from '@shared/law/citations'
import { STATUS_LABELS, verifyCitations, type CheckedCitation, type CitationStatus } from '@/law/verify'

interface Props {
  open: boolean
  onClose: () => void
  /** Text to check, when opened for 인용 검증. */
  initialText?: string
}

type Tab = 'article' | 'verify'

const input: React.CSSProperties = {
  padding: '6px 8px', background: 'var(--bg-primary)', border: '1px solid var(--border)', borderRadius: 6,
  outline: 'none', fontSize: 13, color: 'var(--text-primary)', minWidth: 0,
}
const button: React.CSSProperties = {
  padding: '6px 14px', fontSize: 12, borderRadius: 6, border: '1px solid var(--border)',
  background: 'var(--accent-blue, #388bfd)', color: '#fff', cursor: 'pointer',
}
const quiet: React.CSSProperties = { ...button, background: 'var(--bg-tertiary)', color: 'var(--text-primary)' }

const STATUS_COLORS: Record<CitationStatus, string> = {
  verified: 'var(--accent-green, #3fb950)',
  'missing-part': 'var(--accent-red, #f85149)',
  'not-found': 'var(--accent-red, #f85149)',
  'unknown-law': 'var(--text-muted)',
  error: 'var(--accent-orange, #d29922)',
}

function formatFetched(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('ko-KR')
}

/** The article as it should be quoted in a memo: name, number, title, version. */
export function articleAsText(a: LawArticle): string {
  const head = `${a.lawName} ${articleLabel(a.article, a.branch)}${a.title ? `(${a.title})` : ''}`
  const version = [a.effective && `시행 ${a.effective}`, a.promulgated && `공포 ${a.promulgated}`].filter(Boolean).join(', ')
  return `${head}${version ? ` [${version}]` : ''}\n${a.text}\n출처: 국가법령정보센터 ${a.url}`
}

function ArticleView({ article, fetchedAt, stale }: { article: LawArticle; fetchedAt?: string; stale?: boolean }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    await window.api.clipboardWriteText(articleAsText(article))
    setCopied(true)
  }
  return (
    <section data-testid="law-article" style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)', flex: 1 }}>
          {article.lawName} {articleLabel(article.article, article.branch)}{article.title ? `(${article.title})` : ''}
        </div>
        <button type="button" style={{ ...quiet, display: 'flex', gap: 4, alignItems: 'center' }} onClick={() => void copy()}>
          <Copy size={12} /> {copied ? '복사됨' : '인용문 복사'}
        </button>
        <button type="button" style={{ ...quiet, display: 'flex', gap: 4, alignItems: 'center' }} onClick={() => void window.api.shellOpenExternal(article.url)}>
          <ExternalLink size={12} /> 원문
        </button>
      </div>
      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
        현행 시행일 {article.effective || '미상'}{article.articleEffective && article.articleEffective !== article.effective ? ` · 이 조문 시행일 ${article.articleEffective}` : ''}
        {fetchedAt ? ` · ${formatFetched(fetchedAt)} 조회` : ''}
      </div>
      {stale && (
        <p role="alert" style={{ fontSize: 12, color: 'var(--accent-orange, #d29922)', margin: 0 }}>
          법령정보센터에 연결하지 못해 저장된 사본을 보여 줍니다. 그 뒤 개정되었을 수 있습니다.
        </p>
      )}
      <pre style={{ margin: 0, whiteSpace: 'pre-wrap', fontSize: 12, lineHeight: 1.6, color: 'var(--text-primary)', fontFamily: 'inherit' }}>{article.text}</pre>
      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>
        현행 법령 기준입니다. 처분 당시·귀속연도의 법령(연혁)은 원문 화면에서 확인하세요.
      </div>
    </section>
  )
}

function KeySetup({ configured, onChanged }: { configured: boolean; onChanged: () => void }) {
  const [oc, setOc] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState(!configured)
  useEffect(() => setEditing(!configured), [configured])

  const save = async (value: string | null) => {
    const result = await window.api.lawSetKey(value)
    if (!result.success) {
      setError(result.error ?? '저장하지 못했습니다.')
      return
    }
    setError(null)
    setOc('')
    onChanged()
  }

  if (!editing) {
    return (
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12, color: 'var(--text-muted)' }}>
        <KeyRound size={12} /> 국가법령정보센터 OC 설정됨
        <button type="button" style={{ ...quiet, padding: '2px 8px' }} onClick={() => setEditing(true)}>변경</button>
        <button type="button" style={{ ...quiet, padding: '2px 8px' }} onClick={() => void save(null)}>삭제</button>
      </div>
    )
  }
  return (
    <section style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
      <p style={{ fontSize: 12, color: 'var(--text-primary)', lineHeight: 1.6, margin: 0 }}>
        국가법령정보 공동활용(open.law.go.kr)에 가입하고 OPEN API 사용을 신청하면 받는 <b>OC</b>(가입 ID)를 입력하세요.
        신청할 때 이 컴퓨터가 인터넷에 나가는 공인 IP를 등록해야 조회가 허용됩니다. OC는 OS 키체인으로 암호화해 이 컴퓨터에만 저장합니다.
      </p>
      <div style={{ display: 'flex', gap: 8 }}>
        <input aria-label="OC" style={{ ...input, flex: 1 }} value={oc} onChange={(e) => setOc(e.target.value)} placeholder="OC (가입 ID)" autoComplete="off" />
        <button type="button" style={button} onClick={() => void save(oc)} disabled={!oc.trim()}>저장</button>
        {configured && <button type="button" style={quiet} onClick={() => setEditing(false)}>취소</button>}
        <button type="button" style={quiet} onClick={() => void window.api.shellOpenExternal('https://open.law.go.kr/LSO/openApi/cuAskList.do')}>신청 페이지</button>
      </div>
      {error && <p role="alert" style={{ fontSize: 12, color: 'var(--accent-red, #f85149)', margin: 0 }}>{error}</p>}
    </section>
  )
}

export default function LawLookupDialog({ open, onClose, initialText }: Props) {
  const [tab, setTab] = useState<Tab>(initialText ? 'verify' : 'article')
  const [configured, setConfigured] = useState(false)
  const [law, setLaw] = useState('국세기본법')
  const [article, setArticle] = useState('')
  const [branch, setBranch] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [shown, setShown] = useState<{ article: LawArticle; fetchedAt: string; stale: boolean } | null>(null)
  const [text, setText] = useState(initialText ?? '')
  const [checked, setChecked] = useState<CheckedCitation[] | null>(null)
  const [expanded, setExpanded] = useState<number | null>(null)

  const refreshKey = useCallback(() => {
    void window.api.lawGetKeyStatus().then((status) => setConfigured(status.configured), () => setConfigured(false))
  }, [])
  useEffect(() => {
    if (open) refreshKey()
  }, [open, refreshKey])
  useEffect(() => {
    if (initialText) {
      setText(initialText)
      setTab('verify')
      setChecked(null)
    }
  }, [initialText])

  const lookup = async () => {
    const n = Number(article.replace(/[^\d]/g, ''))
    const b = branch.trim() ? Number(branch.replace(/[^\d]/g, '')) : 0
    if (!law.trim() || !Number.isInteger(n) || n < 1) {
      setError('법령명과 조 번호를 입력하세요.')
      return
    }
    setBusy(true)
    setError(null)
    setShown(null)
    try {
      const result = await window.api.lawArticle({ law: law.trim(), article: n, branch: b })
      if (result.ok) setShown({ article: result.value, fetchedAt: result.fetchedAt, stale: result.stale })
      else setError(result.error)
    } finally {
      setBusy(false)
    }
  }

  const verify = async () => {
    setBusy(true)
    setError(null)
    setChecked(null)
    setExpanded(null)
    try {
      const { results } = await verifyCitations(text, (request) => window.api.lawArticle(request))
      setChecked(results)
    } finally {
      setBusy(false)
    }
  }

  if (!open) return null
  const counts = checked?.reduce<Partial<Record<CitationStatus, number>>>((acc, c) => ({ ...acc, [c.status]: (acc[c.status] ?? 0) + 1 }), {})

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="법령 조회"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}
    >
      <div style={{ width: 'min(820px, 94vw)', maxHeight: '88vh', display: 'flex', flexDirection: 'column', background: 'var(--bg-secondary)', border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 16px', borderBottom: '1px solid var(--border)' }}>
          <BookOpen size={16} />
          <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)', flex: 1 }}>법령 조회</div>
          <button type="button" aria-label="닫기" onClick={onClose} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}><X size={16} /></button>
        </div>

        <div role="tablist" style={{ display: 'flex', gap: 2, padding: '8px 12px 0', borderBottom: '1px solid var(--border)' }}>
          {([['article', '조문 조회'], ['verify', '인용 검증']] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => { setTab(id); setError(null) }}
              style={{
                padding: '6px 12px', fontSize: 12, border: 'none', cursor: 'pointer', background: 'none',
                color: tab === id ? 'var(--text-primary)' : 'var(--text-muted)',
                borderBottom: tab === id ? '2px solid var(--accent-blue, #388bfd)' : '2px solid transparent',
              }}
            >{label}</button>
          ))}
        </div>

        <div style={{ padding: 16, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <KeySetup configured={configured} onChanged={refreshKey} />

          {tab === 'article' && (
            <>
              <form style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }} onSubmit={(e) => { e.preventDefault(); void lookup() }}>
                <input aria-label="법령명" style={{ ...input, flex: '1 1 220px' }} value={law} onChange={(e) => setLaw(e.target.value)} placeholder="국세기본법, 소득세법 시행령 …" />
                <span style={{ fontSize: 13, color: 'var(--text-primary)' }}>제</span>
                <input aria-label="조" style={{ ...input, width: 70 }} value={article} onChange={(e) => setArticle(e.target.value)} inputMode="numeric" placeholder="45" />
                <span style={{ fontSize: 13, color: 'var(--text-primary)' }}>조의</span>
                <input aria-label="가지번호" style={{ ...input, width: 50 }} value={branch} onChange={(e) => setBranch(e.target.value)} inputMode="numeric" placeholder="2" />
                <button type="submit" style={button} disabled={busy}>{busy ? '조회 중…' : '조회'}</button>
              </form>
              {shown && <ArticleView {...shown} />}
            </>
          )}

          {tab === 'verify' && (
            <>
              <p style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.5, margin: 0 }}>
                AI 답변이나 초안을 붙여 넣으면 “법 제n조” 인용마다 법령과 조문(항·호·목)이 현행 법령에 실제로 있는지 확인하고 원문을 보여 줍니다.
                조문이 주장을 뒷받침하는지는 원문을 읽고 판단하세요. 법령정보센터에는 법령명과 조문 번호만 보냅니다.
              </p>
              <textarea aria-label="검증할 글" rows={7} style={{ ...input, resize: 'vertical' }} value={text} onChange={(e) => setText(e.target.value)} placeholder="예: 국세기본법 제45조의2 제1항에 따라 법정신고기한이 지난 후 5년 이내에 경정을 청구할 수 있습니다." />
              <div><button type="button" style={button} onClick={() => void verify()} disabled={busy || !text.trim()}>{busy ? '확인 중…' : '인용 검증'}</button></div>
              {checked && (
                <section data-testid="law-verify" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ fontSize: 12, color: 'var(--text-primary)' }}>
                    {checked.length === 0
                      ? '조문 인용을 찾지 못했습니다.'
                      : `인용 ${checked.length}개: ${(Object.keys(STATUS_LABELS) as CitationStatus[]).filter((s) => counts?.[s]).map((s) => `${STATUS_LABELS[s]} ${counts![s]}`).join(' · ')}`}
                  </div>
                  {checked.map((c, i) => (
                    <div key={i} style={{ border: '1px solid var(--border)', borderRadius: 6, padding: '6px 10px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
                        <span data-status={c.status} style={{ fontSize: 11, fontWeight: 600, color: STATUS_COLORS[c.status], minWidth: 84 }}>{STATUS_LABELS[c.status]}</span>
                        <span style={{ fontSize: 13, color: 'var(--text-primary)', flex: 1 }}>{c.label}</span>
                        {c.article && (
                          <button type="button" style={{ ...quiet, padding: '2px 8px' }} onClick={() => setExpanded(expanded === i ? null : i)}>
                            {expanded === i ? '접기' : '원문'}
                          </button>
                        )}
                      </div>
                      {c.detail && <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{c.detail}</div>}
                      {expanded === i && c.article && <ArticleView article={c.article} fetchedAt={c.fetchedAt} stale={c.stale} />}
                    </div>
                  ))}
                </section>
              )}
            </>
          )}

          {error && <p role="alert" style={{ fontSize: 12, color: 'var(--accent-red, #f85149)', margin: 0 }}>{error}</p>}
        </div>
      </div>
    </div>
  )
}
