import { useState, useCallback, useEffect, useMemo, useRef } from 'react'
import { ChevronRight, ChevronDown, Copy, Search } from 'lucide-react'
import { useToastStore } from '@/store/toast'

type PathSegment = string | number

// ── Styles ──────────────────────────────────────────────
const colors = {
  string: '#98c379',
  number: '#61afef',
  boolean: '#d19a66',
  null: '#636d83',
  key: '#e5c07b',
  bracket: '#abb2bf',
  count: '#636d83',
}

function getType(val: unknown): string {
  if (val === null) return 'null'
  if (Array.isArray(val)) return 'array'
  return typeof val
}

function copyToClipboard(text: string) {
  navigator.clipboard.writeText(text).catch(() => {})
}

// ── Targeted text edits ─────────────────────────────────
// An edit replaces only the source text of one value. Re-serialising the
// parsed document would reformat the file and round integers above 2^53.

const JSON_WS = new Set([' ', '\t', '\n', '\r'])

function skipWs(text: string, i: number): number {
  while (i < text.length && JSON_WS.has(text[i])) i++
  return i
}

/** Offset just past the string literal that starts at `i`. */
function stringEnd(text: string, i: number): number {
  i++
  while (i < text.length) {
    if (text[i] === '\\') i += 2
    else if (text[i] === '"') return i + 1
    else i++
  }
  return i
}

/** Offset just past the JSON value that starts at `i`. */
function valueEnd(text: string, i: number): number {
  const c = text[i]
  if (c === '"') return stringEnd(text, i)
  if (c === '{' || c === '[') {
    let depth = 0
    while (i < text.length) {
      const ch = text[i]
      if (ch === '"') { i = stringEnd(text, i); continue }
      if (ch === '{' || ch === '[') depth++
      else if (ch === '}' || ch === ']') {
        depth--
        if (depth === 0) return i + 1
      }
      i++
    }
    return i
  }
  while (i < text.length && !JSON_WS.has(text[i]) && text[i] !== ',' && text[i] !== '}' && text[i] !== ']') i++
  return i
}

/** Offset of the child `key` of the object/array starting at `start`; the last duplicate key wins, as in JSON.parse. */
function childStart(text: string, start: number, key: PathSegment): number | null {
  let i = skipWs(text, start + 1)
  if (text[start] === '{' && typeof key === 'string') {
    let found: number | null = null
    while (text[i] === '"') {
      const keyEnd = stringEnd(text, i)
      const name: unknown = JSON.parse(text.slice(i, keyEnd))
      i = skipWs(text, skipWs(text, keyEnd) + 1) // past ':'
      if (name === key) found = i
      const end = valueEnd(text, i)
      if (end <= i) return null
      i = skipWs(text, end)
      if (text[i] === ',') i = skipWs(text, i + 1)
    }
    return found
  }
  if (text[start] === '[' && typeof key === 'number') {
    for (let index = 0; i < text.length && text[i] !== ']'; index++) {
      if (index === key) return i
      const end = valueEnd(text, i)
      if (end <= i) return null
      i = skipWs(text, end)
      if (text[i] === ',') i = skipWs(text, i + 1)
    }
  }
  return null
}

/**
 * Replace the value at `segments` in the JSON `text` with the JSON `literal`,
 * leaving every other byte as it was. Returns null when the path is not found.
 */
export function replaceJsonValue(text: string, segments: PathSegment[], literal: string): string | null {
  let start = skipWs(text, 0)
  for (const key of segments) {
    const next = childStart(text, start, key)
    if (next === null) return null
    start = next
  }
  return text.slice(0, start) + literal + text.slice(valueEnd(text, start))
}

/**
 * JSON text for an edited primitive, or null when nothing changed. Strings
 * stay strings ("3000" stays "3000"); other values take a typed JSON literal,
 * and text that is not one becomes a string.
 */
export function editedLiteral(previous: unknown, text: string): string | null {
  if (typeof previous === 'string') return text === previous ? null : JSON.stringify(text)
  if (text === JSON.stringify(previous)) return null
  const trimmed = text.trim()
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (parsed === null || typeof parsed === 'number' || typeof parsed === 'boolean') return trimmed
  } catch { /* not a JSON literal */ }
  return JSON.stringify(text)
}

/**
 * True when `segments` still leads to the value it led to in `before`. An item
 * of an array has no name, only a place, and an insertion moves it: it counts
 * as the same only while its content is.
 */
export function isSameTarget(before: unknown, after: unknown, segments: PathSegment[]): boolean {
  let a = before
  let b = after
  for (const key of segments) {
    if (a === null || typeof a !== 'object' || b === null || typeof b !== 'object') return false
    if (Array.isArray(a) !== Array.isArray(b) || !Object.hasOwn(b, key)) return false
    a = (a as Record<PathSegment, unknown>)[key]
    b = (b as Record<PathSegment, unknown>)[key]
    if (typeof key === 'number' && JSON.stringify(a) !== JSON.stringify(b)) return false
  }
  return JSON.stringify(a) === JSON.stringify(b)
}

/** The document an edit was started on, the value and the text its box opened with. */
interface EditStart { doc: unknown; value: unknown; text: string }

// ── Filtering ───────────────────────────────────────────
/** Children rendered at first under one node; "Show N more" adds this many again. */
export const JSON_CHILD_PAGE = 100

// Last answer per object, so one keystroke walks each subtree at most once
// instead of every ancestor re-serialising it.
const subtreeMatchCache = new WeakMap<object, { filter: string; result: boolean }>()

/** True when any key or primitive value in `val` contains `filter` (lowercase). */
export function subtreeMatches(val: unknown, filter: string): boolean {
  if (val === null || typeof val !== 'object') return JSON.stringify(val).toLowerCase().includes(filter)
  const cached = subtreeMatchCache.get(val)
  if (cached && cached.filter === filter) return cached.result
  let result = false
  if (Array.isArray(val)) {
    result = val.some(child => subtreeMatches(child, filter))
  } else {
    for (const [k, child] of Object.entries(val as Record<string, unknown>)) {
      if (k.toLowerCase().includes(filter) || subtreeMatches(child, filter)) {
        result = true
        break
      }
    }
  }
  subtreeMatchCache.set(val, { filter, result })
  return result
}

// ── JsonNode (recursive) ────────────────────────────────
function JsonNode({
  name,
  value,
  path,
  segments,
  depth,
  defaultExpanded,
  filter,
  getDoc,
  onEdit,
}: {
  name: string | number | null
  value: unknown
  path: string
  segments: PathSegment[]
  depth: number
  defaultExpanded: boolean
  filter: string
  getDoc: () => unknown
  /** `startDoc` is the document as it was when the edit began. */
  onEdit: (segments: PathSegment[], literal: string, startDoc: unknown) => void
}) {
  const [expanded, setExpanded] = useState(defaultExpanded && depth < 2)
  const [editing, setEditing] = useState(false)
  const [editValue, setEditValue] = useState('')
  // Enter/Escape unmount the input, which may still fire blur: end each edit once.
  const editRef = useRef<EditStart | null>(null)
  const finishEditRef = useRef(() => {})
  // React delivers no blur for an input it removes. Switching tabs with the
  // keyboard while editing commits the value to this file, as a click does.
  useEffect(() => () => finishEditRef.current(), [])
  const [copied, setCopied] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [visibleCount, setVisibleCount] = useState(JSON_CHILD_PAGE)

  const type = getType(value)
  const isExpandable = type === 'object' || type === 'array'

  const entries = useMemo(() => {
    if (!isExpandable) return []
    if (type === 'array') return (value as unknown[]).map((v, i) => ({ key: i, val: v }))
    return Object.entries(value as Record<string, unknown>).map(([k, v]) => ({ key: k, val: v }))
  }, [value, type, isExpandable])

  const filteredEntries = useMemo(() => {
    if (!filter) return entries
    return entries.filter(({ key, val }) => String(key).toLowerCase().includes(filter) || subtreeMatches(val, filter))
  }, [entries, filter])

  const matchesFilter = !filter ||
    (name !== null && String(name).toLowerCase().includes(filter)) ||
    (!isExpandable && JSON.stringify(value).toLowerCase().includes(filter))

  if (!isExpandable && filter && !matchesFilter) return null

  const handleCopyPath = (e: React.MouseEvent) => {
    e.stopPropagation()
    copyToClipboard(path)
    setCopied(true)
    setTimeout(() => setCopied(false), 1200)
  }

  const handleStartEdit = () => {
    if (isExpandable) return
    const text = type === 'string' ? (value as string) : JSON.stringify(value)
    editRef.current = { doc: getDoc(), value, text }
    setEditing(true)
    setEditValue(text)
  }

  const handleFinishEdit = () => {
    const start = editRef.current
    if (!start) return
    editRef.current = null
    setEditing(false)
    // Nothing typed: writing the text the box opened with would undo a change
    // made to the file since.
    if (editValue === start.text) return
    const literal = editedLiteral(start.value, editValue)
    if (literal !== null) onEdit(segments, literal, start.doc)
  }

  finishEditRef.current = handleFinishEdit

  const handleCancelEdit = () => {
    editRef.current = null
    setEditing(false)
  }

  const renderValue = () => {
    if (editing) {
      return (
        <input
          autoFocus
          value={editValue}
          onChange={(e) => setEditValue(e.target.value)}
          onBlur={handleFinishEdit}
          onKeyDown={(e) => { if (e.key === 'Enter') handleFinishEdit(); if (e.key === 'Escape') handleCancelEdit() }}
          style={{
            background: 'rgba(255,255,255,0.06)',
            border: '1px solid var(--accent-blue, #58a6ff)',
            borderRadius: 3,
            color: 'var(--text-primary)',
            padding: '1px 4px',
            fontSize: 12,
            fontFamily: 'var(--font-mono, monospace)',
            outline: 'none',
            minWidth: 60,
          }}
        />
      )
    }
    switch (type) {
      case 'string': return <span style={{ color: colors.string, cursor: 'pointer' }} onClick={handleStartEdit}>"{String(value)}"</span>
      case 'number': return <span style={{ color: colors.number, cursor: 'pointer' }} onClick={handleStartEdit}>{String(value)}</span>
      case 'boolean': return <span style={{ color: colors.boolean, cursor: 'pointer' }} onClick={handleStartEdit}>{String(value)}</span>
      case 'null': return <span style={{ color: colors.null, cursor: 'pointer', fontStyle: 'italic' }} onClick={handleStartEdit}>null</span>
      default: return <span>{String(value)}</span>
    }
  }

  const label = isExpandable
    ? type === 'array'
      ? `[] ${entries.length} item${entries.length !== 1 ? 's' : ''}`
      : `{} ${entries.length} propert${entries.length !== 1 ? 'ies' : 'y'}`
    : null

  return (
    <div style={{ marginLeft: depth > 0 ? 16 : 0 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 2,
          height: 22,
          fontSize: 12,
          fontFamily: 'var(--font-mono, monospace)',
          cursor: isExpandable ? 'pointer' : 'default',
          background: hovered ? 'rgba(255,255,255,0.03)' : 'transparent',
          borderRadius: 3,
          paddingRight: 4,
        }}
        onClick={() => isExpandable && setExpanded(!expanded)}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      >
        {isExpandable ? (
          expanded
            ? <ChevronDown size={12} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
            : <ChevronRight size={12} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
        ) : (
          <span style={{ width: 12, flexShrink: 0 }} />
        )}

        {name !== null && (
          <>
            <span style={{ color: colors.key }}>{typeof name === 'number' ? name : `"${name}"`}</span>
            <span style={{ color: colors.bracket, margin: '0 4px' }}>:</span>
          </>
        )}

        {isExpandable ? (
          <span style={{ color: colors.count, fontSize: 11 }}>{label}</span>
        ) : (
          renderValue()
        )}

        {hovered && (
          <button
            onClick={handleCopyPath}
            title={copied ? 'Copied!' : `Copy path: ${path}`}
            style={{
              marginLeft: 8,
              background: 'rgba(255,255,255,0.06)',
              border: 'none',
              borderRadius: 3,
              cursor: 'pointer',
              padding: '1px 4px',
              display: 'flex',
              alignItems: 'center',
              gap: 3,
              fontSize: 10,
              color: copied ? 'var(--accent-blue, #58a6ff)' : 'var(--text-muted)',
              flexShrink: 0,
            }}
          >
            <Copy size={10} />
            {copied ? 'Copied' : 'Path'}
          </button>
        )}
      </div>

      {isExpandable && expanded && (
        <div>
          {filteredEntries.slice(0, visibleCount).map(({ key, val }) => {
            const childPath = typeof key === 'number'
              ? `${path}[${key}]`
              : path ? `${path}.${key}` : String(key)
            return (
              <JsonNode
                key={String(key)}
                name={key}
                value={val}
                path={childPath}
                segments={[...segments, key]}
                depth={depth + 1}
                defaultExpanded={depth < 1}
                filter={filter}
                getDoc={getDoc}
                onEdit={onEdit}
              />
            )
          })}
          {filteredEntries.length > visibleCount && (
            <button
              onClick={(e) => { e.stopPropagation(); setVisibleCount(count => count + JSON_CHILD_PAGE) }}
              style={{ marginLeft: 16, background: 'none', border: 'none', color: 'var(--accent-blue, #58a6ff)', cursor: 'pointer', fontSize: 11, padding: '2px 0', fontFamily: 'var(--font-mono, monospace)' }}
            >
              Show {Math.min(JSON_CHILD_PAGE, filteredEntries.length - visibleCount)} more ({filteredEntries.length - visibleCount} hidden)
            </button>
          )}
          {filter && filteredEntries.length === 0 && (
            <div style={{ marginLeft: 16, fontSize: 11, color: 'var(--text-muted)', fontStyle: 'italic', padding: '2px 0' }}>
              No matches
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ── Main Component ──────────────────────────────────────
export default function JsonTreeViewer({
  content,
  onChange,
}: {
  content: string
  onChange?: (newContent: string) => void
}) {
  const [filter, setFilter] = useState('')
  const { parsed, parseError } = useMemo(() => {
    try {
      return { parsed: JSON.parse(content), parseError: null }
    } catch (e: unknown) {
      return { parsed: null, parseError: (e as Error).message }
    }
  }, [content])

  // The text of the last render. A row removed by an external reload commits
  // its open edit while unmounting, through a callback of the render before:
  // applied to that render's text, the edit put the old file back.
  const latestRef = useRef<{ content: string; doc: unknown; valid: boolean }>({ content, doc: parsed, valid: true })
  latestRef.current = { content, doc: parsed, valid: parseError === null }
  const getDoc = useCallback(() => latestRef.current.doc, [])

  const handleEdit = useCallback((segments: PathSegment[], literal: string, startDoc: unknown) => {
    const { content: current, doc, valid } = latestRef.current
    if (!onChange) return
    if (!valid || !isSameTarget(startDoc, doc, segments)) {
      useToastStore.getState().addToast({
        type: 'warning',
        message: 'The value was not changed: the file changed while you were editing it. Edit it again.',
      })
      return
    }
    const next = replaceJsonValue(current, segments, literal)
    if (next !== null && next !== current) onChange(next)
  }, [onChange])

  if (parseError) {
    return (
      <div style={{
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        color: 'var(--text-muted)',
        fontSize: 13,
      }}>
        <div style={{ color: '#f85149', marginBottom: 8 }}>Invalid JSON</div>
        <div style={{ fontSize: 11, opacity: 0.7, maxWidth: 400, textAlign: 'center' }}>{parseError}</div>
      </div>
    )
  }

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: 'var(--bg-primary)' }}>
      {/* Search bar */}
      <div style={{
        padding: '6px 8px',
        borderBottom: '1px solid var(--border)',
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        flexShrink: 0,
      }}>
        <Search size={12} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value.toLowerCase())}
          placeholder="Filter properties..."
          style={{
            flex: 1,
            background: 'transparent',
            border: 'none',
            color: 'var(--text-primary)',
            fontSize: 12,
            fontFamily: 'var(--font-mono, monospace)',
            outline: 'none',
          }}
        />
        {filter && (
          <button
            onClick={() => setFilter('')}
            style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: 0, fontSize: 11 }}
          >
            Clear
          </button>
        )}
      </div>

      {/* Tree */}
      <div style={{ flex: 1, overflow: 'auto', padding: '4px 8px' }}>
        <JsonNode
          name={null}
          value={parsed}
          path=""
          segments={[]}
          depth={0}
          defaultExpanded={true}
          filter={filter}
          getDoc={getDoc}
          onEdit={handleEdit}
        />
      </div>
    </div>
  )
}
