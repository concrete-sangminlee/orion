/**
 * Settings › 개인정보 보호: the cloud AI policy, which identifiers are masked,
 * client names to mask, a local preview of masking, and the record of what
 * was sent. Settings live in the main process, which enforces them; this
 * panel saves each change immediately.
 */
import { useCallback, useEffect, useState } from 'react'
import { PII_KINDS, PII_LABELS, type PiiCounts, type PiiKind } from '@shared/pii'
import type { AiTransmissionRecord, CloudAiPolicy, PiiPreview, PrivacySettings } from '@shared/privacy'
import { ipcErrorMessage } from '@/utils/ipcResult'

const POLICIES: { value: CloudAiPolicy; label: string; description: string }[] = [
  { value: 'mask', label: '가린 뒤 전송 (권장)', description: '주민등록번호·사업자등록번호·계좌 등을 [주민등록번호-1] 같은 자리표시자로 바꿔 보내고, 답변이 오면 이 컴퓨터에서 원래 값으로 되돌립니다. 원래 값은 컴퓨터 밖으로 나가지 않습니다.' },
  { value: 'block', label: '차단 (로컬 AI만)', description: '클라우드 AI(Claude, GPT 등)로는 아무것도 보내지 않습니다. 이 컴퓨터의 Ollama 모델만 사용합니다.' },
  { value: 'allow', label: '그대로 전송', description: '가리지 않고 원문을 보냅니다. 고객 자료가 없는 작업에만 쓰세요. 전송 기록은 계속 남습니다.' },
]

const MASKABLE_KINDS = PII_KINDS.filter((kind) => kind !== 'custom')

const FEATURE_LABELS: Record<AiTransmissionRecord['feature'], string> = {
  chat: '채팅',
  'inline-edit': '인라인 편집',
  'inline-completion': '자동 완성',
}

export function formatCounts(counts: PiiCounts): string {
  const parts = (Object.entries(counts) as Array<[PiiKind, number]>).filter(([, n]) => n > 0).map(([kind, n]) => `${PII_LABELS[kind]} ${n}`)
  return parts.length ? parts.join(', ') : '없음'
}

function toCsv(records: AiTransmissionRecord[]): string {
  const header = ['시각', '기능', '제공자', '모델', '정책', '결과', '전송 글자 수', '가린 항목']
  const quote = (value: string | number) => `"${String(value).replace(/"/g, '""')}"`
  const rows = records.map((r) => [r.at, FEATURE_LABELS[r.feature] ?? r.feature, r.provider, r.model, r.policy, r.outcome === 'blocked' ? '차단' : '전송', r.chars, formatCounts(r.masked)])
  return [header, ...rows].map((row) => row.map(quote).join(',')).join('\r\n')
}

const box: React.CSSProperties = {
  width: '100%', padding: '8px 10px', background: 'var(--bg-primary)', border: '1px solid var(--border)',
  borderRadius: 6, outline: 'none', fontSize: 12, color: 'var(--text-primary)', fontFamily: 'inherit', resize: 'vertical',
}
const heading: React.CSSProperties = { fontSize: 11, fontWeight: 700, letterSpacing: '0.08em', color: 'var(--text-muted)', marginTop: 16, marginBottom: 6 }
const muted: React.CSSProperties = { fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.5 }
const button: React.CSSProperties = {
  padding: '5px 12px', fontSize: 12, borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-tertiary)',
  color: 'var(--text-primary)', cursor: 'pointer',
}

export default function PrivacySettingsPanel() {
  const [settings, setSettings] = useState<PrivacySettings | null>(null)
  const [termsDraft, setTermsDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [sample, setSample] = useState('')
  const [preview, setPreview] = useState<PiiPreview | null>(null)
  const [records, setRecords] = useState<AiTransmissionRecord[]>([])

  const loadRecords = useCallback(async () => {
    try {
      setRecords(await window.api.privacyRecentTransmissions(200))
    } catch (err) {
      setError(ipcErrorMessage(err))
    }
  }, [])

  useEffect(() => {
    let alive = true
    window.api.privacyGetSettings().then((loaded) => {
      if (!alive) return
      setSettings(loaded)
      setTermsDraft(loaded.customTerms.join('\n'))
    }, (err) => alive && setError(ipcErrorMessage(err)))
    void loadRecords()
    return () => { alive = false }
  }, [loadRecords])

  const save = async (patch: Partial<PrivacySettings>) => {
    if (!settings) return
    try {
      const saved = await window.api.privacySetSettings({ ...settings, ...patch })
      setSettings(saved)
      setError(null)
      return saved
    } catch (err) {
      setError(ipcErrorMessage(err))
    }
  }

  const saveTerms = async () => {
    const saved = await save({ customTerms: termsDraft.split('\n') })
    if (saved) setTermsDraft(saved.customTerms.join('\n'))
  }

  const runPreview = async () => {
    try {
      setPreview(await window.api.privacyPreview(sample))
    } catch (err) {
      setError(ipcErrorMessage(err))
    }
  }

  const exportLog = () => {
    const blob = new Blob([`\uFEFF${toCsv(records)}`], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `orion-ai-transmissions-${new Date().toISOString().slice(0, 10)}.csv`
    link.click()
    URL.revokeObjectURL(url)
  }

  if (!settings) {
    return <p style={muted} data-testid="privacy-loading">{error ?? '불러오는 중…'}</p>
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }} data-testid="privacy-settings">
      <p style={muted}>
        클라우드 AI로 나가는 모든 요청(채팅, 인라인 편집, 자동 완성)은 아래 정책을 따릅니다. 이 컴퓨터의 Ollama 모델로 가는 요청은 밖으로 나가지 않으므로 가리지 않습니다.
      </p>
      {error && <p role="alert" style={{ ...muted, color: 'var(--accent-red, #f85149)' }}>{error}</p>}

      <div style={heading}>클라우드 AI 전송 정책</div>
      <div role="radiogroup" aria-label="클라우드 AI 전송 정책" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {POLICIES.map((policy) => (
          <label key={policy.value} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', cursor: 'pointer' }}>
            <input
              type="radio"
              name="cloud-ai-policy"
              value={policy.value}
              checked={settings.cloudAi === policy.value}
              onChange={() => void save({ cloudAi: policy.value })}
              style={{ marginTop: 3 }}
            />
            <span>
              <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-primary)' }}>{policy.label}</span>
              <span style={{ ...muted, display: 'block', fontSize: 11 }}>{policy.description}</span>
            </span>
          </label>
        ))}
      </div>

      {settings.cloudAi === 'mask' && (
        <>
          <div style={heading}>가릴 항목</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 6 }}>
            {MASKABLE_KINDS.map((kind) => (
              <label key={kind} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, color: 'var(--text-primary)' }}>
                <input
                  type="checkbox"
                  checked={settings.kinds.includes(kind)}
                  onChange={(e) => void save({ kinds: e.target.checked ? [...settings.kinds, kind] : settings.kinds.filter((k) => k !== kind) })}
                />
                {PII_LABELS[kind]}
              </label>
            ))}
          </div>

          <div style={heading}>항상 가릴 단어 (고객명·상호 등, 한 줄에 하나)</div>
          <textarea
            aria-label="항상 가릴 단어"
            value={termsDraft}
            onChange={(e) => setTermsDraft(e.target.value)}
            rows={4}
            placeholder={'홍길동\n주식회사 오리온상사'}
            style={box}
          />
          <div>
            <button type="button" style={button} onClick={() => void saveTerms()}>단어 목록 저장</button>
            <span style={{ ...muted, marginLeft: 8 }}>{settings.customTerms.length}개 저장됨</span>
          </div>

          <div style={heading}>미리보기 (이 컴퓨터 안에서만 처리)</div>
          <textarea
            aria-label="미리보기 입력"
            value={sample}
            onChange={(e) => setSample(e.target.value)}
            rows={4}
            placeholder="고객 자료 일부를 붙여 넣으면 클라우드로 보낼 때 어떻게 가려지는지 보여 줍니다."
            style={box}
          />
          <div>
            <button type="button" style={button} onClick={() => void runPreview()} disabled={!sample}>가림 결과 보기</button>
          </div>
          {preview && (
            <div data-testid="privacy-preview">
              <pre style={{ ...box, whiteSpace: 'pre-wrap', margin: '6px 0 0' }}>{preview.text}</pre>
              <p style={muted}>가린 항목: {formatCounts(preview.counts)}</p>
            </div>
          )}
        </>
      )}

      <div style={heading}>전송 기록 (내용은 기록하지 않음)</div>
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" style={button} onClick={() => void loadRecords()}>새로 고침</button>
        <button type="button" style={button} onClick={exportLog} disabled={!records.length}>CSV로 내보내기</button>
      </div>
      {records.length === 0 ? (
        <p style={muted}>클라우드 AI로 보낸 요청이 없습니다.</p>
      ) : (
        <div style={{ maxHeight: 260, overflow: 'auto', border: '1px solid var(--border)', borderRadius: 6 }}>
          <table data-testid="privacy-log" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11, color: 'var(--text-primary)' }}>
            <thead>
              <tr style={{ textAlign: 'left', color: 'var(--text-muted)' }}>
                {['시각', '기능', '모델', '결과', '글자 수', '가린 항목'].map((h) => <th key={h} style={{ padding: '4px 6px', position: 'sticky', top: 0, background: 'var(--bg-secondary)' }}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {records.map((r, i) => (
                <tr key={`${r.at}-${i}`} style={{ borderTop: '1px solid var(--border)' }}>
                  <td style={{ padding: '4px 6px', whiteSpace: 'nowrap' }}>{new Date(r.at).toLocaleString('ko-KR')}</td>
                  <td style={{ padding: '4px 6px' }}>{FEATURE_LABELS[r.feature] ?? r.feature}</td>
                  <td style={{ padding: '4px 6px' }}>{r.model}</td>
                  <td style={{ padding: '4px 6px' }}>{r.outcome === 'blocked' ? '차단' : r.policy === 'allow' ? '원문 전송' : '가려서 전송'}</td>
                  <td style={{ padding: '4px 6px' }}>{r.chars.toLocaleString('ko-KR')}</td>
                  <td style={{ padding: '4px 6px' }}>{formatCounts(r.masked)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
