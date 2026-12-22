/**
 * Commands that reported something untrue: blame's authors, cron times, diff
 * statistics, data conversion, dependency maps, completions and others.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import type { AddressInfo } from 'net';

const mocks = vi.hoisted(() => ({
  askAI: vi.fn(), streamChat: vi.fn(), getAvailableProviders: vi.fn(), provider: undefined as string | undefined,
}));

vi.mock('../ai-client.js', () => ({
  askAI: mocks.askAI, streamChat: mocks.streamChat, getAvailableProviders: mocks.getAvailableProviders,
}));
vi.mock('../utils.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils.js')>()),
  loadProjectContext: () => '',
  readConfig: () => ({ provider: mocks.provider }),
}));

import { agentCommand } from '../commands/agent.js';
import { parseBlameOutput } from '../commands/blame.js';
import { COMMAND_FLAGS, COMMANDS } from '../commands/completions.js';
import { cronHelperCommand, getNextExecutions, parseCronExpression } from '../commands/cron-helper.js';
import { csvCommand, dataForPrompt, parseCSV, parseJSON } from '../commands/csv.js';
import { diffCommand, parseDiffStats } from '../commands/diff.js';
import { diffFilesCommand } from '../commands/diff-files.js';
import { FORMATTERS, nativeFormat, rustEdition } from '../commands/format.js';
import { executeRequest, httpCommand } from '../commands/http.js';
import { buildDepGraph, extractImports, mapCommand, scanDirectory } from '../commands/map.js';
import { pairIgnored } from '../commands/pair.js';
import { testRegex } from '../commands/regex.js';
import { discoverFiles } from '../commands/search.js';
import { quickTypeAnalysis } from '../commands/typecheck.js';
import { setPipelineOptions } from '../pipeline.js';

class ExitError extends Error {}

const repoRoot = process.cwd();
let tmp: string;
let human: string;
const savedTz = process.env.TZ;

async function run(command: Promise<void>): Promise<void> {
  await command.catch((err) => { if (!(err instanceof ExitError)) throw err; });
}
const git = (...args: string[]) => execFileSync('git', [
  '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args,
], { encoding: 'utf-8', stdio: 'pipe' });
const prompt = () => String(mocks.askAI.mock.calls[0][1]);

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orion-results-')));
  process.chdir(tmp);
  process.exitCode = undefined;
  human = '';
  mocks.provider = undefined;
  mocks.askAI.mockReset().mockImplementation(async (_sys, _user, callbacks) => { callbacks.onComplete?.('ok'); });
  mocks.streamChat.mockReset().mockImplementation(async (_messages, callbacks) => { callbacks.onComplete?.('done'); });
  setPipelineOptions({ yes: true, dryRun: false, json: false, quiet: false });
  vi.spyOn(process, 'exit').mockImplementation(((code: number) => {
    process.exitCode = code;
    throw new ExitError(`exit ${code}`);
  }) as never);
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { human += `${args.join(' ')}\n`; });
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});

afterEach(() => {
  if (savedTz === undefined) delete process.env.TZ;
  else process.env.TZ = savedTz;
  process.chdir(repoRoot);
  process.exitCode = undefined;
  setPipelineOptions({ yes: false });
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('orion blame', () => {
  it('gives a line of an already named commit its own author', () => {
    const [a, b] = ['a'.repeat(40), 'b'.repeat(40)];
    const raw = [
      `${a} 1 1 1`, 'author alice', 'author-mail <a@x>', 'author-time 100', 'summary first', 'filename f', '\tone',
      `${b} 2 2 1`, 'author bob', 'author-mail <b@x>', 'author-time 200', 'summary second', 'filename f', '\ttwo',
      `${a} 3 3 2`, '\tthree',
      `${a} 4 4`, '\tauthor of a line',
    ].join('\n');
    expect(parseBlameOutput(raw).map(l => [l.author, l.authorTime, l.summary, l.lineNumber, l.content])).toEqual([
      ['alice', 100, 'first', 1, 'one'],
      ['bob', 200, 'second', 2, 'two'],
      ['alice', 100, 'first', 3, 'three'],
      ['alice', 100, 'first', 4, 'author of a line'],
    ]);
  });
});

describe('orion agent', () => {
  const provider = (name: string, available: boolean) => ({ provider: name, model: `${name}-model`, available, reason: available ? undefined : `no ${name}` });

  it('without a configured provider uses the first available one', async () => {
    mocks.getAvailableProviders.mockResolvedValue([provider('anthropic', false), provider('openai', true), provider('ollama', true)]);
    await run(agentCommand(['a'], { save: false }));
    expect(mocks.streamChat.mock.calls[0].slice(2, 4)).toEqual(['openai', 'openai-model']);
  });

  it('says so when there is none', async () => {
    mocks.getAvailableProviders.mockResolvedValue([provider('anthropic', false)]);
    await run(agentCommand(['a'], { save: false }));
    expect(human).toContain('No AI provider is available');
    expect(process.exitCode).toBe(1);
  });

  it.each([-1, 0, NaN, 1.5])('rejects --parallel %s', async (parallel) => {
    mocks.getAvailableProviders.mockResolvedValue([provider('anthropic', true)]);
    await run(agentCommand(['a'], { save: false, parallel }));
    expect(human).toContain('--parallel must be');
    expect(process.exitCode).toBe(1);
    expect(mocks.streamChat).not.toHaveBeenCalled();
  });
});

describe('orion cron', () => {
  const next = (expr: string, now: Date, count = 3) => getNextExecutions(parseCronExpression(expr), count, now)
    .map(d => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()} ${d.getHours()}:${d.getMinutes()}`);
  const now = new Date(2026, 0, 1, 12, 0, 30); // a Thursday

  it.each(['*/0 * * * *', '60 * * * *', '* 24 * * *', '* * 0 * *', '* * * 13 *', '* * * * 8', 'foo * * * *', '5-1 * * * *',
    '1,,2 * * * *', '*-5 * * * *', '* * * *', '* * * * * * *', '1.5 * * * *', '-1 * * * *', '@never', '* * * * MONDAY'])('rejects %s', (expr) => {
    expect(() => parseCronExpression(expr)).toThrow();
  });

  it('understands steps from a value, names, macros and 7 as Sunday', () => {
    expect(next('0/15 * * * *', now)).toEqual(['2026-1-1 12:15', '2026-1-1 12:30', '2026-1-1 12:45']);
    expect(next('0 9 * JAN mon-FRI', now, 2)).toEqual(['2026-1-2 9:0', '2026-1-5 9:0']);
    expect(next('0 0 * * 7', now)).toEqual(next('0 0 * * 0', now));
    expect(next('0 0 * * SUN', now, 1)).toEqual(['2026-1-4 0:0']);
    expect(next('0 0 * * SAT-SUN', now, 3)).toEqual(['2026-1-3 0:0', '2026-1-4 0:0', '2026-1-10 0:0']);
    expect(next('@daily', now, 1)).toEqual(['2026-1-2 0:0']);
  });

  it('runs on either day when both day fields are set, and on both conditions when one is *', () => {
    expect(next('0 0 13 * FRI', now, 4)).toEqual(['2026-1-2 0:0', '2026-1-9 0:0', '2026-1-13 0:0', '2026-1-16 0:0']);
    expect(next('0 0 13 * *', now, 1)).toEqual(['2026-1-13 0:0']);
  });

  it('finds February 29 and gives up on February 30', () => {
    expect(next('0 0 29 2 *', now, 1)).toEqual(['2028-2-29 0:0']);
    expect(next('0 0 30 2 *', now, 1)).toEqual([]);
  });

  it('uses the seconds of a 6-field expression', () => {
    const runs = getNextExecutions(parseCronExpression('*/20 * * * * *'), 2, now);
    expect(runs.map(d => d.getSeconds())).toEqual([40, 0]);
  });

  it('survives the days the clocks change', (ctx) => {
    process.env.TZ = 'America/New_York';
    // Not every platform re-reads TZ in a running process.
    if (new Date(2026, 0, 1).getTimezoneOffset() !== 300 || new Date(2026, 6, 1).getTimezoneOffset() !== 240) return ctx.skip();
    // March 8: 2:30 does not exist. November 1: 1:30 occurs twice.
    expect(next('30 2 * * *', new Date(2026, 2, 7, 12), 2)).toEqual(['2026-3-9 2:30', '2026-3-10 2:30']);
    expect(next('30 1 * * *', new Date(2026, 9, 31, 12), 2)).toEqual(['2026-11-1 1:30', '2026-11-2 1:30']);
    expect(next('0 * * * *', new Date(2026, 10, 1, 0, 30), 3)).toEqual(['2026-11-1 1:0', '2026-11-1 1:0', '2026-11-1 2:0']);
  });

  it('--explain does not ask the AI about an invalid expression, but does about other dialects', async () => {
    await run(cronHelperCommand(undefined, { explain: '99 * * * *' }));
    expect(human).toContain('out of range');
    expect(process.exitCode).toBe(1);
    expect(mocks.askAI).not.toHaveBeenCalled();
    await run(cronHelperCommand(undefined, { explain: '0 0 12 ? * MON#2' }));
    expect(mocks.askAI).toHaveBeenCalledOnce();
  });
});

describe('orion http', () => {
  let server: http.Server;
  beforeEach(async () => {
    server = http.createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.write('partial'); });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  it('times out when the body stalls after the headers', async () => {
    const { port } = server.address() as AddressInfo;
    await expect(executeRequest('GET', `http://127.0.0.1:${port}/`, {}, 200)).rejects.toThrow('timed out after 0.2s');
  }, 5000);

  it('names the reason of a failed connection', async () => {
    const { port } = server.address() as AddressInfo;
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await run(httpCommand('GET', `http://127.0.0.1:${port}/`));
    server.listen(0); // for afterEach
    expect(human).toContain('ECONNREFUSED');
    expect(human).toContain('Connection refused');
  });
});

describe('orion pair', () => {
  it('ignores generated directories and files', () => {
    const ignored = pairIgnored(tmp);
    for (const f of ['node_modules', path.join('node_modules', 'x', 'i.js'), path.join('a', 'dist', 'x.js'), 'x.map', path.join(tmp, '.git')]) {
      expect(ignored(f), f).toBe(true);
    }
    for (const f of ['.', tmp, path.join('src', 'a.ts'), 'distance.ts']) expect(ignored(f), f).toBe(false);
  });
});

describe('orion diff-files', () => {
  it('does not call different undecodable files identical', async () => {
    fs.writeFileSync('a.txt', Buffer.from([0xb0, 0xa1]));
    fs.writeFileSync('b.txt', Buffer.from([0xb0, 0xa2]));
    await run(diffFilesCommand('a.txt', 'b.txt'));
    expect(human).toContain('The files are different');
    expect(human).not.toContain('identical');
    expect(mocks.askAI).not.toHaveBeenCalled();
  });
});

describe('orion diff', () => {
  beforeEach(() => {
    git('init', '-q');
    git('config', 'core.autocrlf', 'false');
    fs.writeFileSync('한글.txt', 'one\n-- two\n');
    git('add', '.');
    git('commit', '-q', '-m', 'one');
  });

  it('counts the same whatever the git configuration and file name', async () => {
    git('config', 'diff.mnemonicPrefix', 'true');
    git('config', 'color.ui', 'always');
    fs.writeFileSync('한글.txt', 'one\n++ three\n');
    await run(diffCommand());
    expect(human).toMatch(/1 changed/);
    expect(human).toContain('한글.txt');
    expect(prompt()).toContain('diff --git a/한글.txt b/한글.txt');
  });

  it('counts changed lines that start with -- or ++', () => {
    const stats = parseDiffStats('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n--- two\n+++ three\n');
    expect(stats).toMatchObject({ filesChanged: 1, insertions: 1, deletions: 1 });
  });

  it('names untracked files instead of calling the tree clean', async () => {
    fs.writeFileSync('new.txt', 'x\n');
    await run(diffCommand());
    expect(human).toContain('new.txt');
    expect(human).not.toContain('Working tree is clean');
  });
});

describe('orion csv', () => {
  it('sends whole rows only and says how many', async () => {
    const rows = Array.from({ length: 9000 }, (_, i) => `${i},"name, ${i}"`);
    fs.writeFileSync('d.csv', `id,name\n${rows.join('\n')}\n`);
    await run(csvCommand('d.csv', { query: 'count?' }));
    const kept = Number(human.match(/Only the first (\d+) of 9000 rows/)?.[1]);
    expect(kept).toBeGreaterThan(0);
    expect(prompt()).toContain(`Only the first ${kept} of 9000 rows`);
    expect(prompt()).toContain(`${kept - 1},"name, ${kept - 1}"\n\`\`\``);
  });

  it('sends data that fits unchanged', () => {
    expect(dataForPrompt(parseCSV('a\n1\n'))).toEqual({ text: 'a\n1\n', format: 'csv' });
  });

  it.each([
    ['a duplicate column', 'a,a\n1,2\n', '"a" occurs more than once'],
    ['a row with extra cells', 'a,b\n1,2,3\n', 'Data row 1 has 3 cells'],
  ])('--convert json refuses %s', async (_what, csv, message) => {
    fs.writeFileSync('d.csv', csv);
    await run(csvCommand('d.csv', { convert: 'json' }));
    expect(human).toContain(message);
    expect(process.exitCode).toBe(1);
    expect(fs.existsSync('d.json')).toBe(false);
  });

  it('--convert csv refuses items that are not objects', async () => {
    fs.writeFileSync('d.json', '[1,2]');
    await run(csvCommand('d.json', { convert: 'csv' }));
    expect(human).toContain('Item 1 of the array is not an object');
    expect(fs.existsSync('d.csv')).toBe(false);
  });

  it('refuses a CP949 file', async () => {
    fs.writeFileSync('d.csv', Buffer.concat([Buffer.from('name\n'), Buffer.from([0xbe, 0xc8, 0xb3, 0xe7])]));
    await run(csvCommand('d.csv'));
    expect(human).toContain('not UTF-8 text');
    expect(process.exitCode).toBe(1);
    expect(mocks.askAI).not.toHaveBeenCalled();
  });

  it('reads JSON with a byte order mark and keeps every digit of a long number', () => {
    const data = parseJSON('\uFEFF[{"id":12345678901234567890,"n":1.5,"s":"12345678901234567890 \\" 1"}]');
    expect(data.rows).toEqual([['12345678901234567890', '1.5', '12345678901234567890 " 1']]);
  });
});

describe('orion regex --test', () => {
  it('checks alternatives as a whole and does not stop at a line break', () => {
    expect(testRegex('a|b', 'ax')?.fullMatch).toBe(false);
    expect(testRegex('a|b', 'b')?.fullMatch).toBe(true);
    expect(testRegex('/a/m', 'a\nb')?.fullMatch).toBe(false);
  });
});

describe('orion map', () => {
  it('links relative imports, also multi-line, root-level and .js → .ts, but not packages', () => {
    fs.mkdirSync('src');
    fs.writeFileSync('util.ts', '');
    fs.writeFileSync(path.join('src', 'view.tsx'), "export { a } from '../util.js';\n");
    fs.writeFileSync('main.ts', "import {\n  x,\n} from './util.js';\nimport View from './src/view';\nimport y from '@scope/pkg';\nconst z = import('./src/view');\n");
    fs.writeFileSync('m.py', 'from .n import x\n');
    fs.writeFileSync('n.py', '');
    const { edges } = buildDepGraph(scanDirectory(tmp, tmp, false, true)!);
    expect(edges.map(e => `${e.from} > ${e.to}`).sort()).toEqual([
      'm.py > n.py', 'main.ts > src/view.tsx', 'main.ts > util.ts', 'src/view.tsx > util.ts',
    ]);
  });

  it('still lists packages among the imports', () => {
    const imports = extractImports("import a from 'x';\nimport b from './y';", 'src/a.ts');
    expect(imports.all).toEqual(expect.arrayContaining(['x', 'src/y']));
    expect(imports.local).toEqual(['src/y']);
  });

  it('--output backs up the file it replaces', async () => {
    fs.writeFileSync('notes.md', 'mine');
    await run(mapCommand({ output: 'notes.md' }));
    const saved = fs.readdirSync('.orion', { recursive: true }).map(f => path.join('.orion', String(f)))
      .filter(f => fs.statSync(f).isFile()).map(f => fs.readFileSync(f, 'utf-8'));
    expect(saved).toContain('mine');
  });
});

describe('orion typecheck quick scan', () => {
  const types = (code: string) => quickTypeAnalysis(code, 'typescript').map(i => i.type);

  it.each(['if (b) {', '} else if (b) {', 'for (const a of b) {', 'constructor(a: string) {', 'import * as fs from "fs";', 'a as b,',
    'const x = [1] as const;', 'log("use any type as Text");', 'z.any();', 'function f(a: string): void {', 'x(); // any'])('has nothing to say about %s', (code) => {
    expect(types(code)).toEqual([]);
  });

  it('finds real cases', () => {
    expect(types('function f(a: any) {')).toEqual(['any', 'missing-return']);
    expect(types('async load(id: string) {')).toEqual(['missing-return']);
    expect(types('const x = y as Foo;')).toEqual(['assertion']);
    expect(types('const x: Record<string, any> = {};')).toEqual(['any']);
  });
});

describe('orion search', () => {
  it('finds files in deep directories', () => {
    const deep = path.join(...'abcdefghijkl'.split(''));
    fs.mkdirSync(deep, { recursive: true });
    fs.writeFileSync(path.join(deep, 'x.ts'), '');
    expect(discoverFiles(tmp)).toEqual([path.join(tmp, deep, 'x.ts')]);
  });
});

describe('orion format with rustfmt', () => {
  it('is given the .rs files of a directory and the edition of its Cargo.toml', () => {
    fs.mkdirSync('src');
    fs.writeFileSync('Cargo.toml', '[package]\nname = "x"\nedition = "2021"\n');
    fs.writeFileSync(path.join('src', 'a.rs'), '');
    fs.writeFileSync(path.join('src', 'b.rs'), '');
    expect(rustEdition(path.join(tmp, 'src'))).toBe('2021');
    // A stand-in that prints its arguments: rustfmt is not installed everywhere.
    fs.writeFileSync('echo.mjs', 'console.log(JSON.stringify(process.argv.slice(2)));');
    const formatter = {
      ...FORMATTERS.find(f => f.name === 'rustfmt')!,
      formatCommand: (target: string) => ({ program: process.execPath, args: ['echo.mjs', target] }),
    };
    const result = nativeFormat('.', { formatter }, false, tmp);
    expect(JSON.parse(result.output)).toEqual(['--edition', '2021', path.join(tmp, 'src', 'a.rs'), path.join(tmp, 'src', 'b.rs')]);
  });
});

describe('orion completions', () => {
  it('knows every command and option', () => {
    const source = fs.readFileSync(path.join(repoRoot, 'cli', 'index.ts'), 'utf-8');
    const declared: Record<string, string[]> = {};
    let current = '';
    for (const [, command, option] of source.matchAll(/^ {2}\.command\('([\w-]+)|\.(?:requiredO|o)ption\('(?:-\w, )?(--[\w-]+)/gm)) {
      if (command) declared[current = command] = [];
      // --json and --dry-run are global options that two commands repeat.
      else if (current && !['--json', '--dry-run'].includes(option)) declared[current].push(option);
    }
    expect([...COMMANDS].sort()).toEqual(Object.keys(declared).sort());
    for (const [name, options] of Object.entries(declared)) expect(COMMAND_FLAGS[name] ?? [], name).toEqual(options);
  });
});
