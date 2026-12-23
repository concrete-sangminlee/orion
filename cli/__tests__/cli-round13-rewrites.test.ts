/**
 * orion docs writes a reply only when it holds all code of the file, and
 * orion refactor --rename sees every form that imports or exports the name.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const mocks = vi.hoisted(() => ({ reply: '' }));

vi.mock('inquirer', () => ({ default: { prompt: vi.fn() } }));
vi.mock('../ai-client.js', () => ({
  askAI: vi.fn(async (_sys: string, _user: string, callbacks: { onComplete?: (text: string) => void }) => {
    callbacks.onComplete?.(mocks.reply);
    return mocks.reply;
  }),
}));
vi.mock('../utils.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../utils.js')>(),
  loadProjectContext: () => '',
}));

import { docsCommand, extractDocumentedCode } from '../commands/docs.js';
import { importsOrExportsSymbol, refactorCommand } from '../commands/refactor.js';
import { setPipelineOptions } from '../pipeline.js';
import { sourceLines } from '../source-scan.js';

const fence = (code: string, info = 'ts') => `\`\`\`${info}\n${code}\`\`\`\n`;
const code = (text: string, language: string) => sourceLines(text, language).map(line => line.code).filter(Boolean);
const NOT_WHOLE = 'The reply does not hold the whole file. Nothing was written.';

const TS = `// This comment goes on for quite a while about what the function
// below does, although all that it does is to return what it was given,
// which one can also see by reading it.
export function identity(a) {
  return a;
}

/* Twice. */
export const twice = (a) => a * 2; // two times
export const home = 'http://example.com/#top';
`;
const TS_DOC = `/** Returns \`a\`. */
export function identity(a) {
  return a;
}

/** Doubles. */
export const twice = (a) => a * 2;
export const home = 'http://example.com/#top';
`;
const PY = `#!/usr/bin/env python3
# A very long comment about the greeting that this module prints out.
class Missing(Exception):
    pass


def greet(name):
    """Greets somebody, at great length and with many words."""
    url = "http://example.com/#a"  # where
    return f"{name} {url}"
`;
const PY_DOC = `#!/usr/bin/env python3
"""Greetings.

\`\`\`python
greet("a")
\`\`\`
"""
class Missing(Exception):
    """Not there."""


def greet(name):
    """
    Greets.
    """
    url = "http://example.com/#a"
    return f"{name} {url}"
`;

describe.each([
  ['typescript', 'ts', TS, TS_DOC],
  ['python', 'python', PY, PY_DOC],
])('the documented file in a reply (%s)', (language, info, original, documented) => {
  const extract = (reply: string, file = original) => extractDocumentedCode(reply, file, language);

  it('may be shorter than the original', () => {
    expect(extract(fence(documented, info))).toBe(documented);
  });

  it('may have an intro and an example around its block', () => {
    expect(extract(`Here it is:\n\n${fence(documented, info)}\nUse it:\n\n${fence('f()\n', info)}`)).toBe(documented);
    expect(extract(`Here it is:\n\n${fence(documented, info)}\nUse it:\n\n\`\`\`\nf()\n`)).toBe(documented);
  });

  it('may lack the closing fence', () => {
    expect(extract(`Here it is:\n\n\`\`\`${info}\n${documented}`)).toBe(documented);
    expect(() => extract(`\`\`\`${info}\n${documented}\nI hope this helps!`)).toThrow('Nothing was written.');
  });

  it('may come without fences, also after an intro', () => {
    expect(extract(documented)).toBe(documented);
    expect(extract(`Sure, here's the file:\n\n${documented}`)).toBe(documented);
    expect(() => extract(`${documented}\nI hope this helps!\n`)).toThrow('Nothing was written.');
  });

  it('may be in a list item', () => {
    const indented = fence(documented, info).replace(/^(?=.)/gm, '   ');
    expect(extract(`1. The file:\n\n${indented}`)).toBe(documented);
  });

  it('keeps CRLF line ends', () => {
    const crlf = (text: string) => text.replace(/\n/g, '\r\n');
    expect(extract(fence(documented, info), crlf(original))).toBe(crlf(documented));
    expect(extract(crlf(fence(documented, info)), crlf(original))).toBe(crlf(documented));
    expect(extract(`Here:\n${documented}`, crlf(original))).toBe(crlf(documented));
  });

  it('has to be there', () => {
    expect(() => extract("I'm sorry, but I can't add documentation to this file.")).toThrow(NOT_WHOLE);
    expect(() => extract('')).toThrow(NOT_WHOLE);
  });

  it('has to have every line of code', () => {
    const lines = original.split('\n');
    const kept = new Set(code(original, language));
    lines.forEach((line, i) => {
      if (![...kept].some(k => line.startsWith(k)) || line.trim() === 'pass') return;
      const mark = language === 'python' ? '# ... rest unchanged' : '// ... rest unchanged';
      const cut = [...lines.slice(0, i), mark, ...lines.slice(i + 1)].join('\n');
      expect(() => extract(fence(cut, info)), line).toThrow(NOT_WHOLE);
      expect(() => extract(cut), line).toThrow(NOT_WHOLE);
    });
    expect(() => extract(fence(documented.replace('/#', '/other#'), info))).toThrow('example.com/#');
  });
});

describe('the documented file in a reply', () => {
  it('has to keep a file that is only comments', () => {
    expect(() => extractDocumentedCode(fence('// New.\n'), '// a\n// b\n', 'typescript')).toThrow(NOT_WHOLE);
    expect(extractDocumentedCode(fence('// New.\n// a\n// b\n'), '// a\n// b\n', 'typescript')).toBe('// New.\n// a\n// b\n');
  });

  it('may document an empty file', () => {
    expect(extractDocumentedCode(fence('// New.\n'), '', 'typescript')).toBe('// New.');
  });

  it('may have spaces for tabs, but no other indentation', () => {
    const file = 'if a:\n\tb()\nc()\n';
    expect(extractDocumentedCode(fence('if a:\n    b()\nc()\n'), file, 'python')).toBe('if a:\n    b()\nc()\n');
    expect(() => extractDocumentedCode(fence('if a:\n    b()\n    c()\n'), file, 'python')).toThrow(NOT_WHOLE);
  });

  it('is not cut at a fence in a comment at its end', () => {
    const file = 'run();\n/*\n```\nrun()\n```\n*/\n';
    expect(extractDocumentedCode(fence(`/** Runs. */\n${file}`), file, 'javascript')).toBe(`/** Runs. */\n${file}`);
  });

  it('may be Markdown that starts and ends with a fence', () => {
    const file = '```sh\nls\n```\n\ntext\n\n```sh\ncd\n```\n';
    expect(extractDocumentedCode(`\`\`\`\`md\n${file}\`\`\`\`\n`, file, 'markdown')).toBe(file);
  });
});

describe('a file with many fences', () => {
  // As many blocks as fences could be the file; trying each one took minutes.
  const file = Array.from({ length: 1500 }, (_, i) =>
    [`def f${i}():`, '    """', '```', `>>> f${i}()`, '```', '    """', `    return ${i}`, ''].join('\n')).join('');

  it('is found whole, with an example after it', () => {
    expect(extractDocumentedCode(`${fence(file, 'python')}\nUse:\n\n${fence('f0()\n', 'python')}`, file, 'python')).toBe(file);
  });

  it('is refused when its last line changed', () => {
    expect(() => extractDocumentedCode(fence(file.replace('return 1499', 'return 0'), 'python'), file, 'python')).toThrow('return 1499');
  });
});

describe('sourceLines', () => {
  it.each([
    ['javascript', 'const a = "// no"; // yes\nconst b = /[/*]\'/; /* yes */\n', ['const a = "// no";', "const b = /[/*]'/;"]],
    ['javascript', 'const a = `\n// no\n${b /* yes */ + `/*`}\n`; // yes\n', ['const a = `', '// no', '${b  + `/*`}', '`;']],
    ['typescript', "const a = <p>don't</p>; // its\nb();", ["const a = <p>don't</p>;", 'b();']],
    ['typescript', 'a = b / c; // d / e\n', ['a = b / c;']],
    ['python', "a = '#'  # b\nc = '''\n# no\n'''\nf(\n  '''\n  no\n  ''')\n", ["a = '#'", "c = '''", '# no', "'''", 'f(', "  '''", '  no', "  ''')"]],
    ['bash', 'echo ${#a} $# # yes\n', ['echo ${#a} $#']],
    ['bash', "cat <<'EOF' > f # yes\n# don't\nEOF\n# it's\ncat <<< a # yes\n", ["cat <<'EOF' > f", "# don't", 'EOF', 'cat <<< a']],
    ['ruby', 'a <<b\nx = <<~T\n  # no\n  T\n# yes\n', ['a <<b', 'x = <<~T', '  # no', '  T']],
    ['php', '$a = <<<T\n// no\nT;\n// yes\n', ['$a = <<<T', '// no', 'T;']],
    ['css', 'a { b: url(http://c) } /* yes */', ['a { b: url(http://c) }']],
    ['markdown', '# Title\n<!-- yes -->\n', ['# Title']],
    ['c', '#include <a.h>\n/* open\n', ['#include <a.h>', '/* open']],
  ])('finds the comments of %s in %j', (language, text, expected) => {
    expect(code(text, language)).toEqual(expected);
  });
});

describe('importsOrExportsSymbol', () => {
  it.each([
    'module.exports = {\n  // (one)\n  get: (id) => { return f(id) },\n  other: 1,\n}',
    'module.exports = { get, a: x.y }', 'module.exports = { a: x.y(), async get() {} }', "module.exports = { a: '}', 'get': f(1) }",
    'exports = module.exports = { a() {}, get }', 'module.exports = Object.freeze({ a: f(), get })',
    'export const { get, b } = api', 'export const { a: { get } } = api', 'export const [a, get] = f()', 'export const a = 1, get = 2',
    'export const a = f(1, 2),\n  get = 2', 'export let a: string, get: string',
    "const { a } = require('b'), { get } = require('./a')", "import('./a').then(({ get }) => get())", "import('./a').then((m) => m.get())",
    "import('./a')\n  .then(function ({ a, get }) {})", "(await import('./a')).get()",
    'from a import (\n    b,  # (old)\n    get,\n)', 'from a import b, \\\n    get', 'import {\n  a, // } old\n  get,\n} from "x"',
    'export default { get }', 'export default {\n  a: 1,\n  get(id) { return f(id) },\n}', 'export default Object.freeze({ a: f(), get })',
    'exports["get"] = f', 'Object.defineProperty(exports, "get", { value: f })',
  ])('is true for %j', (text) => {
    expect(importsOrExportsSymbol(`let z = 1\n${text}\n`, 'get')).toBe(true);
    expect(importsOrExportsSymbol(`let z = 1\n${text}\n`.replace(/\n/g, '\r\n'), 'get')).toBe(true);
  });

  it.each([
    'module.exports = { a: (m) => m.get(1), b: { c: m.get(2) } }', "module.exports = { a: 'get', // get\n b: f(x) }", 'module.exports = { get size() { return 1 } }',
    'export const { a, b } = m.get(1)', 'export const a = m.get(1), b = 2', 'export const a = 1\nconst b = 2, get = 3',
    'const { get } = this', "const { a } = require('b'), { get } = c", "import('./a').then((m) => m.a(c.get(1)))", 'export const a = () => {\n  const b = 1, get = 2\n}',
    'export default { a: m.get(1), b: { get: 1 } }', 'export default ({ get }) => 1', 'export const a: Record<string, { get: number }> = {}',
  ])('is false for %j', (text) => {
    expect(importsOrExportsSymbol(`${text}\n`, 'get')).toBe(false);
  });
});

describe('the commands', () => {
  let tmp: string;
  let savedCwd: string;
  const read = (file: string) => fs.readFileSync(file, 'utf-8');

  beforeEach(() => {
    savedCwd = process.cwd();
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orion-r14-')));
    process.chdir(tmp);
    process.exitCode = undefined;
    setPipelineOptions({ yes: true, dryRun: false, json: false, quiet: false });
    vi.spyOn(process, 'exit').mockImplementation(((exitCode: number) => {
      process.exitCode = exitCode;
      throw new Error(`exit ${exitCode}`);
    }) as never);
    for (const stream of [process.stdout, process.stderr]) vi.spyOn(stream, 'write').mockImplementation(() => true);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    process.chdir(savedCwd);
    process.exitCode = undefined;
    setPipelineOptions({ yes: false });
    vi.restoreAllMocks();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('docs leaves the file alone when the reply is prose', async () => {
    fs.writeFileSync('a.py', PY);
    mocks.reply = "I'm sorry, but I can't add documentation to this file.";
    await expect(docsCommand('a.py')).rejects.toThrow('exit 1');
    expect(read('a.py')).toBe(PY);
  });

  it('docs writes a file whose comments got shorter', async () => {
    fs.writeFileSync('a.ts', TS);
    mocks.reply = fence(TS_DOC);
    await docsCommand('a.ts');
    expect(read('a.ts')).toBe(TS_DOC);
  });

  it('refactor --rename changes nothing when the exporting CommonJS file is left out', async () => {
    const user = 'module.exports = {\n  // look up one user\n  getUser: (id) => fetchUser(id),\n  other: 1,\n}\n';
    const app = "const { getUser } = require('./user')\ngetUser(1)\n";
    fs.writeFileSync('user.js', user);
    fs.writeFileSync('app.js', app);
    mocks.reply = `===FILE: app.js===\n${app.replace(/getUser/g, 'fetchOne')}===END FILE===`;
    await refactorCommand('.', { rename: ['getUser', 'fetchOne'] });
    expect(process.exitCode).toBe(1);
    expect(read('app.js')).toBe(app);
    expect(read('user.js')).toBe(user);
  });
});
