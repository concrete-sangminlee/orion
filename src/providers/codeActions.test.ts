import { describe, expect, it } from 'vitest'
import { createFakeMonaco, fakeModel, FakeRange } from './__tests__/fakeMonaco'
import { registerCodeActionProviders } from './codeActions'

interface Action {
  title: string
  edit?: { edits: { textEdit: { range: FakeRange; text: string } }[] }
}

function actionsFor(text: string, range: FakeRange): Action[] {
  const fake = createFakeMonaco()
  registerCodeActionProviders(fake.monaco as never)
  const provider = fake.providersOf('codeAction').find((p) => p.language === 'typescript')!.provider
  return provider.provideCodeActions(fakeModel('/w/a.ts', text), range).actions
}

/** Applies the edits as Monaco would, clamping positions past the end of a line or the file. */
function applyEdits(text: string, action: Action): string {
  const lines = text.split('\n')
  const offset = (line: number, col: number) => {
    if (line > lines.length) return text.length
    const before = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0)
    return before + Math.min(col - 1, lines[line - 1].length)
  }
  const edits = action.edit!.edits
    .map(({ textEdit: { range: r, text: t } }) => ({
      start: offset(r.startLineNumber, r.startColumn),
      end: offset(r.endLineNumber, r.endColumn),
      text: t,
    }))
    .sort((a, b) => b.start - a.start)
  let out = text
  for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end)
  return out
}

function run(text: string, range: FakeRange, title: RegExp): string | null {
  const action = actionsFor(text, range).find((a) => title.test(a.title))
  return action ? applyEdits(text, action) : null
}

const at = (line: number, col = 1) => new FakeRange(line, col, line, col)

describe('selection actions keep the lines they do not wrap', () => {
  const src = 'function f() {\n  a()\n  b()\n  keepMe()\n}'
  // A gutter selection of lines 2-3 ends at column 1 of line 4.
  const gutter = new FakeRange(2, 1, 4, 1)

  it('Wrap in try/catch', () => {
    expect(run(src, gutter, /try\/catch/)).toBe(
      'function f() {\n  try {\n    a()\n    b()\n  } catch (error) {\n    console.error(error)\n  }\n  keepMe()\n}',
    )
  })

  it('Wrap in try/catch keeps the text outside a partial selection', () => {
    const text = 'function f() {\n  const x = a()\n  b(x)\n}'
    expect(run(text, new FakeRange(2, 13, 3, 4), /try\/catch/)).toBe(
      'function f() {\n  try {\n    const x = a()\n    b(x)\n  } catch (error) {\n    console.error(error)\n  }\n}',
    )
  })

  it('Wrap in Promise', () => {
    expect(run(src, gutter, /Wrap in Promise/)).toBe(
      'function f() {\n  return new Promise((resolve, reject) => {\n    a()\n    b()\n  });\n  keepMe()\n}',
    )
  })

  it('Wrap in Promise is not offered for part of a line', () => {
    const text = 'function f() {\n  const x = foo(1) + bar\n}'
    expect(run(text, new FakeRange(2, 13, 2, 16), /Wrap in Promise/)).toBeNull()
  })

  it('Extract function', () => {
    const out = run(src, gutter, /Extract function/)!
    expect(out).toContain('function f() {\n  extracted();\n  keepMe()\n}')
    expect(out).toContain('function extracted() {\n  a()\n  b()\n}')
  })

  it('Surround with if', () => {
    expect(run(src, gutter, /Surround with if/)).toBe(
      'function f() {\n  if (condition) {\n    a()\n    b()\n  }\n  keepMe()\n}',
    )
  })
})

describe('import actions', () => {
  it('Organize imports is not offered when a comment sits in the import block', () => {
    const text = "import b from 'b'\n// polyfill must stay\nimport a from 'a'\nfoo()"
    expect(run(text, at(1), /^Organize imports/)).toBeNull()
    expect(run(text, at(1), /^Sort imports/)).toBeNull()
  })

  it('Organize imports keeps a multi-line import together', () => {
    const text = "import z from 'z'\nimport {\n  x,\n} from 'y'\nfoo(x, z)"
    expect(run(text, at(1), /^Organize imports/)).toBe("import {\n  x,\n} from 'y'\nimport z from 'z'\nfoo(x, z)")
  })

  it('Organize imports groups packages before local imports and drops duplicates', () => {
    const text = "import b from './b'\nimport a from 'a'\nimport a from 'a'\n\nfoo()"
    expect(run(text, at(1), /^Organize imports/)).toBe("import a from 'a'\n\nimport b from './b'\n\nfoo()")
  })

  it('Sort imports keeps a multi-line import together', () => {
    const text = "import z from 'z'\nimport {\n  x,\n} from 'y'\nfoo(x, z)"
    expect(run(text, at(1), /^Sort imports/)).toBe("import {\n  x,\n} from 'y'\nimport z from 'z'\nfoo(x, z)")
  })

  it('Sort imports sorts each blank-line separated group and keeps the blank lines', () => {
    const text = "import b from 'b'\nimport a from 'a'\n\nimport d from './d'\nimport c from './c'\nfoo()"
    expect(run(text, at(1), /^Sort imports/)).toBe(
      "import a from 'a'\nimport b from 'b'\n\nimport c from './c'\nimport d from './d'\nfoo()",
    )
  })
})

describe('single-statement quick fixes', () => {
  it('Prefix unused variable renames the variable, not the first match of its name', () => {
    expect(run('let e = 1', at(1), /Prefix unused/)).toBe('let _e = 1')
    expect(run('  const n = 2', at(1), /Prefix unused/)).toBe('  const _n = 2')
  })

  it('Remove unused variable removes a multi-line declaration whole', () => {
    expect(run('const unusedThing = {\n  a: 1,\n}\nfoo()', at(1), /Remove unused/)).toBe('foo()')
  })

  it('Remove unused variable removes a one-line declaration', () => {
    expect(run('foo()\nconst unused = 1\nbar()', at(2), /Remove unused/)).toBe('foo()\nbar()')
  })

  it('Remove console.log removes a multi-line call whole', () => {
    expect(run("console.log(\n  'a',\n  b,\n)\nfoo()", at(1), /Remove console/)).toBe('foo()')
    expect(run("foo()\nconsole.log('x')", at(2), /Remove console/)).toBe('foo()')
  })

  it('Extract interface annotates the variable after its name', () => {
    const out = run('const config={\n  a: 1,\n}', at(1), /Extract interface/)!
    expect(out).toContain('const config: Config ={')
    const spaced = run('const config = {\n  a: 1,\n}', at(1), /Extract interface/)!
    expect(spaced).toContain('const config: Config = {')
  })
})

describe('Inline variable', () => {
  it('parenthesizes a compound value', () => {
    expect(run('const a = b + c\nconsole.log(a * 2)', at(1), /Inline variable/)).toBe('console.log((b + c) * 2)')
  })

  it('does not parenthesize an identifier, literal or call', () => {
    expect(run('const a = foo.bar(1, 2)\nuse(a)', at(1), /Inline variable/)).toBe('use(foo.bar(1, 2))')
    expect(run("const a = 'x'\nuse(a)", at(1), /Inline variable/)).toBe("use('x')")
  })

  it('leaves strings, comments, properties and other scopes alone', () => {
    const text = [
      'function f() {',
      '  const a = b + c',
      "  log('a', a) // a",
      '  obj.a = a',
      '}',
      'function g(a) {',
      '  return a',
      '}',
    ].join('\n')
    expect(run(text, at(2), /Inline variable/)).toBe(
      [
        'function f() {',
        "  log('a', (b + c)) // a",
        '  obj.a = (b + c)',
        '}',
        'function g(a) {',
        '  return a',
        '}',
      ].join('\n'),
    )
  })

  it('is not offered for a reassigned variable', () => {
    expect(run('let a = 1\na = 2\nuse(a)', at(1), /Inline variable/)).toBeNull()
    expect(run('let a = 1\na++\nuse(a)', at(1), /Inline variable/)).toBeNull()
  })
})
