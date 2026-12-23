/** @vitest-environment jsdom */
/**
 * Save, split-pane and compare paths of EditorPanel, against a fake Monaco
 * that keeps the one behaviour these bugs hinge on: editors showing the same
 * path share one model, and an unmounting editor disposes its model unless
 * `keepCurrentModel` is set (as @monaco-editor/react does).
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IRange } from 'monaco-editor'
import type { OpenFile } from '@shared/types'
import { useEditorStore } from '@/store/editor'
import { useToastStore } from '@/store/toast'
import { useFileStore } from '@/store/files'
import { useScmStore } from '@/store/scm'
import { useWorkspaceStore } from '@/store/workspace'

interface FakeModel {
  uri: { toString(): string }
  value: string
  /** What each undoable edit replaced, oldest first. */
  undo: string[]
  eolChanges: number
  editors: Set<FakeEditorHandle>
}

interface FakeEditorProps {
  path?: string
  value?: string
  keepCurrentModel?: boolean
  onChange?: (value: string | undefined, event?: { isEolChange?: boolean }) => void
  onMount?: (editor: unknown, monaco: unknown) => void
}

interface FakeEditorHandle {
  props: FakeEditorProps
  model: FakeModel | null
  focused: boolean
  /** Where setPosition last put the cursor. */
  position: { lineNumber: number; column: number } | null
  /** Ids of the actions run in it. */
  actions: string[]
  rerender: () => void
  api: unknown
}

const fake = vi.hoisted(() => ({
  models: new Map<string, FakeModel>(),
  editors: [] as FakeEditorHandle[],
  /** Runs of the editor's Format Document action. */
  formats: 0,
}))

vi.mock('@/monaco/setup', () => ({
  disposeModelsExcept: vi.fn(),
  modelPathFor: (p: string) => `file://${p}`,
}))

vi.mock('@monaco-editor/react', async () => {
  const React = await import('react')

  // Stands in for every Monaco API the panel touches that these tests do not inspect.
  const anything: unknown = new Proxy(function () {}, {
    get: (_target, prop) => {
      if (prop === 'then') return undefined
      if (prop === Symbol.iterator) return function* () {}
      if (prop === Symbol.toPrimitive) return () => 0
      return anything
    },
    apply: () => anything,
    construct: () => anything as object,
  })
  const withFallback = <T extends object>(target: T): T =>
    new Proxy(target, { get: (t, prop) => (prop in t ? (t as Record<PropertyKey, unknown>)[prop] : anything) })

  const getOrCreateModel = (path: string, value: string): FakeModel => {
    let model = fake.models.get(path)
    if (!model) {
      model = { uri: { toString: () => path }, value, undo: [], eolChanges: 0, editors: new Set() }
      fake.models.set(path, model)
    }
    return model
  }
  const attach = (handle: FakeEditorHandle, model: FakeModel | null) => {
    handle.model?.editors.delete(handle)
    handle.model = model
    model?.editors.add(handle)
  }
  const disposeModel = (model: FakeModel) => {
    fake.models.delete(model.uri.toString())
    for (const editor of [...model.editors]) {
      attach(editor, null)
      editor.rerender()
    }
  }

  function Editor(props: FakeEditorProps) {
    const [, rerender] = React.useReducer((n: number) => n + 1, 0)
    const handleRef = React.useRef<FakeEditorHandle | null>(null)
    if (!handleRef.current) {
      const handle: FakeEditorHandle = { props, model: null, focused: false, position: null, actions: [], rerender, api: null }
      const lines = () => handle.model!.value.split('\n')
      handle.api = withFallback({
        getModel: () =>
          handle.model &&
          withFallback({
            uri: handle.model.uri,
            getValue: () => handle.model!.value,
            // Like Monaco's, it also drops the edit history.
            setValue: (v: string) => {
              handle.model!.value = v
              handle.model!.undo.length = 0
            },
            getLineCount: () => lines().length,
            getLineContent: (line: number) => lines()[line - 1],
            getEOL: () => (handle.model!.value.includes('\r\n') ? '\r\n' : '\n'),
            getLanguageId: () => (handle.model!.uri.toString().endsWith('.json') ? 'json' : 'typescript'),
            getOptions: () => ({ insertSpaces: true, tabSize: 2 }),
            pushEOL: () => { handle.model!.eolChanges++ },
            getFullModelRange: () => ({
              startLineNumber: 1, startColumn: 1, endLineNumber: lines().length, endColumn: lines().at(-1)!.length + 1,
            }),
          }),
        executeEdits: (_source: string, edits: Array<{ range: IRange; text: string }>) => {
          const model = handle.model
          if (!model) return false
          const before = model.value
          const offset = (line: number, column: number) =>
            before.split('\n').slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0) + column - 1
          const spans = edits
            .map((e) => ({ start: offset(e.range.startLineNumber, e.range.startColumn), end: offset(e.range.endLineNumber, e.range.endColumn), text: e.text }))
            .sort((a, b) => b.start - a.start)
          model.value = spans.reduce((text, s) => text.slice(0, s.start) + s.text + text.slice(s.end), before)
          model.undo.push(before)
          return true
        },
        pushUndoStop: () => true,
        hasTextFocus: () => handle.focused,
        focus: () => { handle.focused = true },
        setPosition: (position: { lineNumber: number; column: number }) => { handle.position = position },
        getPosition: () => handle.position ?? { lineNumber: 1, column: 1 },
        // Format Document spaces out `=`; other actions are only recorded.
        getAction: (id: string) =>
          id !== 'editor.action.formatDocument'
            ? { run: async () => { handle.actions.push(id) } }
            : {
                run: async () => {
                  handle.actions.push(id)
                  fake.formats++
                  if (handle.model) handle.model.value = handle.model.value.replace(/\s*=\s*/g, ' = ')
                },
              },
      })
      handleRef.current = handle
    }
    const handle = handleRef.current
    handle.props = props
    // The library reads these once, at mount.
    const keepAtMount = React.useRef(props.keepCurrentModel)
    const firstValueRun = React.useRef(true)

    React.useEffect(() => {
      attach(handle, getOrCreateModel(props.path ?? '', props.value ?? ''))
      fake.editors.push(handle)
      rerender()
      try {
        handle.props.onMount?.(handle.api, anything)
      } catch {
        // The panel's provider registration is not under test.
      }
      return () => {
        const model = handle.model
        attach(handle, null)
        fake.editors.splice(fake.editors.indexOf(handle), 1)
        if (model && !keepAtMount.current) disposeModel(model)
      }
    }, [])

    React.useEffect(() => {
      if (handle.model && handle.model.uri.toString() !== props.path) {
        attach(handle, getOrCreateModel(props.path ?? '', props.value ?? ''))
        rerender()
      }
    }, [props.path])

    // Like the library, only a later value change is pushed into the model.
    React.useEffect(() => {
      if (firstValueRun.current) {
        firstValueRun.current = false
        return
      }
      if (handle.model && props.value !== undefined && handle.model.value !== props.value) {
        handle.model.value = props.value
        // Only this editor's own onChange is held back; others on the model report it.
        for (const editor of handle.model.editors) if (editor !== handle) editor.props.onChange?.(props.value)
        rerender()
      }
    }, [props.value])

    return React.createElement('div', {
      'data-testid': 'monaco',
      'data-path': props.path,
      'data-text': handle.model ? handle.model.value : '<no model>',
    })
  }

  function DiffEditor(props: { original?: string; modified?: string }) {
    return React.createElement('div', { 'data-testid': 'diff' }, `${props.original}|${props.modified}`)
  }

  return { default: Editor, Editor, DiffEditor }
})

// Not under test, and they need layout APIs jsdom lacks or a live Monaco.
vi.mock('@/components/TabBar', () => ({ default: () => null }))
const previewFailure = vi.hoisted(() => ({ text: '' }))
vi.mock('@/components/MarkdownPreview', async () => {
  const React = await import('react')
  return {
    markdownPreviewStyles: '',
    default: ({ content }: { content: string }) => {
      if (previewFailure.text && content === previewFailure.text) throw new Error('preview failed')
      return React.createElement('div', { 'data-testid': 'preview' }, content)
    },
  }
})
vi.mock('@/components/GhostTextProvider', () => ({ default: () => null }))
vi.mock('@/components/EmmetProvider', () => ({ default: () => null }))

import { saveAllFiles } from '@/commands/file'
import EditorPanel from './EditorPanel'

const file = (path: string, content: string, overrides: Partial<OpenFile> = {}): OpenFile => ({
  path,
  name: path.split('/').pop()!,
  content,
  language: 'typescript',
  isModified: false,
  aiModified: false,
  ...overrides,
})

function openFiles(files: OpenFile[], activeFilePath = files[0]?.path ?? null) {
  useEditorStore.setState({ openFiles: files, activeFilePath, previewPath: null, pinnedTabs: [], tabHistory: [] })
}

interface ApiMock {
  writeFile: ReturnType<typeof vi.fn>
  readFile: ReturnType<typeof vi.fn>
  saveFileDialog: ReturnType<typeof vi.fn>
}

let api: ApiMock

async function renderPanel() {
  await act(async () => {
    render(<EditorPanel />)
  })
}

async function dispatch(name: string) {
  await act(async () => {
    window.dispatchEvent(new Event(name))
  })
}

async function pressCtrlS() {
  await act(async () => {
    fireEvent.keyDown(window, { key: 's', ctrlKey: true })
  })
}

function editorFor(path: string): FakeEditorHandle {
  const handle = fake.editors.find((e) => e.props.path === `file://${path}`)
  if (!handle) throw new Error(`no editor shows ${path}`)
  return handle
}

/** Type into one editor: every editor showing that model reports the change. */
async function typeInto(handle: FakeEditorHandle, text: string) {
  await act(async () => {
    handle.model!.value = text
    for (const editor of [...handle.model!.editors]) editor.props.onChange?.(text)
  })
}

const shownTexts = () => screen.getAllByTestId('monaco').map((el) => el.getAttribute('data-text'))

/** Settings > Editor values, read when the panel mounts. */
function editorSettings(settings: Record<string, boolean>) {
  localStorage.setItem('orion-editor-settings', JSON.stringify(settings))
}

beforeEach(() => {
  fake.models.clear()
  fake.editors.length = 0
  fake.formats = 0
  localStorage.clear()
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
  api = {
    writeFile: vi.fn().mockResolvedValue({ success: true }),
    readFile: vi.fn(),
    saveFileDialog: vi.fn().mockResolvedValue(null),
  }
  ;(window as unknown as { api: ApiMock }).api = api
  window.confirm = vi.fn(() => false)
  useToastStore.setState({ toasts: [] })
  useWorkspaceStore.setState({ workspaceOverrides: {} })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('split view (#45)', () => {
  it('keeps pane 1 showing the file when a split of the same file is closed', async () => {
    openFiles([file('/w/a.ts', 'A')])
    await renderPanel()
    await dispatch('orion:split-editor-right')
    expect(shownTexts()).toEqual(['A', 'A'])

    await act(async () => {
      fireEvent.click(screen.getByTitle('Close Split'))
    })

    expect(shownTexts()).toEqual(['A'])
  })

  it('keeps pane 2 showing the file when pane 1 switches to the JSON tree view', async () => {
    openFiles([file('/w/a.json', '{"a":1}', { language: 'json' })])
    await renderPanel()
    await dispatch('orion:split-editor-right')

    await act(async () => {
      fireEvent.click(screen.getByTitle('Toggle Tree View'))
    })

    expect(shownTexts()).toEqual(['{"a":1}'])
  })

  it('shows buffer changes made while no editor showed the file, instead of the kept stale text', async () => {
    openFiles([file('/w/a.json', '{"a":1}', { language: 'json' })])
    await renderPanel()
    await act(async () => {
      fireEvent.click(screen.getByTitle('Toggle Tree View'))
    })
    // e.g. an edit in the tree view, or Reload from disk while the editor is hidden
    await act(async () => {
      useEditorStore.getState().updateFileContent('/w/a.json', '{"a":2}')
    })
    await act(async () => {
      fireEvent.click(screen.getByTitle('Toggle Tree View'))
    })

    expect(shownTexts()).toEqual(['{"a":2}'])
  })

  it('catches pane 2 up the same way when it is opened again', async () => {
    openFiles([file('/w/a.ts', 'A'), file('/w/b.ts', 'B')])
    await renderPanel()
    await dispatch('orion:split-editor-right')
    await act(async () => {
      fireEvent.click(screen.getByTitle('Close Split'))
    })
    await act(async () => {
      useEditorStore.getState().updateFileContent('/w/b.ts', 'B reloaded')
    })
    await dispatch('orion:split-editor-right')

    expect(shownTexts()).toEqual(['A', 'B reloaded'])
  })
})

describe('split and compare requests that name a file (#89, #90)', () => {
  async function dispatchWithPath(name: string, path: string) {
    await act(async () => {
      window.dispatchEvent(new CustomEvent(name, { detail: { path } }))
    })
  }

  it('opens the named file in the side pane and keeps the main pane', async () => {
    openFiles([file('/w/a.ts', 'A'), file('/w/b.ts', 'B'), file('/w/c.ts', 'C')], '/w/a.ts')
    await renderPanel()
    // Without a name the split guessed "another open file" (b.ts here).
    await dispatchWithPath('orion:split-editor-right', '/w/c.ts')
    expect(shownTexts()).toEqual(['A', 'C'])
  })

  it('does not close a split that is already open', async () => {
    openFiles([file('/w/a.ts', 'A'), file('/w/b.ts', 'B'), file('/w/c.ts', 'C')], '/w/a.ts')
    await renderPanel()
    await dispatchWithPath('orion:split-editor-right', '/w/b.ts')
    await dispatchWithPath('orion:split-editor-down', '/w/c.ts')
    expect(shownTexts()).toEqual(['A', 'C'])
  })

  it("compares the tab whose menu asked, not the previously active one", async () => {
    openFiles([file('/w/a.ts', 'A'), file('/w/b.ts', 'B')], '/w/a.ts')
    await renderPanel()
    Element.prototype.scrollIntoView = vi.fn()
    await dispatchWithPath('orion:compare-files', '/w/b.ts')
    // The picker lists the other files; picking a.ts diffs b.ts (original) against it.
    const picker = screen.getByPlaceholderText('Select a file to compare with...').closest('div[style]')!.parentElement!
    await act(async () => {
      fireEvent.click(within(picker).getAllByText('a.ts').at(-1)!)
    })
    expect(screen.getByTestId('diff').textContent).toBe('B|A')
  })

  it('still toggles the split for an unnamed request', async () => {
    openFiles([file('/w/a.ts', 'A'), file('/w/b.ts', 'B')], '/w/a.ts')
    await renderPanel()
    await dispatch('orion:split-editor-right')
    expect(shownTexts()).toEqual(['A', 'B'])
    await dispatch('orion:split-editor-right')
    expect(shownTexts()).toEqual(['A'])
  })
})

describe('Save As and Go to Line keys', () => {
  // With Caps Lock on, Shift+S arrives as "s".
  it('does not take Ctrl+Shift+S for Save and overwrite the original file', async () => {
    openFiles([file('/w/a.ts', 'A', { isModified: true })])
    await renderPanel()
    let unhandled = false
    await act(async () => {
      unhandled = fireEvent.keyDown(window, { key: 's', ctrlKey: true, shiftKey: true })
    })
    expect(api.writeFile).not.toHaveBeenCalled()
    // Left for the app's own handler, which runs Save As.
    expect(unhandled).toBe(true)
  })

  it('leaves Ctrl+Shift+G to Source Control', async () => {
    openFiles([file('/w/a.ts', 'A')])
    await renderPanel()
    let unhandled = false
    await act(async () => {
      unhandled = fireEvent.keyDown(window, { key: 'g', ctrlKey: true, shiftKey: true })
    })
    expect(unhandled).toBe(true)
  })

  it('saves with Ctrl+S while Caps Lock is on', async () => {
    openFiles([file('/w/a.ts', 'A', { isModified: true })])
    await renderPanel()
    await act(async () => {
      fireEvent.keyDown(window, { key: 'S', ctrlKey: true })
    })
    expect(api.writeFile).toHaveBeenCalledTimes(1)
  })
})

describe('saving from the split pane (#40)', () => {
  beforeEach(() => {
    openFiles([file('/w/a.ts', 'A'), file('/w/b.ts', 'B')])
  })

  it('auto-saves edits typed in pane 2', async () => {
    vi.useFakeTimers()
    await renderPanel()
    await dispatch('orion:split-editor-right')

    await typeInto(editorFor('/w/b.ts'), 'B edited')
    await act(async () => {
      vi.advanceTimersByTime(1000)
      await Promise.resolve()
    })

    expect(api.writeFile).toHaveBeenCalledTimes(1)
    expect(api.writeFile).toHaveBeenCalledWith('/w/b.ts', 'B edited')
  })

  it('Ctrl+S in pane 2 saves the file shown in pane 2', async () => {
    await renderPanel()
    await dispatch('orion:split-editor-right')
    await typeInto(editorFor('/w/b.ts'), 'B edited')
    editorFor('/w/b.ts').focused = true

    await pressCtrlS()

    expect(api.writeFile).toHaveBeenCalledTimes(1)
    // With the default save settings, which add the final newline.
    expect(api.writeFile).toHaveBeenCalledWith('/w/b.ts', 'B edited\n')
    expect(useToastStore.getState().toasts.map((t) => t.message)).toContain('Saved b.ts')
  })

  it('File > Save after clicking into pane 2 saves the file shown in pane 2', async () => {
    await renderPanel()
    await dispatch('orion:split-editor-right')
    await typeInto(editorFor('/w/b.ts'), 'B edited')
    await act(async () => {
      fireEvent.click(screen.getByText('Group 2'))
    })

    await dispatch('orion:save-file')

    expect(api.writeFile).toHaveBeenCalledTimes(1)
    expect(api.writeFile.mock.calls[0][0]).toBe('/w/b.ts')
  })

  it('still saves pane 1 when it has the focus', async () => {
    await renderPanel()
    await dispatch('orion:split-editor-right')
    await act(async () => {
      fireEvent.click(screen.getByText('Group 2'))
    })
    editorFor('/w/a.ts').focused = true

    await pressCtrlS()

    expect(api.writeFile).toHaveBeenCalledWith('/w/a.ts', 'A\n')
  })
})

describe('Ctrl+S applies the save settings, as File > Save does', () => {
  it('trims trailing whitespace and adds the final newline, in the file and the editor', async () => {
    openFiles([file('/w/a.ts', 'let x = 1   \nlet y = 2\t')])
    await renderPanel()

    await pressCtrlS()

    expect(api.writeFile).toHaveBeenCalledWith('/w/a.ts', 'let x = 1\nlet y = 2\n')
    const model = editorFor('/w/a.ts').model!
    expect(model.value).toBe('let x = 1\nlet y = 2\n')
    // One undoable edit: Ctrl+Z after saving still works (setValue drops the history).
    expect(model.undo).toEqual(['let x = 1   \nlet y = 2\t'])
  })

  it('adds no second line break when the last line held only spaces', async () => {
    openFiles([file('/w/a.ts', 'let x = 1\n   ')])
    await renderPanel()

    await pressCtrlS()

    expect(api.writeFile).toHaveBeenCalledWith('/w/a.ts', 'let x = 1\n')
  })

  it('keeps the trailing spaces of a Markdown line break', async () => {
    openFiles([file('/w/README.md', 'first  \nsecond', { language: 'markdown' })])
    await renderPanel()

    await pressCtrlS()

    expect(api.writeFile).toHaveBeenCalledWith('/w/README.md', 'first  \nsecond\n')
  })

  it('keeps them too when an untitled buffer is saved as a Markdown file', async () => {
    openFiles([file('untitled-1', 'first  \nsecond', { name: 'Untitled-1', language: 'plaintext', isModified: true })])
    api.saveFileDialog.mockResolvedValue({ filePath: '/w/notes.md', language: 'markdown' })
    await renderPanel()

    await pressCtrlS()

    expect(api.writeFile).toHaveBeenCalledWith('/w/notes.md', 'first  \nsecond\n', undefined, true)
  })

  it('formats the document first when Format on Save is on', async () => {
    editorSettings({ formatOnSave: true })
    openFiles([file('/w/a.ts', 'let x=1\n')])
    await renderPanel()

    await pressCtrlS()

    expect(fake.formats).toBe(1)
    expect(api.writeFile).toHaveBeenCalledWith('/w/a.ts', 'let x = 1\n')
  })

  it("follows the workspace's formatOnSave rather than the user's", async () => {
    editorSettings({ formatOnSave: true })
    openFiles([file('/w/a.ts', 'let x=1\n')])
    useWorkspaceStore.setState({ workspaceOverrides: { formatOnSave: false } })
    await renderPanel()
    await pressCtrlS()
    expect(api.writeFile).toHaveBeenCalledWith('/w/a.ts', 'let x=1\n')
  })

  it('keeps edits typed while the write was in flight unsaved', async () => {
    openFiles([file('/w/a.ts', 'A\n', { isModified: true })])
    let finishWrite: (value: { success: true }) => void = () => {}
    api.writeFile.mockImplementation(() => new Promise((resolve) => { finishWrite = resolve }))
    await renderPanel()

    await pressCtrlS()
    await typeInto(editorFor('/w/a.ts'), 'A\nB')
    await act(async () => {
      finishWrite({ success: true })
    })

    expect(api.writeFile).toHaveBeenCalledWith('/w/a.ts', 'A\n')
    // Marked saved, the tab would close without asking and lose "B".
    expect(useEditorStore.getState().openFiles[0]).toMatchObject({ content: 'A\nB', isModified: true })
  })

  it('writes the buffer as typed when those settings are off', async () => {
    editorSettings({ trimTrailingWhitespace: false, insertFinalNewline: false })
    openFiles([file('/w/a.ts', 'let x=1   ')])
    await renderPanel()

    await pressCtrlS()

    expect(fake.formats).toBe(0)
    expect(api.writeFile).toHaveBeenCalledWith('/w/a.ts', 'let x=1   ')
  })
})

describe('untitled buffers and Save As (#41)', () => {
  it('Ctrl+S on an untitled buffer asks where to save, writes there and moves the tab', async () => {
    // The buffer exactly as typed, so the moved tab's content is what was written.
    editorSettings({ trimTrailingWhitespace: false, insertFinalNewline: false })
    openFiles([file('untitled-1', 'draft', { name: 'Untitled-1', language: 'plaintext', isModified: true })])
    api.saveFileDialog.mockResolvedValue({ filePath: '/w/notes.md', language: 'markdown' })
    await renderPanel()

    await pressCtrlS()

    expect(api.saveFileDialog).toHaveBeenCalledWith('Untitled-1')
    expect(api.writeFile).toHaveBeenCalledTimes(1)
    expect(api.writeFile).toHaveBeenCalledWith('/w/notes.md', 'draft', undefined, true)
    const state = useEditorStore.getState()
    expect(state.activeFilePath).toBe('/w/notes.md')
    expect(state.openFiles).toEqual([
      expect.objectContaining({ path: '/w/notes.md', name: 'notes.md', language: 'markdown', content: 'draft', isModified: false }),
    ])
  })

  it('writes nothing when the save dialog is cancelled', async () => {
    openFiles([file('untitled-1', 'draft', { name: 'Untitled-1', isModified: true })])
    await renderPanel()

    await dispatch('orion:save-file')

    expect(api.saveFileDialog).toHaveBeenCalledTimes(1)
    expect(api.writeFile).not.toHaveBeenCalled()
    expect(useEditorStore.getState().openFiles[0]).toMatchObject({ path: 'untitled-1', isModified: true })
  })

  it('File > Save As writes a real file to the new path and leaves the old file alone', async () => {
    openFiles([file('/w/a.ts', 'A edited', { isModified: true })])
    api.saveFileDialog.mockResolvedValue({ filePath: '/w/copy.ts', language: 'typescript' })
    await renderPanel()

    await dispatch('orion:save-file-as')

    expect(api.saveFileDialog).toHaveBeenCalledWith('a.ts')
    expect(api.writeFile.mock.calls.map((c) => c[0])).toEqual(['/w/copy.ts'])
    expect(useEditorStore.getState().openFiles.map((f) => f.path)).toEqual(['/w/copy.ts'])
  })

  it('Save As writes the new file in the encoding of the buffer\'s own file', async () => {
    openFiles([file('/w/a.ts', 'A edited', { isModified: true })])
    api.saveFileDialog.mockResolvedValue({ filePath: '/w/copy.ts', language: 'typescript' })
    await renderPanel()

    await dispatch('orion:save-file-as')

    expect(api.writeFile).toHaveBeenCalledWith('/w/copy.ts', expect.any(String), '/w/a.ts', true)
  })

  it('Save As onto the buffer\'s own file still asks before overwriting a version changed on disk', async () => {
    openFiles([file('/w/a.ts', 'mine', { isModified: true, hasExternalChange: true })])
    api.saveFileDialog.mockResolvedValue({ filePath: '/w/a.ts', language: 'typescript' })
    await renderPanel()

    await dispatch('orion:save-file-as')

    expect(window.confirm).toHaveBeenCalledTimes(1)
    expect(api.writeFile).not.toHaveBeenCalled()
    expect(useEditorStore.getState().openFiles[0]).toMatchObject({ path: '/w/a.ts', isModified: true, hasExternalChange: true })
  })

  it('refuses a Save As target that is open in another tab', async () => {
    openFiles([file('untitled-1', 'draft', { name: 'Untitled-1', isModified: true }), file('/w/b.ts', 'B')])
    api.saveFileDialog.mockResolvedValue({ filePath: '/w/b.ts', language: 'typescript' })
    await renderPanel()

    await pressCtrlS()

    expect(api.writeFile).not.toHaveBeenCalled()
    expect(useEditorStore.getState().openFiles.map((f) => f.path)).toEqual(['untitled-1', '/w/b.ts'])
  })
})

describe('"changed on disk" Compare (#6)', () => {
  it('diffs the disk version against the buffer and keeps the overwrite guard', async () => {
    openFiles([file('/w/a.ts', 'mine', { isModified: true, hasExternalChange: true })])
    api.readFile.mockResolvedValue({ content: 'theirs', language: 'typescript' })
    await renderPanel()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Compare' }))
    })

    expect(api.readFile).toHaveBeenCalledWith('/w/a.ts')
    expect(screen.getByTestId('diff').textContent).toBe('theirs|mine')
    expect(useEditorStore.getState().openFiles[0].hasExternalChange).toBe(true)

    // Saving still asks before overwriting the disk version (declined here).
    await pressCtrlS()
    expect(window.confirm).toHaveBeenCalledTimes(1)
    expect(api.writeFile).not.toHaveBeenCalled()
  })

  it('does not label another file\'s buffer "On disk" when a file compare starts from that view', async () => {
    openFiles([file('/w/a.ts', 'mine', { isModified: true, hasExternalChange: true }), file('/w/b.ts', 'B')])
    api.readFile.mockResolvedValue({ content: 'theirs', language: 'typescript' })
    await renderPanel()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Compare' }))
    })

    // jsdom has no scrollIntoView; the file picker calls it.
    Element.prototype.scrollIntoView = vi.fn()
    // Switch to b.ts and start "Compare Active File With...".
    await act(async () => {
      useEditorStore.setState({ activeFilePath: '/w/b.ts' })
    })
    // The disk comparison belonged to a.ts.
    expect(screen.queryByTestId('diff')).toBeNull()
    await dispatch('orion:compare-files')
    await act(async () => { fireEvent.click(screen.getAllByText('a.ts').at(-1)!) })

    // The original side is now b.ts's buffer, not a.ts's disk text.
    expect(screen.queryByText('On disk:')).toBeNull()
    expect(screen.getByTestId('diff').textContent).toBe('B|mine')
  })
})

describe('go to line', () => {
  const goToLine = async (detail: object) => {
    await act(async () => {
      window.dispatchEvent(new CustomEvent('orion:go-to-line', { detail }))
    })
  }

  it('puts the cursor at the column that Problems and terminal links send', async () => {
    openFiles([file('/w/a.ts', 'one\ntwo\nthree')])
    await renderPanel()

    await goToLine({ line: 3, column: 4 })
    expect(editorFor('/w/a.ts').position).toEqual({ lineNumber: 3, column: 4 })

    await goToLine({ line: 2 })
    expect(editorFor('/w/a.ts').position).toEqual({ lineNumber: 2, column: 1 })
  })
})

describe('git gutter', () => {
  afterEach(() => useFileStore.setState({ rootPath: null }))

  it('refreshes after a commit and after a save, but not from disk while the buffer has unsaved edits', async () => {
    const gitDiffFile = vi.fn().mockResolvedValue([])
    ;(window as unknown as { api: ApiMock & { gitDiffFile: typeof gitDiffFile } }).api = { ...api, gitDiffFile }
    useFileStore.setState({ rootPath: '/w' })
    openFiles([file('/w/a.ts', 'A')])
    await renderPanel()
    await waitFor(() => expect(gitDiffFile).toHaveBeenCalledTimes(1))

    // A commit moves HEAD without touching the file.
    await act(async () => { useScmStore.getState().notifyChanged() })
    await waitFor(() => expect(gitDiffFile).toHaveBeenCalledTimes(2))

    // Unsaved edits: the disk's line numbers no longer match the buffer.
    await act(async () => { useEditorStore.getState().updateFileContent('/w/a.ts', 'A\nB') })
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(gitDiffFile).toHaveBeenCalledTimes(2)

    // Saved: the markers are fetched again.
    await act(async () => { useEditorStore.getState().markSaved('/w/a.ts') })
    await waitFor(() => expect(gitDiffFile).toHaveBeenCalledTimes(3))
  })
})

describe('commands in a split view act on the pane used last', () => {
  const clickPane2 = () => act(async () => { fireEvent.click(screen.getByText('Group 2')) })
  const send = (name: string, detail: object) => act(async () => { window.dispatchEvent(new CustomEvent(name, { detail })) })

  beforeEach(async () => {
    openFiles([file('/w/a.ts', 'A'), file('/w/b.json', '{}\r\n', { language: 'json' })])
    await renderPanel()
    await dispatch('orion:split-editor-right')
  })

  it('runs palette commands, status bar changes and chat inserts in pane 2 after it was used', async () => {
    await clickPane2()
    const a = editorFor('/w/a.ts')
    const b = editorFor('/w/b.json')

    await dispatch('orion:sort-lines-asc')
    await dispatch('orion:format-document')
    await dispatch('orion:editor-find')
    expect(b.actions).toEqual(['editor.action.sortLinesAscending', 'editor.action.formatDocument', 'actions.find'])
    expect(a.actions).toEqual([])

    await send('orion:set-eol', { eol: 'LF' })
    expect([a.model!.eolChanges, b.model!.eolChanges]).toEqual([0, 1])

    await send('orion:insert-at-cursor', { code: 'x' })
    expect([a.model!.value, b.model!.value]).toEqual(['A', 'x{}\r\n'])
  })

  it('goes back to pane 1 when that is used, or shows another file', async () => {
    await clickPane2()
    await act(async () => { fireEvent.click(screen.getByText('Group 1')) })
    await dispatch('orion:sort-lines-asc')
    expect(editorFor('/w/a.ts').actions).toEqual(['editor.action.sortLinesAscending'])

    await clickPane2()
    await act(async () => { useEditorStore.getState().openFile(file('/w/c.ts', 'C')) })
    await dispatch('orion:join-lines')
    expect(editorFor('/w/c.ts').actions).toContain('editor.action.joinLines')
    expect(editorFor('/w/b.json').actions).toEqual([])
  })

  it('takes a line from Problems, Outline or Search in the active tab, but Ctrl+G in the pane used last', async () => {
    await clickPane2()
    await send('orion:go-to-line', { line: 1, column: 2 })
    expect(editorFor('/w/a.ts').position).toEqual({ lineNumber: 1, column: 2 })
    expect(editorFor('/w/b.json').position).toBeNull()

    editorFor('/w/a.ts').focused = false
    await dispatch('orion:go-to-line')
    const box = screen.getByPlaceholderText(/^Go to Line/)
    await act(async () => { fireEvent.click(box) })
    fireEvent.change(box, { target: { value: '2' } })
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    expect(editorFor('/w/b.json').position).toEqual({ lineNumber: 2, column: 1 })
  })

  it('Close Editor closes the file of pane 2', async () => {
    await clickPane2()
    await dispatch('orion:close-tab')
    expect(useEditorStore.getState().openFiles.map((f) => f.path)).toEqual(['/w/a.ts'])
  })

  it('tells the status bar about the pane that its commands act on', async () => {
    const info: Array<{ eol: string; languageId: string }> = []
    const cursor: Array<{ totalLines: number }> = []
    const onInfo = (e: Event) => { info.push((e as CustomEvent).detail) }
    const onCursor = (e: Event) => { cursor.push((e as CustomEvent).detail) }
    window.addEventListener('orion:file-info', onInfo)
    window.addEventListener('orion:target-cursor', onCursor)
    try {
      await clickPane2()
      await waitFor(() => expect(info.at(-1)).toMatchObject({ eol: 'CRLF', languageId: 'json' }))
      expect(cursor.at(-1)).toMatchObject({ totalLines: 2 })
      await act(async () => { fireEvent.click(screen.getByText('Group 1')) })
      await waitFor(() => expect(info.at(-1)).toMatchObject({ eol: 'LF', languageId: 'typescript' }))
      expect(cursor.at(-1)).toMatchObject({ totalLines: 1 })
    } finally {
      window.removeEventListener('orion:file-info', onInfo)
      window.removeEventListener('orion:target-cursor', onCursor)
    }
  })
})

describe('a file shown in both panes', () => {
  const shown = () => useEditorStore.getState().openFiles[0]

  beforeEach(async () => {
    openFiles([file('/w/a.ts', 'one\r\ntwo\n')])
    await renderPanel()
    await dispatch('orion:split-editor-right')
    expect(fake.editors).toHaveLength(2)
  })

  it('is not marked as edited when it is reloaded from disk', async () => {
    await act(async () => { useEditorStore.getState().reloadFileContent('/w/a.ts', 'changed outside') })
    expect(shown()).toMatchObject({ content: 'changed outside', isModified: false })
  })

  it('nor when Monaco only evened out its line breaks, but is when the user changes them', async () => {
    const pane2 = fake.editors[1]
    await act(async () => { pane2.props.onChange?.('one\r\ntwo\r\n', { isEolChange: false }) })
    expect(shown().isModified).toBe(false)
    await act(async () => { pane2.props.onChange?.('one\r\ntwo\r\n', { isEolChange: true }) })
    expect(shown()).toMatchObject({ content: 'one\r\ntwo\r\n', isModified: true })
  })
})

describe('JSON tree view and tab switches', () => {
  it('commits a value being edited to its own file, never to the next one', async () => {
    openFiles([
      file('/w/a/package.json', '{"name":"pkg-a","version":"1"}', { language: 'json' }),
      file('/w/b/package.json', '{"name":"pkg-b","version":"2"}', { language: 'json' }),
    ])
    await renderPanel()
    await act(async () => { fireEvent.click(screen.getByTitle('Toggle Tree View')) })
    fireEvent.click(screen.getByText('"pkg-a"'))
    fireEvent.change(screen.getByDisplayValue('pkg-a'), { target: { value: 'renamed' } })

    // Ctrl+Tab: focus stays in the field, so nothing blurs it first.
    await act(async () => { useEditorStore.getState().setActiveFile('/w/b/package.json') })

    expect(screen.queryByDisplayValue('renamed')).toBeNull()
    expect(screen.getByText('"pkg-b"')).toBeTruthy()
    const [a, b] = useEditorStore.getState().openFiles
    expect(a).toMatchObject({ content: '{"name":"renamed","version":"1"}', isModified: true })
    expect(b).toMatchObject({ content: '{"name":"pkg-b","version":"2"}', isModified: false })
  })

  /** A tree with `typed` in the open field of the value "old"; nothing took focus from it. */
  async function editInTree(typed: string) {
    openFiles([file('/w/a.json', '{"n":"old"}\n', { language: 'json' })])
    await renderPanel()
    await act(async () => { fireEvent.click(screen.getByTitle('Toggle Tree View')) })
    fireEvent.click(screen.getByText('"old"'))
    fireEvent.change(screen.getByDisplayValue('old'), { target: { value: typed } })
    expect(document.activeElement).toBe(screen.getByDisplayValue(typed))
  }

  it.each(['orion:close-tab', 'orion:close-all-tabs'])('%s asks about a value still being edited instead of losing it', async (command) => {
    await editInTree('new')
    await dispatch(command)
    const { openFiles: tabs, closeRequest } = useEditorStore.getState()
    expect(tabs[0]).toMatchObject({ content: '{"n":"new"}\n', isModified: true })
    expect(closeRequest?.unsaved).toEqual(['/w/a.json'])
    useEditorStore.setState({ closeRequest: null })
  })

  it.each([['Ctrl+S', pressCtrlS], ['File > Save', () => dispatch('orion:save-file')], ['Save All', () => act(saveAllFiles)]])('%s writes a value still being edited', async (_name, save) => {
    await editInTree('new')
    await save()
    expect(api.writeFile.mock.calls[0].slice(0, 2)).toEqual(['/w/a.json', '{"n":"new"}\n'])
    expect(useEditorStore.getState().openFiles[0]).toMatchObject({ content: '{"n":"new"}\n', isModified: false })
  })

  it('writes nothing when no value was changed', async () => {
    openFiles([file('/w/a.json', '{"n":"x"}', { language: 'json' }), file('/w/b.json', '{"n":"y"}', { language: 'json' })])
    await renderPanel()
    await act(async () => { fireEvent.click(screen.getByTitle('Toggle Tree View')) })
    fireEvent.click(screen.getByText('"x"'))
    await act(async () => { useEditorStore.getState().setActiveFile('/w/b.json') })
    await act(async () => { useEditorStore.getState().setActiveFile('/w/a.json') })
    expect(useEditorStore.getState().openFiles.map((f) => f.isModified)).toEqual([false, false])
  })
})

describe('comparing two open files', () => {
  const compare = async (path: string, withName: string) => {
    Element.prototype.scrollIntoView = vi.fn()
    await act(async () => { window.dispatchEvent(new CustomEvent('orion:compare-files', { detail: { path } })) })
    await act(async () => { fireEvent.click(screen.getAllByText(withName).at(-1)!) })
  }

  beforeEach(async () => {
    openFiles([file('/w/a.ts', 'A'), file('/w/b.ts', 'B'), file('/w/c.ts', 'C')])
    await renderPanel()
  })

  it('stays when opened from the menu of a tab that is not active, and while its files are edited', async () => {
    await compare('/w/b.ts', 'c.ts')
    expect(screen.getByTestId('diff').textContent).toBe('B|C')
    await act(async () => { useEditorStore.getState().updateFileContent('/w/c.ts', 'C2') })
    expect(screen.getByTestId('diff').textContent).toBe('B|C2')
  })

  it('ends when another tab is shown', async () => {
    await compare('/w/a.ts', 'b.ts')
    await act(async () => { useEditorStore.getState().setActiveFile('/w/c.ts') })
    expect(screen.queryByTestId('diff')).toBeNull()
    expect(shownTexts()).toEqual(['C'])
  })

  it('ends when one of its files is closed, and follows a rename', async () => {
    await compare('/w/a.ts', 'b.ts')
    await act(async () => { useEditorStore.getState().renamePath('/w/a.ts', '/w/z.ts') })
    expect(screen.getByTestId('diff').textContent).toBe('A|B')
    await act(async () => { useEditorStore.getState().closeFile('/w/b.ts') })
    expect(screen.queryByTestId('diff')).toBeNull()
  })
})

describe('a preview that fails', () => {
  it('leaves the tabs, the editor and unsaved text in place and recovers on another file', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    previewFailure.text = 'boom'
    openFiles([file('/w/a.md', 'boom', { language: 'markdown', isModified: true }), file('/w/b.md', 'fine', { language: 'markdown' })])
    await renderPanel()
    await dispatch('orion:toggle-markdown-preview')

    expect(screen.getByRole('alert').textContent).toContain('preview failed')
    expect(shownTexts()).toEqual(['boom'])
    expect(useEditorStore.getState().openFiles[0]).toMatchObject({ content: 'boom', isModified: true })

    await act(async () => { useEditorStore.getState().setActiveFile('/w/b.md') })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByTestId('preview').textContent).toBe('fine')
    vi.restoreAllMocks()
  })
})
