/** @vitest-environment jsdom */
/**
 * EditorPanel's Monaco wiring: editor settings reach the editor options,
 * global providers are registered once however often <Editor> remounts, and
 * the Problems store is fed from Monaco's markers.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpenFile } from '@shared/types'
import { useEditorStore } from '@/store/editor'
import { useFileStore } from '@/store/files'
import { useProblemsStore } from '@/store/problems'
import { DEFAULT_USER_SETTINGS, SETTINGS_STORAGE_KEYS } from '@/store/settingsPersistence'
import { useToastStore } from '@/store/toast'
import { useWorkspaceStore } from '@/store/workspace'
import { createFakeMonaco, fakeModel } from '@/providers/__tests__/fakeMonaco'

interface MountedEditor {
  props: { path?: string; value?: string; options?: Record<string, unknown>; onMount?: (editor: unknown, monaco: unknown) => void }
  value: string
  decorations: Array<{ options?: { after?: { content?: string }; linesDecorationsClassName?: string } }>
  actions: string[]
  /** Actions Monaco still holds. */
  liveActions: Set<string>
  keybindings: Record<string, unknown>
  runAction: (id: string) => void
}

const fake = vi.hoisted(() => ({
  editors: [] as MountedEditor[],
  monaco: null as unknown,
  /** Mount as @monaco-editor/react does once Monaco has loaded: after the panel's effects ran. */
  asyncMount: false,
}))

vi.mock('@/monaco/setup', () => ({
  disposeModelsExcept: vi.fn(),
  modelPathFor: (p: string) => `file://${p}`,
}))

vi.mock('@monaco-editor/react', async () => {
  const React = await import('react')
  // Stands in for every editor API the panel touches that these tests do not inspect.
  const anything: unknown = new Proxy(function () {}, {
    get: (_t, prop) => {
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

  function Editor(props: MountedEditor['props']) {
    const ref = React.useRef<MountedEditor | null>(null)
    if (!ref.current) ref.current = { props, value: props.value ?? '', decorations: [], actions: [], liveActions: new Set(), keybindings: {}, runAction: () => {} }
    const mounted = ref.current
    mounted.props = props
    React.useEffect(() => {
      fake.editors.push(mounted)
      const model = withFallback({
        uri: { toString: () => mounted.props.path },
        getValue: () => mounted.value,
        setValue: (v: string) => { mounted.value = v },
      })
      let disposed = false
      const onDispose: Array<() => void> = []
      const api = withFallback({
        getModel: () => model,
        hasTextFocus: () => false,
        getAction: () => null,
        onDidDispose: (listener: () => void) => { onDispose.push(listener); return { dispose() {} } },
        addAction: ({ id, run, keybindings }: { id: string; run: (editor: unknown) => void; keybindings?: unknown }) => {
          mounted.actions.push(id)
          mounted.liveActions.add(id)
          mounted.keybindings[id] = keybindings
          const previous = mounted.runAction
          mounted.runAction = (wanted) => (wanted === id ? run(api) : previous(wanted))
          return { dispose: () => { mounted.liveActions.delete(id) } }
        },
        getSelection: () => ({}),
        // A disposed Monaco editor ignores decoration changes.
        deltaDecorations: (_old: string[], next: MountedEditor['decorations']) => {
          if (disposed) return []
          mounted.decorations.push(...next)
          return next.map((_, i) => `d${i}`)
        },
      })
      const mount = () => {
        try {
          props.onMount?.(api, fake.monaco)
        } catch {
          // Per-editor setup that needs a real Monaco is not under test.
        }
      }
      if (fake.asyncMount) void Promise.resolve().then(mount)
      else mount()
      return () => {
        disposed = true
        onDispose.forEach((listener) => listener())
        fake.editors.splice(fake.editors.indexOf(mounted), 1)
      }
    }, [])
    return React.createElement('div', { 'data-testid': 'monaco' })
  }
  return { default: Editor, Editor, DiffEditor: () => null }
})

vi.mock('@/components/TabBar', () => ({ default: () => null }))
vi.mock('@/components/GhostTextProvider', () => ({ default: () => null }))
vi.mock('@/components/EmmetProvider', () => ({ default: () => null }))

import EditorPanel from './EditorPanel'

const file = (path: string, content: string): OpenFile => ({
  path, name: path.split('/').pop()!, content, language: 'typescript', isModified: false, aiModified: false,
})

/** The fake Monaco, with anything the panel calls that it lacks answered by a no-op. */
function deepFallback<T extends object>(target: T): T {
  const anything: unknown = new Proxy(function () {}, {
    get: (_t, prop) => (prop === 'then' ? undefined : prop === Symbol.toPrimitive ? () => 0 : anything),
    apply: () => anything,
  })
  return new Proxy(target, {
    get: (t, prop) => {
      if (!(prop in t)) return anything
      const v = (t as Record<PropertyKey, unknown>)[prop]
      return v && typeof v === 'object' ? deepFallback(v as object) : v
    },
  })
}

let monacoFake: ReturnType<typeof createFakeMonaco>
let writeFile: ReturnType<typeof vi.fn>

async function dispatch(name: string, detail?: unknown) {
  await act(async () => {
    window.dispatchEvent(detail === undefined ? new Event(name) : new CustomEvent(name, { detail }))
  })
}

const lastOptions = () => fake.editors[0].props.options!

beforeEach(() => {
  fake.editors.length = 0
  fake.asyncMount = false
  monacoFake = createFakeMonaco()
  fake.monaco = deepFallback(monacoFake.monaco)
  localStorage.clear()
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
  writeFile = vi.fn().mockResolvedValue({ success: true })
  ;(window as unknown as { api: unknown }).api = { writeFile, readFile: vi.fn(), saveFileDialog: vi.fn() }
  useToastStore.setState({ toasts: [] })
  useWorkspaceStore.setState({ workspaceOverrides: {} })
  useProblemsStore.setState({ problems: [] })
  useEditorStore.setState({ openFiles: [file('/w/a.ts', 'let x = 1   ')], activeFilePath: '/w/a.ts', previewPath: null, pinnedTabs: [], tabHistory: [] })
})

afterEach(() => {
  cleanup()
})

describe('editor settings (#44)', () => {
  it('applies every Settings > Editor value to the editor options', async () => {
    await act(async () => { render(<EditorPanel />) })
    await dispatch('orion:editor-config', {
      tabSize: 4, insertSpaces: false, cursorBlinking: 'phase', lineNumbersMode: 'relative',
      rulers: [80, 120], minimap: true, minimapSide: 'left', stickyScroll: false, smoothScrolling: false,
      bracketPairColorization: false, formatOnPaste: true, wordWrap: true, wordWrapMode: 'wordWrapColumn', wordWrapColumn: 100,
    })

    expect(lastOptions()).toMatchObject({
      tabSize: 4, insertSpaces: false, cursorBlinking: 'phase', lineNumbers: 'relative', rulers: [80, 120],
      minimap: { enabled: true, side: 'left' }, stickyScroll: { enabled: false }, smoothScrolling: false,
      bracketPairColorization: { enabled: false }, formatOnPaste: true, wordWrap: 'wordWrapColumn', wordWrapColumn: 100,
    })
  })

  it('File > Save uses the save settings as they are now, not as they were when the panel mounted', async () => {
    await act(async () => { render(<EditorPanel />) })
    await dispatch('orion:editor-config', { trimTrailingWhitespace: false, insertFinalNewline: false })
    await dispatch('orion:save-file')

    expect(writeFile).toHaveBeenCalledWith('/w/a.ts', 'let x = 1   ')
  })
})

describe('Reset Zoom', () => {
  it('returns to the font size from Settings, or its default', async () => {
    localStorage.setItem(SETTINGS_STORAGE_KEYS.editor, JSON.stringify({ ...DEFAULT_USER_SETTINGS.editor, fontSize: 18 }))
    await act(async () => { render(<EditorPanel />) })
    await dispatch('orion:font-increase')
    expect(lastOptions().fontSize).toBe(19)
    await dispatch('orion:font-reset')
    expect(lastOptions().fontSize).toBe(18)

    localStorage.removeItem(SETTINGS_STORAGE_KEYS.editor)
    await dispatch('orion:font-reset')
    expect(lastOptions().fontSize).toBe(DEFAULT_USER_SETTINGS.editor.fontSize)
  })
})

describe('split pane', () => {
  const paths = () => fake.editors.map((e) => e.props.path)
  /** The first pane's share of the split; null when it has the whole width. */
  const firstPaneShare = () => screen.getAllByTestId('monaco')[0].closest('[style*="calc("]')

  async function openSplit() {
    useEditorStore.setState({ openFiles: [file('/w/a.ts', 'a'), file('/w/b.ts', 'b')], activeFilePath: '/w/a.ts' })
    await act(async () => { render(<EditorPanel />) })
    await dispatch('orion:split-editor-right', { path: '/w/b.ts' })
    expect(paths()).toEqual(['file:///w/a.ts', 'file:///w/b.ts'])
    expect(firstPaneShare()).not.toBeNull()
  }

  it('closes with its file, giving the first pane the whole width back', async () => {
    await openSplit()
    await act(async () => { useEditorStore.getState().closeFile('/w/b.ts') })

    expect(paths()).toEqual(['file:///w/a.ts'])
    expect(firstPaneShare()).toBeNull()
  })

  it('stays open when its file is renamed', async () => {
    await openSplit()
    await act(async () => { useEditorStore.getState().renamePath('/w/b.ts', '/w/c.ts') })

    expect(paths()).toEqual(['file:///w/a.ts', 'file:///w/c.ts'])
    expect(firstPaneShare()).not.toBeNull()
  })

  it('gets the Emmet wrap action, as the first pane does', async () => {
    await openSplit()
    for (const editor of fake.editors) expect(editor.actions).toContain('emmet.wrapWithAbbreviation')
  })
})

describe('Monaco providers (#46, #76)', () => {
  it('registers the global providers once although the editor remounts', async () => {
    await act(async () => { render(<EditorPanel />) })
    const afterFirstMount = monacoFake.providers.length
    await act(async () => { useEditorStore.setState({ openFiles: [], activeFilePath: null }) })
    await act(async () => { useEditorStore.setState({ openFiles: [file('/w/a.ts', 'x')], activeFilePath: '/w/a.ts' }) })

    expect(fake.editors).toHaveLength(1)
    expect(afterFirstMount).toBeGreaterThan(0)
    expect(monacoFake.providers.length).toBe(afterFirstMount)
  })
})

describe('Problems feed (#61)', () => {
  it('lists the markers Monaco reports for the open file', async () => {
    await act(async () => { render(<EditorPanel />) })
    const model = fakeModel('/w/a.ts', 'let x = 1   ')
    await act(async () => {
      monacoFake.report(model, 'typescript', [{ severity: 8, message: "Cannot find name 'y'.", startLineNumber: 1, startColumn: 5, endLineNumber: 1, endColumn: 6 }])
    })

    expect(useProblemsStore.getState().problems).toEqual([
      expect.objectContaining({ file: '/w/a.ts', severity: 'error', message: "Cannot find name 'y'.", source: 'typescript', line: 1, column: 5 }),
    ])
  })

  it('does not write the store back into Monaco as a second set of markers', async () => {
    useEditorStore.setState({ openFiles: [file('/w/a.ts', 'a'), file('/w/b.ts', 'b')], activeFilePath: '/w/b.ts' })
    await act(async () => { render(<EditorPanel />) })
    // The error lens redraws for a.ts on the switch.
    await act(async () => { useEditorStore.setState({ activeFilePath: '/w/a.ts' }) })
    await act(async () => {
      monacoFake.report(fakeModel('/w/a.ts', 'a'), 'typescript', [{ severity: 8, message: 'Bad', startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 2 }])
    })

    expect(monacoFake.markers.map((m) => m.owner)).toEqual(['typescript'])
    expect(useProblemsStore.getState().problems).toHaveLength(1)
  })

  describe('error lens in an editor Monaco mounts after the file is shown', () => {
    const lensMessages = (editor: MountedEditor) =>
      editor.decorations.map((d) => d.options?.after?.content?.trim()).filter(Boolean)
    const reportError = (message: string) => act(async () => {
      monacoFake.report(fakeModel('/w/a.ts', 'let x = 1   '), 'typescript', [{ severity: 8, message, startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 2 }])
    })
    const mountLater = async () => { await act(async () => { await Promise.resolve() }) }

    it('draws the messages for the first file opened', async () => {
      fake.asyncMount = true
      await act(async () => { render(<EditorPanel />) })
      await mountLater()
      await reportError('Bad')

      expect(lensMessages(fake.editors[0])).toEqual(['Bad'])
    })

    it('draws them in the new editor after a remount, not in the disposed one', async () => {
      fake.asyncMount = true
      await act(async () => { render(<EditorPanel />) })
      await mountLater()
      await act(async () => { useEditorStore.setState({ openFiles: [], activeFilePath: null }) })
      await act(async () => { useEditorStore.setState({ openFiles: [file('/w/a.ts', 'let x = 1   ')], activeFilePath: '/w/a.ts' }) })
      await mountLater()
      await reportError('Still bad')

      expect(fake.editors).toHaveLength(1)
      expect(lensMessages(fake.editors[0])).toEqual(['Still bad'])
    })
  })
})

describe('git gutter in an editor Monaco mounts after the file is shown', () => {
  const marks = (editor: MountedEditor) => editor.decorations.map((d) => d.options?.linesDecorationsClassName).filter(Boolean)
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

  beforeEach(() => {
    fake.asyncMount = true
    ;(window as unknown as { api: Record<string, unknown> }).api.gitDiffFile = vi.fn().mockResolvedValue([{ type: 'added', startLine: 1, count: 1 }])
    useFileStore.setState({ rootPath: '/w' })
  })
  afterEach(() => useFileStore.setState({ rootPath: null }))

  it('marks the first file opened, and the new editor after a remount', async () => {
    await act(async () => { render(<EditorPanel />) })
    await settle()
    expect(marks(fake.editors[0])).toEqual(['orion-git-gutter-added'])

    // An image has no editor; the text file shown next gets a new one.
    await act(async () => { useEditorStore.setState({ openFiles: [], activeFilePath: null }) })
    await act(async () => { useEditorStore.setState({ openFiles: [file('/w/a.ts', 'x')], activeFilePath: '/w/a.ts' }) })
    await settle()
    expect(fake.editors).toHaveLength(1)
    expect(marks(fake.editors[0])).toEqual(['orion-git-gutter-added'])
  })
})

describe('AI: Explain Selection', () => {
  it('names the file shown now, not the one the editor was mounted with', async () => {
    useEditorStore.setState({ openFiles: [file('/w/a.ts', 'a'), { ...file('/w/b.py', 'b'), language: 'python' }], activeFilePath: '/w/a.ts' })
    await act(async () => { render(<EditorPanel />) })
    await act(async () => { useEditorStore.getState().setActiveFile('/w/b.py') })
    const details: unknown[] = []
    const listener = (e: Event) => { details.push((e as CustomEvent).detail) }
    window.addEventListener('orion:ai-context-action', listener)
    fake.editors[0].runAction('orion-ai-explain')
    window.removeEventListener('orion:ai-context-action', listener)
    expect(details).toEqual([expect.objectContaining({ action: 'explain', filePath: '/w/b.py', language: 'python' })])
  })
})

describe('workspace settings (.orion/settings.json)', () => {
  it("go over the user's own, only where valid, and are never saved as theirs", async () => {
    localStorage.setItem(SETTINGS_STORAGE_KEYS.editor, JSON.stringify({ tabSize: 8 }))
    const saved = localStorage.getItem(SETTINGS_STORAGE_KEYS.editor)
    await act(async () => { render(<EditorPanel />) })
    await act(async () => { useWorkspaceStore.setState({ workspaceOverrides: { tabSize: 4, insertSpaces: false } }) })
    expect(lastOptions()).toMatchObject({ tabSize: 4, insertSpaces: false })

    await act(async () => { useWorkspaceStore.setState({ workspaceOverrides: { tabSize: '4', insertSpaces: 1 } }) })
    expect(lastOptions()).toMatchObject({ tabSize: 8, insertSpaces: true })
    expect(localStorage.getItem(SETTINGS_STORAGE_KEYS.editor)).toBe(saved)
  })
})

describe('editor actions', () => {
  it('are all released when an editor goes away, in both panes', async () => {
    useEditorStore.setState({ openFiles: [file('/w/a.ts', 'a'), file('/w/b.ts', 'b')] })
    await act(async () => { render(<EditorPanel />) })
    await dispatch('orion:split-editor-right')
    const panes = [...fake.editors]
    expect(panes).toHaveLength(2)
    expect(panes[0].liveActions.size).toBeGreaterThan(30)
    for (const pane of panes) {
      expect([...pane.liveActions]).toEqual(expect.arrayContaining(['emmet.wrapWithAbbreviation', 'orion-format-document']))
    }
    await act(async () => { useEditorStore.setState({ openFiles: [], activeFilePath: null }) })
    expect(panes.map((pane) => [...pane.liveActions])).toEqual([[], []])
  })

  it('bind Format Document to the Shift+Alt+F the app shows, which Monaco does not on Linux', async () => {
    const base = monacoFake.monaco
    fake.monaco = deepFallback({ ...base, KeyMod: { CtrlCmd: 2048, Shift: 1024, Alt: 512, chord: () => 0 }, KeyCode: { KeyF: 36 } })
    await act(async () => { render(<EditorPanel />) })
    expect(fake.editors[0].keybindings['orion-format-document']).toEqual([1024 | 512 | 36])
  })

  it('Column Selection Mode switches both panes and says so', async () => {
    useEditorStore.setState({ openFiles: [file('/w/a.ts', 'a'), file('/w/b.ts', 'b')] })
    await act(async () => { render(<EditorPanel />) })
    await dispatch('orion:split-editor-right')
    expect(lastOptions().columnSelection).toBe(false)
    await dispatch('orion:column-select')
    expect(fake.editors.map((e) => e.props.options!.columnSelection)).toEqual([true, true])
    expect(useToastStore.getState().toasts.at(-1)?.message).toBe('Column selection mode is on')
    await dispatch('orion:column-select')
    expect(lastOptions().columnSelection).toBe(false)
  })
})

describe('dropping a folder', () => {
  it('records it as a recent folder', async () => {
    const rememberWorkspace = vi.fn()
    useWorkspaceStore.setState({ rememberWorkspace, loadWorkspaceSettings: async () => {} })
    Object.assign(window.api, { pathForDroppedFile: () => '/dropped', openWorkspace: async () => [], watchStart: vi.fn() })
    const { container } = render(<EditorPanel />)
    const dropped = new File([], 'dropped')
    await act(async () => { fireEvent.drop(container.firstElementChild!, { dataTransfer: { files: [dropped], types: ['Files'] } }) })
    expect(rememberWorkspace).toHaveBeenCalledWith('/dropped')
  })
})
