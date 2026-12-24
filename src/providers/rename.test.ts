/** @vitest-environment jsdom */
/** Rename Symbol over open, background and unopened files, against the real TypeScript worker code. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileNode, OpenFile } from '@shared/types'
import type { CancellationToken } from 'monaco-editor'
import { useEditorStore } from '@/store/editor'
import { useFileStore } from '@/store/files'
import { useToastStore } from '@/store/toast'
import { createLiveMonaco } from './__tests__/liveMonaco'
import { syncBackgroundModels } from './backgroundModels'
import { APPLY_TIMEOUT_MS, heldFilePaths, registerWorkspaceRename } from './rename'
import { configureTypeScript } from './typescript'

// Every rename starts the TypeScript service: seconds on a slow machine.
vi.setConfig({ testTimeout: 120_000 })

let live: ReturnType<typeof createLiveMonaco>
let disk: Record<string, string>
let onEdit: ReturnType<typeof vi.fn<(path: string, value: string) => void>>
let shown: string
let stop: () => void
let searchFiles: ReturnType<typeof vi.fn>
let readFile: ReturnType<typeof vi.fn>

const file = (path: string, content: string): OpenFile => ({
  path, name: path.split('/').pop()!, content, language: path.endsWith('.js') ? 'javascript' : 'typescript', isModified: false, aiModified: false,
})
const tab = (path: string) => useEditorStore.getState().openFiles.find((f) => f.path === path)
const lastToast = () => useToastStore.getState().notifications[0]

/** Files on disk, some open as tabs; the first open one is shown and only `modelled` tabs have a model. */
function setUp(files: Record<string, string>, open: string[], modelled = open) {
  disk = files
  const tree: FileNode[] = Object.keys(files).map((path) => ({ path, name: path.split('/').pop()!, type: 'file' }))
  useFileStore.setState({ rootPath: '/w', fileTree: tree })
  useEditorStore.setState({ openFiles: open.map((path) => file(path, files[path])), activeFilePath: open[0], previewPath: null })
  shown = open[0]
  for (const path of modelled) live.addModel(path, files[path], file(path, '').language)
}

const noToken = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) } as CancellationToken

/** What Monaco does for F2 on `name` in the shown file. */
async function rename(name: string, newName: string, { apply = true, token = noToken } = {}) {
  const model = live.model(shown)!
  const provider = live.renameProviders.get(model.language)!
  const position = model.getPositionAt(model.getValue().search(new RegExp(`\\b${name}\\b`)) + 1)
  const result = await provider.provideRenameEdits(live.asEditorModel(model), position as never, newName, token)
  if (apply && result && !result.rejectReason) live.applyEdits(result.edits as never)
  await Promise.resolve()
  return result
}

beforeEach(() => {
  live = createLiveMonaco()
  configureTypeScript(live.monaco as never)
  registerWorkspaceRename(live.monaco as never)
  onEdit = vi.fn((path: string, value: string) => useEditorStore.getState().updateFileContent(path, value))
  stop = syncBackgroundModels(live.monaco as never, { isShown: (m) => m.uri.path === shown, onEdit })
  searchFiles = vi.fn(async (_root: string, query: string, { extensions = [] as string[] } = {}) => ({
    matches: Object.entries(disk)
      .filter(([path, text]) => extensions.some((ext: string) => path.endsWith(ext)) && text.includes(query))
      .map(([path]) => ({ file: path, line: 1, content: '' })),
    truncated: false,
  }))
  readFile = vi.fn(async (path: string) => {
    if (disk[path] === undefined) throw new Error('ENOENT')
    return { content: disk[path], language: file(path, '').language }
  })
  ;(window as unknown as { api: unknown }).api = { searchFiles, readFile }
  useToastStore.setState({ toasts: [], queuedToasts: [], notifications: [] })
})
afterEach(() => {
  stop()
  vi.useRealTimers()
})

const A = 'export function helper() { return 1 }\n'
const B = "import { helper } from './a'\nexport const b = helper()\n"

describe('renaming across files', () => {
  it('turns off the provider of Monaco that only knows loaded files', () => {
    expect(live.monaco.typescript.typescriptDefaults.state.modes).toEqual({ rename: false, hovers: true })
    expect(live.monaco.typescript.javascriptDefaults.state.modes).toEqual({ rename: false, hovers: true })
  })

  it('puts the edits of a background tab into its buffer as unsaved changes', async () => {
    setUp({ '/w/a.ts': A, '/w/b.ts': B }, ['/w/a.ts', '/w/b.ts'])
    await rename('helper', 'renamed')

    expect(tab('/w/b.ts')).toMatchObject({ content: B.replaceAll('helper', 'renamed'), isModified: true })
    expect(onEdit.mock.calls.map(([path]) => path)).toEqual(['/w/b.ts']) // the shown one reports through its editor
    expect(lastToast()).toMatchObject({ type: 'success', message: 'Renamed helper to renamed in 2 files.' })
  })

  it('opens the unopened files it changes as modified tabs, without leaving the active one', async () => {
    setUp({ '/w/a.ts': A, '/w/c.ts': B, '/w/other.ts': "function helper() {}\nhelper()\n" }, ['/w/a.ts'])
    await rename('helper', 'renamed')

    expect(tab('/w/c.ts')).toMatchObject({ content: B.replaceAll('helper', 'renamed'), isModified: true, language: 'typescript' })
    expect(live.model('/w/c.ts')).toMatchObject({ language: 'typescript' })
    expect(live.model('/w/c.ts')!.undo).toEqual([B]) // Ctrl+Z in the new tab goes back to the file
    expect(useEditorStore.getState().activeFilePath).toBe('/w/a.ts')
    // A namesake is another symbol: no edit, no tab, no model left behind.
    expect(tab('/w/other.ts')).toBeUndefined()
    expect(live.model('/w/other.ts')).toBeNull()
    expect(heldFilePaths()).toEqual([])
    expect(lastToast()?.message).toBe('Renamed helper to renamed in 2 files; 1 file that was not open is now a tab.')
  })

  it('opens such a tab with the text on disk first, which crash recovery compares with', async () => {
    setUp({ '/w/a.ts': A, '/w/c.ts': B }, ['/w/a.ts'])
    const states: Array<[string, boolean]> = []
    const unsubscribe = useEditorStore.subscribe(() => { const c = tab('/w/c.ts'); if (c) states.push([c.content, c.isModified]) })
    await rename('helper', 'renamed')
    unsubscribe()
    expect(states).toEqual([[B, false], [B.replaceAll('helper', 'renamed'), true]])
  })

  it('follows barrels, tsconfig aliases and JavaScript files', async () => {
    const files = {
      '/w/src/a.ts': A,
      '/w/src/index.ts': "export * from './a'\n",
      '/w/src/viaBarrel.ts': "import { helper } from '.'\nhelper()\n",
      '/w/src/viaAlias.ts': "import { helper } from '@/a'\nhelper()\n",
      '/w/src/plain.js': "import { helper } from './a'\nhelper()\n",
      '/w/tsconfig.json': '{ "compilerOptions": { /* aliases */ "paths": { "@/*": ["./src/*"] } } }',
    }
    setUp(files, ['/w/src/a.ts'])
    await rename('helper', 'renamed')
    for (const path of ['/w/src/viaBarrel.ts', '/w/src/viaAlias.ts', '/w/src/plain.js'] as const) {
      expect(tab(path)?.content).toBe(files[path].replaceAll('helper', 'renamed'))
    }
    expect(tab('/w/src/index.ts')).toBeUndefined()
    expect(lastToast()?.type).toBe('success')
  })

  it('works from a JavaScript file, for a tab never shown, and with its unsaved text', async () => {
    setUp({ '/w/a.js': A, '/w/b.ts': B }, ['/w/a.js', '/w/b.ts'], ['/w/a.js'])
    useEditorStore.getState().updateFileContent('/w/b.ts', `${B}// unsaved\n`)
    await rename('helper', 'renamed')
    expect(tab('/w/b.ts')?.content).toBe(`${B.replaceAll('helper', 'renamed')}// unsaved\n`)
    expect(readFile).not.toHaveBeenCalledWith('/w/b.ts')
  })

  it('renames the buffer, not older text its background model still has', async () => {
    setUp({ '/w/a.ts': A, '/w/b.ts': B }, ['/w/a.ts', '/w/b.ts'])
    useEditorStore.getState().reloadFileContent('/w/b.ts', `// new line\n${B}`)
    expect(live.model('/w/b.ts')!.getValue()).toBe(`// new line\n${B}`)
    expect(tab('/w/b.ts')?.isModified).toBe(false)
    await rename('helper', 'renamed')
    expect(tab('/w/b.ts')?.content).toBe(`// new line\n${B.replaceAll('helper', 'renamed')}`)
  })

  it('reads no other file for a local variable, and says nothing', async () => {
    setUp({ '/w/a.ts': 'export function f() { const count = 1; return count }\n', '/w/b.ts': 'const count = 2\n' }, ['/w/a.ts'])
    await rename('count', 'total')
    expect(live.model('/w/a.ts')!.getValue()).toBe('export function f() { const total = 1; return total }\n')
    expect(searchFiles).not.toHaveBeenCalled()
    expect(lastToast()).toBeUndefined()
  })

  it('does read them when the variable is exported further down', async () => {
    const a = 'const count = 1\nexport { count }\n'
    const b = "import { count } from './a'\ncount\n"
    setUp({ '/w/a.ts': a, '/w/b.ts': b }, ['/w/a.ts'])
    await rename('count', 'total')
    expect(tab('/w/b.ts')?.content).toBe(b.replaceAll('count', 'total'))
  })

  it('names files that may use the symbol but could not be followed', async () => {
    setUp({
      '/w/a.ts': A,
      '/w/far.ts': "import { helper } from '#lib/a'\nhelper()\n",
      '/w/App.vue': "<script>import { helper } from './a'</script>",
    }, ['/w/a.ts'])
    await rename('helper', 'renamed')
    expect(lastToast()).toMatchObject({ type: 'warning', message: 'Renamed helper to renamed in 1 file. Not changed, but may use helper: far.ts, App.vue.' })
  })

  it('looks into the files itself when the search was cut short, and reports unreadable ones', async () => {
    setUp({ '/w/a.ts': A, '/w/b.ts': B, '/w/broken.ts': '' }, ['/w/a.ts'])
    searchFiles.mockResolvedValue({ matches: [], truncated: true })
    readFile.mockImplementation(async (path: string) => {
      if (path === '/w/broken.ts') throw new Error('EACCES')
      return { content: disk[path], language: 'typescript' }
    })
    await rename('helper', 'renamed')
    expect(tab('/w/b.ts')?.content).toBe(B.replaceAll('helper', 'renamed'))
    expect(lastToast()?.message).toContain('1 file could not be checked')
  })

  it('names a TypeScript file that takes the symbol with require, which is not followed', async () => {
    setUp({
      '/w/a.ts': A,
      '/w/index.ts': "export * from './a'\n",
      '/w/direct.ts': "const { helper } = require('./a')\nhelper()\n",
      '/w/member.ts': "const all = require('./index')\nall.helper()\n",
      '/w/other.ts': "const { helper } = require('./elsewhere')\n",
      '/w/elsewhere.ts': 'export const helper = 1\n',
      '/w/package.ts': "const { helper } = require('some-package')\n",
    }, ['/w/a.ts'])
    await rename('helper', 'renamed')
    expect(lastToast()).toMatchObject({ type: 'warning', message: 'Renamed helper to renamed in 1 file. Not changed, but may use helper: direct.ts, member.ts.' })
  })

  it.each([
    ['/other', 'a.ts is outside the open folder'],
    [null, 'no folder is open'],
  ])('says that only open files were changed when the open folder is %s', async (rootPath, reason) => {
    setUp({ '/w/a.ts': A }, ['/w/a.ts'])
    useFileStore.setState({ rootPath, fileTree: [] })
    await rename('helper', 'renamed')
    expect(lastToast()).toMatchObject({ type: 'warning', message: `Renamed helper to renamed in 1 file. Only open files were changed, because ${reason}.` })
  })

  it('says nothing of the kind for a local variable', async () => {
    setUp({ '/other/a.ts': 'export function f() { const count = 1; return count }\n' }, ['/other/a.ts'])
    await rename('count', 'total')
    expect(live.model('/other/a.ts')!.getValue()).toContain('total')
    expect(lastToast()).toBeUndefined()
  })

  it('stops when another folder is opened while files are read', async () => {
    setUp({ '/w/a.ts': A, '/w/b.ts': B }, ['/w/a.ts'])
    readFile.mockImplementation(async (path: string) => {
      useFileStore.setState({ rootPath: '/other' })
      return { content: disk[path], language: 'typescript' }
    })
    const result = await rename('helper', 'renamed')
    expect(result).toMatchObject({ edits: [], rejectReason: 'another folder was opened meanwhile. Try again.' })
    expect(live.model('/w/b.ts')).toBeNull()
  })

  it('records the edits of all unopened files in one update', async () => {
    const files = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`/w/m${i}.ts`, B]))
    setUp({ '/w/a.ts': A, ...files }, ['/w/a.ts'])
    stop()
    const updates = vi.fn()
    const unsubscribe = useEditorStore.subscribe(updates)
    await rename('helper', 'renamed')
    unsubscribe()
    expect(useEditorStore.getState().openFiles.filter((f) => f.isModified)).toHaveLength(20)
    expect(updates).toHaveBeenCalledTimes(2) // opened, then edited
  })

  it('refuses a symbol of a library, with the reason', async () => {
    setUp({ '/w/a.ts': "import { useState } from 'react'\nuseState(1)\n" }, ['/w/a.ts'])
    const result = await rename('useState', 'mine')
    expect(result?.edits).toEqual([])
    expect(lastToast()).toMatchObject({ type: 'warning', message: expect.stringMatching(/^Rename Symbol: /) })
    expect(live.model('/w/a.ts')!.getValue()).toContain('useState(1)')
  })
})

describe('a name that is taken', () => {
  const WARNING = /was already used in a\.ts, so the code may mean something else now/
  it.each([
    ['declared twice', 'export const root = 1\nconst other = 2\nexport const x = root + other\n', 'root'],
    ['shadowed where the symbol is used', 'const root = 1\nexport function f(other: number) { return root + other }\n', 'root'],
    ['taken over from an outer scope', 'const other = 1\nexport function f(root: number) { return root + other }\n', 'root'],
    ['a member of the same interface', 'export interface P { root: number; other: number }\nexport const f = (p: P) => p.root + p.other\n', 'root'],
  ])('is warned about: %s', async (_, code, name) => {
    setUp({ '/w/a.ts': code }, ['/w/a.ts'])
    await rename(name, 'other')
    await vi.waitFor(() => expect(lastToast()).toMatchObject({ type: 'warning', message: expect.stringMatching(WARNING) }), 60_000)
  })

  it.each([
    ['in another scope', 'export const g = (other: number) => other\n'],
    ['as a property, in a string and in a comment', "// other\nexport const y = { other: 'other' }.other\n"],
    ['with a shorthand of the old name', 'export const o = { root, p: { other: 1 } }\n'],
  ])('is no problem %s', async (_, code) => {
    setUp({ '/w/a.ts': `export const root = 1\n${code}`, '/w/b.ts': "import { root } from './a'\nexport const r = root\n" }, ['/w/a.ts'])
    await rename('root', 'other')
    await vi.waitFor(() => expect(lastToast()?.message).toMatch(/^Renamed root to other in 2 files/), 60_000)
    expect(lastToast()).toMatchObject({ type: 'success' })
  })
})

it('renames a member from its use while the file that declares it is not open', async () => {
  setUp({
    '/w/a.ts': "import { make } from './make'\nexport const n = make().size\n",
    '/w/make.ts': "import { C } from './c'\nexport const make = () => new C()\n",
    '/w/c.ts': 'export class C { size = 1 }\n',
  }, ['/w/a.ts'])
  await rename('size', 'length2')
  expect(live.model('/w/a.ts')!.getValue()).toContain('make().length2')
  expect(tab('/w/c.ts')).toMatchObject({ content: 'export class C { length2 = 1 }\n', isModified: true })
})

it('says which module is missing instead of quoting an internal error', async () => {
  setUp({ '/w/a.ts': "export { gone } from './nowhere'\n", '/w/b.ts': "import { gone } from './a'\nexport const b = gone\n" }, ['/w/a.ts'])
  await rename('gone', 'found')
  expect(live.model('/w/a.ts')!.getValue()).toBe("export { gone } from './nowhere'\n")
  expect(lastToast()?.message).toBe('Rename Symbol: the module gone comes from could not be found')
})

describe('the new name', () => {
  const NAMES = `export const root = { prop: 1, 'quoted-key': 2 }
export type Kind = 1
export class Secret { #hidden = 1; read() { return this.#hidden } }
root.prop
root['quoted-key']
`
  it.each([
    ['root', 'a b', '"a b" is not a valid name'],
    ['root', '1x', '"1x" is not a valid name'],
    ['root', 'x-y', '"x-y" is not a valid name'],
    ['root', '#x', '"#x" is not a valid name'],
    ['root', 'class', '"class" is a reserved word'],
    ['Kind', 'string', '"string" is a reserved word'],
    ['prop', 'a b', '"a b" is not a valid name'],
    ['quoted-key', "it's", '"it\'s" is not a valid name'],
  ])('%s cannot become %s', async (name, newName, reason) => {
    setUp({ '/w/a.ts': NAMES }, ['/w/a.ts'])
    expect(await rename(name, newName)).toMatchObject({ edits: [], rejectReason: reason })
    expect(lastToast()?.message).toBe(`Rename Symbol: ${reason}`)
    expect(live.model('/w/a.ts')!.getValue()).toBe(NAMES)
    expect(searchFiles).not.toHaveBeenCalled()
  })

  it.each([
    ['root', ' größe$ ', (t: string) => t.replaceAll('root', 'größe$')],
    ['prop', 'class', (t: string) => t.replaceAll('prop', 'class')],
    ['quoted-key', 'other key', (t: string) => t.replaceAll('quoted-key', 'other key')],
    // The rename box leaves out the #.
    ['hidden', 'secret', (t: string) => t.replaceAll('hidden', 'secret')],
    ['root', 'root', (t: string) => t],
  ])('%s can become %s', async (name, newName, expected) => {
    setUp({ '/w/a.ts': NAMES }, ['/w/a.ts'])
    const result = await rename(name, newName)
    expect(result?.rejectReason).toBeUndefined()
    expect(live.model('/w/a.ts')!.getValue()).toBe(expected(NAMES))
  })

  it('must fit the parameter when that also declares the property', async () => {
    setUp({ '/w/a.ts': 'export class C { constructor(readonly count: number) {} }\nnew C(1).count\n' }, ['/w/a.ts'])
    expect((await rename('count', 'class'))?.rejectReason).toBe('"class" is a reserved word')
  })
})

describe('renames that do not go through', () => {
  it('drops the temporary models and says so when Monaco did not apply the edits', async () => {
    setUp({ '/w/a.ts': A, '/w/c.ts': B }, ['/w/a.ts'])
    vi.useFakeTimers()
    await rename('helper', 'renamed', { apply: false })
    expect(heldFilePaths()).toEqual(['/w/c.ts'])
    vi.advanceTimersByTime(APPLY_TIMEOUT_MS)
    expect(heldFilePaths()).toEqual([])
    expect(live.model('/w/c.ts')).toBeNull()
    expect(tab('/w/c.ts')).toBeUndefined()
    expect(lastToast()?.message).toContain('helper was not renamed')
  })

  it('drops them silently when it was cancelled while files were read', async () => {
    setUp({ '/w/a.ts': A, '/w/c.ts': B }, ['/w/a.ts'])
    const token = { ...noToken, isCancellationRequested: false }
    readFile.mockImplementation(async (path: string) => {
      token.isCancellationRequested = true
      return { content: disk[path], language: 'typescript' }
    })
    expect(await rename('helper', 'renamed', { token })).toBeUndefined()
    expect(live.model('/w/c.ts')).toBeNull()
    expect(lastToast()).toBeUndefined()
  })
})

describe('background models', () => {
  it('ignores models without a tab, of diffs, and shown ones', () => {
    setUp({ '/w/a.ts': A }, ['/w/a.ts'])
    live.addModel('/w/closed.ts', 'x').setText('y')
    live.monaco.editor.createModel('x', 'typescript', { scheme: 'inmemory', path: '/w/a.ts' }).setText('y')
    live.model('/w/a.ts')!.setText('typed')
    expect(onEdit).not.toHaveBeenCalled()
    expect(tab('/w/a.ts')?.content).toBe(A)
  })

  it('does not take a reload that only changes line endings for an edit', () => {
    setUp({ '/w/a.ts': A, '/w/b.ts': B }, ['/w/a.ts', '/w/b.ts'])
    useEditorStore.getState().reloadFileContent('/w/b.ts', B.replaceAll('\n', '\r\n'))
    expect(live.model('/w/b.ts')!.undo).toEqual([])
    expect(tab('/w/b.ts')?.isModified).toBe(false)
  })
})
