import { useState, useCallback, useRef, useEffect, useLayoutEffect, useMemo } from 'react'
import { Search, ChevronRight, FileText, Loader2, Replace, X, ChevronsUpDown, ChevronsDownUp, ListFilter, AlignJustify, FileOutput, History, Copy, FolderOpen, Undo2, Eye, ArrowDown, ArrowUp } from 'lucide-react'
import type { FileSearchMatch } from '@shared/ipc-contract'
import { modelPathFor, monaco } from '@/monaco/setup'
import { useEditorStore } from '@/store/editor'
import { useFileStore } from '@/store/files'
import { useToastStore } from '@/store/toast'
import { useWorkspaceStore } from '@/store/workspace'
import { isImeComposing } from '@/utils/ime'
import { ipcErrorMessage, writeFileChecked } from '@/utils/ipcResult'
import { formatKeybinding } from '@/utils/keybindings'
import { openFileInEditor } from '@/utils/openFileInEditor'
import {
  buildSearchPattern,
  replaceListedLines,
  replaceMatches,
  searchOpenBuffers,
  splitPatterns,
  type ListedLine,
  type SearchFlags,
} from '@/utils/searchReplace'

interface MatchEntry {
  line: number
  text: string
  dismissed?: boolean
}

interface GroupedResult {
  filePath: string
  fileName: string
  matches: MatchEntry[]
  dismissed?: boolean
}

/** What produced the listed results; replacing uses exactly this, not the current inputs. */
interface SearchSpec {
  query: string
  flags: SearchFlags
  /** 'buffers' when "Open Only" listed the open editors' unsaved text. */
  source: 'disk' | 'buffers'
  truncated: boolean
  /** The inputs (folder, query, toggles, filters) it was run with; differs once any of them is edited. */
  inputsKey: string
}

/** One file changed by a replace, with the text it wrote, so undo can tell whether it was changed since. */
interface ReplacedFile {
  filePath: string
  before: string
  after: string
  inBuffer: boolean
}

type UndoEntry = ReplacedFile[]

function baseName(filePath: string): string {
  return filePath.replace(/\\/g, '/').split('/').pop() || filePath
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n !== 1 ? 's' : ''}`
}

/** Up to three "name (reason)" entries, for a toast. */
function describeSkipped(skipped: string[]): string {
  const shown = skipped.slice(0, 3).join(', ')
  return skipped.length > 3 ? `${shown} and ${skipped.length - 3} more` : shown
}

/**
 * Put the cursor on `line` in the editor showing `filePath`. A tab that was
 * just opened or switched to shows up in Monaco only after the editor panel
 * re-renders (which also restores the file's saved scroll position), so this
 * waits up to about a second of frames for it.
 */
function revealLineInEditor(filePath: string, line: number) {
  const uri = modelPathFor(filePath)
  let frames = 0
  const attempt = () => {
    const editor = monaco.editor.getEditors().find((e) => e.getModel()?.uri.toString() === uri)
    if (editor) {
      editor.revealLineInCenter(line)
      editor.setPosition({ lineNumber: line, column: 1 })
      editor.focus()
    } else if (++frames < 60) {
      requestAnimationFrame(attempt)
    }
  }
  attempt()
}

const SEARCH_HISTORY_KEY = 'orion-search-history'
const MAX_HISTORY = 10

const FILE_TYPE_CHIPS = [
  { label: '*.ts', ext: '.ts' },
  { label: '*.tsx', ext: '.tsx' },
  { label: '*.js', ext: '.js' },
  { label: '*.jsx', ext: '.jsx' },
  { label: '*.css', ext: '.css' },
  { label: '*.scss', ext: '.scss' },
  { label: '*.json', ext: '.json' },
  { label: '*.html', ext: '.html' },
  { label: '*.md', ext: '.md' },
  { label: '*.py', ext: '.py' },
]

function loadSearchHistory(): string[] {
  try {
    const raw = localStorage.getItem(SEARCH_HISTORY_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) return parsed.slice(0, MAX_HISTORY)
    }
  } catch {}
  return []
}

function saveSearchHistory(history: string[]) {
  try {
    localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(history.slice(0, MAX_HISTORY)))
  } catch {}
}

function addToHistory(history: string[], query: string): string[] {
  const trimmed = query.trim()
  if (!trimmed) return history
  const filtered = history.filter(h => h !== trimmed)
  return [trimmed, ...filtered].slice(0, MAX_HISTORY)
}

// Styles as constants to reduce inline noise
const inputStyle: React.CSSProperties = {
  // Without minWidth 0 an input keeps its intrinsic width and pushes the buttons beside it out of the panel.
  flex: 1, minWidth: 0, padding: '6px 10px', background: 'transparent',
  border: 'none', outline: 'none', fontSize: 12, color: 'var(--text-primary)',
}

const filterInputStyle: React.CSSProperties = {
  flex: 1, minWidth: 0, padding: '4px 10px', background: 'transparent',
  border: 'none', outline: 'none', fontSize: 11, color: 'var(--text-primary)',
}

const inputWrapStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center',
  background: 'var(--bg-primary)', border: '1px solid var(--border)',
  borderRadius: 'var(--radius-md)', overflow: 'hidden',
}

// The app-wide 32px button minimum does not fit these rows in a 260px sidebar.
const compactBtn: React.CSSProperties = { minWidth: 22, minHeight: 22 }

const toggleBtnBase: React.CSSProperties = {
  ...compactBtn,
  padding: '2px 4px', borderRadius: 3, fontSize: 11, fontWeight: 700,
  fontFamily: 'var(--font-mono)', border: 'none', cursor: 'pointer',
}

const iconBtnStyle: React.CSSProperties = {
  ...compactBtn,
  padding: 2, borderRadius: 3, color: 'var(--text-muted)',
  background: 'transparent', border: 'none', cursor: 'pointer',
  display: 'flex', alignItems: 'center', justifyContent: 'center',
}

const chipBtnBase: React.CSSProperties = {
  padding: '1px 6px', borderRadius: 10, fontSize: 10, fontFamily: 'var(--font-mono)',
  border: '1px solid var(--border)', cursor: 'pointer', transition: 'all 0.1s',
  whiteSpace: 'nowrap',
}

/** One stretch of a listed line: plain text, or a match with what replaces it. */
interface LineSegment {
  text: string
  match: boolean
  replaced?: string
}

/**
 * Split a listed line at the matches of `pattern` (which has the `g` flag).
 * By position: `split()` with a capturing pattern also returns the query's own
 * groups, so `(foo)bar` showed "foobarfoo". Each replacement is made in the
 * whole line, so groups and lookarounds resolve as they do in the real replace.
 */
function lineSegments(text: string, pattern: RegExp, replacement?: { text: string; literal: boolean }): LineSegment[] {
  const segments: LineSegment[] = []
  let end = 0
  for (const m of text.matchAll(pattern)) {
    if (m.index > end) segments.push({ text: text.slice(end, m.index), match: false })
    end = m.index + m[0].length
    let replaced: string | undefined
    if (replacement) {
      // Sticky and not global: replaces only the match at this position.
      const here = new RegExp(pattern.source, `${pattern.flags.replace('g', '')}y`)
      here.lastIndex = m.index
      const line = replaceMatches(text, here, replacement.text, replacement.literal)
      replaced = line.slice(m.index, line.length - (text.length - end))
    }
    // An empty match (such as `^`) has nothing to highlight, only something to insert.
    if (m[0] || replaced) segments.push({ text: m[0], match: true, replaced })
  }
  if (end < text.length) segments.push({ text: text.slice(end), match: false })
  return segments
}

/** Show the file (an open tab as it is, unsaved edits included) and put the cursor on `line`. */
async function openResult(filePath: string, line?: number): Promise<boolean> {
  const editor = useEditorStore.getState()
  if (editor.openFiles.some((f) => f.path === filePath)) editor.setActiveFile(filePath)
  else if (!(await openFileInEditor(filePath))) return false
  if (line) revealLineInEditor(filePath, line)
  return true
}

// Whether Search was asked for and not focused yet. True at first: this module
// is loaded when Search is first opened, after the event that opened it.
let focusRequested = true
window.addEventListener('orion:show-search', () => { focusRequested = true })

const NO_EXCLUDES: string[] = []

/** A hand-written list, or none if it is not one. Returns the same array each time, as a store selector must. */
function validPatterns(value: unknown): string[] {
  return Array.isArray(value) && value.every((pattern) => typeof pattern === 'string') ? value : NO_EXCLUDES
}

export default function SearchPanel() {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<GroupedResult[]>([])
  const [searchSpec, setSearchSpec] = useState<SearchSpec | null>(null)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [searching, setSearching] = useState(false)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [useRegex, setUseRegex] = useState(false)
  const [wholeWord, setWholeWord] = useState(false)
  const [replaceQuery, setReplaceQuery] = useState('')
  const [showReplace, setShowReplace] = useState(false)
  const [includePattern, setIncludePattern] = useState('')
  const [excludePattern, setExcludePattern] = useState('')
  const [showFilters, setShowFilters] = useState(false)
  const [showContext, setShowContext] = useState(false)
  const [searchHistory, setSearchHistory] = useState<string[]>(loadSearchHistory)
  const [showHistoryDropdown, setShowHistoryDropdown] = useState(false)
  const [inputFocused, setInputFocused] = useState(false)
  const [previewReplace, setPreviewReplace] = useState(false)
  const [searchOpenOnly, setSearchOpenOnly] = useState(false)
  const [selectedChips, setSelectedChips] = useState<Set<string>>(new Set())
  const [undoStack, setUndoStack] = useState<UndoEntry[]>([])
  const [activeMatchIndex, setActiveMatchIndex] = useState(-1)
  const inputRef = useRef<HTMLInputElement>(null)
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const handleSearchRef = useRef<(opts?: { remember?: boolean }) => void>(() => {})
  // Each search gets a number; an answer to an older one arriving late is dropped.
  const searchSeqRef = useRef(0)
  const historyDropdownRef = useRef<HTMLDivElement>(null)
  const resultsContainerRef = useRef<HTMLDivElement>(null)
  const openFile = useEditorStore((s) => s.openFile)
  const rootPath = useFileStore((s) => s.rootPath)
  const addToast = useToastStore((s) => s.addToast)
  // Only what .orion/settings.json says: the main process has its own default excludes.
  const workspaceExcludes = useWorkspaceStore((s) => validPatterns(s.workspaceOverrides.searchExcludes))

  // Build a flat list of all match refs for keyboard navigation
  const flatMatches = useMemo(() => {
    const flat: { filePath: string; fileName: string; line: number; text: string; resultIdx: number; matchIdx: number }[] = []
    results.forEach((r, ri) => {
      if (r.dismissed) return
      r.matches.forEach((m, mi) => {
        if (!m.dismissed) {
          flat.push({ filePath: r.filePath, fileName: r.fileName, line: m.line, text: m.text, resultIdx: ri, matchIdx: mi })
        }
      })
    })
    return flat
  }, [results])

  // A search scheduled by typing must not run after the panel is gone.
  useEffect(() => () => {
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current)
  }, [])

  // Focus the input on Ctrl+Shift+F, also when that is what opened this panel:
  // the event is over by the time it mounts, and the query was typed into the
  // code. Coming back with the sidebar (Ctrl+B, leaving Zen Mode) does not take
  // the focus from an editor or terminal in use.
  useEffect(() => {
    const focusInput = () => {
      focusRequested = false
      inputRef.current?.focus()
    }
    if (focusRequested || !document.activeElement?.closest('.monaco-editor, .xterm')) focusInput()
    window.addEventListener('orion:show-search', focusInput)
    return () => window.removeEventListener('orion:show-search', focusInput)
  }, [])

  // Close history dropdown on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (historyDropdownRef.current && !historyDropdownRef.current.contains(e.target as Node)) {
        setShowHistoryDropdown(false)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  // Global keyboard shortcuts for F4 / Shift+F4 navigation. A layout effect
  // swaps the listener in the same commit that shows new results, so an F4
  // pressed as soon as they appear is not handled with the old (empty) list.
  useLayoutEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'F4' && flatMatches.length > 0) {
        e.preventDefault()
        // Shift+F4 goes to the previous match, F4 to the next one; both wrap.
        // The file is opened here, not in a state updater, which React may
        // call twice.
        const prev = activeMatchIndex
        const next = e.shiftKey
          ? (prev <= 0 ? flatMatches.length - 1 : prev - 1)
          : (prev >= flatMatches.length - 1 ? 0 : prev + 1)
        setActiveMatchIndex(next)
        const m = flatMatches[next]
        if (m) openResult(m.filePath, m.line)
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [flatMatches, activeMatchIndex])

  // What a search run now would be run with.
  const inputsKey = JSON.stringify([rootPath, query, caseSensitive, useRegex, wholeWord, searchOpenOnly, includePattern, excludePattern, [...selectedChips].sort(), workspaceExcludes])

  const handleSearch = useCallback(async ({ remember = true }: { remember?: boolean } = {}) => {
    // Any search supersedes one the typing pause still has scheduled, which
    // would otherwise run again and reset the F4 position.
    if (searchDebounceRef.current) {
      clearTimeout(searchDebounceRef.current)
      searchDebounceRef.current = null
    }
    if (!query.trim() || !rootPath) return
    const seq = ++searchSeqRef.current
    const isCurrent = () => seq === searchSeqRef.current
    setSearching(true)
    setActiveMatchIndex(-1)

    // Searches run while typing are not history; Enter and the other explicit ones are.
    if (remember) {
      setSearchHistory(prev => {
        const updated = addToHistory(prev, query)
        saveSearchHistory(updated)
        return updated
      })
    }

    const flags: SearchFlags = { caseSensitive, regex: useRegex, wholeWord }
    const filters = { include: splitPatterns(includePattern), exclude: [...splitPatterns(excludePattern), ...workspaceExcludes], extensions: [...selectedChips] }
    try {
      let matches: FileSearchMatch[]
      let truncated = false
      if (searchOpenOnly) {
        matches = searchOpenBuffers(useEditorStore.getState().openFiles, rootPath, query, flags, filters)
      } else {
        // Filters go to the main process so they apply before its result limit.
        ;({ matches, truncated } = await window.api.searchFiles(rootPath, query, { ...flags, ...filters }))
      }
      if (!isCurrent()) return

      // Group by file
      const grouped = new Map<string, GroupedResult>()
      for (const match of matches) {
        if (!grouped.has(match.file)) {
          grouped.set(match.file, { filePath: match.file, fileName: baseName(match.file), matches: [] })
        }
        grouped.get(match.file)!.matches.push({ line: match.line, text: match.content })
      }
      const groupedResults = Array.from(grouped.values())
      setResults(groupedResults)
      setSearchSpec({ query, flags, source: searchOpenOnly ? 'buffers' : 'disk', truncated, inputsKey })
      setSearchError(null)
      setExpanded(new Set(groupedResults.map((r) => r.filePath)))
    } catch (err) {
      if (!isCurrent()) return
      setResults([])
      setSearchSpec(null)
      setSearchError(ipcErrorMessage(err))
    }
    setSearching(false)
  }, [query, caseSensitive, useRegex, wholeWord, rootPath, includePattern, excludePattern, searchOpenOnly, selectedChips, workspaceExcludes, inputsKey])

  handleSearchRef.current = handleSearch

  // The list must follow the toggles: it is what a replace changes. (Without a
  // query, as on mount, this does nothing.)
  useEffect(() => {
    handleSearchRef.current({ remember: false })
  }, [caseSensitive, useRegex, wholeWord, searchOpenOnly])

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (isImeComposing(e)) return
    if (e.key === 'Enter') {
      setShowHistoryDropdown(false)
      handleSearch()
    }
    if (e.key === 'Escape') {
      setShowHistoryDropdown(false)
    }
    // The keys the three buttons name. By position: Option+C types a "ç" on macOS.
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      const toggle = { KeyC: setCaseSensitive, KeyW: setWholeWord, KeyR: setUseRegex }[e.code]
      if (toggle) {
        e.preventDefault()
        toggle((on) => !on)
      }
    }
  }

  const toggleExpand = (path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      next.has(path) ? next.delete(path) : next.add(path)
      return next
    })
  }

  const findOpenTab = (filePath: string) => useEditorStore.getState().openFiles.find((f) => f.path === filePath)

  /** The disk now holds `content`: a clean tab shows it, a tab edited meanwhile keeps its edits and is flagged. */
  const syncTabWithDisk = (filePath: string, content: string) => {
    const tab = findOpenTab(filePath)
    if (!tab) return
    if (tab.isModified) useEditorStore.getState().markExternalChange(filePath)
    else useEditorStore.getState().reloadFileContent(filePath, content)
  }

  /**
   * Replace the listed matches of one file. Returns what changed, or why
   * nothing did. Results listed from disk are replaced in the file just read,
   * never over a tab with unsaved edits; "Open Only" results came from the
   * buffers, so those are edited in place and saved like any other edit.
   */
  const replaceInOneFile = async (filePath: string, listed: ListedLine[], spec: SearchSpec): Promise<(ReplacedFile & { count: number }) | string> => {
    const tab = findOpenTab(filePath)
    if (spec.source === 'buffers') {
      if (!tab) return 'no longer open'
      const out = replaceListedLines(tab.content, listed, spec.query, spec.flags, replaceQuery)
      if (!out.ok) return out.reason
      useEditorStore.getState().updateFileContent(filePath, out.content)
      return { filePath, before: tab.content, after: out.content, inBuffer: true, count: out.count }
    }
    if (tab?.isModified || tab?.hasExternalChange) return 'unsaved or conflicting changes in the editor'
    const { content: before, binary } = await window.api.readFile(filePath)
    // Images are read without their text, so their listed lines can never be checked.
    if (binary) return 'not a text file'
    const out = replaceListedLines(before, listed, spec.query, spec.flags, replaceQuery)
    if (!out.ok) return out.reason
    await writeFileChecked(filePath, out.content, `Replace in ${baseName(filePath)}`)
    syncTabWithDisk(filePath, out.content)
    return { filePath, before, after: out.content, inBuffer: false, count: out.count }
  }

  /** Replace exactly the matches the list shows (dismissed ones excluded), by the rules that listed them. */
  const replaceListed = async (targets: GroupedResult[]) => {
    const spec = searchSpec
    // The inputs were edited since the listed search, or a new one is still
    // running: the list is not what the user now asks to replace. Show the
    // current matches instead of changing the old ones.
    if (searching || (spec ? spec.inputsKey !== inputsKey : query.trim() !== '' && !searchError)) {
      addToast({ type: 'warning', message: 'Nothing was replaced: the search changed. Check the new results, then replace again.' })
      if (!searching) handleSearch()
      return
    }
    if (!spec) return
    const replaced: ReplacedFile[] = []
    const skipped: string[] = []
    let count = 0
    for (const target of targets) {
      const listed = target.dismissed ? [] : target.matches.filter((m) => !m.dismissed)
      if (listed.length === 0) continue
      try {
        const outcome = await replaceInOneFile(target.filePath, listed, spec)
        if (typeof outcome === 'string') {
          skipped.push(`${target.fileName} (${outcome})`)
        } else {
          count += outcome.count
          replaced.push(outcome)
        }
      } catch (err) {
        skipped.push(`${target.fileName} (${ipcErrorMessage(err)})`)
      }
    }
    if (replaced.length > 0) setUndoStack((prev) => [...prev, replaced])

    const where = spec.source === 'buffers' ? `${plural(replaced.length, 'open editor')}, not saved yet` : plural(replaced.length, 'file')
    const parts = [count > 0 ? `Replaced ${plural(count, 'occurrence')} in ${where}.` : 'Nothing was replaced.']
    if (skipped.length > 0) parts.push(`Skipped ${describeSkipped(skipped)}.`)
    if (spec.truncated && count > 0) parts.push('More matches exist than the list shows; search again to replace those.')
    addToast({
      type: count === 0 ? (skipped.length > 0 ? 'error' : 'warning') : skipped.length > 0 || spec.truncated ? 'warning' : 'success',
      message: parts.join(' '),
    })
    // The ref: the inputs may have been edited while the files were written.
    handleSearchRef.current()
  }

  /** Revert the last replace in every file that still holds exactly what it wrote. */
  const handleUndoLast = async () => {
    const last = undoStack[undoStack.length - 1]
    if (!last) return
    setUndoStack((prev) => prev.slice(0, -1))
    const notReverted: string[] = []
    for (const file of last) {
      const name = baseName(file.filePath)
      try {
        const tab = findOpenTab(file.filePath)
        if (file.inBuffer) {
          if (!tab) { notReverted.push(`${name} (no longer open)`); continue }
          if (tab.content !== file.after) { notReverted.push(`${name} (edited since)`); continue }
          useEditorStore.getState().updateFileContent(file.filePath, file.before)
          continue
        }
        if (tab?.isModified || tab?.hasExternalChange) { notReverted.push(`${name} (unsaved changes in the editor)`); continue }
        const { content } = await window.api.readFile(file.filePath)
        if (content !== file.after) { notReverted.push(`${name} (changed since)`); continue }
        await writeFileChecked(file.filePath, file.before, 'Undo replace')
        syncTabWithDisk(file.filePath, file.before)
      } catch (err) {
        notReverted.push(`${name} (${ipcErrorMessage(err)})`)
      }
    }
    const reverted = last.length - notReverted.length
    addToast(notReverted.length === 0
      ? { type: 'success', message: `Reverted the replacement in ${plural(reverted, 'file')}` }
      : { type: reverted > 0 ? 'warning' : 'error', message: `Reverted ${plural(reverted, 'file')}. Left as they are: ${describeSkipped(notReverted)}.` })
    handleSearchRef.current()
  }

  const handleReplaceAll = () => replaceListed(results)

  const activeResults = useMemo(() => results.filter(r => !r.dismissed), [results])
  const totalMatches = useMemo(() => activeResults.reduce((sum, r) => sum + r.matches.filter(m => !m.dismissed).length, 0), [activeResults])

  const collapseAll = () => setExpanded(new Set())
  const expandAll = () => setExpanded(new Set(results.map(r => r.filePath)))
  const clearResults = () => { setResults([]); setSearchSpec(null); setQuery(''); setUndoStack([]) }

  // Dismiss a single match
  const dismissMatch = (resultIdx: number, matchIdx: number) => {
    setResults(prev => prev.map((r, ri) => {
      if (ri !== resultIdx) return r
      const newMatches = r.matches.map((m, mi) => mi === matchIdx ? { ...m, dismissed: true } : m)
      const allDismissed = newMatches.every(m => m.dismissed)
      return { ...r, matches: newMatches, dismissed: allDismissed }
    }))
  }

  // Dismiss an entire file result
  const dismissFileResult = (resultIdx: number) => {
    setResults(prev => prev.map((r, ri) =>
      ri === resultIdx ? { ...r, dismissed: true } : r
    ))
  }

  // Highlighted with the pattern that listed the results, which is also the one replacing uses.
  const listedPattern = useMemo(() => {
    if (!searchSpec) return null
    try {
      return buildSearchPattern(searchSpec.query, searchSpec.flags, true)
    } catch {
      return null
    }
  }, [searchSpec])

  // Highlight matching text in search results
  const highlightMatch = (text: string) => {
    if (!listedPattern) return text
    return lineSegments(text, listedPattern).map((part, i) => part.match ? (
      <span key={i} style={{
        background: 'rgba(234,179,8,0.35)', color: 'var(--text-primary)',
        borderRadius: 2, padding: '0 2px',
        outline: '1px solid rgba(234,179,8,0.5)',
        fontWeight: 600,
      }}>{part.text}</span>
    ) : part.text)
  }

  // Preview replacement inline
  const highlightReplace = (text: string) => {
    if (!listedPattern || !searchSpec || !previewReplace || !showReplace) return highlightMatch(text)
    return lineSegments(text, listedPattern, { text: replaceQuery, literal: !searchSpec.flags.regex }).map((part, i) => part.match ? (
      <span key={i}>
        <span style={{
          background: 'rgba(239,68,68,0.25)', color: 'var(--text-primary)',
          textDecoration: 'line-through', opacity: 0.7, borderRadius: 2,
          padding: '0 1px',
        }}>{part.text}</span>
        <span style={{
          background: 'rgba(34,197,94,0.3)', color: 'var(--text-primary)',
          borderRadius: 2, padding: '0 2px', fontWeight: 600,
        }}>{part.replaced}</span>
      </span>
    ) : part.text)
  }

  // Build context lines for a match
  const getContextLines = useCallback((result: GroupedResult, matchIndex: number): { before: MatchEntry[]; after: MatchEntry[] } => {
    if (!showContext) return { before: [], after: [] }
    const match = result.matches[matchIndex]
    const prevMatch = matchIndex > 0 ? result.matches[matchIndex - 1] : null
    const nextMatch = matchIndex < result.matches.length - 1 ? result.matches[matchIndex + 1] : null

    const before: MatchEntry[] = []
    const after: MatchEntry[] = []

    const beforeLine = match.line - 1
    if (beforeLine > 0) {
      const isPrevMatch = prevMatch && prevMatch.line === beforeLine
      const isPrevAfterContext = prevMatch && prevMatch.line >= beforeLine - 1
      if (!isPrevMatch && !isPrevAfterContext) {
        before.push({ line: beforeLine, text: `  ...` })
      }
    }

    const afterLine = match.line + 1
    if (afterLine > 0) {
      const isNextMatch = nextMatch && nextMatch.line === afterLine
      if (!isNextMatch) {
        after.push({ line: afterLine, text: `  ...` })
      }
    }

    return { before, after }
  }, [showContext])

  // Copy all results to clipboard
  const copyResultsToClipboard = useCallback(() => {
    if (activeResults.length === 0) return
    const lines: string[] = []
    for (const result of activeResults) {
      lines.push(`${result.filePath}`)
      for (const match of result.matches) {
        if (!match.dismissed) {
          lines.push(`  ${match.line}: ${match.text}`)
        }
      }
      lines.push('')
    }
    navigator.clipboard.writeText(lines.join('\n')).then(() => {
      addToast({ type: 'success', message: `Copied ${totalMatches} result${totalMatches !== 1 ? 's' : ''} to clipboard` })
    }).catch(() => {
      addToast({ type: 'error', message: 'Failed to copy to clipboard' })
    })
  }, [activeResults, totalMatches, addToast])

  // Open all matching files
  const openAllMatchingFiles = useCallback(async () => {
    let opened = 0
    for (const result of activeResults) {
      if (await openResult(result.filePath)) opened++
    }
    // Files that could not be opened already got their own error toast.
    if (opened > 0) addToast({ type: 'success', message: `Opened ${plural(opened, 'file')}` })
  }, [activeResults, addToast])

  // Open results in editor as text document
  const openResultsInEditor = useCallback(() => {
    if (activeResults.length === 0) return

    const lines: string[] = []
    lines.push(`# Search Results`)
    lines.push(`# Query: ${query}`)
    lines.push(`# ${totalMatches} result${totalMatches !== 1 ? 's' : ''} in ${activeResults.length} file${activeResults.length !== 1 ? 's' : ''}`)
    lines.push(`# Flags: ${caseSensitive ? 'Case Sensitive' : 'Case Insensitive'}${useRegex ? ', Regex' : ''}${wholeWord ? ', Whole Word' : ''}`)
    lines.push('')

    for (const result of activeResults) {
      const visibleMatches = result.matches.filter(m => !m.dismissed)
      lines.push(`${result.filePath} (${visibleMatches.length} match${visibleMatches.length !== 1 ? 'es' : ''})`)
      for (const match of visibleMatches) {
        lines.push(`  ${match.line}: ${match.text}`)
      }
      lines.push('')
    }

    const content = lines.join('\n')
    const timestamp = new Date().toLocaleTimeString('en-US', { hour12: false })
    const tabName = `Search: ${query} (${timestamp})`
    const path = `untitled:search-results-${Date.now()}`

    openFile({
      path,
      name: tabName,
      content,
      language: 'plaintext',
      isModified: false,
      aiModified: false,
    })
  }, [activeResults, query, totalMatches, caseSensitive, useRegex, wholeWord, openFile])

  // Select history item
  const selectHistoryItem = (item: string) => {
    setQuery(item)
    setShowHistoryDropdown(false)
    setTimeout(() => {
      handleSearchRef.current()
    }, 10)
  }

  const clearHistory = () => {
    setSearchHistory([])
    saveSearchHistory([])
  }

  const toggleChip = (ext: string) => {
    setSelectedChips(prev => {
      const next = new Set(prev)
      next.has(ext) ? next.delete(ext) : next.add(ext)
      return next
    })
  }

  const shouldShowHistory = inputFocused && !query.trim() && searchHistory.length > 0 && showHistoryDropdown

  const toggleBtnStyle = (active: boolean): React.CSSProperties => ({
    ...toggleBtnBase,
    color: active ? 'var(--accent)' : 'var(--text-muted)',
    background: active ? 'rgba(88,166,255,0.1)' : 'transparent',
  })

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <div className="panel-header">
        <Search size={12} style={{ marginRight: 6 }} />
        SEARCH
        {totalMatches > 0 && (
          <span style={{
            marginLeft: 6, fontSize: 10, color: 'var(--text-secondary)',
            background: 'var(--bg-active)', padding: '0 5px', borderRadius: 8,
          }}>
            {totalMatches}
          </span>
        )}
      </div>

      <div style={{ padding: '8px 12px' }}>
        <div style={{ display: 'flex', gap: 4 }}>
          {/* Toggle replace */}
          <button
            onClick={() => setShowReplace(!showReplace)}
            title={showReplace ? 'Hide Replace' : 'Show Replace'}
            style={{
              ...compactBtn, width: 22, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center',
              borderRadius: 3, color: showReplace ? 'var(--accent)' : 'var(--text-muted)',
              background: 'transparent', border: 'none', cursor: 'pointer', flexShrink: 0,
              transition: 'color 0.1s',
            }}
          >
            <ChevronRight size={12} style={{ transform: showReplace ? 'rotate(90deg)' : 'none', transition: 'transform 0.15s' }} />
          </button>
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
            {/* Search input with history dropdown */}
            <div style={{ position: 'relative' }} ref={historyDropdownRef}>
              <div style={inputWrapStyle}>
                <input
                  ref={inputRef}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value)
                    if (e.target.value.trim()) {
                      setShowHistoryDropdown(false)
                    } else {
                      setShowHistoryDropdown(true)
                    }
                    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current)
                    if (e.target.value.trim()) {
                      searchDebounceRef.current = setTimeout(() => {
                        handleSearchRef.current({ remember: false })
                      }, 500)
                    }
                  }}
                  onKeyDown={handleKeyDown}
                  onFocus={() => {
                    setInputFocused(true)
                    if (!query.trim()) setShowHistoryDropdown(true)
                  }}
                  onBlur={() => {
                    setTimeout(() => setInputFocused(false), 200)
                  }}
                  placeholder="Search in files..."
                  style={inputStyle}
                />
                <div style={{ display: 'flex', gap: 1, padding: '0 4px' }}>
                  <button onClick={() => setCaseSensitive(!caseSensitive)} title={`Match Case (${formatKeybinding('Alt+C')})`}
                    style={toggleBtnStyle(caseSensitive)}>Aa</button>
                  <button onClick={() => setWholeWord(!wholeWord)} title={`Match Whole Word (${formatKeybinding('Alt+W')})`}
                    style={{ ...toggleBtnStyle(wholeWord), letterSpacing: '-0.5px' }}>
                    <span style={{ borderRight: '2px solid currentColor', paddingRight: 1 }}>ab</span>
                  </button>
                  <button onClick={() => setUseRegex(!useRegex)} title={`Use Regular Expression (${formatKeybinding('Alt+R')})`}
                    style={toggleBtnStyle(useRegex)}>.*</button>
                </div>
              </div>

              {/* Search history dropdown */}
              {shouldShowHistory && (
                <div
                  style={{
                    position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 100,
                    background: 'var(--bg-secondary)', border: '1px solid var(--border)',
                    borderRadius: 'var(--radius-md)', marginTop: 2,
                    boxShadow: '0 4px 12px rgba(0,0,0,0.3)', maxHeight: 200, overflowY: 'auto',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 8px', borderBottom: '1px solid var(--border)' }}>
                    <span style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Recent Searches</span>
                    <button onClick={clearHistory} title="Clear Search History"
                      style={{ padding: '1px 4px', borderRadius: 3, fontSize: 10, color: 'var(--text-muted)', background: 'transparent', border: 'none', cursor: 'pointer' }}>
                      <X size={10} />
                    </button>
                  </div>
                  {searchHistory.map((item, i) => (
                    <div
                      key={i}
                      onClick={() => selectHistoryItem(item)}
                      style={{
                        padding: '5px 8px', fontSize: 12, color: 'var(--text-secondary)',
                        cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6,
                      }}
                      onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--bg-hover)' }}
                      onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent' }}
                    >
                      <History size={10} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Replace input */}
            {showReplace && (
              <div style={inputWrapStyle}>
                <input
                  value={replaceQuery}
                  onChange={(e) => setReplaceQuery(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !isImeComposing(e)) handleReplaceAll() }}
                  placeholder="Replace..."
                  style={inputStyle}
                />
                <div style={{ display: 'flex', gap: 2, padding: '0 4px' }}>
                  <button title="Preview Replacements" onClick={() => setPreviewReplace(!previewReplace)}
                    style={{
                      ...iconBtnStyle,
                      color: previewReplace ? 'var(--accent)' : 'var(--text-muted)',
                      background: previewReplace ? 'rgba(88,166,255,0.1)' : 'transparent',
                    }}>
                    <Eye size={12} />
                  </button>
                  <button title="Replace All in All Files" onClick={handleReplaceAll}
                    style={iconBtnStyle}>
                    <Replace size={12} />
                  </button>
                  {undoStack.length > 0 && (
                    <button title={`Undo Last Replace (${undoStack.length} in stack)`} onClick={handleUndoLast}
                      style={{ ...iconBtnStyle, color: 'var(--accent-orange, #f59e0b)' }}>
                      <Undo2 size={12} />
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Filter toggle row */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
              <button
                onClick={() => setShowFilters(!showFilters)}
                title={showFilters ? 'Hide Filters' : 'Show Filters (include/exclude files)'}
                style={{
                  padding: '2px 4px', borderRadius: 3, fontSize: 11,
                  color: showFilters ? 'var(--accent)' : 'var(--text-muted)',
                  background: showFilters ? 'rgba(88,166,255,0.1)' : 'transparent',
                  border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4,
                }}
              >
                <ListFilter size={12} />
                <span style={{ fontSize: 10 }}>Filters</span>
              </button>
              <button
                onClick={() => setShowContext(!showContext)}
                title={showContext ? 'Hide Context Lines' : 'Show Context Lines'}
                style={{
                  padding: '2px 4px', borderRadius: 3, fontSize: 11,
                  color: showContext ? 'var(--accent)' : 'var(--text-muted)',
                  background: showContext ? 'rgba(88,166,255,0.1)' : 'transparent',
                  border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4,
                }}
              >
                <AlignJustify size={12} />
                <span style={{ fontSize: 10 }}>Context</span>
              </button>
              <button
                onClick={() => setSearchOpenOnly(!searchOpenOnly)}
                title={searchOpenOnly ? 'Search all files' : 'Search open editors only'}
                style={{
                  padding: '2px 4px', borderRadius: 3, fontSize: 11,
                  color: searchOpenOnly ? 'var(--accent)' : 'var(--text-muted)',
                  background: searchOpenOnly ? 'rgba(88,166,255,0.1)' : 'transparent',
                  border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4,
                }}
              >
                <FolderOpen size={12} />
                <span style={{ fontSize: 10 }}>Open Only</span>
              </button>
            </div>

            {/* Include/Exclude filter inputs */}
            {showFilters && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 4 }}>
                <div style={inputWrapStyle}>
                  <input
                    value={includePattern}
                    onChange={(e) => setIncludePattern(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !isImeComposing(e)) handleSearch() }}
                    placeholder="files to include (e.g. *.ts, src/**)"
                    style={filterInputStyle}
                  />
                </div>
                <div style={inputWrapStyle}>
                  <input
                    value={excludePattern}
                    onChange={(e) => setExcludePattern(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !isImeComposing(e)) handleSearch() }}
                    placeholder="files to exclude (e.g. node_modules, dist)"
                    style={filterInputStyle}
                  />
                </div>

                {/* File type filter chips */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 2 }}>
                  {FILE_TYPE_CHIPS.map(chip => {
                    const active = selectedChips.has(chip.ext)
                    return (
                      <button
                        key={chip.ext}
                        onClick={() => { toggleChip(chip.ext); setTimeout(() => handleSearchRef.current(), 50) }}
                        style={{
                          ...chipBtnBase,
                          color: active ? 'var(--accent)' : 'var(--text-muted)',
                          background: active ? 'rgba(88,166,255,0.12)' : 'transparent',
                          borderColor: active ? 'var(--accent)' : 'var(--border)',
                        }}
                      >
                        {chip.label}
                      </button>
                    )
                  })}
                  {selectedChips.size > 0 && (
                    <button
                      onClick={() => { setSelectedChips(new Set()); setTimeout(() => handleSearchRef.current(), 50) }}
                      style={{
                        ...chipBtnBase,
                        color: 'var(--accent-orange, #f59e0b)',
                        background: 'transparent',
                        borderColor: 'var(--accent-orange, #f59e0b)',
                      }}
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
        {!rootPath && !searchOpenOnly && (
          <p style={{ fontSize: 11, color: 'var(--accent-orange)', marginTop: 6 }}>Open a folder first to search</p>
        )}
      </div>

      {/* Results area */}
      <div ref={resultsContainerRef} style={{ flex: 1, overflowY: 'auto', fontSize: 12 }}>
        {searching && (
          <div style={{ padding: 16, color: 'var(--text-muted)', textAlign: 'center', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
            <Loader2 size={14} className="anim-spin" />
            Searching...
          </div>
        )}

        {!searching && results.length === 0 && query && (
          <div style={{ padding: 16, color: searchError ? 'var(--accent-red, #ef4444)' : 'var(--text-muted)', textAlign: 'center', fontSize: 12 }}>
            {searchError ? `Search failed: ${searchError}` : 'No results found'}
          </div>
        )}

        {!searching && searchSpec?.truncated && results.length > 0 && (
          <div style={{ padding: '4px 12px', fontSize: 11, color: 'var(--accent-orange, #f59e0b)', borderBottom: '1px solid var(--border)' }}>
            Only the first matching lines are listed. Narrow the search or the file filters to see the rest.
          </div>
        )}

        {!searching && activeResults.length > 0 && (
          <div style={{
            padding: '4px 12px', color: 'var(--text-muted)', fontSize: 11,
            display: 'flex', flexWrap: 'wrap', alignItems: 'center', borderBottom: '1px solid var(--border)',
          }}>
            <span style={{ fontWeight: 500 }}>
              <span style={{ color: 'var(--text-primary)' }}>{totalMatches}</span> result{totalMatches !== 1 ? 's' : ''} in{' '}
              <span style={{ color: 'var(--text-primary)' }}>{activeResults.length}</span> file{activeResults.length !== 1 ? 's' : ''}
            </span>
            <div style={{ marginLeft: 'auto', display: 'flex', flexWrap: 'wrap', gap: 2 }}>
              <button onClick={copyResultsToClipboard} title="Copy Results to Clipboard" style={iconBtnStyle}>
                <Copy size={12} />
              </button>
              <button onClick={openAllMatchingFiles} title="Open All Matching Files" style={iconBtnStyle}>
                <FolderOpen size={12} />
              </button>
              <button onClick={openResultsInEditor} title="Open Results in Editor" style={iconBtnStyle}>
                <FileOutput size={12} />
              </button>
              <div style={{ width: 1, background: 'var(--border)', margin: '2px 2px' }} />
              <button onClick={() => {
                setActiveMatchIndex(prev => {
                  const next = prev >= flatMatches.length - 1 ? 0 : prev + 1
                  const m = flatMatches[next]
                  if (m) openResult(m.filePath, m.line)
                  return next
                })
              }} title="Next Match (F4)" style={iconBtnStyle}>
                <ArrowDown size={12} />
              </button>
              <button onClick={() => {
                setActiveMatchIndex(prev => {
                  const next = prev <= 0 ? flatMatches.length - 1 : prev - 1
                  const m = flatMatches[next]
                  if (m) openResult(m.filePath, m.line)
                  return next
                })
              }} title="Previous Match (Shift+F4)" style={iconBtnStyle}>
                <ArrowUp size={12} />
              </button>
              <div style={{ width: 1, background: 'var(--border)', margin: '2px 2px' }} />
              <button onClick={expandAll} title="Expand All" style={iconBtnStyle}>
                <ChevronsUpDown size={12} />
              </button>
              <button onClick={collapseAll} title="Collapse All" style={iconBtnStyle}>
                <ChevronsDownUp size={12} />
              </button>
              <button onClick={clearResults} title="Clear Results" style={iconBtnStyle}>
                <X size={12} />
              </button>
            </div>
          </div>
        )}

        {/* Match navigation indicator */}
        {activeMatchIndex >= 0 && flatMatches.length > 0 && (
          <div style={{
            padding: '2px 12px', fontSize: 10, color: 'var(--text-muted)',
            background: 'rgba(88,166,255,0.06)', borderBottom: '1px solid var(--border)',
          }}>
            Match {activeMatchIndex + 1} of {flatMatches.length}
          </div>
        )}

        {results.map((result, resultIdx) => {
          if (result.dismissed) return null
          const visibleMatches = result.matches.filter(m => !m.dismissed)
          if (visibleMatches.length === 0) return null

          return (
            <div key={result.filePath}>
              {/* File header row */}
              <div
                onClick={() => toggleExpand(result.filePath)}
                style={{
                  display: 'flex', alignItems: 'center', gap: 4,
                  padding: '4px 12px', cursor: 'pointer', color: 'var(--text-primary)',
                  transition: 'background 0.12s ease',
                }}
                onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--bg-hover)' }}
                onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent' }}
              >
                <ChevronRight
                  size={12}
                  style={{
                    flexShrink: 0,
                    transform: expanded.has(result.filePath) ? 'rotate(90deg)' : 'rotate(0deg)',
                    transition: 'transform 0.15s ease',
                  }}
                />
                <FileText size={12} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                <span className="truncate" style={{ flex: 1, display: 'flex', alignItems: 'baseline', gap: 6 }}>
                  <span>{result.fileName}</span>
                  <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                    {(() => {
                      const normalized = result.filePath.replace(/\\/g, '/')
                      const parts = normalized.split('/')
                      parts.pop()
                      const parentDir = parts.length > 0 ? parts.slice(-2).join('/') : ''
                      return parentDir
                    })()}
                  </span>
                </span>
                {showReplace && (
                  <button
                    onClick={(e) => { e.stopPropagation(); replaceListed([result]) }}
                    title="Replace all in this file"
                    style={{ ...iconBtnStyle, marginRight: 2 }}
                  >
                    <Replace size={12} />
                  </button>
                )}
                <button
                  onClick={(e) => { e.stopPropagation(); dismissFileResult(resultIdx) }}
                  title="Dismiss file from results"
                  style={{ ...iconBtnStyle, opacity: 0.5 }}
                >
                  <X size={10} />
                </button>
                <span style={{
                  fontSize: 10, color: 'var(--text-secondary)', background: 'var(--bg-active)',
                  padding: '0 5px', borderRadius: 8, fontWeight: 500,
                }}>
                  {visibleMatches.length}
                </span>
              </div>

              {/* Match lines */}
              {expanded.has(result.filePath) &&
                result.matches.map((match, matchIdx) => {
                  if (match.dismissed) return null
                  const { before, after } = getContextLines(result, matchIdx)
                  const flatIdx = flatMatches.findIndex(
                    fm => fm.filePath === result.filePath && fm.line === match.line && fm.matchIdx === matchIdx
                  )
                  const isActive = flatIdx === activeMatchIndex

                  return (
                    <div key={matchIdx}>
                      {/* Context line before */}
                      {before.map((ctx, ci) => (
                        <div
                          key={`before-${ci}`}
                          style={{
                            padding: '2px 12px 2px 40px', color: 'var(--text-muted)',
                            fontSize: 11, fontFamily: 'var(--font-mono)', opacity: 0.5, fontStyle: 'italic',
                          }}
                        >
                          <span style={{ marginRight: 8, fontSize: 10 }}>{ctx.line}</span>
                          {ctx.text}
                        </div>
                      ))}
                      {/* Match line */}
                      <div
                        style={{
                          display: 'flex', alignItems: 'center',
                          padding: '3px 12px 3px 40px', cursor: 'pointer',
                          color: 'var(--text-secondary)', fontSize: 12,
                          fontFamily: 'var(--font-mono)',
                          background: isActive ? 'rgba(88,166,255,0.12)' : 'transparent',
                          borderLeft: isActive ? '2px solid var(--accent)' : '2px solid transparent',
                          transition: 'background 0.12s ease, border-left-color 0.12s ease',
                        }}
                        onMouseEnter={(e) => {
                          if (!isActive) e.currentTarget.style.background = 'var(--bg-hover)'
                        }}
                        onMouseLeave={(e) => {
                          if (!isActive) e.currentTarget.style.background = 'transparent'
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            openResult(result.filePath, match.line)
                          }
                        }}
                        tabIndex={0}
                      >
                        {showReplace && (
                          <button
                            onClick={(e) => { e.stopPropagation(); replaceListed([{ ...result, matches: [match] }]) }}
                            title="Replace the matches on this line"
                            style={{ ...iconBtnStyle, flexShrink: 0, marginRight: 4 }}
                          >
                            <Replace size={10} />
                          </button>
                        )}
                        <div
                          onClick={() => {
                            openResult(result.filePath, match.line)
                            setActiveMatchIndex(flatIdx)
                          }}
                          style={{ flex: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
                        >
                          <span style={{ color: 'var(--text-muted)', marginRight: 8, fontSize: 10, userSelect: 'none' }}>
                            {match.line}
                          </span>
                          {highlightReplace(match.text)}
                        </div>
                        <button
                          onClick={(e) => { e.stopPropagation(); dismissMatch(resultIdx, matchIdx) }}
                          title="Dismiss this match"
                          style={{ ...iconBtnStyle, opacity: 0.4, flexShrink: 0, marginLeft: 4 }}
                        >
                          <X size={10} />
                        </button>
                      </div>
                      {/* Context line after */}
                      {after.map((ctx, ci) => (
                        <div
                          key={`after-${ci}`}
                          style={{
                            padding: '2px 12px 2px 40px', color: 'var(--text-muted)',
                            fontSize: 11, fontFamily: 'var(--font-mono)', opacity: 0.5, fontStyle: 'italic',
                          }}
                        >
                          <span style={{ marginRight: 8, fontSize: 10 }}>{ctx.line}</span>
                          {ctx.text}
                        </div>
                      ))}
                    </div>
                  )
                })}
            </div>
          )
        })}

        {!searching && !query && (
          <div style={{ padding: 20, textAlign: 'center', color: 'var(--text-muted)', fontSize: 12, lineHeight: 1.6 }}>
            <div>Type to search across all files in the workspace</div>
            <div style={{ marginTop: 8, fontSize: 10, color: 'var(--text-muted)' }}>
              <kbd style={{ padding: '1px 4px', borderRadius: 3, background: 'var(--bg-active)', border: '1px solid var(--border)', fontSize: 10 }}>F4</kbd> Next match{' '}
              <kbd style={{ padding: '1px 4px', borderRadius: 3, background: 'var(--bg-active)', border: '1px solid var(--border)', fontSize: 10 }}>Shift+F4</kbd> Previous match{' '}
              <kbd style={{ padding: '1px 4px', borderRadius: 3, background: 'var(--bg-active)', border: '1px solid var(--border)', fontSize: 10 }}>Enter</kbd> Open match
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
