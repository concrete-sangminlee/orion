/**
 * Fixes that went too far or not far enough: docs and chat /write picking the
 * wrong part of a reply, refactor --rename, csv, cron and diff refusing or
 * failing on ordinary input.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const mocks = vi.hoisted(() => ({ reply: '', askAI: vi.fn(), runGitCommand: vi.fn() }));

vi.mock('inquirer', () => ({ default: { prompt: vi.fn() } }));
vi.mock('../ai-client.js', () => ({ askAI: mocks.askAI }));
vi.mock('../utils.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils.js')>();
  mocks.runGitCommand.mockImplementation(actual.runGitCommand);
  return { ...actual, loadProjectContext: () => '', runGitCommand: mocks.runGitCommand };
});

import { execFileSync } from 'child_process';
import { lastCodeBlock } from '../commands/chat.js';
import { cronHelperCommand } from '../commands/cron-helper.js';
import { csvCommand } from '../commands/csv.js';
import { diffCommand } from '../commands/diff.js';
import { docsCommand, extractDocumentedCode } from '../commands/docs.js';
import { importsOrExportsSymbol, refactorCommand } from '../commands/refactor.js';
import { setPipelineOptions } from '../pipeline.js';

class ExitError extends Error {}

let tmp: string;
let savedCwd: string;
let human: string;

async function run(command: Promise<void>): Promise<void> {
  await command.catch((err) => { if (!(err instanceof ExitError)) throw err; });
}
const read = (file: string) => fs.readFileSync(file, 'utf-8');
const git = (...args: string[]) => execFileSync('git', [
  '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args,
], { encoding: 'utf-8', stdio: 'pipe' });

beforeEach(() => {
  savedCwd = process.cwd();
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orion-r13-')));
  process.chdir(tmp);
  process.exitCode = undefined;
  human = '';
  mocks.reply = 'ok';
  mocks.askAI.mockReset().mockImplementation(async (_sys, _user, callbacks) => {
    callbacks.onComplete?.(mocks.reply);
    return mocks.reply;
  });
  setPipelineOptions({ yes: true, dryRun: false, json: false, quiet: false });
  vi.spyOn(process, 'exit').mockImplementation(((code: number) => {
    process.exitCode = code;
    throw new ExitError(`exit ${code}`);
  }) as never);
  const log = (...args: unknown[]) => { human += `${args.join(' ')}\n`; };
  vi.spyOn(console, 'log').mockImplementation(log);
  vi.spyOn(console, 'error').mockImplementation(log);
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});

afterEach(() => {
  process.chdir(savedCwd);
  process.exitCode = undefined;
  setPipelineOptions({ yes: false });
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('orion docs <file>', () => {
  const original = 'export function add(a, b) {\n  return a + b;\n}\n';
  const documented = `/** Adds. */\n${original}`;
  const fence = (code: string, info = 'ts') => `\`\`\`${info}\n${code}\`\`\`\n`;

  it('writes only the file when an example block follows it', async () => {
    fs.writeFileSync('a.ts', original);
    mocks.reply = `Here:\n\n${fence(documented)}\nExample usage:\n\n${fence('add(1, 2);\n')}`;
    await run(docsCommand('a.ts'));
    expect(read('a.ts')).toBe(documented);
  });

  it('writes only the code to a CRLF file that the reply answers with LF', async () => {
    const body = Array.from({ length: 100 }, (_, i) => `export const v${i} = ${i};\n`).join('');
    fs.writeFileSync('b.ts', body.replace(/\n/g, '\r\n'));
    mocks.reply = `Here is the documented file:\n\n${fence(`/** V. */\n${body}`)}`;
    await run(docsCommand('b.ts'));
    expect(read('b.ts')).toBe(`/** V. */\n${body}`.replace(/\n/g, '\r\n'));
  });

  it('writes nothing when the block does not hold the whole file', async () => {
    fs.writeFileSync('a.ts', original);
    mocks.reply = `Changed part:\n\n${fence('/** Adds. */\n')}`;
    await run(docsCommand('a.ts'));
    expect(read('a.ts')).toBe(original);
    expect(human).toContain('The reply does not hold the whole file. Nothing was written.');
    expect(process.exitCode).toBe(1);
  });

  it('accepts a block that dropped only trailing spaces', () => {
    expect(extractDocumentedCode(fence('let a = 1;\nlet b = 2;\n'), 'let a = 1;   \nlet b = 2;   \n')).toBe('let a = 1;\nlet b = 2;\n');
  });

  it('keeps the fences of the file itself', () => {
    const file = 'const md = `\n```sh\nls\n```\n`;\nexport default md;\n';
    const doc = `// Text.\n${file}`;
    expect(extractDocumentedCode(fence(doc), file)).toBe(doc);
    expect(extractDocumentedCode(`${fence(doc)}\nUse:\n${fence('import md\n')}`, file)).toBe(doc);
    expect(extractDocumentedCode(doc, file)).toBe(doc); // no fence around it
  });

  it('keeps examples at the start of a line in a Python docstring', () => {
    const file = 'def f():\n    return 1\n';
    const doc = `"""A module with a description longer than the file.\n\n\`\`\`python\nf()\n\`\`\`\n\n\`\`\`\nf()\n\`\`\`\n"""\n${file}`;
    expect(extractDocumentedCode(fence(doc, 'python'), file)).toBe(doc);
    expect(extractDocumentedCode(`Done:\n${fence(doc, 'python')}\nExample:\n${fence('f()\n')}`, file)).toBe(doc);
    expect(extractDocumentedCode(doc, file)).toBe(doc);
  });

  it('refuses a snippet followed by the file instead of writing both', () => {
    expect(() => extractDocumentedCode(`Run:\n${fence('npm install\n', 'sh')}\nThen:\n${fence(documented)}`, original))
      .toThrow('Could not tell the documented file from the rest of the reply. Nothing was written.');
  });
});

describe('orion refactor --rename', () => {
  const reply = (files: Record<string, string>) => Object.entries(files)
    .map(([name, content]) => `===FILE: ${name}===\n${content}\n===END FILE===`).join('\n');
  const rename = (target = '.') => run(refactorCommand(target, { rename: ['get', 'fetchById'] }));

  beforeEach(() => {
    fs.writeFileSync('api.ts', 'export function get() {}\n');
    fs.writeFileSync('use.ts', "import { get } from './api';\nget();\n");
    fs.writeFileSync('cache.ts', 'export const hit = m.get("k");\n');
  });
  const renamed = { 'api.ts': 'export function fetchById() {}', 'use.ts': "import { fetchById } from './api';\nfetchById();" };

  it.each([
    ['leaves out', {}],
    ['returns unchanged', { 'cache.ts': 'export const hit = m.get("k");' }],
  ])('applies the rename when the AI %s an unrelated use, and names the file', async (_what, extra) => {
    mocks.reply = reply({ ...renamed, ...extra });
    await rename();
    expect(process.exitCode).toBeUndefined();
    expect(read('api.ts')).toContain('fetchById');
    expect(read('use.ts')).toContain('fetchById');
    expect(read('cache.ts')).toContain('m.get("k")');
    expect(human).toMatch(/left cache\.ts unchanged/);
    expect(human).toContain('across 2 file(s)');
  });

  it('writes nothing when the file it was asked to rename in is left out', async () => {
    fs.writeFileSync('cache.ts', 'function get() {}\n');
    mocks.reply = reply(renamed);
    await rename('cache.ts');
    expect(read('api.ts')).toContain('function get');
    expect(process.exitCode).toBe(1);
  });

  it('exits 1 when nothing was renamed at all', async () => {
    fs.rmSync('api.ts');
    fs.rmSync('use.ts');
    mocks.reply = 'Nothing to do.';
    await rename();
    expect(process.exitCode).toBe(1);
  });

  it.each([
    "import { a, get } from './x'", "import {\n  a,\n  get,\n} from './x'", "import get, { b } from './x'",
    "import type { get } from './x'", "export { get } from './x'", 'export const get = 1', 'export default get',
    'export default async function get() {}', "export * as get from './x'", "const { get } = require('./x')",
    "const { get } = await import('./x')", "const g = require('./x').get", 'exports.get = 1', 'module.exports = { a, get }',
    'from x import a, get', 'from x import (\n  a,\n  get,\n)', 'use crate::api::get;', 'pub use crate::{a, get};', 'import static a.B.get;',
  ])('sees the import or export in %j', (text) => {
    expect(importsOrExportsSymbol(`let z = 1\n${text}\n`, 'get')).toBe(true);
  });

  it.each([
    'export const a = m.get(1)', 'export default m.get(1)', "import { a } from './get'\nm.get(1)", 'import os\n\nm.get(1)',
    "const a = await import('./x')\nm.get(1)", 'using (var a = m.get(1)) {}', 'module.exports = { a: m.get(1) }', "import { getAll } from './x'",
  ])('sees none in %j', (text) => {
    expect(importsOrExportsSymbol(text, 'get')).toBe(false);
  });
});

describe('chat /write', () => {
  it('takes the last block when it is indented in a list item', () => {
    const last = '1. Now the new one:\n\n   ```ts\n   if (a) {\n     fresh();\n\n   }\n   ```\n';
    expect(lastCodeBlock(`\`\`\`ts\nold();\n\`\`\`\n\n${last}`)).toBe('if (a) {\n  fresh();\n\n}\n');
    expect(lastCodeBlock(last)).toBe('if (a) {\n  fresh();\n\n}\n');
  });

  it('does not take an indented fence inside a block for a block', () => {
    const code = 'const md = `\n  ```sh\n  ls\n  ```\n`;\n';
    expect(lastCodeBlock(`\`\`\`ts\n${code}\`\`\``)).toBe(code);
  });
});

describe('orion csv --convert json', () => {
  it('drops columns without a name and without values', async () => {
    fs.writeFileSync('e.csv', 'name,,amt,,\nkim,,1,,\nlee,,2, ,\n');
    await run(csvCommand('e.csv', { convert: 'json' }));
    expect(JSON.parse(read('e.json'))).toEqual([{ name: 'kim', amt: '1' }, { name: 'lee', amt: '2' }]);
  });

  it('still refuses unnamed columns that hold values', async () => {
    fs.writeFileSync('e.csv', 'name,,\nkim,1,2\n');
    await run(csvCommand('e.csv', { convert: 'json' }));
    expect(human).toContain('occurs more than once');
    expect(fs.existsSync('e.json')).toBe(false);
  });
});

describe('orion cron --explain', () => {
  it.each(['0 5 * * * /usr/bin/backup', '0 5 * * * root /usr/bin/backup --all?', '0 5 * * MON backup', '@daily /usr/bin/backup'])(
    'previews the schedule of %s and sends the whole line', async (line) => {
      await run(cronHelperCommand(undefined, { explain: line }));
      expect(process.exitCode).toBeUndefined();
      expect(human).toContain('next runs');
      expect(mocks.askAI.mock.calls[0][1]).toContain(line);
    });

  it.each(['@every 5m', '@reboot /usr/bin/x'])('asks the AI about %s without a preview', async (line) => {
    await run(cronHelperCommand(undefined, { explain: line }));
    expect(human).not.toContain('next runs');
    expect(mocks.askAI).toHaveBeenCalledOnce();
  });

  it.each(['0 0 12 1 1 * 2025', '99 5 * * * /usr/bin/what?', '0 0 * * * mon-8', '@never x'])('refuses %s', async (line) => {
    await run(cronHelperCommand(undefined, { explain: line }));
    expect(process.exitCode).toBe(1);
    expect(mocks.askAI).not.toHaveBeenCalled();
  });

  it('--next stays strict', async () => {
    await run(cronHelperCommand(undefined, { next: '0 5 * * * /usr/bin/backup' }));
    expect(process.exitCode).toBe(1);
  });
});

describe('orion diff', () => {
  beforeEach(() => {
    git('init', '-q');
    fs.writeFileSync('a.txt', 'one\n');
    git('add', '.');
    git('commit', '-q', '-m', 'one');
    fs.writeFileSync('a.txt', 'two\n');
  });

  it('names an untracked folder once', async () => {
    fs.mkdirSync('big');
    fs.mkdirSync('empty');
    for (const n of [1, 2, 3]) fs.writeFileSync(path.join('big', `f${n}.txt`), 'x\n');
    await run(diffCommand());
    expect(human).toMatch(/yet: big\/\s/);
    expect(mocks.askAI).toHaveBeenCalledOnce();
  });

  it('reviews the changes when untracked files cannot be listed', async () => {
    const real = mocks.runGitCommand.getMockImplementation()!;
    mocks.runGitCommand.mockImplementation((...args: string[]) => {
      if (args[0] === 'ls-files') throw new Error('spawnSync git ENOBUFS');
      return real(...args);
    });
    await run(diffCommand());
    mocks.runGitCommand.mockImplementation(real);
    expect(mocks.askAI).toHaveBeenCalledOnce();
  });
});
