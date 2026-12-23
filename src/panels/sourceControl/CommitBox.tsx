import { useCallback, useEffect, useRef, useState } from 'react'
import { Bookmark, BookmarkPlus, Check, ChevronDown, List, X } from 'lucide-react'
import { createStore, useStore, type StoreApi } from 'zustand'
import { useToastStore } from '@/store/toast'
import { formatKeybinding } from '@/utils/keybindings'

/**
 * The commit message, outside React state: only the box subscribes to it, so a
 * keystroke does not re-render the file lists, and it outlives the box, which
 * unmounts while the History tab is shown.
 */
export type CommitDraft = StoreApi<{ message: string }>

export const createCommitDraft = (): CommitDraft => createStore(() => ({ message: '' }))

interface CommitTemplate {
  id: string
  name: string
  template: string
}

const CONVENTIONAL_COMMIT_TYPES = [
  { type: 'feat', label: 'feat:', description: 'A new feature', color: '#3fb950' },
  { type: 'fix', label: 'fix:', description: 'A bug fix', color: '#f85149' },
  { type: 'refactor', label: 'refactor:', description: 'Code refactoring', color: '#d2a8ff' },
  { type: 'docs', label: 'docs:', description: 'Documentation changes', color: '#388bfd' },
  { type: 'test', label: 'test:', description: 'Adding/updating tests', color: '#d29922' },
  { type: 'chore', label: 'chore:', description: 'Maintenance tasks', color: '#8b949e' },
  { type: 'style', label: 'style:', description: 'Code style changes', color: '#f78166' },
  { type: 'perf', label: 'perf:', description: 'Performance improvements', color: '#7ee787' },
  { type: 'ci', label: 'ci:', description: 'CI/CD changes', color: '#a5d6ff' },
] as const

interface CommitBoxProps {
  draft: CommitDraft
  committing: boolean
  inputRef: React.RefObject<HTMLTextAreaElement | null>
  onCommit: () => void
}

export function CommitBox({ draft, committing, inputRef, onCommit }: CommitBoxProps) {
  const commitMessage = useStore(draft, (s) => s.message)
  const setCommitMessage = (message: string) => draft.setState({ message })
  const addToast = useToastStore((s) => s.addToast)

  const [showCommitTypes, setShowCommitTypes] = useState(false)
  const [savedTemplates, setSavedTemplates] = useState<CommitTemplate[]>([])
  const [showTemplates, setShowTemplates] = useState(false)
  const [showSaveTemplate, setShowSaveTemplate] = useState(false)
  const [templateName, setTemplateName] = useState('')
  const commitTypesRef = useRef<HTMLDivElement>(null)
  const templatesRef = useRef<HTMLDivElement>(null)

  // Load saved templates from localStorage
  useEffect(() => {
    try {
      const saved = localStorage.getItem('orion-commit-templates')
      if (saved) setSavedTemplates(JSON.parse(saved))
    } catch { /* ignore */ }
  }, [])

  // Save templates to localStorage when they change
  const persistTemplates = useCallback((templates: CommitTemplate[]) => {
    setSavedTemplates(templates)
    try { localStorage.setItem('orion-commit-templates', JSON.stringify(templates)) } catch { /* ignore */ }
  }, [])

  const handleSaveTemplate = () => {
    if (!templateName.trim() || !commitMessage.trim()) return
    const newTemplate: CommitTemplate = {
      id: Date.now().toString(),
      name: templateName.trim(),
      template: commitMessage.trim(),
    }
    persistTemplates([...savedTemplates, newTemplate])
    setTemplateName('')
    setShowSaveTemplate(false)
    addToast({ type: 'success', message: `Template "${newTemplate.name}" saved` })
  }

  const handleDeleteTemplate = (id: string) => {
    persistTemplates(savedTemplates.filter(t => t.id !== id))
  }

  const handleApplyTemplate = (template: string) => {
    setCommitMessage(template)
    setShowTemplates(false)
  }

  const handleConventionalCommitType = (type: string) => {
    const current = commitMessage.trim()
    // Check if already has a conventional type prefix
    const prefixMatch = current.match(/^(feat|fix|refactor|docs|test|chore|style|perf|ci):\s*/)
    if (prefixMatch) {
      setCommitMessage(`${type}: ${current.slice(prefixMatch[0].length)}`)
    } else {
      setCommitMessage(`${type}: ${current}`)
    }
    setShowCommitTypes(false)
  }

  // Click outside for the two dropdowns
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (commitTypesRef.current && !commitTypesRef.current.contains(e.target as Node)) setShowCommitTypes(false)
      if (templatesRef.current && !templatesRef.current.contains(e.target as Node)) setShowTemplates(false)
    }
    if (showCommitTypes || showTemplates) {
      document.addEventListener('mousedown', handleClick)
    }
    return () => document.removeEventListener('mousedown', handleClick)
  }, [showCommitTypes, showTemplates])

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      onCommit()
    }
  }

  return (
    <div
      style={{
        padding: '8px 12px',
        borderBottom: '1px solid var(--border)',
        flexShrink: 0,
      }}
    >
      {/* Conventional commits & templates toolbar */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 4, position: 'relative' }}>
        {/* Conventional commit type dropdown */}
        <div ref={commitTypesRef} style={{ position: 'relative' }}>
          <button
            onClick={() => { setShowCommitTypes(!showCommitTypes); setShowTemplates(false) }}
            title="Conventional commit type"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 3,
              padding: '3px 8px',
              fontSize: 10,
              fontWeight: 600,
              background: 'var(--bg-tertiary, #2d333b)',
              border: '1px solid var(--border)',
              borderRadius: 4,
              color: 'var(--text-secondary)',
              cursor: 'pointer',
            }}
            className="source-control-action-btn"
          >
            <List size={11} />
            Type
            <ChevronDown size={9} />
          </button>
          {showCommitTypes && (
            <div style={{
              position: 'absolute',
              left: 0,
              top: '100%',
              marginTop: 2,
              width: 200,
              background: 'var(--bg-secondary)',
              border: '1px solid var(--border)',
              borderRadius: 6,
              boxShadow: '0 4px 16px rgba(0,0,0,0.4)',
              zIndex: 60,
              padding: 4,
            }}>
              {CONVENTIONAL_COMMIT_TYPES.map(ct => (
                <div
                  key={ct.type}
                  onClick={() => handleConventionalCommitType(ct.type)}
                  className="source-control-file-item"
                  style={{
                    padding: '4px 8px',
                    fontSize: 11,
                    cursor: 'pointer',
                    borderRadius: 3,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <span style={{
                    fontWeight: 700,
                    color: ct.color,
                    fontFamily: 'var(--font-mono, "Cascadia Code", "Fira Code", Consolas, monospace)',
                    fontSize: 10,
                    minWidth: 55,
                  }}>
                    {ct.label}
                  </span>
                  <span style={{ color: 'var(--text-disabled, #545d68)', fontSize: 10 }}>
                    {ct.description}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Templates dropdown */}
        <div ref={templatesRef} style={{ position: 'relative' }}>
          <button
            onClick={() => { setShowTemplates(!showTemplates); setShowCommitTypes(false) }}
            title="Saved commit templates"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 3,
              padding: '3px 8px',
              fontSize: 10,
              fontWeight: 600,
              background: 'var(--bg-tertiary, #2d333b)',
              border: '1px solid var(--border)',
              borderRadius: 4,
              color: 'var(--text-secondary)',
              cursor: 'pointer',
            }}
            className="source-control-action-btn"
          >
            <Bookmark size={11} />
            Templates
            {savedTemplates.length > 0 && (
              <span style={{
                background: 'var(--accent-blue, #388bfd)',
                color: '#fff',
                borderRadius: 6,
                padding: '0 4px',
                fontSize: 9,
                lineHeight: '14px',
                fontWeight: 700,
              }}>
                {savedTemplates.length}
              </span>
            )}
          </button>
          {showTemplates && (
            <div style={{
              position: 'absolute',
              left: 0,
              top: '100%',
              marginTop: 2,
              width: 240,
              background: 'var(--bg-secondary)',
              border: '1px solid var(--border)',
              borderRadius: 6,
              boxShadow: '0 4px 16px rgba(0,0,0,0.4)',
              zIndex: 60,
              padding: 4,
            }}>
              {savedTemplates.length === 0 ? (
                <div style={{ padding: '8px', fontSize: 11, color: 'var(--text-disabled, #545d68)', textAlign: 'center' }}>
                  No saved templates
                </div>
              ) : (
                savedTemplates.map(t => (
                  <div
                    key={t.id}
                    className="source-control-file-item"
                    style={{
                      padding: '4px 8px',
                      fontSize: 11,
                      cursor: 'pointer',
                      borderRadius: 3,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                    }}
                  >
                    <span
                      style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                      onClick={() => handleApplyTemplate(t.template)}
                      title={t.template}
                    >
                      <span style={{ fontWeight: 600 }}>{t.name}</span>
                      <span style={{ opacity: 0.5, marginLeft: 4, fontSize: 10 }}>{t.template.substring(0, 30)}</span>
                    </span>
                    <button
                      onClick={(e) => { e.stopPropagation(); handleDeleteTemplate(t.id) }}
                      title="Delete template"
                      style={{
                        background: 'none',
                        border: 'none',
                        cursor: 'pointer',
                        padding: 2,
                        color: 'var(--text-disabled, #545d68)',
                        display: 'flex',
                        alignItems: 'center',
                        flexShrink: 0,
                      }}
                      className="source-control-action-btn"
                    >
                      <X size={11} />
                    </button>
                  </div>
                ))
              )}
              <div style={{ borderTop: '1px solid var(--border)', marginTop: 2, paddingTop: 2 }}>
                {!showSaveTemplate ? (
                  <div
                    onClick={() => { if (commitMessage.trim()) setShowSaveTemplate(true); else addToast({ type: 'info', message: 'Write a commit message first' }) }}
                    className="source-control-file-item"
                    style={{
                      padding: '4px 8px',
                      fontSize: 11,
                      cursor: 'pointer',
                      borderRadius: 3,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4,
                      color: 'var(--accent-blue, #388bfd)',
                    }}
                  >
                    <BookmarkPlus size={12} />
                    Save current as template
                  </div>
                ) : (
                  <div style={{ padding: '4px', display: 'flex', gap: 4 }}>
                    <input
                      autoFocus
                      value={templateName}
                      onChange={(e) => setTemplateName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleSaveTemplate()
                        if (e.key === 'Escape') { setShowSaveTemplate(false); setTemplateName('') }
                      }}
                      placeholder="Template name..."
                      style={{
                        flex: 1,
                        padding: '3px 6px',
                        background: 'var(--bg-primary)',
                        border: '1px solid var(--border)',
                        borderRadius: 3,
                        color: 'var(--text-primary)',
                        fontSize: 10,
                        outline: 'none',
                      }}
                    />
                    <button
                      onClick={handleSaveTemplate}
                      style={{
                        padding: '3px 6px',
                        fontSize: 10,
                        fontWeight: 600,
                        background: 'var(--accent-blue, #388bfd)',
                        border: 'none',
                        borderRadius: 3,
                        color: '#fff',
                        cursor: 'pointer',
                      }}
                    >
                      Save
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        <span style={{ flex: 1 }} />
      </div>

      <div style={{ position: 'relative' }}>
        <textarea
          ref={inputRef}
          value={commitMessage}
          onChange={(e) => setCommitMessage(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={`Message (${formatKeybinding('Ctrl+Enter')} to commit)`}
          rows={2}
          style={{
            width: '100%',
            background: 'var(--bg-primary)',
            border: '1px solid var(--border)',
            borderRadius: 6,
            color: 'var(--text-primary)',
            fontSize: 12,
            padding: '6px 8px',
            resize: 'vertical',
            fontFamily: 'inherit',
            outline: 'none',
            boxSizing: 'border-box',
            lineHeight: 1.4,
          }}
        />
      </div>
      <button
        onClick={onCommit}
        disabled={!commitMessage.trim() || committing}
        aria-busy={committing}
        style={{
          width: '100%',
          marginTop: 6,
          padding: '5px 12px',
          borderRadius: 6,
          border: 'none',
          fontSize: 12,
          fontWeight: 600,
          cursor: commitMessage.trim() && !committing ? 'pointer' : 'default',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 6,
          background: commitMessage.trim()
            ? 'var(--accent-green, #3fb950)'
            : 'var(--bg-tertiary, #2d333b)',
          color: commitMessage.trim()
            ? '#fff'
            : 'var(--text-disabled, #545d68)',
          opacity: commitMessage.trim() ? 1 : 0.6,
          transition: 'background 0.15s, opacity 0.15s',
        }}
      >
        <Check size={14} />
        Commit
      </button>
    </div>
  )
}
