import { useEffect, useRef, useCallback, useMemo } from 'react'
import type { editor as MonacoEditor, languages as MonacoLanguages, IDisposable, IPosition } from 'monaco-editor'
import type { Monaco } from '@monaco-editor/react'
import { useCompletionStore } from '@/store/completion'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface GhostTextProviderProps {
  editor: MonacoEditor.IStandaloneCodeEditor | null
  monaco: Monaco | null
  language: string
  filePath: string
}

interface CachedCompletion {
  text: string
  confidence: number
  timestamp: number
  prefix: string
  language: string
}

interface LanguageStrategy {
  /** Extra stop sequences beyond the universal ones */
  stopSequences: string[]
  /** Max tokens to request */
  maxTokens: number
  /** Temperature for sampling */
  temperature: number
  /** Whether multi-line completions are preferred */
  preferMultiLine: boolean
  /** Regex patterns that should suppress completions */
  suppressPatterns: RegExp[]
  /** Patterns that indicate a good trigger point */
  triggerPatterns: RegExp[]
}


// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const CACHE_MAX_SIZE = 64
const CACHE_TTL_MS = 60_000 // 1 minute
const CONTEXT_WINDOW_BEFORE = 80
const CONTEXT_WINDOW_AFTER = 20
// Character caps on the same windows, so a minified one-line file doesn't copy
// megabytes per keystroke (the main process cuts prefix/suffix to these too).
const CURRENT_LINE_MAX_CHARS = 2_000
const PREFIX_MAX_CHARS = 12_000
const SUFFIX_MAX_CHARS = 4_000

// CSS variable-based styles injected once
const GHOST_STYLE_ID = 'orion-ghost-text-styles'
const GHOST_STYLES = `
  .orion-ghost-loading-indicator {
    display: inline-block;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--orion-ghost-loading-color, rgba(130, 170, 255, 0.7));
    margin-left: 2px;
    animation: orion-ghost-pulse 1.2s ease-in-out infinite;
    position: absolute;
    left: 4px;
    top: 50%;
    transform: translateY(-50%);
  }
  @keyframes orion-ghost-pulse {
    0%, 100% { opacity: 0.3; transform: translateY(-50%) scale(0.8); }
    50% { opacity: 1; transform: translateY(-50%) scale(1.2); }
  }
  .orion-ghost-confidence-high .ghost-text-decoration {
    opacity: var(--orion-ghost-opacity-high, 0.6);
  }
  .orion-ghost-confidence-medium .ghost-text-decoration {
    opacity: var(--orion-ghost-opacity-medium, 0.4);
  }
  .orion-ghost-confidence-low .ghost-text-decoration {
    opacity: var(--orion-ghost-opacity-low, 0.25);
  }
`

// ---------------------------------------------------------------------------
// Language strategies
// ---------------------------------------------------------------------------

const DEFAULT_STRATEGY: LanguageStrategy = {
  stopSequences: ['\n\n\n'],
  maxTokens: 256,
  temperature: 0.2,
  preferMultiLine: true,
  suppressPatterns: [
    /^\s*\/\/\s*$/, // lone comment prefix
    /^\s*#\s*$/,    // lone hash comment
  ],
  triggerPatterns: [],
}

const LANGUAGE_STRATEGIES: Record<string, Partial<LanguageStrategy>> = {
  typescript: {
    stopSequences: ['\n\n\n', '// ---'],
    maxTokens: 384,
    preferMultiLine: true,
    triggerPatterns: [
      /(?:function|const|let|var|class|interface|type|export|import)\s/,
      /=>\s*\{?\s*$/,
      /\)\s*\{?\s*$/,
      /:\s*$/,
    ],
    suppressPatterns: [
      /^\s*\/\*\*?\s*$/,
      /^\s*\*\s*$/,
    ],
  },
  typescriptreact: {
    stopSequences: ['\n\n\n', '// ---'],
    maxTokens: 384,
    preferMultiLine: true,
    triggerPatterns: [
      /(?:function|const|let|var|class|interface|type|export|import|return)\s/,
      /=>\s*[({]?\s*$/,
      /<\w+/,
    ],
  },
  javascript: {
    stopSequences: ['\n\n\n'],
    maxTokens: 256,
    preferMultiLine: true,
    triggerPatterns: [
      /(?:function|const|let|var|class|export|import)\s/,
      /=>\s*\{?\s*$/,
    ],
  },
  javascriptreact: {
    stopSequences: ['\n\n\n'],
    maxTokens: 256,
    preferMultiLine: true,
    triggerPatterns: [
      /(?:function|const|let|var|class|export|import|return)\s/,
      /=>\s*[({]?\s*$/,
      /<\w+/,
    ],
  },
  python: {
    stopSequences: ['\n\n\n', '\nclass ', '\ndef '],
    maxTokens: 384,
    temperature: 0.15,
    preferMultiLine: true,
    triggerPatterns: [
      /(?:def|class|if|for|while|with|import|from)\s/,
      /:\s*$/,
    ],
    suppressPatterns: [
      /^\s*#\s*$/,
      /^\s*"""\s*$/,
    ],
  },
  rust: {
    stopSequences: ['\n\n\n', '\nfn ', '\nimpl ', '\nmod '],
    maxTokens: 384,
    temperature: 0.15,
    preferMultiLine: true,
    triggerPatterns: [
      /(?:fn|struct|enum|impl|trait|let|pub|use)\s/,
      /\{\s*$/,
      /->\s*/,
    ],
  },
  go: {
    stopSequences: ['\n\n\n', '\nfunc ', '\ntype '],
    maxTokens: 256,
    temperature: 0.15,
    preferMultiLine: true,
    triggerPatterns: [
      /(?:func|type|var|const|package|import)\s/,
      /\{\s*$/,
    ],
  },
  css: {
    stopSequences: ['\n\n\n', '\n}'],
    maxTokens: 128,
    temperature: 0.1,
    preferMultiLine: true,
    triggerPatterns: [/\{\s*$/, /:\s*$/],
  },
  html: {
    stopSequences: ['\n\n\n'],
    maxTokens: 256,
    temperature: 0.1,
    preferMultiLine: true,
    triggerPatterns: [/<\w/, />\s*$/],
  },
  json: {
    stopSequences: ['\n\n'],
    maxTokens: 128,
    temperature: 0.05,
    preferMultiLine: false,
    suppressPatterns: [],
  },
  markdown: {
    stopSequences: ['\n\n\n'],
    maxTokens: 256,
    temperature: 0.3,
    preferMultiLine: true,
  },
}

function getStrategy(language: string): LanguageStrategy {
  const override = LANGUAGE_STRATEGIES[language]
  if (!override) return DEFAULT_STRATEGY
  return { ...DEFAULT_STRATEGY, ...override }
}

// ---------------------------------------------------------------------------
// Completion cache
// ---------------------------------------------------------------------------

class CompletionCache {
  private entries: Map<string, CachedCompletion> = new Map()

  private makeKey(prefix: string, language: string): string {
    // Use last 200 chars of prefix as key – enough for locality
    const tail = prefix.length > 200 ? prefix.slice(-200) : prefix
    return `${language}::${tail}`
  }

  get(prefix: string, language: string): CachedCompletion | null {
    const key = this.makeKey(prefix, language)
    const entry = this.entries.get(key)
    if (!entry) return null
    if (Date.now() - entry.timestamp > CACHE_TTL_MS) {
      this.entries.delete(key)
      return null
    }
    return entry
  }

  /** Try to find a cached entry whose prefix is a prefix of the current prefix */
  getPartialMatch(prefix: string, language: string): CachedCompletion | null {
    const now = Date.now()
    for (const [, entry] of Array.from(this.entries)) {
      if (entry.language !== language) continue
      if (now - entry.timestamp > CACHE_TTL_MS) continue
      // If the current prefix starts with the cached prefix, the cached completion
      // may still be relevant if the extra typed text matches the start of the completion
      if (prefix.startsWith(entry.prefix) && prefix.length > entry.prefix.length) {
        const typed = prefix.slice(entry.prefix.length)
        if (entry.text.startsWith(typed)) {
          return {
            ...entry,
            text: entry.text.slice(typed.length),
            confidence: entry.confidence * 0.9, // slightly lower confidence
          }
        }
      }
    }
    return null
  }

  set(prefix: string, language: string, text: string, confidence: number): void {
    if (this.entries.size >= CACHE_MAX_SIZE) {
      // Evict oldest entry
      let oldestKey: string | null = null
      let oldestTime = Infinity
      for (const [k, v] of Array.from(this.entries)) {
        if (v.timestamp < oldestTime) {
          oldestTime = v.timestamp
          oldestKey = k
        }
      }
      if (oldestKey) this.entries.delete(oldestKey)
    }
    const key = this.makeKey(prefix, language)
    this.entries.set(key, { text, confidence, timestamp: Date.now(), prefix, language })
  }

  clear(): void {
    this.entries.clear()
  }
}

// Singleton cache shared across re-renders
const completionCache = new CompletionCache()

/**
 * Estimate the confidence of a completion response.
 * Returns a value between 0 and 1.
 */
function estimateConfidence(response: any, completionText: string, strategy: LanguageStrategy): number {
  let confidence = 0.5

  // Longer completions that look well-formed get higher confidence
  if (completionText.length > 30) confidence += 0.1
  if (completionText.length > 100) confidence += 0.05

  // Multi-line completions in languages that prefer them
  const lineCount = completionText.split('\n').length
  if (lineCount > 1 && strategy.preferMultiLine) confidence += 0.1

  // If the response has a confidence/score field, use it
  if (typeof response?.confidence === 'number') {
    confidence = response.confidence
  } else if (typeof response?.score === 'number') {
    confidence = Math.min(1, response.score)
  }

  // Balanced brackets/parens is a good sign
  const opens = (completionText.match(/[({[]/g) || []).length
  const closes = (completionText.match(/[)}\]]/g) || []).length
  if (opens === closes) confidence += 0.1

  return Math.max(0.1, Math.min(1, confidence))
}

function confidenceClass(confidence: number): string {
  if (confidence >= 0.65) return 'orion-ghost-confidence-high'
  if (confidence >= 0.4) return 'orion-ghost-confidence-medium'
  return 'orion-ghost-confidence-low'
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/** True while a suggestion is shown at the caret; Tab and Ctrl+Right accept only then. */
export const GHOST_TEXT_VISIBLE_KEY = 'orionGhostTextVisible'

/**
 * There is a suggestion for the caret and Monaco has drawn it. Monaco can
 * decline to (inline suggestions off, the suggest widget open), and a key must
 * never insert text the user has not seen.
 */
export const GHOST_SHOWN_PRECONDITION = `${GHOST_TEXT_VISIBLE_KEY} && inlineSuggestionVisible`

/**
 * Tab accepts the suggestion only while one is shown at the caret, and never
 * over the suggest widget or a snippet's tab stops; otherwise the key falls
 * through to Monaco (accept suggestion, next tab stop, indent).
 */
export const ACCEPT_GHOST_PRECONDITION = `${GHOST_SHOWN_PRECONDITION} && !suggestWidgetVisible && !inSnippetMode`

/** Where the caret is after inserting `text` at `line`:`column`. */
function endOfInsert(line: number, column: number, text: string): { lineNumber: number; column: number } {
  const lines = text.split('\n')
  return lines.length === 1
    ? { lineNumber: line, column: column + lines[0].length }
    : { lineNumber: line + lines.length - 1, column: lines[lines.length - 1].length + 1 }
}


/** Set a context key; a no-op once the editor that owns it is disposed (setting it then throws). */
function setContextKey(ref: { current: MonacoEditor.IContextKey<boolean> | null }, value: boolean) {
  try {
    ref.current?.set(value)
  } catch {
    ref.current = null
  }
}

export default function GhostTextProvider({ editor, monaco, language, filePath }: GhostTextProviderProps) {
  // Off when disabled in Settings or when no provider is selected.
  const enabled = useCompletionStore((s) => s.enabled && s.provider !== 'off')
  const debounceMs = useCompletionStore((s) => s.debounceMs)
  const setGhostText = useCompletionStore((s) => s.setGhostText)
  const setLoading = useCompletionStore((s) => s.setLoading)
  const clear = useCompletionStore((s) => s.clear)

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const disposableRef = useRef<IDisposable | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const confidenceRef = useRef<number>(0.5)
  const loadingDecorationRef = useRef<string[]>([])
  const styleInjectedRef = useRef(false)
  /** The suggestion text not yet accepted; null when none is shown. */
  const currentGhostRef = useRef<string | null>(null)
  /** The model the suggestion was made for. */
  const ghostModelRef = useRef<MonacoEditor.ITextModel | null>(null)
  /** Where the request in flight was made, so a caret that stays there keeps it. */
  const requestPosRef = useRef<{ model: MonacoEditor.ITextModel; lineNumber: number; column: number } | null>(null)
  /**
   * Set while an accept edits the text: its own content and caret events must
   * not dismiss the suggestion (a partial accept shows the rest afterwards).
   */
  const acceptingRef = useRef<'full' | 'partial' | null>(null)
  const visibleKeyRef = useRef<MonacoEditor.IContextKey<boolean> | null>(null)
  /** Answers Monaco's open question for a suggestion with the one there is now. */
  const answerMonacoRef = useRef<(() => void) | null>(null)

  const strategy = useMemo(() => getStrategy(language), [language])

  // -----------------------------------------------------------------------
  // Inject styles once
  // -----------------------------------------------------------------------
  useEffect(() => {
    if (styleInjectedRef.current) return
    if (typeof document === 'undefined') return
    if (document.getElementById(GHOST_STYLE_ID)) {
      styleInjectedRef.current = true
      return
    }
    const style = document.createElement('style')
    style.id = GHOST_STYLE_ID
    style.textContent = GHOST_STYLES
    document.head.appendChild(style)
    styleInjectedRef.current = true
  }, [])

  // -----------------------------------------------------------------------
  // Context key: a suggestion is shown at the caret
  // -----------------------------------------------------------------------
  useEffect(() => {
    if (!editor) return
    // The panel can hand over an editor that was just disposed (switching to a
    // tab that is not shown in Monaco); creating a key on it throws.
    let key: MonacoEditor.IContextKey<boolean>
    try {
      key = editor.createContextKey<boolean>(GHOST_TEXT_VISIBLE_KEY, false)
    } catch {
      return
    }
    visibleKeyRef.current = key
    return () => {
      if (visibleKeyRef.current === key) visibleKeyRef.current = null
      // The editor (and its context key service) may already be disposed:
      // resetting the key then throws, and React's cleanup would take the
      // whole app down to the error screen.
      try {
        key.reset()
      } catch {
        // Disposed together with the editor.
      }
    }
  }, [editor])

  // -----------------------------------------------------------------------
  // Loading indicator decoration helpers
  // -----------------------------------------------------------------------
  const showLoadingDecoration = useCallback((lineNumber: number) => {
    if (!editor) return
    const newDecorations = editor.deltaDecorations(loadingDecorationRef.current, [
      {
        range: {
          startLineNumber: lineNumber,
          startColumn: 1,
          endLineNumber: lineNumber,
          endColumn: 1,
        },
        options: {
          glyphMarginClassName: 'orion-ghost-loading-indicator',
          glyphMarginHoverMessage: { value: 'AI completion loading...' },
        },
      },
    ])
    loadingDecorationRef.current = newDecorations
  }, [editor])

  const clearLoadingDecoration = useCallback(() => {
    if (!editor) return
    if (loadingDecorationRef.current.length > 0) {
      editor.deltaDecorations(loadingDecorationRef.current, [])
      loadingDecorationRef.current = []
    }
  }, [editor])

  /** Show `text` as the suggestion at `line`:`column` of `model`. */
  const showGhost = useCallback((model: MonacoEditor.ITextModel, text: string, line: number, column: number) => {
    currentGhostRef.current = text
    ghostModelRef.current = model
    requestPosRef.current = null
    setGhostText(text, line, column)
    setContextKey(visibleKeyRef, true)
    // Monaco asked at the keystroke and draws the suggestion once it is answered.
    answerMonacoRef.current?.()
  }, [setGhostText])

  /** Drop the suggestion and any request for one. */
  const dismiss = useCallback(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = null
    abortRef.current?.abort()
    abortRef.current = null
    requestPosRef.current = null
    currentGhostRef.current = null
    ghostModelRef.current = null
    setContextKey(visibleKeyRef, false)
    clear()
    clearLoadingDecoration()
  }, [clear, clearLoadingDecoration])

  // -----------------------------------------------------------------------
  // Request completion
  // -----------------------------------------------------------------------
  const requestCompletion = useCallback(async (
    model: MonacoEditor.ITextModel,
    position: IPosition,
  ) => {
    if (!enabled) return

    // Cancel previous request
    if (abortRef.current) abortRef.current.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const versionAtRequest = model.getVersionId()
    /** Still the newest request: only that one may change the loading state. */
    const isLatest = () => abortRef.current === controller

    const textBeforeCursor = model.getValueInRange({
      startLineNumber: position.lineNumber,
      startColumn: Math.max(1, position.column - CURRENT_LINE_MAX_CHARS),
      endLineNumber: position.lineNumber,
      endColumn: position.column,
    })

    // ---- Suppress checks ----
    // Don't trigger on empty lines at the start
    if (textBeforeCursor.trim() === '' && position.lineNumber <= 2) {
      clear()
      return
    }
    // Language-specific suppression
    for (const pat of strategy.suppressPatterns) {
      if (pat.test(textBeforeCursor)) {
        clear()
        return
      }
    }

    // ---- Build prefix/suffix context ----
    const lineCount = model.getLineCount()
    const startLine = Math.max(1, position.lineNumber - CONTEXT_WINDOW_BEFORE)
    const endLine = Math.min(lineCount, position.lineNumber + CONTEXT_WINDOW_AFTER)

    const caretOffset = model.getOffsetAt(position)
    const prefixStart = model.getPositionAt(Math.max(
      model.getOffsetAt({ lineNumber: startLine, column: 1 }),
      caretOffset - PREFIX_MAX_CHARS,
    ))
    const suffixEnd = model.getPositionAt(Math.min(
      model.getOffsetAt({ lineNumber: endLine, column: model.getLineMaxColumn(endLine) }),
      caretOffset + SUFFIX_MAX_CHARS,
    ))

    const prefix = model.getValueInRange({
      startLineNumber: prefixStart.lineNumber,
      startColumn: prefixStart.column,
      endLineNumber: position.lineNumber,
      endColumn: position.column,
    })

    const suffix = model.getValueInRange({
      startLineNumber: position.lineNumber,
      startColumn: position.column,
      endLineNumber: suffixEnd.lineNumber,
      endColumn: suffixEnd.column,
    })

    // ---- Check cache ----
    const cached = completionCache.get(prefix, language)
      ?? completionCache.getPartialMatch(prefix, language)
    if (cached) {
      confidenceRef.current = cached.confidence
      showGhost(model, cached.text, position.lineNumber, position.column)
      return
    }

    // ---- Gather rich context ----
    requestPosRef.current = { model, lineNumber: position.lineNumber, column: position.column }
    setLoading(true)
    showLoadingDecoration(position.lineNumber)

    try {
      // The main process picks the model, bounds the context and cancels the
      // previous request; the provider is whatever the user chose in Settings.
      const { provider } = useCompletionStore.getState()
      if (provider === 'off') {
        clear()
        return
      }
      const response = await window.api.aiComplete({
        provider,
        prefix,
        suffix,
        language,
        fileName: filePath.split(/[\\/]/).pop() || 'untitled',
        maxTokens: strategy.maxTokens,
      })

      // A newer request, a caret move or an edit since the request makes this
      // answer one for a different place: drop it rather than show it there.
      // The loading state is this request's to end unless a newer one owns it.
      const caret = editor?.getPosition()
      if (
        controller.signal.aborted
        || model.getVersionId() !== versionAtRequest
        || editor?.getModel() !== model
        || (caret && (caret.lineNumber !== position.lineNumber || caret.column !== position.column))
      ) {
        if (isLatest()) {
          requestPosRef.current = null
          setLoading(false)
        }
        return
      }

      if (response?.text) {
        let completionText: string = response.text

        // Clean up: remove trailing whitespace-only lines
        completionText = completionText.replace(/\n\s*$/, '')

        if (completionText.trim()) {
          const confidence = estimateConfidence(response, completionText, strategy)
          confidenceRef.current = confidence

          // Cache the completion
          completionCache.set(prefix, language, completionText, confidence)

          // Apply confidence-based CSS class to the editor container
          const editorDom = editor?.getDomNode()
          if (editorDom) {
            editorDom.classList.remove(
              'orion-ghost-confidence-high',
              'orion-ghost-confidence-medium',
              'orion-ghost-confidence-low',
            )
            editorDom.classList.add(confidenceClass(confidence))
          }

          showGhost(model, completionText, position.lineNumber, position.column)
        } else {
          clear()
        }
      } else {
        clear()
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        if (isLatest()) clear()
      }
    } finally {
      if (isLatest()) {
        requestPosRef.current = null
        clearLoadingDecoration()
      }
    }
  }, [
    enabled, filePath, language, strategy, editor,
    showGhost, setLoading, clear,
    showLoadingDecoration, clearLoadingDecoration,
  ])

  // -----------------------------------------------------------------------
  // Register inline completions provider + listeners
  // -----------------------------------------------------------------------
  useEffect(() => {
    if (!editor || !monaco || !enabled) return

    // Register inline completions provider
    const suggestionAt = (model: MonacoEditor.ITextModel, position: IPosition): MonacoLanguages.InlineCompletions => {
      const store = useCompletionStore.getState()
      if (
        !store.enabled ||
        !store.ghostText ||
        model !== ghostModelRef.current ||
        store.triggerLine !== position.lineNumber ||
        store.triggerColumn !== position.column
      ) return { items: [] }
      return {
        items: [{
          insertText: store.ghostText,
          // What the text replaces: nothing, also when it has several lines.
          // Monaco does not draw a suggestion whose range spans lines.
          range: {
            startLineNumber: position.lineNumber,
            startColumn: position.column,
            endLineNumber: position.lineNumber,
            endColumn: position.column,
          },
        }],
      }
    }
    const provider: MonacoLanguages.InlineCompletionsProvider = {
      // Monaco asks once, right after a keystroke, and draws only what this
      // answers. The model is asked after a pause and takes a while, so an empty
      // answer here meant the suggestion was never drawn: wait for it instead.
      provideInlineCompletions: (model, position, _context, token) => {
        answerMonacoRef.current?.()
        const now = suggestionAt(model, position)
        if (now.items.length > 0 || token.isCancellationRequested) return now
        return new Promise((resolve) => {
          const answer = () => {
            if (answerMonacoRef.current === answer) answerMonacoRef.current = null
            resolve(suggestionAt(model, position))
          }
          answerMonacoRef.current = answer
          token.onCancellationRequested(answer)
        })
      },
      disposeInlineCompletions: () => {},
    }

    const disposable = monaco.languages.registerInlineCompletionsProvider(
      { pattern: '**' },
      provider,
    )
    disposableRef.current = disposable

    // Moving the caret away from the suggestion (a click, an arrow key, Home,
    // ...) dismisses it. It does not request a new one: only typing does, so
    // navigating a file costs no completion requests.
    const cursorDisposable = editor.onDidChangeCursorPosition((e) => {
      if (acceptingRef.current) return
      // Typing moves the caret too; the content handler below owns that case.
      if (e.source === 'keyboard' && debounceRef.current) return

      const model = editor.getModel()
      const { lineNumber, column } = e.position
      const store = useCompletionStore.getState()
      const atGhost = !!store.ghostText && model === ghostModelRef.current
        && store.triggerLine === lineNumber && store.triggerColumn === column
      const pending = requestPosRef.current
      const atRequest = !!pending && pending.model === model
        && pending.lineNumber === lineNumber && pending.column === column
      if (atGhost || atRequest) return

      dismiss()
    })

    // Typing: clear the current suggestion and ask for a new one after a pause.
    const contentDisposable = editor.onDidChangeModelContent(() => {
      // A partial accept's own edit: it shows the rest of the suggestion itself.
      if (acceptingRef.current === 'partial') return
      dismiss()

      // Re-trigger with debounce after typing
      debounceRef.current = setTimeout(() => {
        const model = editor.getModel()
        if (!model) return
        const pos = editor.getPosition()
        if (!pos) return
        debounceRef.current = null
        requestCompletion(model, pos)
      }, debounceMs)
    })

    // Another file in the same editor: the suggestion was for the old one.
    const modelDisposable = editor.onDidChangeModel(() => dismiss())

    return () => {
      answerMonacoRef.current?.()
      disposable.dispose()
      cursorDisposable.dispose()
      contentDisposable.dispose()
      modelDisposable.dispose()
      dismiss()
    }
  }, [editor, monaco, enabled, debounceMs, requestCompletion, dismiss])

  // -----------------------------------------------------------------------
  // Tab: accept full completion
  // -----------------------------------------------------------------------
  useEffect(() => {
    if (!editor || !monaco) return

    const action = editor.addAction({
      id: 'orion-accept-ghost-text',
      label: 'Accept AI Completion',
      keybindings: [monaco.KeyCode.Tab],
      precondition: ACCEPT_GHOST_PRECONDITION,
      run: () => {
        const store = useCompletionStore.getState()
        const caret = editor.getPosition()
        const model = editor.getModel()
        // Only accept a suggestion made for where the caret is; Tab elsewhere indents.
        if (store.ghostText && store.triggerLine && store.triggerColumn && model && model === ghostModelRef.current
          && caret?.lineNumber === store.triggerLine && caret.column === store.triggerColumn) {
          const text = store.ghostText
          const end = endOfInsert(store.triggerLine, store.triggerColumn, text)
          acceptingRef.current = 'full'
          try {
            // Insert the full ghost text (supports multi-line)
            editor.executeEdits('ghost-text', [{
              range: {
                startLineNumber: store.triggerLine,
                startColumn: store.triggerColumn,
                endLineNumber: store.triggerLine,
                endColumn: store.triggerColumn,
              },
              text,
            }])
            // Move cursor to end of inserted text
            editor.setPosition(end)
          } finally {
            acceptingRef.current = null
          }

          currentGhostRef.current = null
          ghostModelRef.current = null
          setContextKey(visibleKeyRef, false)
          clear()
        } else {
          // Stale key: do what Tab does without a suggestion.
          setContextKey(visibleKeyRef, false)
          editor.trigger('keyboard', 'tab', null)
        }
      },
    })

    return () => action.dispose()
  }, [editor, monaco, clear])

  // -----------------------------------------------------------------------
  // Ctrl+Right: accept word-by-word (partial accept)
  // -----------------------------------------------------------------------
  useEffect(() => {
    if (!editor || !monaco) return

    const action = editor.addAction({
      id: 'orion-accept-ghost-word',
      label: 'Accept Next Word of AI Completion',
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.RightArrow],
      precondition: GHOST_SHOWN_PRECONDITION,
      run: () => {
        const store = useCompletionStore.getState()
        const remaining = currentGhostRef.current
        const model = editor.getModel()
        const caret = editor.getPosition()
        // The rest of the suggestion goes where it is shown, at the caret, in
        // the file it was made for; anything else is plain word navigation.
        if (
          !remaining || !store.triggerLine || !store.triggerColumn || !model
          || model !== ghostModelRef.current
          || caret?.lineNumber !== store.triggerLine || caret.column !== store.triggerColumn
        ) {
          if (remaining) dismiss()
          setContextKey(visibleKeyRef, false)
          editor.trigger('keyboard', 'cursorWordRight', null)
          return
        }

        // Match: leading whitespace + next word (or to end of line)
        const wordMatch = remaining.match(/^(\s*\S+)/)
        const acceptLength = wordMatch ? wordMatch[1].length : remaining.length
        const acceptedText = remaining.slice(0, acceptLength)
        const insertLine = store.triggerLine
        const insertCol = store.triggerColumn
        const end = endOfInsert(insertLine, insertCol, acceptedText)

        acceptingRef.current = 'partial'
        try {
          editor.executeEdits('ghost-text-partial', [{
            range: {
              startLineNumber: insertLine,
              startColumn: insertCol,
              endLineNumber: insertLine,
              endColumn: insertCol,
            },
            text: acceptedText,
          }])
          // Move cursor to end of accepted text
          editor.setPosition(end)
        } finally {
          acceptingRef.current = null
        }

        // Show the rest after the accepted word, or finish.
        const newRemaining = remaining.slice(acceptLength)
        if (newRemaining.trim()) {
          showGhost(model, newRemaining, end.lineNumber, end.column)
        } else {
          dismiss()
        }
      },
    })

    return () => action.dispose()
  }, [editor, monaco, dismiss, showGhost])

  // Render nothing – this is a behavior-only component
  return null
}
