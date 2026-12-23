import { memo } from 'react'
import { CheckSquare, ChevronDown, ChevronRight, FileText, Minus, Plus, RotateCw, Square, Trash2 } from 'lucide-react'
import { dirName, fileName, STATUS_COLORS, STATUS_LABELS, type GitFile } from './files'
import type { InlineDiffContent } from './inlineDiff'

const MONO_FONT = 'var(--font-mono, "Cascadia Code", "Fira Code", Consolas, monospace)'

const noteStyle: React.CSSProperties = {
  padding: '6px 10px',
  fontSize: 11,
  color: 'var(--text-disabled, #545d68)',
  fontFamily: MONO_FONT,
}

const getDiffLineStyle = (line: string): React.CSSProperties => {
  if (line.startsWith('@@')) {
    return {
      background: 'rgba(130, 100, 210, 0.12)',
      color: '#b392f0',
    }
  }
  if (line.startsWith('+')) {
    return {
      background: 'rgba(63, 185, 80, 0.1)',
      color: '#3fb950',
    }
  }
  if (line.startsWith('-')) {
    return {
      background: 'rgba(248, 81, 73, 0.1)',
      color: '#f85149',
    }
  }
  return {}
}

/** Memoized: up to 2,000 lines, re-rendered only when the diff is fetched again. */
const InlineDiff = memo(function InlineDiff({ diff: { hunks, message, hiddenLines } }: { diff: InlineDiffContent }) {
  return (
    <div
      style={{
        marginLeft: 20,
        marginRight: 8,
        marginBottom: 4,
        borderRadius: 4,
        border: '1px solid var(--border, #3d444d)',
        overflow: 'hidden',
        background: 'var(--bg-primary)',
      }}
    >
      {hunks.length === 0 && <div style={noteStyle}>{message}</div>}
      {hunks.map((hunk, hunkIdx) => (
        <div key={hunkIdx}>
          {/* Hunk header. No per-hunk staging: no IPC applies a partial patch. */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              padding: '2px 8px',
              background: 'rgba(130, 100, 210, 0.08)',
              borderBottom: '1px solid var(--border, #3d444d)',
              fontSize: 11,
              fontFamily: MONO_FONT,
              color: '#b392f0',
              gap: 6,
            }}
          >
            <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {hunk.header}
            </span>
          </div>
          {/* Hunk lines */}
          {hunk.lines.slice(1).map((line, lineIdx) => {
            const lineStyle = getDiffLineStyle(line)
            return (
              <div
                key={lineIdx}
                style={{
                  display: 'flex',
                  minHeight: 18,
                  fontSize: 11,
                  fontFamily: MONO_FONT,
                  lineHeight: 1.5,
                  ...lineStyle,
                }}
              >
                <span
                  style={{
                    width: 32,
                    flexShrink: 0,
                    textAlign: 'right',
                    paddingRight: 6,
                    color: 'var(--text-disabled, #545d68)',
                    userSelect: 'none',
                    opacity: 0.5,
                    borderRight: '1px solid var(--border)',
                    fontSize: 10,
                  }}
                >
                  {lineIdx + 1}
                </span>
                <pre
                  style={{
                    margin: 0,
                    paddingLeft: 6,
                    paddingRight: 6,
                    whiteSpace: 'pre',
                    fontFamily: 'inherit',
                    fontSize: 'inherit',
                    lineHeight: 'inherit',
                  }}
                >
                  {line}
                </pre>
              </div>
            )
          })}
        </div>
      ))}
      {hiddenLines > 0 && (
        <div style={noteStyle}>
          Diff truncated: {hiddenLines.toLocaleString('en-US')} more {hiddenLines === 1 ? 'line' : 'lines'} not shown
        </div>
      )}
    </div>
  )
})

interface ChangeRowProps {
  path: string
  state: GitFile['state']
  origPath?: string
  isStaged: boolean
  isChecked: boolean
  isExpanded: boolean
  isLoadingDiff: boolean
  /** Only while expanded. */
  diff?: InlineDiffContent
  onToggleDiff: (path: string, isStaged: boolean, isExpanded: boolean) => void
  onToggleCheck: (path: string) => void
  onStage: (path: string) => void
  onUnstage: (path: string, origPath?: string) => void
  onDiscard: (path: string, state: GitFile['state']) => void
}

/**
 * One changed file. Memoized, with plain values instead of the file object: a
 * status answer makes new objects for every file when a single one changed.
 */
export const ChangeRow = memo(function ChangeRow({
  path, state, origPath, isStaged, isChecked, isExpanded, isLoadingDiff, diff,
  onToggleDiff, onToggleCheck, onStage, onUnstage, onDiscard,
}: ChangeRowProps) {
  const color = STATUS_COLORS[state]
  const label = STATUS_LABELS[state]

  return (
    <div>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          height: 26,
          paddingLeft: 8,
          paddingRight: 8,
          fontSize: 12,
          cursor: 'pointer',
          userSelect: 'none',
        }}
        className="source-control-file-item"
        onClick={() => onToggleDiff(path, isStaged, isExpanded)}
      >
        {/* Checkbox for multi-select staging */}
        {!isStaged && (
          <div
            role="checkbox"
            aria-checked={isChecked}
            aria-label={`Select ${path}`}
            tabIndex={0}
            onClick={(e) => { e.stopPropagation(); onToggleCheck(path) }}
            onKeyDown={(e) => {
              if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); onToggleCheck(path) }
            }}
            style={{
              width: 16,
              height: 16,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              marginRight: 4,
              flexShrink: 0,
              cursor: 'pointer',
              color: isChecked ? 'var(--accent-blue, #388bfd)' : 'var(--text-disabled, #545d68)',
            }}
            title="Select for batch staging"
          >
            {isChecked ? <CheckSquare size={13} /> : <Square size={13} />}
          </div>
        )}
        {isStaged && <div style={{ width: 20, flexShrink: 0 }} />}

        {/* Expand/collapse indicator */}
        <div style={{ width: 14, flexShrink: 0, display: 'flex', alignItems: 'center' }}>
          {isLoadingDiff ? (
            <RotateCw size={10} style={{ animation: 'spin 1s linear infinite', opacity: 0.5 }} />
          ) : isExpanded ? (
            <ChevronDown size={12} style={{ opacity: 0.5 }} />
          ) : (
            <ChevronRight size={12} style={{ opacity: 0.5 }} />
          )}
        </div>

        {/* Status dot */}
        <div
          style={{
            width: 6,
            height: 6,
            borderRadius: '50%',
            backgroundColor: color,
            marginRight: 6,
            flexShrink: 0,
          }}
        />

        {/* File icon */}
        <FileText size={14} style={{ marginRight: 6, flexShrink: 0, opacity: 0.6 }} />

        {/* File name and path */}
        <span
          style={{
            flex: 1,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
          title={path}
        >
          {fileName(path)}
          {dirName(path) && (
            <span style={{ opacity: 0.5, marginLeft: 4 }}>
              {dirName(path)}
            </span>
          )}
        </span>

        {/* Status badge */}
        <span
          style={{
            color,
            fontWeight: 600,
            fontSize: 11,
            marginRight: 4,
            flexShrink: 0,
            width: 14,
            textAlign: 'center',
          }}
        >
          {label}
        </span>

        {/* Action buttons */}
        <div
          style={{ display: 'flex', gap: 2, flexShrink: 0 }}
          onClick={(e) => e.stopPropagation()}
        >
          {isStaged ? (
            <button
              onClick={() => onUnstage(path, origPath)}
              title="Unstage"
              style={{
                background: 'none',
                border: 'none',
                cursor: 'pointer',
                padding: 2,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: 3,
                color: 'var(--text-secondary)',
              }}
              className="source-control-action-btn"
            >
              <Minus size={14} />
            </button>
          ) : (
            <>
              <button
                onClick={() => onDiscard(path, state)}
                title={state === 'untracked' ? 'Delete Untracked' : 'Discard Changes'}
                style={{
                  background: 'none',
                  border: 'none',
                  cursor: 'pointer',
                  padding: 2,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: 3,
                  color: 'var(--text-secondary)',
                }}
                className="source-control-action-btn"
              >
                <Trash2 size={14} />
              </button>
              <button
                onClick={() => onStage(path)}
                title="Stage"
                style={{
                  background: 'none',
                  border: 'none',
                  cursor: 'pointer',
                  padding: 2,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: 3,
                  color: 'var(--text-secondary)',
                }}
                className="source-control-action-btn"
              >
                <Plus size={14} />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Inline diff expansion */}
      {isExpanded && diff && <InlineDiff diff={diff} />}
    </div>
  )
})
