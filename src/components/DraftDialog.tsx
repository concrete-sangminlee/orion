/**
 * 세무 › 서식 초안: 경정청구서, 이의신청서, 심판청구서, 검토의견서. The form
 * builds a Markdown draft locally (shared/drafts) and opens it in a new tab;
 * nothing is sent anywhere unless the user asks for the cited articles'
 * text, which looks up only law names and article numbers. Field values are
 * not saved: they hold client identifiers.
 */
import { useEffect, useMemo, useState } from 'react'
import { FileSignature, X } from 'lucide-react'
import { DRAFT_TEMPLATES, buildDraft, draftTemplate, visibleFields, withArticleTexts, type DraftField, type DraftKind } from '@shared/drafts/templates'
import { articleLabel, findCitations } from '@shared/law/citations'
import { TaxInputError } from '@shared/tax/calculators'
import { toIsoDate } from '@shared/tax/dates'
import { createHolidayCalendar } from '@shared/tax/holidays'
import { useEditorStore } from '@/store/editor'
import { loadExtraHolidays } from '@/tax/holidayStore'

interface Props {
  open: boolean
  onClose: () => void
}

const input: React.CSSProperties = {
  padding: '6px 8px', background: 'var(--bg-primary)', border: '1px solid var(--border)', borderRadius: 6,
  outline: 'none', fontSize: 13, color: 'var(--text-primary)', minWidth: 0, width: '100%', boxSizing: 'border-box',
}
const button: React.CSSProperties = {
  padding: '6px 14px', fontSize: 12, borderRadius: 6, border: '1px solid var(--border)',
  background: 'var(--accent-blue, #388bfd)', color: '#fff', cursor: 'pointer',
}

function FieldInput({ field, value, onChange }: { field: DraftField; value: string; onChange: (v: string) => void }) {
  const common = { 'aria-label': field.label, value, placeholder: field.placeholder }
  if (field.type === 'multiline') return <textarea {...common} rows={4} style={{ ...input, resize: 'vertical' }} onChange={(e) => onChange(e.target.value)} />
  if (field.type === 'select') {
    return (
      <select {...common} style={input} value={value || field.options?.[0]} onChange={(e) => onChange(e.target.value)}>
        {field.options?.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    )
  }
  return <input {...common} type={field.type === 'date' ? 'date' : 'text'} inputMode={field.type === 'money' ? 'numeric' : undefined} style={input} onChange={(e) => onChange(e.target.value)} />
}

/** The cited articles' texts, for the draft's 관련 법령. Lookups that fail are listed, not hidden. */
async function articleTexts(provisions: readonly string[]): Promise<{ articles: { label: string; text: string; source: string }[]; failed: string[] }> {
  const articles: { label: string; text: string; source: string }[] = []
  const failed: string[] = []
  const seen = new Set<string>()
  for (const citation of findCitations(provisions.join(', '))) {
    if (!citation.law) continue
    const key = `${citation.law}:${citation.article}:${citation.branch}`
    if (seen.has(key)) continue
    seen.add(key)
    const result = await window.api.lawArticle({ law: citation.law, article: citation.article, branch: citation.branch })
    if (!result.ok) {
      failed.push(`${citation.law} ${articleLabel(citation.article, citation.branch)}: ${result.error}`)
      continue
    }
    const a = result.value
    articles.push({
      label: `${a.lawName} ${articleLabel(a.article, a.branch)}${a.title ? `(${a.title})` : ''}`,
      text: a.text,
      source: `국가법령정보센터, 현행 시행 ${a.effective || '미상'}${result.stale ? ', 저장된 사본 — 이후 개정 여부 확인' : ''}`,
    })
  }
  return { articles, failed }
}

export default function DraftDialog({ open, onClose }: Props) {
  const [kind, setKind] = useState<DraftKind>('correctionClaim')
  const [values, setValues] = useState<Record<string, string>>({})
  const [withArticles, setWithArticles] = useState(false)
  const [lawConfigured, setLawConfigured] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const template = draftTemplate(kind)
  const fields = useMemo(() => visibleFields(template, values), [template, values])
  const groups = useMemo(() => [...new Set(fields.map((f) => f.group))], [fields])

  useEffect(() => {
    if (!open) return
    void window.api.lawGetKeyStatus().then((s) => setLawConfigured(s.configured), () => setLawConfigured(false))
  }, [open])

  const make = async () => {
    setError(null)
    setBusy(true)
    try {
      const today = toIsoDate(new Date())
      const draft = buildDraft(kind, values, { calendar: createHolidayCalendar(loadExtraHolidays()), today })
      let markdown = draft.markdown
      if (withArticles && lawConfigured && draft.provisions.length) {
        const { articles, failed } = await articleTexts(draft.provisions)
        markdown = withArticleTexts(markdown, articles)
        if (failed.length) markdown += `\n- 조문 원문을 가져오지 못한 인용: ${failed.join(' / ')}\n`
      }
      useEditorStore.getState().openFile({
        path: `untitled-${Date.now()}`,
        name: `${draft.title.replace(/[\\/:*?"<>|]/g, '_')}.md`,
        content: markdown,
        language: 'markdown',
        isModified: true,
        aiModified: false,
      })
      onClose()
    } catch (err) {
      setError(err instanceof TaxInputError ? err.message : `초안을 만들지 못했습니다: ${(err as Error).message}`)
    } finally {
      setBusy(false)
    }
  }

  if (!open) return null
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="서식 초안"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}
    >
      <div style={{ width: 'min(820px, 94vw)', maxHeight: '90vh', display: 'flex', flexDirection: 'column', background: 'var(--bg-secondary)', border: '1px solid var(--border)', borderRadius: 10, overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 16px', borderBottom: '1px solid var(--border)' }}>
          <FileSignature size={16} />
          <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)', flex: 1 }}>서식 초안</div>
          <button type="button" aria-label="닫기" onClick={onClose} style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}><X size={16} /></button>
        </div>

        <div role="tablist" style={{ display: 'flex', gap: 2, padding: '8px 12px 0', borderBottom: '1px solid var(--border)', flexWrap: 'wrap' }}>
          {DRAFT_TEMPLATES.map((t) => (
            <button
              key={t.kind}
              type="button"
              role="tab"
              aria-selected={kind === t.kind}
              title={t.description}
              onClick={() => { setKind(t.kind); setError(null) }}
              style={{
                padding: '6px 12px', fontSize: 12, border: 'none', cursor: 'pointer', background: 'none',
                color: kind === t.kind ? 'var(--text-primary)' : 'var(--text-muted)',
                borderBottom: kind === t.kind ? '2px solid var(--accent-blue, #388bfd)' : '2px solid transparent',
              }}
            >{t.title}</button>
          ))}
        </div>

        <div style={{ padding: 16, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
          <p style={{ fontSize: 12, color: 'var(--text-muted)', margin: 0, lineHeight: 1.5 }}>
            {template.description}. 입력한 내용으로 새 탭에 초안을 만듭니다. 기한은 세무 계산기와 같은 방식(국세기본법 제5조 포함)으로 계산해 문서 끝 “작성 메모”에 적습니다.
            입력값은 저장하지 않습니다. 고객 식별번호는 제출본에만 적고, AI에 보낼 때는 가림 설정을 확인하세요.
          </p>
          {groups.map((group) => (
            <fieldset key={group} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: '8px 12px 12px', margin: 0 }}>
              <legend style={{ fontSize: 12, color: 'var(--text-secondary, var(--text-muted))', padding: '0 4px' }}>{group}</legend>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 10 }}>
                {fields.filter((f) => f.group === group).map((f) => (
                  <label key={f.key} style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--text-secondary, var(--text-muted))', gridColumn: f.type === 'multiline' ? '1 / -1' : undefined }}>
                    <span>{f.label}{f.required ? ' *' : ''}</span>
                    <FieldInput field={f} value={values[f.key] ?? ''} onChange={(v) => setValues((prev) => ({ ...prev, [f.key]: v }))} />
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
          <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, color: lawConfigured ? 'var(--text-primary)' : 'var(--text-muted)' }}>
            <input type="checkbox" checked={withArticles && lawConfigured} disabled={!lawConfigured} onChange={(e) => setWithArticles(e.target.checked)} />
            관련 조문 원문 넣기 (국가법령정보센터{lawConfigured ? '' : ' — 법령 조회에서 OC를 먼저 설정하세요'})
          </label>
          {error && <p role="alert" style={{ fontSize: 12, color: 'var(--accent-red, #f85149)', margin: 0 }}>{error}</p>}
          <div><button type="button" style={button} disabled={busy} onClick={() => void make()}>{busy ? '만드는 중…' : '초안 만들기'}</button></div>
        </div>
      </div>
    </div>
  )
}
