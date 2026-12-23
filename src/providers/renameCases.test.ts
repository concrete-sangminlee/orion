/** @vitest-environment jsdom */
/**
 * Rename Symbol must not change what the code means: each case is renamed
 * through the real TypeScript service, then type-checked and run.
 */
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileNode, OpenFile } from '@shared/types'
import type { CancellationToken } from 'monaco-editor'
import { useEditorStore } from '@/store/editor'
import { useFileStore } from '@/store/files'
import { useToastStore } from '@/store/toast'
import { createLiveMonaco } from './__tests__/liveMonaco'
import { registerWorkspaceRename } from './rename'
import { configureTypeScript } from './typescript'

/** Every case starts the service: seconds on a slow machine. */
const TIMEOUT = 120_000

interface Case {
  title: string
  /** § marks the caret; the first file is the shown one, main.* exports `result`. */
  files: Record<string, string>
  /** What some files are afterwards; the others are only checked and run. */
  after: Record<string, string>
  /** The toast; null for none. */
  note?: string | null
}

const HOOK = 'export function useThing() {\n  const loading = true\n  return { loading }\n}\n'
const USE_HOOK = "import { useThing } from './hook'\nconst { loading } = useThing()\nexport const result = [loading, useThing().loading]\n"
const CARD = 'export interface Props { label: string }\n'
const CARD_USE = "import { Card } from './card'\nexport const result = <div><Card label=\"x\" /><Card {...{ label: 'y' }} /></div>\n"

const CASES: Case[] = [
  {
    title: 'a function exported with module.exports = { fn }',
    files: {
      'a.js': 'function §old(id) { return id }\nmodule.exports = { old }\n',
      'b.js': "const { old } = require('./a')\nmodule.exports = old(1)\n",
      'main.js': "const a = require('./a')\nexports.result = [a.old(2), require('./b')]\n",
    },
    after: { 'a.js': 'function fresh(id) { return id }\nmodule.exports = { old: fresh }\n' },
    note: null,
  },
  {
    title: 'exports.fn with destructured and member use',
    files: {
      'a.js': 'exports.§old = (id) => id\n',
      'b.js': "const { old } = require('./a')\nmodule.exports = old(1)\n",
      'main.js': "const a = require('./a')\nexports.result = [a.old(2), require('./b')]\n",
    },
    after: { 'a.js': 'exports.fresh = (id) => id\n', 'main.js': "const a = require('./a')\nexports.result = [a.fresh(2), require('./b')]\n" },
  },
  {
    title: 'a variable taken from require',
    files: {
      'main.js': "const { old } = require('./a')\nexports.result = §old(1)\n",
      'a.js': 'const old = (id) => id\nmodule.exports = { old }\n',
    },
    after: { 'main.js': "const { old: fresh } = require('./a')\nexports.result = fresh(1)\n" },
  },
  {
    title: 'a variable returned from a hook as { x }',
    files: { 'hook.ts': HOOK.replace('loading', '§loading'), 'main.ts': USE_HOOK },
    after: { 'hook.ts': 'export function useThing() {\n  const fresh = true\n  return { loading: fresh }\n}\n' },
    note: null,
  },
  {
    title: 'the same from the shorthand itself',
    files: { 'hook.ts': HOOK.replace('{ loading', '{ §loading'), 'main.ts': USE_HOOK },
    after: { 'hook.ts': 'export function useThing() {\n  const fresh = true\n  return { loading: fresh }\n}\n' },
  },
  {
    title: 'a variable destructured from a hook, from a use',
    files: { 'main.ts': USE_HOOK.replace('[loading', '[§loading'), 'hook.ts': HOOK },
    after: { 'main.ts': "import { useThing } from './hook'\nconst { loading: fresh } = useThing()\nexport const result = [fresh, useThing().loading]\n" },
  },
  {
    title: 'a variable returned as a property of an imported interface',
    files: {
      'main.ts': "import type { P } from './p'\nfunction make(): P {\n  const §total = 1\n  return { total }\n}\nexport const result = make().total\n",
      'p.ts': 'export interface P { total: number }\n',
    },
    after: { 'main.ts': "import type { P } from './p'\nfunction make(): P {\n  const fresh = 1\n  return { total: fresh }\n}\nexport const result = make().total\n" },
  },
  {
    title: 'an exported function that an importer puts in { fn }',
    files: {
      'a.ts': 'export function §old() { return 1 }\n',
      'api.ts': "import { old } from './a'\nexport const api = { old }\n",
      'main.ts': "import { api } from './api'\nexport const result = api.old()\n",
    },
    after: { 'api.ts': "import { fresh } from './a'\nexport const api = { old: fresh }\n" },
  },
  {
    title: 'the same from the importer',
    files: {
      'api.ts': "import { old } from './a'\nexport const api = { §old }\n",
      'a.ts': 'export function old() { return 1 }\n',
      'main.ts': "import { api } from './api'\nimport { old } from './a'\nexport const result = [api.old(), old()]\n",
    },
    after: {
      'a.ts': 'export function fresh() { return 1 }\n',
      'api.ts': "import { fresh } from './a'\nexport const api = { old: fresh }\n",
      'main.ts': "import { api } from './api'\nimport { fresh } from './a'\nexport const result = [api.old(), fresh()]\n",
    },
  },
  {
    title: 'x of export { x as y }',
    files: { 'a.ts': 'const §old = 1\nexport { old as shown }\n', 'main.ts': "import { shown } from './a'\nexport const result = shown\n" },
    after: { 'a.ts': 'const fresh = 1\nexport { fresh as shown }\n' },
    note: null,
  },
  {
    title: 'y of export { x as y }',
    files: { 'a.ts': 'const own = 1\nexport { own as §old }\n', 'main.ts': "import { old } from './a'\nexport const result = old\n" },
    after: { 'a.ts': 'const own = 1\nexport { own as fresh }\n', 'main.ts': "import { fresh } from './a'\nexport const result = fresh\n" },
  },
  {
    title: 'y of a barrel\'s export { x as y }, from an importer',
    files: {
      'main.ts': "import { old } from './index'\nexport const result = §old\n",
      'index.ts': "export { own as old } from './a'\n",
      'a.ts': 'export const own = 1\n',
    },
    after: { 'main.ts': "import { fresh } from './index'\nexport const result = fresh\n", 'index.ts': "export { own as fresh } from './a'\n", 'a.ts': 'export const own = 1\n' },
  },
  {
    title: 'a name exported below its declaration',
    files: { 'a.ts': 'const §old = 1\nexport { old }\n', 'main.ts': "import { old } from './a'\nexport const result = { old }\n" },
    after: { 'a.ts': 'const fresh = 1\nexport { fresh }\n', 'main.ts': "import { fresh } from './a'\nexport const result = { old: fresh }\n" },
  },
  {
    title: 'through barrels: export * and named, one after the other',
    files: {
      'a.ts': 'export const §old = 1\n',
      'named.ts': "export { old } from './a'\n",
      'star.ts': "export * from './named'\n",
      'main.ts': "import { old } from './star'\nimport { old as direct } from './named'\nimport * as all from './star'\nexport const result = [old, direct, all.old]\n",
    },
    after: {
      'named.ts': "export { fresh } from './a'\n",
      'main.ts': "import { fresh } from './star'\nimport { fresh as direct } from './named'\nimport * as all from './star'\nexport const result = [fresh, direct, all.fresh]\n",
    },
  },
  {
    title: 'the same from behind the barrels',
    files: {
      'main.ts': "import { old } from './star'\nimport { other } from './other'\nexport const result = [§old, other]\n",
      'other.ts': "import { old } from './a'\nexport const other = { old }.old\n",
      'star.ts': "export * from './named'\n",
      'named.ts': "export { old } from './a'\n",
      'a.ts': 'export const old = 1\n',
    },
    after: {
      'a.ts': 'export const fresh = 1\n',
      'named.ts': "export { fresh } from './a'\n",
      'other.ts': "import { fresh } from './a'\nexport const other = { old: fresh }.old\n",
      'main.ts': "import { fresh } from './star'\nimport { other } from './other'\nexport const result = [fresh, other]\n",
    },
  },
  {
    title: 'a default export',
    files: {
      'a.ts': 'export default function §old() { return 1 }\n',
      'b.ts': "import mine from './a'\nexport const b = { mine }\n",
      'main.ts': "import old from './a'\nimport { b } from './b'\nexport const result = [old(), b.mine(), { old }.old()]\n",
    },
    after: { 'a.ts': 'export default function fresh() { return 1 }\n', 'b.ts': "import mine from './a'\nexport const b = { mine }\n" },
  },
  {
    title: 'a default import',
    files: { 'main.ts': "import §old from './a'\nexport const result = old()\n", 'a.ts': 'export default function old() { return 1 }\n' },
    after: { 'main.ts': "import fresh from './a'\nexport const result = fresh()\n" },
  },
  {
    title: 'a destructured prop from its declaration in the interface',
    files: {
      'card.tsx': `${CARD.replace('label', '§label')}export function Card(props: Props) { const { label } = props; return <b>{label}</b> }\n`,
      'main.tsx': CARD_USE,
    },
    after: {
      'card.tsx': 'export interface Props { fresh: string }\nexport function Card(props: Props) { const { fresh: label } = props; return <b>{label}</b> }\n',
      'main.tsx': "import { Card } from './card'\nexport const result = <div><Card fresh=\"x\" /><Card {...{ fresh: 'y' }} /></div>\n",
    },
  },
  {
    title: 'a destructured prop from a use',
    files: {
      'card.tsx': `${CARD}export function Card(props: Props) { const { label } = props; return <b>{§label}</b> }\n`,
      'main.tsx': CARD_USE,
    },
    after: { 'card.tsx': `${CARD}export function Card(props: Props) { const { label: fresh } = props; return <b>{fresh}</b> }\n`, 'main.tsx': CARD_USE },
    note: null,
  },
  {
    title: 'a prop destructured in the parameter list, with a default',
    files: {
      'card.tsx': `${CARD}export function Card({ §label = 'none' }: Props) { return <b>{label}</b> }\n`,
      'main.tsx': CARD_USE,
    },
    after: { 'card.tsx': `${CARD}export function Card({ label: fresh = 'none' }: Props) { return <b>{fresh}</b> }\n`, 'main.tsx': CARD_USE },
  },
  {
    title: 'a prop given by its name alone, from the attribute',
    files: {
      'main.tsx': "import { Box } from './box'\nconst wide = false\nexport const result = <div><Box §wide /><Box wide={wide} /><Box {...{ wide }} /></div>\n",
      'box.tsx': 'export const Box = ({ wide, ...rest }: { wide: boolean }) => <b>{String(wide)}{Object.keys(rest).length}</b>\n',
    },
    after: {
      'main.tsx': "import { Box } from './box'\nconst wide = false\nexport const result = <div><Box fresh /><Box fresh={wide} /><Box {...{ fresh: wide }} /></div>\n",
      'box.tsx': 'export const Box = ({ fresh: wide, ...rest }: { fresh: boolean }) => <b>{String(wide)}{Object.keys(rest).length}</b>\n',
    },
  },
  {
    title: 'an interface property, with shorthand and assignment patterns',
    files: {
      'p.ts': 'export interface P { §old: number }\n',
      'main.ts': "import type { P } from './p'\nconst old = 1\nconst p: P = { old }\nlet out = 0\n;({ old: out } = p)\nconst read = ({ old }: P) => old\nexport const result = [p.old, p['old'], out, read(p)]\n",
    },
    after: {
      'main.ts': "import type { P } from './p'\nconst old = 1\nconst p: P = { fresh: old }\nlet out = 0\n;({ fresh: out } = p)\nconst read = ({ fresh: old }: P) => old\nexport const result = [p.fresh, p['fresh'], out, read(p)]\n",
    },
  },
  {
    title: 'enum members',
    files: { 'e.ts': 'export enum E { §old = 5, Two }\n', 'main.ts': "import { E } from './e'\nexport const result = [E.old, E.Two]\n" },
    after: { 'main.ts': "import { E } from './e'\nexport const result = [E.fresh, E.Two]\n" },
  },
  {
    title: 'class members and their overrides',
    files: {
      'derived.ts': "import { Base } from './base'\nexport class Derived extends Base { override §old() { return 3 } }\n",
      'base.ts': 'export abstract class Base { abstract old(): number; twice() { return this.old() * 2 } }\n',
      'main.ts': "import { Derived } from './derived'\nexport const result = [new Derived().old(), new Derived().twice()]\n",
    },
    after: {
      'base.ts': 'export abstract class Base { abstract fresh(): number; twice() { return this.fresh() * 2 } }\n',
      'main.ts': "import { Derived } from './derived'\nexport const result = [new Derived().fresh(), new Derived().twice()]\n",
    },
  },
  {
    title: 'a parameter property, from its use as a parameter',
    files: {
      'c.ts': 'export class C { constructor(readonly old: number) { if (§old > 9) throw new Error() } }\n',
      'main.ts': "import { C } from './c'\nexport const result = new C(4).old\n",
    },
    after: { 'main.ts': "import { C } from './c'\nexport const result = new C(4).fresh\n" },
  },
  {
    title: 'a parameter property, from its declaration, only destructured elsewhere',
    files: {
      'c.ts': 'export class C { constructor(public §old: number) {} }\n',
      'main.ts': "import { C } from './c'\nconst { old } = new C(4)\nexport const result = old\n",
    },
    after: { 'main.ts': "import { C } from './c'\nconst { fresh: old } = new C(4)\nexport const result = old\n" },
  },
  {
    title: 'an import of a module that cannot be found',
    files: {
      'main.ts': "import { old } from '#lib/a'\nexport const result = [§old, { old }.old]\n",
    },
    after: { 'main.ts': "import { old as fresh } from '#lib/a'\nexport const result = [fresh, { old: fresh }.old]\n" },
    note: null,
  },
  {
    title: 'the same from { x }',
    files: {
      'main.ts': "import { old } from '#lib/a'\nexport const result = [old, { §old }.old]\n",
    },
    after: { 'main.ts': "import { old as fresh } from '#lib/a'\nexport const result = [fresh, { old: fresh }.old]\n" },
  },
  {
    title: 'a re-export from a module that cannot be found',
    files: {
      'main.ts': "import { old } from './index'\nexport const result = §old\n",
      'index.ts': "export { old } from '#lib/a'\n",
    },
    after: { 'main.ts': "import { old as fresh } from './index'\nexport const result = fresh\n", 'index.ts': "export { old } from '#lib/a'\n" },
  },
  {
    title: 'a variable exported by its own name and used as a property in the same file',
    files: {
      'a.ts': 'export const §old = 1\nexport const api = { old }\nexport function f({ old }: { old: number }) { return old }\n',
      'main.ts': "import * as a from './a'\nexport const result = [a.old, a.api.old, a.f({ old: 2 })]\n",
    },
    after: {
      'a.ts': 'export const fresh = 1\nexport const api = { old: fresh }\nexport function f({ old }: { old: number }) { return old }\n',
      'main.ts': "import * as a from './a'\nexport const result = [a.fresh, a.api.old, a.f({ old: 2 })]\n",
    },
  },
  {
    title: 'a property behind export const { x }, whose importers keep the name',
    files: {
      'a.ts': 'const slice = { §old: 1, other: 2 }\nexport const {\n  other,\n  old,\n} = slice\nexport const twice = old + slice.old\n',
      'index.ts': "export * from './a'\n",
      'main.ts': "import { old, twice } from './index'\nimport * as a from './a'\nexport const result = [old, twice, a.old]\n",
    },
    after: {
      'a.ts': 'const slice = { fresh: 1, other: 2 }\nexport const {\n  other,\n  fresh: old,\n} = slice\nexport const twice = old + slice.fresh\n',
      'main.ts': "import { old, twice } from './index'\nimport * as a from './a'\nexport const result = [old, twice, a.old]\n",
    },
  },
  {
    title: 'the variable of export const { x }, from an importer',
    files: {
      'main.ts': "import { old } from './a'\nexport const result = [§old, { old }]\n",
      'a.ts': 'const slice = { old: 1 }\nexport const { old } = slice\nexport const twice = old + slice.old\n',
    },
    after: {
      'main.ts': "import { fresh } from './a'\nexport const result = [fresh, { old: fresh }]\n",
      'a.ts': 'const slice = { old: 1 }\nexport const { old: fresh } = slice\nexport const twice = fresh + slice.old\n',
    },
  },
  {
    title: 'a destructured variable exported below, from an importer',
    files: {
      'main.ts': "import { old } from './z'\nimport { old as real } from './a'\nexport const result = [§old, real]\n",
      'z.ts': "import { api } from './api'\nconst { old } = api\nexport { old }\n",
      'api.ts': "import { old } from './a'\nexport const api = { old }\n",
      'a.ts': 'export const old = 1\n',
    },
    after: {
      'main.ts': "import { fresh } from './z'\nimport { old as real } from './a'\nexport const result = [fresh, real]\n",
      'z.ts': "import { api } from './api'\nconst { old: fresh } = api\nexport { fresh }\n",
      'api.ts': "import { old } from './a'\nexport const api = { old }\n",
      'a.ts': 'export const old = 1\n',
    },
  },
  {
    title: 'one of several variables of an export statement, from an importer',
    files: {
      'main.ts': "import { old } from './a'\nexport const result = §old\n",
      'a.ts': 'export const first = 1,\n  old = 2\n',
    },
    after: { 'main.ts': "import { fresh } from './a'\nexport const result = fresh\n", 'a.ts': 'export const first = 1,\n  fresh = 2\n' },
  },
  {
    title: 'an import of a module that cannot be found, with braces in a comment',
    files: { 'main.ts': "import {\n  old, // or {}\n} from '#lib/a'\nexport const result = §old\n" },
    after: { 'main.ts': "import {\n  old as fresh, // or {}\n} from '#lib/a'\nexport const result = fresh\n" },
  },
  {
    title: 'a type in type-only imports and exports',
    files: {
      't.ts': 'export interface §old { n: number }\n',
      'index.ts': "export type { old } from './t'\n",
      'main.ts': "import type { old } from './index'\nimport { type old as Direct } from './t'\nconst a: old = { n: 1 }\nconst b: Direct = a\nconst c: import('./t').old = b\nexport const result = c\n",
    },
    after: {
      'index.ts': "export type { fresh } from './t'\n",
      'main.ts': "import type { fresh } from './index'\nimport { type fresh as Direct } from './t'\nconst a: fresh = { n: 1 }\nconst b: Direct = a\nconst c: import('./t').fresh = b\nexport const result = c\n",
    },
  },
]

const languageOf = (path: string) => (/\.jsx?$/.test(path) ? 'javascript' : 'typescript')

/** Compile errors, as text. */
async function errorsIn(files: Record<string, string>): Promise<string[]> {
  const live = createLiveMonaco()
  configureTypeScript(live.monaco as never)
  for (const [path, text] of Object.entries(files)) live.addModel(path, text, languageOf(path))
  const worker = await (await live.monaco.typescript.getTypeScriptWorker())(...live.monaco.editor.getModels().map((m) => m.uri))
  const all = await Promise.all(Object.keys(files).map(async (path) => {
    const uri = String(live.model(path)!.uri)
    const found = [...await worker.getSyntacticDiagnostics(uri), ...await worker.getSemanticDiagnostics(uri)] as Array<{ code: number; messageText: unknown }>
    // The module that is meant to be missing.
    return found.filter((d) => d.code !== 2307).map((d) => `${path}: ${JSON.stringify(d.messageText)}`)
  }))
  return all.flat()
}

/** What the main file exports as `result`. */
function run(files: Record<string, string>): string {
  const loaded = new Map<string, { exports: Record<string, unknown> }>()
  const jsx = (type: unknown, props: { children?: unknown }): unknown => (typeof type === 'function' ? type(props) : [type, props.children])
  const load = (path: string): Record<string, unknown> => {
    const known = loaded.get(path)
    if (known) return known.exports
    const module = { exports: {} as Record<string, unknown> }
    loaded.set(path, module)
    const { outputText } = ts.transpileModule(files[path], {
      fileName: path,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true, allowJs: true },
    })
    const require = (spec: string) => {
      if (spec === 'react/jsx-runtime') return { jsx, jsxs: jsx }
      if (spec === '#lib/a') return { old: 7 }
      const base = `/w/${spec.slice(2)}`
      return load(['.ts', '.tsx', '.js'].map((ext) => base + ext).find((p) => p in files)!)
    }
    new Function('module', 'exports', 'require', outputText)(module, module.exports, require)
    return module.exports
  }
  return JSON.stringify(load(Object.keys(files).find((p) => p.startsWith('/w/main.'))!).result)
}

const lastToast = () => useToastStore.getState().notifications[0]?.message ?? null

/** Rename at § to `newName`; the texts afterwards. */
async function renameIn(files: Record<string, string>, newName: string, eol: string) {
  const [shown] = Object.keys(files)
  const live = createLiveMonaco()
  configureTypeScript(live.monaco as never)
  registerWorkspaceRename(live.monaco as never)
  const paths = Object.keys(files).map((name) => `/w/${name}`)
  const before = Object.fromEntries(Object.entries(files).map(([name, text]) => [`/w/${name}`, text.replace('§', '').replaceAll('\n', eol)]))
  const tree: FileNode[] = paths.map((path) => ({ path, name: path.slice(3), type: 'file' }))
  const open: OpenFile = { path: `/w/${shown}`, name: shown, content: before[`/w/${shown}`], language: languageOf(shown), isModified: false, aiModified: false }
  useFileStore.setState({ rootPath: '/w', fileTree: tree })
  useEditorStore.setState({ openFiles: [open], activeFilePath: open.path, previewPath: null })
  ;(window as unknown as { api: unknown }).api = {
    readFile: async (path: string) => ({ content: before[path], language: languageOf(path) }),
    searchFiles: async (_root: string, query: string, { extensions = [] as string[] } = {}) => ({
      matches: paths.filter((p) => extensions.some((ext) => p.endsWith(ext)) && before[p].includes(query)).map((path) => ({ file: path, line: 1, content: '' })),
      truncated: false,
    }),
  }
  const model = live.addModel(open.path, open.content, open.language)
  const at = model.getPositionAt(files[shown].replaceAll('\n', eol).indexOf('§'))
  const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) } as CancellationToken
  const result = await live.renameProviders.get(open.language)!.provideRenameEdits(live.asEditorModel(model), at as never, newName, token)
  if (result && !result.rejectReason) live.applyEdits(result.edits as never)
  await Promise.resolve()
  const after = Object.fromEntries(paths.map((path) => [path, live.model(path)?.getValue() ?? before[path]]))
  return { before, after, rejected: result?.rejectReason }
}

beforeEach(() => useToastStore.setState({ toasts: [], queuedToasts: [], notifications: [] }))
afterEach(() => { vi.restoreAllMocks() })

describe('a rename keeps the meaning of the code', () => {
  it.each(CASES)('$title', async ({ files, after: expected, note }) => {
    const { before, after, rejected } = await renameIn(files, 'fresh', '\n')
    expect(rejected).toBeUndefined()
    for (const [name, text] of Object.entries(expected)) expect(after[`/w/${name}`]).toBe(text)
    expect(await errorsIn(before)).toEqual([])
    expect(await errorsIn(after)).toEqual([])
    expect(run(after)).toBe(run(before))
    expect(run(after)).toBeDefined()
    if (note !== undefined) expect(lastToast()).toBe(note)
    // Nothing was overlooked in any of these.
    expect(lastToast() ?? '').not.toContain('Not changed')
  }, TIMEOUT)

  it('in files with CRLF line endings too', async () => {
    const { files, after: expected } = CASES[0]
    const { after } = await renameIn(files, 'fresh', '\r\n')
    expect(after['/w/a.js']).toBe(expected['a.js'].replaceAll('\n', '\r\n'))
  }, TIMEOUT)
})
