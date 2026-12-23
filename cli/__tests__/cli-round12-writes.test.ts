/**
 * Commands that rewrite a user's file with the AI's reply (docs, translate,
 * refactor --rename, test --generate, changelog, chat /write, learn): the whole
 * file must arrive, with its own line ends and final newline, and a file that
 * cannot be rewritten safely is refused.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';

const mocks = vi.hoisted(() => ({ reply: '', askAI: vi.fn() }));

vi.mock('inquirer', () => ({ default: { prompt: vi.fn() } }));
vi.mock('../ai-client.js', () => ({ askAI: mocks.askAI }));
vi.mock('../utils.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils.js')>()),
  loadProjectContext: () => '',
}));

import { docsCommand } from '../commands/docs.js';
import { translateCommand } from '../commands/translate.js';
import { containsSymbol, refactorCommand } from '../commands/refactor.js';
import { testCommand } from '../commands/test.js';
import { changelogCommand } from '../commands/changelog.js';
import { diffCommand } from '../commands/diff.js';
import { learnCommand } from '../commands/learn.js';
import { lastCodeBlock } from '../commands/chat.js';
import { listBackups } from '../backup.js';
import { setPipelineOptions } from '../pipeline.js';

class ExitError extends Error {}

let tmp: string;
let savedCwd: string;
let human: string;
// "안녕" in CP949
const CP949 = Buffer.concat([Buffer.from('// '), Buffer.from([0xbe, 0xc8, 0xb3, 0xe7]), Buffer.from('\nlet a = 1;\n')]);

/** Run a command; process.exit (mocked to throw, as the real one never returns) ends it. */
async function run(command: Promise<void>): Promise<void> {
  await command.catch((err) => { if (!(err instanceof ExitError)) throw err; });
}
const read = (file: string) => fs.readFileSync(file, 'utf-8');
const git = (...args: string[]) => execFileSync('git', [
  '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args,
], { encoding: 'utf-8', stdio: 'pipe' });

beforeEach(() => {
  savedCwd = process.cwd();
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orion-writes-')));
  process.chdir(tmp);
  process.exitCode = undefined;
  human = '';
  mocks.askAI.mockReset().mockImplementation(async (_sys, _user, callbacks) => {
    callbacks.onComplete?.(mocks.reply);
    return mocks.reply;
  });
  setPipelineOptions({ yes: true, dryRun: false, json: false, quiet: true });
  vi.spyOn(process, 'exit').mockImplementation(((code: number) => {
    process.exitCode = code;
    throw new ExitError(`exit ${code}`);
  }) as never);
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { human += `${args.join(' ')}\n`; });
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});

afterEach(() => {
  process.chdir(savedCwd);
  process.exitCode = undefined;
  setPipelineOptions({ yes: false, quiet: false });
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('orion docs <file>', () => {
  const original = 'export function use(a) {\n  return a;\n}\n';
  const documented = '/**\n * Uses a.\n * @example\n * ```js\n * use(a)\n * ```\n */\nexport function use(a) {\n  return a;\n}\n';

  it('keeps the whole file when the documentation holds a code fence', async () => {
    fs.writeFileSync('a.js', original);
    mocks.reply = `\`\`\`js\n${documented}\`\`\``;
    await run(docsCommand('a.js'));
    expect(read('a.js')).toBe(documented);
    expect(listBackups()).toHaveLength(1);
  });

  it('does not take the example for the file when the reply has no outer fence', async () => {
    fs.writeFileSync('a.js', original);
    mocks.reply = documented;
    await run(docsCommand('a.js'));
    expect(read('a.js')).toBe(documented);
  });

  it('leaves out a sentence before and after the code block', async () => {
    fs.writeFileSync('a.js', original);
    mocks.reply = `Here is the file:\n\n\`\`\`js\n${documented}\`\`\`\n\nDone.`;
    await run(docsCommand('a.js'));
    expect(read('a.js')).toBe(documented);
  });

  it('keeps CRLF line ends', async () => {
    fs.writeFileSync('a.js', original.replace(/\n/g, '\r\n'));
    mocks.reply = `\`\`\`js\n${documented}\`\`\``;
    await run(docsCommand('a.js'));
    expect(read('a.js')).toBe(documented.replace(/\n/g, '\r\n'));
  });

  it('refuses a file that is not UTF-8', async () => {
    fs.writeFileSync('a.js', CP949);
    mocks.reply = documented;
    await run(docsCommand('a.js'));
    expect(fs.readFileSync('a.js').equals(CP949)).toBe(true);
    expect(mocks.askAI).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('--readme asks for a complete reply and drops the fence around it', async () => {
    fs.writeFileSync('a.js', original);
    mocks.reply = '```markdown\n# Title\n\n```bash\nnpm i\n```\n\nEnd\n```';
    await run(docsCommand('.', { readme: true }));
    expect(mocks.askAI.mock.calls[0][3]).toEqual({ requireComplete: true });
    expect(read('README.md')).toBe('# Title\n\n```bash\nnpm i\n```\n\nEnd\n');
  });
});

describe('orion translate', () => {
  it('--apply keeps CRLF line ends and the final newline', async () => {
    fs.writeFileSync('a.js', '// hello\r\nlet a = 1;\r\n');
    mocks.reply = '```js\n// hola\nlet a = 1;\n```';
    await run(translateCommand('a.js', { to: 'spanish', apply: true }));
    expect(read('a.js')).toBe('// hola\r\nlet a = 1;\r\n');
  });

  it('refuses a CP949 file', async () => {
    fs.writeFileSync('a.js', CP949);
    mocks.reply = '// hello\nlet a = 1;';
    await run(translateCommand('a.js', { to: 'english', apply: true }));
    expect(fs.readFileSync('a.js').equals(CP949)).toBe(true);
    expect(human).toContain('not valid UTF-8');
    expect(process.exitCode).toBe(1);
  });

  it('translates one word that ends with a dot as text, not as a file name', async () => {
    mocks.reply = 'Hello.';
    await run(translateCommand('안녕하세요.', { to: 'english' }));
    expect(human).toContain('Hello.');
    expect(human).not.toContain('File not found');
  });
});

describe('orion refactor --rename', () => {
  const reply = (files: Record<string, string>) => Object.entries(files)
    .map(([name, content]) => `===FILE: ${name}===\n${content}\n===END FILE===`).join('\n');

  it('keeps line ends and the final newline', async () => {
    fs.writeFileSync('a.ts', 'let foo = 1;\r\nfoo;\r\n');
    mocks.reply = reply({ 'a.ts': 'let bar = 1;\nbar;' });
    await run(refactorCommand('.', { rename: ['foo', 'bar'] }));
    expect(read('a.ts')).toBe('let bar = 1;\r\nbar;\r\n');
    expect(process.exitCode).toBeUndefined();
  });

  it.each([
    ['left out', {}],
    ['returned unchanged', { 'b.ts': "import { foo } from './a';\nfoo();" }],
    ['emptied', { 'b.ts': '' }],
  ])('writes nothing when a file that imports the name is %s', async (_what, extra) => {
    fs.writeFileSync('a.ts', 'export let foo = 1;\n');
    fs.writeFileSync('b.ts', "import { foo } from './a';\nfoo();\n");
    mocks.reply = reply({ 'a.ts': 'export let bar = 1;', ...extra });
    await run(refactorCommand('.', { rename: ['foo', 'bar'] }));
    expect(read('a.ts')).toBe('export let foo = 1;\n');
    expect(read('b.ts')).toBe("import { foo } from './a';\nfoo();\n");
    expect(process.exitCode).toBe(1);
    expect(human).toContain('b.ts');
  });

  it('accepts that a file with only a longer name is left out', async () => {
    fs.writeFileSync('a.ts', 'get();\n');
    fs.writeFileSync('b.ts', 'getAll();\n');
    mocks.reply = reply({ 'a.ts': 'fetch();' });
    await run(refactorCommand('.', { rename: ['get', 'fetch'] }));
    expect(read('a.ts')).toBe('fetch();\n');
    expect(process.exitCode).toBeUndefined();
  });

  it('tells whole names from parts of names', () => {
    expect(containsSymbol('a.get()', 'get')).toBe(true);
    expect(containsSymbol('getAll $get get_x 값get', 'get')).toBe(false);
    expect(containsSymbol('$x + 1', '$x')).toBe(true);
  });
});

describe('other replies that become a file', () => {
  it('chat /write takes the whole last block, with the fence inside a comment', () => {
    const code = '/**\n * ```js\n * a()\n * ```\n */\nexport const a = 1;\n';
    expect(lastCodeBlock(`First:\n\`\`\`sh\nls\n\`\`\`\nThen:\n\`\`\`c++\n${code}\`\`\`\nDone`)).toBe(code);
    expect(lastCodeBlock('no code')).toBeNull();
  });

  it('test --generate drops the fence when blank lines follow it', async () => {
    fs.writeFileSync('a.js', 'export const a = 1;\n');
    mocks.reply = '\n```js\nit("a", () => {});\n```\n\n';
    await run(testCommand({ generate: 'a.js' }));
    const [created] = fs.readdirSync('.', { recursive: true }).map(String).filter(f => /\.test\.|\.spec\./.test(f));
    expect(read(created)).toBe('it("a", () => {});\n');
  });

  it('learn drops the fence', async () => {
    fs.writeFileSync('a.js', 'export const a = 1;\n');
    mocks.reply = '```markdown\n# Patterns\n```';
    await run(learnCommand());
    expect(read(path.join('.orion', 'patterns.md'))).not.toContain('```');
  });

  it('changelog drops the fence and asks for a complete reply', async () => {
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'one');
    mocks.reply = '```markdown\n## Changes\n- one\n```';
    await run(changelogCommand({ output: 'OUT.md' }));
    expect(read('OUT.md')).toBe('## Changes\n- one\n');
    expect(mocks.askAI.mock.calls[0][3]).toEqual({ requireComplete: true });
  });
});

describe('git refs that look like options', () => {
  it('changelog --since and diff refuse them instead of letting git write a file', async () => {
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'one');
    await run(changelogCommand({ since: '--output=x' }));
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
    await run(diffCommand('--output=x'));
    expect(process.exitCode).toBe(1);
    expect(human).toContain('not a valid git ref');
    expect(fs.readdirSync('.')).toEqual(['.git']);
  });
});
