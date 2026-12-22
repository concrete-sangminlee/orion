/** @vitest-environment jsdom */
/**
 * Emmet in JSX files: .tsx/.jsx models carry Monaco's 'typescript' /
 * 'javascript' ids, so only the file name says whether `class` must be
 * written `className`.
 */
import { cleanup, render } from '@testing-library/react'
import type { Monaco } from '@monaco-editor/react'
import type { languages } from 'monaco-editor'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import EmmetProvider from './EmmetProvider'

let providers: Map<string, languages.CompletionItemProvider>

function fakeMonaco(): Monaco {
  providers = new Map()
  return {
    languages: {
      CompletionItemKind: { Snippet: 27 },
      registerCompletionItemProvider: (language: string, provider: languages.CompletionItemProvider) => {
        providers.set(language, provider)
        return { dispose() {} }
      },
    },
    editor: { CompletionItemInsertTextRule: { InsertAsSnippet: 4 } },
  } as unknown as Monaco
}

function model(path: string, language: string, text: string) {
  return {
    uri: { path },
    getLanguageId: () => language,
    getLineContent: (n: number) => text.split('\n')[n - 1],
  }
}

/** The Emmet completions offered after typing `text` at the end of a file `path`. */
function expansions(path: string, language: string, text: string): string[] {
  const provider = providers.get(language)
  if (!provider) throw new Error(`no Emmet provider for ${language}`)
  const lines = text.split('\n')
  const result = provider.provideCompletionItems(
    model(path, language, text) as never,
    { lineNumber: lines.length, column: lines[lines.length - 1].length + 1 } as never,
    {} as never,
    {} as never,
  ) as languages.CompletionList
  return result.suggestions.map((s) => s.insertText)
}

beforeEach(() => {
  render(<EmmetProvider monaco={fakeMonaco()} />)
})

afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
})

describe('EmmetProvider', () => {
  it('writes className in .tsx and .jsx files', () => {
    expect(expansions('/w/src/App.tsx', 'typescript', 'div.card')).toContain('<div className="card">$0</div>')
    expect(expansions('/w/src/App.jsx', 'javascript', '.card')).toEqual(
      expect.arrayContaining([expect.stringContaining('className="card"')]),
    )
    expect(expansions('/w/src/App.tsx', 'typescript', 'div.card').join('\n')).not.toContain('class="card"')
  })

  it('keeps class in HTML and in plain .ts files', () => {
    expect(expansions('/w/index.html', 'html', 'div.card')).toContain('<div class="card">$0</div>')
    expect(expansions('/w/src/template.ts', 'typescript', 'div.card')).toContain('<div class="card">$0</div>')
  })

  it('registers only language ids Monaco has', () => {
    expect([...providers.keys()]).not.toContain('typescriptreact')
    expect([...providers.keys()]).not.toContain('javascriptreact')
  })

  describe('in script code', () => {
    // Whole-tag completions like <a> for "a" are fine; markup for the expression is not.
    const markup = (path: string, line: string) => expansions(path, 'typescript', line).filter((text) => /^<.*>/.test(text))

    it.each(['a+b', 'i*2', 'a^b', 'a>b', 'a(b)', 'const n = i*2', 'data[i]', 'user.name', 'user#id', '`${a+b'])('offers no markup for %s', (line) => {
      expect(markup('/w/src/sum.ts', line)).toEqual([])
      expect(markup('/w/src/App.tsx', line)).toEqual([])
    })

    it('still expands in strings, template literals and JSX text', () => {
      expect(markup('/w/src/sum.ts', "el.innerHTML = 'li*2")).toContain('<li>$1</li>\n<li>$2</li>')
      expect(markup('/w/src/sum.ts', '`\nli*2')).toContain('<li>$1</li>\n<li>$2</li>')
      expect(markup('/w/src/App.tsx', 'return (\n  <ul>\n    li*2')).toContain('<li>$1</li>\n<li>$2</li>')
      expect(markup('/w/src/App.tsx', 'items.map((i) =>\n  i*2')).toEqual([])
    })

    it.each([
      ['return (', 'ul>li*2'],
      ['return (', 'div>(header>h1)+p'],
      ['{xs.map((x) => (', 'li*2'],
      ['{open && (', 'li+li'],
      ['<ul>\n  {items}', 'li*2'],
      [')}', 'li.item*2'],
    ])('expands known tags where JSX can stand: after %j, %s', (before, abbr) => {
      expect(markup('/w/src/App.tsx', `${before}\n  ${abbr}`)).not.toEqual([])
      // Only in a file that can hold JSX.
      if (!abbr.includes('>')) expect(markup('/w/src/sum.ts', `${before}\n  ${abbr}`)).toEqual([])
    })

    it('expands text after a closed element', () => {
      expect(markup('/w/src/App.tsx', '<li>one</li> li*2')).toContain('<li>$1</li>\n<li>$2</li>')
    })

    it.each(['return (', '{open && (', '{items}', '}', 'sum('])('still offers no markup for an expression after %s', (before) => {
      for (const line of ['a+b', 'i*2', 'a>b', 'user.name', 'user.name*2', 'width*2', 'label(title)']) {
        expect(markup('/w/src/App.tsx', `${before}\n  ${line}`)).toEqual([])
      }
    })

    it('takes tag names in the arguments of a call for variables', () => {
      expect(markup('/w/src/App.tsx', 'sum(\n  label+title')).toEqual([])
    })

    it('still expands nesting that no expression looks like', () => {
      expect(markup('/w/src/App.tsx', 'return ul>li.item')).toContain('<ul>\n\t<li className="item">$1</li>\n</ul>')
    })
  })

  it('climbs one level for each ^', () => {
    expect(expansions('/w/index.html', 'html', 'div>ul>li^p')).toContain('<div>\n\t<ul>\n\t\t<li>$1</li>\n\t</ul>\n\t<p>$2</p>\n</div>')
    expect(expansions('/w/index.html', 'html', 'div>ul>li^^p')).toContain('<div>\n\t<ul>\n\t\t<li>$1</li>\n\t</ul>\n</div>\n<p>$2</p>')
  })

  it('numbers classes and ids with $, padded by repeating it', () => {
    expect(expansions('/w/index.html', 'html', 'li.item$*2')).toContain('<li class="item1">$1</li>\n<li class="item2">$2</li>')
    expect(expansions('/w/index.html', 'html', 'ul>li#n$$*2')).toContain('<ul>\n\t<li id="n01">$1</li>\n\t<li id="n02">$2</li>\n</ul>')
  })
})
