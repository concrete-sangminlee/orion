/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const monacoState = vi.hoisted(() => ({ instance: null as unknown }))

vi.mock('@monaco-editor/react', () => ({
  loader: { __getMonacoInstance: () => monacoState.instance },
}))

import { registerSnippetCompletionProvider, toVSCodeFormat, useSnippetStore, type Snippet } from './snippets'
import { useEditorStore } from './editor'
import { provideTargetEditor, type targetEditor } from '@/utils/targetEditor'

const READ_ONLY_OPTION = 91

function fakeEditor(path: string, { readOnly = false } = {}) {
  const controller = { insert: vi.fn(), dispose: vi.fn() }
  const editor = {
    getModel: () => ({ uri: { toString: () => `file://${path}` } }),
    getOption: (id: number) => (id === READ_ONLY_OPTION ? readOnly : undefined),
    getContribution: (id: string) => (id === 'snippetController2' ? controller : null),
    focus: vi.fn(),
  }
  return { editor, controller }
}

function fakeMonaco(editors: unknown[]) {
  return {
    Uri: { file: (p: string) => ({ toString: () => `file://${p}` }) },
    editor: { getEditors: () => editors, EditorOption: { readOnly: READ_ONLY_OPTION } },
  }
}

const snippet: Snippet = {
  id: 's1', name: 'Log', prefix: 'log', body: 'console.log(${1:value})$0',
  description: 'Log', language: 'javascript', isBuiltin: false,
}

describe('insertSnippetAtCursor', () => {
  beforeEach(() => {
    useEditorStore.setState({ activeFilePath: '/w/a.ts' })
  })

  it('expands the snippet in the editor that shows the active file', () => {
    const other = fakeEditor('/w/b.ts')
    const active = fakeEditor('/w/a.ts')
    monacoState.instance = fakeMonaco([other.editor, active.editor])

    expect(useSnippetStore.getState().insertSnippetAtCursor(snippet)).toBe(true)
    expect(active.controller.insert).toHaveBeenCalledWith('console.log(${1:value})$0')
    expect(active.editor.focus).toHaveBeenCalled()
    expect(other.controller.insert).not.toHaveBeenCalled()
  })

  it('expands it in the pane used last, though another file is the active tab (split view)', () => {
    const active = fakeEditor('/w/a.ts')
    const split = fakeEditor('/w/b.ts')
    monacoState.instance = fakeMonaco([active.editor, split.editor])
    const remove = provideTargetEditor(() => split.editor as unknown as ReturnType<typeof targetEditor>)
    try {
      expect(useSnippetStore.getState().insertSnippetAtCursor(snippet)).toBe(true)
    } finally {
      remove()
    }
    expect(split.controller.insert).toHaveBeenCalledTimes(1)
    expect(active.controller.insert).not.toHaveBeenCalled()
  })

  it('reports false instead of pretending when no writable editor shows the active file', () => {
    const readOnly = fakeEditor('/w/a.ts', { readOnly: true })
    monacoState.instance = fakeMonaco([readOnly.editor, fakeEditor('/w/b.ts').editor])
    expect(useSnippetStore.getState().insertSnippetAtCursor(snippet)).toBe(false)
    expect(readOnly.controller.insert).not.toHaveBeenCalled()

    monacoState.instance = null
    expect(useSnippetStore.getState().insertSnippetAtCursor(snippet)).toBe(false)
  })
})

describe('importSnippets', () => {
  beforeEach(() => {
    localStorage.clear()
    useSnippetStore.setState((s) => ({ userSnippets: [], snippets: s.snippets.filter((x) => x.isBuiltin) }))
  })

  it('keeps well-formed entries, skips the rest and never persists a snippet without a string prefix/body', () => {
    const result = useSnippetStore.getState().importSnippets([
      { trigger: 'log', content: 'console.log()' },
      { prefix: 42, body: 'x' },
      { prefix: 'p', body: ['not', 'a', 'string'] },
      null,
      'text',
      { prefix: 'ok', body: 'fine', name: 7, language: { bad: true } },
    ])

    expect(result).toEqual({ imported: 1, skipped: 5 })
    const [added] = useSnippetStore.getState().userSnippets
    expect(added).toMatchObject({ prefix: 'ok', body: 'fine', name: 'ok', language: 'global', description: 'ok' })
    const stored = JSON.parse(localStorage.getItem('orion-user-snippets') || '[]')
    expect(stored).toHaveLength(1)
    expect(stored.every((s: Snippet) => typeof s.prefix === 'string' && typeof s.body === 'string')).toBe(true)
  })
})

describe('importVSCodeSnippets', () => {
  it('skips entries whose prefix, body or scope are not text', () => {
    const count = useSnippetStore.getState().importVSCodeSnippets({
      bad1: { prefix: 5 as unknown as string, body: 'x' },
      bad2: { prefix: 'b', body: [1, 2] as unknown as string[] },
      good: { prefix: 'g', body: ['a', 'b'], scope: 42 as unknown as string },
    })
    expect(count).toBe(1)
    expect(useSnippetStore.getState().userSnippets.at(-1)).toMatchObject({ prefix: 'g', body: 'a\nb', language: 'global' })
  })

  it('keeps every prefix and files an unscoped snippet under the file language', () => {
    const count = useSnippetStore.getState().importVSCodeSnippets({
      Print: { prefix: ['pr', 'print'], body: 'print($1)' },
    }, 'python')
    expect(count).toBe(2)
    expect(useSnippetStore.getState().userSnippets.slice(-2)).toMatchObject([
      { prefix: 'pr', language: 'python' },
      { prefix: 'print', language: 'python' },
    ])
  })

  it('files a snippet under every language of its scope, once each', () => {
    const importScope = (scope: string) => {
      useSnippetStore.setState({ userSnippets: [] })
      useSnippetStore.getState().importVSCodeSnippets({ Log: { prefix: 'scoped', body: 'x', scope } })
      return useSnippetStore.getState().userSnippets.map((s) => s.language)
    }
    expect(importScope('html, css,go')).toEqual(['html', 'css', 'go'])
    expect(importScope('css,scss,less')).toEqual(['css'])
    expect(importScope(' , ')).toEqual(['global'])
    // TypeScript files are offered JavaScript snippets: a copy of its own would show twice.
    expect(importScope('javascript,javascriptreact,typescript,typescriptreact')).toEqual(['javascript'])
    expect(useSnippetStore.getState().getSnippetsForLanguage('typescript').filter((s) => s.prefix === 'scoped')).toHaveLength(1)
  })
})

describe('stored user snippets', () => {
  it('drops corrupt entries on load so the manager can always open', async () => {
    localStorage.setItem('orion-user-snippets', JSON.stringify([
      { id: 'u1', prefix: 'keep', body: 'b', name: 'Keep', description: 'd', language: 'go' },
      { id: 'u2', trigger: 'log', content: 'x' },
    ]))
    vi.resetModules()
    const fresh = await import('./snippets')
    const users = fresh.useSnippetStore.getState().userSnippets
    expect(users.map((s) => s.id)).toEqual(['u1'])
  })
})

describe('registerSnippetCompletionProvider', () => {
  type Provider = {
    provideCompletionItems: (model: unknown, position: unknown) => { suggestions: Array<{ label: string }> }
  }

  function register() {
    let selector: unknown
    let provider: Provider | undefined
    const monaco = {
      languages: {
        registerCompletionItemProvider: (sel: unknown, p: Provider) => {
          selector = sel
          provider = p
          return { dispose() {} }
        },
        CompletionItemKind: { Snippet: 27 },
        CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
      },
    }
    registerSnippetCompletionProvider(monaco as never)
    const labelsFor = (languageId: string) => provider!.provideCompletionItems(
      { getLanguageId: () => languageId, getWordUntilPosition: () => ({ startColumn: 1, endColumn: 1 }) },
      { lineNumber: 1, column: 1 },
    ).suggestions.map((s) => s.label)
    return { selector, labelsFor }
  }

  beforeEach(() => {
    localStorage.clear()
    useSnippetStore.setState((s) => ({ userSnippets: [], snippets: s.snippets.filter((x) => x.isBuiltin) }))
  })

  it('returns the id of the snippet it created', () => {
    const id = useSnippetStore.getState().createSnippet({ name: 'Log', prefix: 'lg', body: 'console.log($1)', description: 'd', language: 'typescript' })
    useSnippetStore.getState().createSnippet({ name: 'Other', prefix: 'ot', body: 'x', description: 'd', language: 'typescript' })
    expect(useSnippetStore.getState().userSnippets.find((s) => s.id === id)?.name).toBe('Log')
  })

  it('serves every language from one provider, using the model language', () => {
    useSnippetStore.getState().createSnippet({ name: 'Shebang', prefix: 'shebang', body: '#!/bin/sh', description: 'd', language: 'shell' })
    useSnippetStore.getState().createSnippet({ name: 'Any', prefix: 'todoany', body: 'TODO', description: 'd', language: 'global' })
    const { selector, labelsFor } = register()

    expect(selector).toBe('*')
    const html = useSnippetStore.getState().snippets.find((s) => s.language === 'html')!
    expect(labelsFor('html')).toContain(html.prefix)
    expect(labelsFor('shell')).toEqual(expect.arrayContaining(['shebang', 'todoany']))
    expect(labelsFor('go')).toContain('todoany')
    expect(labelsFor('go')).not.toContain('shebang')
  })

  it('offers each built-in React hook once in TypeScript, the TypeScript version replacing the JavaScript one', () => {
    const { labelsFor } = register()
    const ts = labelsFor('typescript')
    expect(ts.filter((l) => l === 'useState')).toHaveLength(1)
    expect(ts.filter((l) => l === 'useEffect')).toHaveLength(1)
    const tsUseState = useSnippetStore.getState().getSnippetsForLanguage('typescript').find((s) => s.prefix === 'useState')!
    expect(tsUseState.language).toBe('typescript')
    expect(labelsFor('javascript').filter((l) => l === 'useState')).toHaveLength(1)
  })

  it('maps Monaco ids onto the languages the manager offers', () => {
    const css = useSnippetStore.getState().snippets.find((s) => s.language === 'css')!
    const { labelsFor } = register()
    expect(labelsFor('scss')).toContain(css.prefix)
    expect(labelsFor('less')).toContain(css.prefix)
  })
})

describe('toVSCodeFormat', () => {
  const snip = (name: string, language: string, body: string): Snippet =>
    ({ id: `${name}-${language}-${body}`, name, prefix: name, body, description: '', language, isBuiltin: false }) as Snippet

  it('keeps snippets that share a name instead of letting the last one win', () => {
    const out = toVSCodeFormat([
      snip('log', 'javascript', 'console.log($1)'),
      snip('log', 'python', 'print($1)'),
      snip('log', 'python', 'logging.info($1)'),
    ])
    expect(Object.keys(out)).toEqual(['log', 'log (python)', 'log #2'])
    expect(Object.values(out).map((v) => v.body[0])).toEqual(['console.log($1)', 'print($1)', 'logging.info($1)'])
  })
})
