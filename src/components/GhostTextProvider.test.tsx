/** @vitest-environment jsdom */
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IRange } from 'monaco-editor'
import GhostTextProvider, { ACCEPT_GHOST_PRECONDITION, GHOST_SHOWN_PRECONDITION, GHOST_TEXT_VISIBLE_KEY } from './GhostTextProvider'
import { useCompletionStore } from '@/store/completion'

type Pos = { lineNumber: number; column: number }
type Listener<T> = (e: T) => void

/** A text model with Monaco's 1-based positions. */
function fakeModel(initial: string) {
  let text = initial
  let version = 1
  const lines = () => text.split('\n')
  const offsetAt = ({ lineNumber, column }: Pos) =>
    lines().slice(0, lineNumber - 1).reduce((sum, l) => sum + l.length + 1, 0) + column - 1
  const positionAt = (offset: number): Pos => {
    const before = text.slice(0, Math.max(0, Math.min(offset, text.length))).split('\n')
    return { lineNumber: before.length, column: before[before.length - 1].length + 1 }
  }
  return {
    getValue: () => text,
    getVersionId: () => version,
    getLineCount: () => lines().length,
    getLineMaxColumn: (line: number) => lines()[line - 1].length + 1,
    getOffsetAt: offsetAt,
    getPositionAt: positionAt,
    getValueInRange: (r: IRange) =>
      text.slice(offsetAt({ lineNumber: r.startLineNumber, column: r.startColumn }), offsetAt({ lineNumber: r.endLineNumber, column: r.endColumn })),
    applyEdit(r: IRange, t: string) {
      const s = offsetAt({ lineNumber: r.startLineNumber, column: r.startColumn })
      const e = offsetAt({ lineNumber: r.endLineNumber, column: r.endColumn })
      text = text.slice(0, s) + t + text.slice(e)
      version++
    },
  }
}
type FakeModel = ReturnType<typeof fakeModel>

/** An editor that, like Monaco, fires content and caret events synchronously inside its edits. */
function fakeEditor(model: FakeModel) {
  const cursor: Listener<{ position: Pos; reason: number; source: string }>[] = []
  const content: Listener<unknown>[] = []
  const modelChange: Listener<unknown>[] = []
  const actions = new Map<string, { precondition?: string; run: () => void }>()
  const keys = new Map<string, boolean>()
  let current: FakeModel | null = model
  let position: Pos = { lineNumber: 1, column: 1 }
  const on = <T,>(list: Listener<T>[]) => (fn: Listener<T>) => {
    list.push(fn)
    return { dispose: () => list.splice(list.indexOf(fn), 1) }
  }
  const moveTo = (pos: Pos, source: string, reason: number) => {
    position = pos
    for (const fn of [...cursor]) fn({ position: pos, reason, source })
  }
  const editor = {
    getModel: () => current,
    getPosition: () => position,
    getDomNode: () => null,
    deltaDecorations: () => [],
    trigger: vi.fn(),
    disposed: false,
    createContextKey: (key: string, value: boolean) => {
      keys.set(key, value)
      // Like Monaco's: once the editor is disposed, touching the key throws.
      const check = () => { if (editor.disposed) throw new Error('AbstractContextKeyService has been disposed') }
      return {
        set: (v: boolean) => { check(); keys.set(key, v) },
        reset: () => { check(); keys.set(key, value) },
        get: () => keys.get(key),
      }
    },
    addAction: (a: { id: string; precondition?: string; run: () => void }) => {
      actions.set(a.id, a)
      return { dispose: () => actions.delete(a.id) }
    },
    onDidChangeCursorPosition: on(cursor),
    onDidChangeModelContent: on(content),
    onDidChangeModel: on(modelChange),
    executeEdits: (_source: string, edits: Array<{ range: IRange; text: string }>) => {
      for (const { range, text } of edits) {
        current!.applyEdit(range, text)
        for (const fn of [...content]) fn({})
        // Monaco moves a caret at the insert point past the inserted text.
        const end = current!.getPositionAt(current!.getOffsetAt({ lineNumber: range.startLineNumber, column: range.startColumn }) + text.length)
        moveTo(end, 'modelChange', 0)
      }
      return true
    },
    setPosition: (pos: Pos) => moveTo(pos, 'api', 3),
  }
  return {
    editor,
    actions,
    keys,
    /** Type `text` at the caret, as the keyboard does. */
    type(text: string) {
      const at = position
      current!.applyEdit({ startLineNumber: at.lineNumber, startColumn: at.column, endLineNumber: at.lineNumber, endColumn: at.column }, text)
      for (const fn of [...content]) fn({})
      moveTo({ lineNumber: at.lineNumber, column: at.column + text.length }, 'keyboard', 0)
    },
    /** A click or arrow key: Monaco reports CursorChangeReason.Explicit (3). */
    click(pos: Pos) {
      moveTo(pos, 'mouse', 3)
    },
    switchModel(next: FakeModel) {
      current = next
      for (const fn of [...modelChange]) fn({})
    },
  }
}

type Suggestions = { items: Array<{ insertText: string; range: IRange }> }
let provider: { provideInlineCompletions: (model: unknown, pos: Pos, context: unknown, token: unknown) => Suggestions | Promise<Suggestions> }
const monaco = {
  languages: { registerInlineCompletionsProvider: (_selector: unknown, p: typeof provider) => { provider = p; return { dispose() {} } } },
  KeyCode: { Tab: 2, RightArrow: 17 },
  KeyMod: { CtrlCmd: 2048 },
}

let aiComplete: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.useFakeTimers()
  aiComplete = vi.fn()
  ;(window as unknown as { api: unknown }).api = { aiComplete }
  useCompletionStore.setState({ enabled: true, provider: 'ollama', debounceMs: 100, ghostText: null, triggerLine: null, triggerColumn: null, isLoading: false })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

let fileSeq = 0

/** Mount the provider over `text`, type `typed` at the end of line 1 and wait for `reply` to show. */
async function withGhost(text: string, typed: string, reply: string) {
  const model = fakeModel(text)
  const fake = fakeEditor(model)
  render(
    <GhostTextProvider
      editor={fake.editor as never}
      monaco={monaco as never}
      language="plaintext"
      filePath={`/w/f${fileSeq++}.txt`}
    />,
  )
  fake.click({ lineNumber: 1, column: model.getLineMaxColumn(1) })
  aiComplete.mockResolvedValue({ text: reply })
  await act(async () => {
    fake.type(typed)
    await vi.advanceTimersByTimeAsync(150)
  })
  return { model, fake }
}

const ghost = () => useCompletionStore.getState().ghostText

describe('GhostTextProvider', () => {
  it('dismisses the suggestion when the caret is clicked or arrowed elsewhere', async () => {
    const { fake } = await withGhost('const a = \nnext line', '1', ' + 2')
    expect(ghost()).toBe(' + 2')
    expect(fake.keys.get(GHOST_TEXT_VISIBLE_KEY)).toBe(true)

    act(() => fake.click({ lineNumber: 2, column: 1 }))

    expect(ghost()).toBeNull()
    expect(fake.keys.get(GHOST_TEXT_VISIBLE_KEY)).toBe(false)
  })

  it('accepts the suggestion word by word, more than once', async () => {
    const { model, fake } = await withGhost('let x = ', 'f', 'oo(a, b) + c')
    const accept = fake.actions.get('orion-accept-ghost-word')!

    act(() => accept.run())
    expect(model.getValue()).toBe('let x = foo(a,')
    expect(ghost()).toBe(' b) + c')

    act(() => accept.run())
    expect(model.getValue()).toBe('let x = foo(a, b)')
    expect(ghost()).toBe(' + c')
  })

  it('does not insert a word when the caret has left the suggestion, or in another file', async () => {
    const { model, fake } = await withGhost('let x = \nother', 'f', 'oo(a, b)')
    const accept = fake.actions.get('orion-accept-ghost-word')!
    // Keep the store as if the caret move had not been reported.
    act(() => fake.switchModel(fakeModel('another file')))
    useCompletionStore.setState({ ghostText: 'oo(a, b)', triggerLine: 1, triggerColumn: 10 })

    act(() => accept.run())

    expect(model.getValue()).toBe('let x = f\nother')
    expect(fake.editor.trigger).toHaveBeenCalledWith('keyboard', 'cursorWordRight', null)
  })

  it('binds Tab and Ctrl+Right only while a suggestion is shown, so Tab otherwise does what Monaco does', async () => {
    const { fake } = await withGhost('x', 'y', 'zzz')
    expect(fake.actions.get('orion-accept-ghost-text')!.precondition).toBe(ACCEPT_GHOST_PRECONDITION)
    expect(ACCEPT_GHOST_PRECONDITION).toContain('!suggestWidgetVisible')
    expect(ACCEPT_GHOST_PRECONDITION).toContain('!inSnippetMode')
    expect(fake.actions.get('orion-accept-ghost-word')!.precondition).toBe(GHOST_SHOWN_PRECONDITION)
    // Monaco's own key: true only while it draws the suggestion.
    for (const precondition of [ACCEPT_GHOST_PRECONDITION, GHOST_SHOWN_PRECONDITION]) expect(precondition).toContain('&& inlineSuggestionVisible')
  })

  it('answers what Monaco asked at the keystroke once the suggestion is there, also with several lines', async () => {
    const reply = '(a) {\n  return a\n}'
    const model = fakeModel('function f')
    const fake = fakeEditor(model)
    render(<GhostTextProvider editor={fake.editor as never} monaco={monaco as never} language="plaintext" filePath="/w/lines.txt" />)
    fake.click({ lineNumber: 1, column: 11 })
    aiComplete.mockResolvedValue({ text: reply })
    const token = { isCancellationRequested: false, onCancellationRequested: vi.fn() }
    let answer!: Suggestions
    await act(async () => {
      fake.type('g')
      // Monaco asks now, long before the reply, and does not ask again.
      void Promise.resolve(provider.provideInlineCompletions(model, { lineNumber: 1, column: 12 }, {}, token)).then((a) => { answer = a })
      await vi.advanceTimersByTimeAsync(150)
    })
    // An empty range at the caret: Monaco draws nothing for one that spans lines.
    expect(answer.items).toEqual([{ insertText: reply, range: { startLineNumber: 1, startColumn: 12, endLineNumber: 1, endColumn: 12 } }])
  })

  it('leaves no question open: a cancelled one, or one followed by the next keystroke, is answered with nothing', async () => {
    render(<GhostTextProvider editor={fakeEditor(fakeModel('x')).editor as never} monaco={monaco as never} language="plaintext" filePath="/w/open.txt" />)
    let cancel = () => {}
    const ask = () => Promise.resolve(provider.provideInlineCompletions({}, { lineNumber: 1, column: 1 }, {}, { isCancellationRequested: false, onCancellationRequested: (fn: () => void) => { cancel = fn } }))
    const first = ask()
    const second = ask()
    await expect(first).resolves.toEqual({ items: [] })
    cancel()
    await expect(second).resolves.toEqual({ items: [] })
  })

  it('clears the suggestion when the editor switches files or the provider unmounts', async () => {
    const { fake } = await withGhost('const a = ', '1', ' + 2')
    act(() => fake.switchModel(fakeModel('other')))
    expect(ghost()).toBeNull()
    expect(fake.keys.get(GHOST_TEXT_VISIBLE_KEY)).toBe(false)

    const second = await withGhost('const b = ', '1', ' + 3')
    expect(ghost()).toBe(' + 3')
    cleanup()
    expect(ghost()).toBeNull()
    expect(second.fake.keys.get(GHOST_TEXT_VISIBLE_KEY)).toBe(false)
  })

  it('unmounts cleanly after the editor itself was disposed', async () => {
    const { fake } = await withGhost('const a = ', '1', ' + 2')
    fake.editor.disposed = true
    expect(() => cleanup()).not.toThrow()
  })

  it('mounts on an editor that was already disposed without throwing', () => {
    const fake = fakeEditor(fakeModel('x'))
    fake.editor.disposed = true
    const origCreate = fake.editor.createContextKey
    fake.editor.createContextKey = (key: string, value: boolean) => {
      if (fake.editor.disposed) throw new Error('AbstractContextKeyService has been disposed')
      return origCreate(key, value)
    }
    expect(() => render(<GhostTextProvider editor={fake.editor as never} monaco={monaco as never} language="plaintext" filePath="/w/d.txt" />)).not.toThrow()
  })

  it('ends the loading state when a reply arrives for a caret that has moved on', async () => {
    // Text no other test has asked about, so the reply is not already cached.
    const model = fakeModel('let stale = \nnext')
    const fake = fakeEditor(model)
    render(<GhostTextProvider editor={fake.editor as never} monaco={monaco as never} language="plaintext" filePath="/w/s.txt" />)
    fake.click({ lineNumber: 1, column: 13 })
    let answer: (v: { text: string }) => void = () => {}
    aiComplete.mockImplementation(() => new Promise((resolve) => { answer = resolve }))
    await act(async () => {
      fake.type('1')
      await vi.advanceTimersByTimeAsync(150)
    })
    expect(useCompletionStore.getState().isLoading).toBe(true)

    // The model changes under the request without a caret event reaching the provider.
    model.applyEdit({ startLineNumber: 2, startColumn: 1, endLineNumber: 2, endColumn: 1 }, 'x')
    await act(async () => {
      answer({ text: ' + 2' })
    })

    expect(ghost()).toBeNull()
    expect(useCompletionStore.getState().isLoading).toBe(false)
  })
})
