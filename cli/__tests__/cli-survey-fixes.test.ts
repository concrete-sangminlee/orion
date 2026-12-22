/**
 * Regression tests: secrets copied into .env.example, `undo` under --dry-run
 * and in a copied project, `review` with silent or empty piped input, `learn`
 * overwriting patterns.md, the provider of a resumed session, and the order
 * of security findings.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const mocks = vi.hoisted(() => ({
  prompt: vi.fn(),
  askAI: vi.fn(),
  streamChat: vi.fn(),
  getProviderInfo: vi.fn(),
  stdin: { text: null as string | null, timedOut: false, piped: false },
}));
vi.mock('inquirer', () => ({ default: { prompt: mocks.prompt } }));
vi.mock('../stdin.js', () => ({
  readStdin: async () => mocks.stdin.text,
  readStdinResult: async () => mocks.stdin,
}));
vi.mock('../ai-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ai-client.js')>()),
  askAI: mocks.askAI,
  streamChat: mocks.streamChat,
  getProviderInfo: mocks.getProviderInfo,
}));
vi.mock('../utils.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils.js')>()),
  loadProjectContext: () => '',
  trackSession: () => {},
}));

import { createBackup, getBackupsDir, listBackups } from '../backup.js';
import { envCommand } from '../commands/env.js';
import { learnCommand } from '../commands/learn.js';
import { reviewCommand } from '../commands/review.js';
import { securityCommand } from '../commands/security.js';
import { sessionCommand } from '../commands/session.js';
import { undoCommand } from '../commands/undo.js';
import { setPipelineOptions } from '../pipeline.js';

class ExitError extends Error {}

let tmp: string;
let savedCwd: string;
let output: string;
const savedHome = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };

/** Run a command; process.exit (mocked to throw, as the real one never returns) ends it. */
async function run(command: Promise<void>): Promise<void> {
  await command.catch((err) => { if (!(err instanceof ExitError)) throw err; });
}

beforeEach(() => {
  savedCwd = process.cwd();
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orion-survey-')));
  process.chdir(tmp);
  process.exitCode = undefined;
  output = '';
  const capture = (...args: unknown[]) => { output += args.join(' ') + '\n'; };
  vi.spyOn(console, 'log').mockImplementation(capture);
  vi.spyOn(console, 'error').mockImplementation(capture);
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  vi.spyOn(process, 'exit').mockImplementation(((code: number) => {
    process.exitCode = code;
    throw new ExitError(`exit ${code}`);
  }) as never);
  process.env.HOME = process.env.USERPROFILE = tmp;
  for (const mock of [mocks.prompt, mocks.askAI, mocks.streamChat, mocks.getProviderInfo]) mock.mockReset();
  mocks.stdin = { text: null, timedOut: false, piped: false };
  setPipelineOptions({ yes: true, dryRun: false });
});

afterEach(() => {
  process.chdir(savedCwd);
  for (const [name, value] of Object.entries(savedHome)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  process.exitCode = undefined;
  setPipelineOptions({ yes: false, dryRun: false });
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('orion env template', () => {
  it('writes only keys, never the later lines of a multi-line value', async () => {
    fs.writeFileSync('.env', [
      'export API_KEY=abc',
      'PRIVATE_KEY="-----BEGIN KEY-----',
      'SECRETONE=',
      '-----END KEY-----"',
      'RAW_KEY=-----BEGIN KEY-----',
      'SECRETTWO=',
      '-----END KEY-----',
      'JSON={',
      '  "db":"postgres://u:hunter2@h/x?sslmode=require"',
      '}',
      "NOTE=it's fine",
      "OPEN='never closed",
      'LAST=1',
    ].join('\n'));
    await envCommand('template');
    const example = fs.readFileSync('.env.example', 'utf-8');
    const keys = example.split('\n').filter(line => line && !line.startsWith('#'));
    expect(keys.sort()).toEqual(['API_KEY=', 'JSON=', 'LAST=', 'NOTE=', 'OPEN=', 'PRIVATE_KEY=', 'RAW_KEY=']);
  });
});

describe('orion undo', () => {
  it('restores and removes nothing under --dry-run', async () => {
    fs.writeFileSync('a.txt', 'old');
    const backup = createBackup(path.join(tmp, 'a.txt'));
    fs.writeFileSync('a.txt', 'new');
    // An expired backup, for --clean
    const expired = path.join(getBackupsDir(), '1000-b.txt.bak');
    fs.writeFileSync(expired, 'x');
    fs.writeFileSync(expired + '.meta', JSON.stringify({ originalPath: path.join(tmp, 'b.txt'), timestamp: 1000 }));
    setPipelineOptions({ dryRun: true });

    await undoCommand({});
    expect(fs.readFileSync('a.txt', 'utf-8')).toBe('new');

    await undoCommand({ clean: true });
    expect(output).toContain('1 backup(s)');
    expect(fs.existsSync(expired)).toBe(true);
    expect(fs.existsSync(backup)).toBe(true);
  });

  /** Back a.txt up in m1, copy the project to m2, and enter m2. */
  function copyProject(): { first: string; second: string } {
    const [m1, m2] = ['m1', 'm2'].map(name => path.join(tmp, name));
    fs.mkdirSync(m1);
    process.chdir(m1);
    // Outside git, the backups belong to the working directory.
    fs.writeFileSync('a.txt', 'old');
    createBackup(path.join(m1, 'a.txt'));
    fs.writeFileSync('a.txt', 'new');
    fs.cpSync(m1, m2, { recursive: true });
    process.chdir(m2);
    return { first: path.join(m1, 'a.txt'), second: path.join(m2, 'a.txt') };
  }

  it('restores into the copied project, not the one it was copied from', async () => {
    const { first, second } = copyProject();
    expect(listBackups(second)).toHaveLength(1);
    await undoCommand({});
    expect(fs.readFileSync(second, 'utf-8')).toBe('old');
    expect(fs.readFileSync(first, 'utf-8')).toBe('new');
  });

  it('refuses an older backup, without a relative path, of a file outside the project', async () => {
    const { first, second } = copyProject();
    const meta = listBackups()[0].path + '.meta';
    const { relativePath: _dropped, ...old } = JSON.parse(fs.readFileSync(meta, 'utf-8'));
    fs.writeFileSync(meta, JSON.stringify(old));
    await undoCommand({});
    expect(process.exitCode).toBe(1);
    expect(fs.readFileSync(first, 'utf-8')).toBe('new');
    expect(fs.readFileSync(second, 'utf-8')).toBe('new');
  });

  it('still restores a file edited outside the project', async () => {
    fs.mkdirSync('project');
    process.chdir('project');
    const outside = path.join(tmp, 'outside.txt');
    fs.writeFileSync(outside, 'old');
    createBackup(outside);
    fs.writeFileSync(outside, 'new');
    await undoCommand({});
    expect(fs.readFileSync(outside, 'utf-8')).toBe('old');
  });
});

describe('orion review without usable piped input', () => {
  beforeEach(() => fs.writeFileSync('secret.ts', 'export const a = 1;\n'));

  it('does not send the directory when stdin stayed silent', async () => {
    mocks.stdin = { text: null, timedOut: true, piped: true };
    await run(reviewCommand());
    expect(mocks.askAI).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it('does not send the directory when the pipe was empty', async () => {
    mocks.stdin = { text: null, timedOut: false, piped: true };
    await run(reviewCommand());
    expect(mocks.askAI).not.toHaveBeenCalled();
    expect(output).toContain('Nothing to review');
  });

  it('still reviews the directory from a terminal', async () => {
    mocks.askAI.mockResolvedValue('');
    await run(reviewCommand());
    expect(mocks.askAI).toHaveBeenCalled();
  });
});

describe('orion learn', () => {
  const patterns = () => fs.readFileSync(path.join('.orion', 'patterns.md'), 'utf-8');

  beforeEach(() => {
    fs.mkdirSync('.orion');
    fs.writeFileSync('a.ts', 'export const a = 1;\n');
    fs.writeFileSync(path.join('.orion', 'patterns.md'), 'BY HAND\n');
  });

  it('asks for a complete reply and backs up the existing file', async () => {
    mocks.askAI.mockImplementation(async (_system, _user, callbacks) => callbacks.onComplete('# Patterns'));
    await run(learnCommand({ update: true }));
    expect(mocks.askAI.mock.calls[0][3]).toMatchObject({ requireComplete: true });
    expect(patterns()).toContain('# Patterns');
    expect(listBackups().map(b => fs.readFileSync(b.path, 'utf-8'))).toEqual(['BY HAND\n']);
  });

  it('keeps the existing file on an empty reply', async () => {
    mocks.askAI.mockResolvedValue('');
    await run(learnCommand({ update: true }));
    expect(patterns()).toBe('BY HAND\n');
    expect(process.exitCode).toBe(1);
  });
});

describe('orion session resume', () => {
  async function resume(provider: string, model: string) {
    mocks.getProviderInfo.mockResolvedValue({ provider, model });
    await run(sessionCommand('new', 'work'));
    mocks.getProviderInfo.mockResolvedValue({ provider: 'anthropic', model: 'claude' });
    mocks.prompt.mockResolvedValueOnce({ input: 'hi' }).mockResolvedValueOnce({ input: '/quit' });
    mocks.streamChat.mockResolvedValue(undefined);
    await run(sessionCommand('resume', 'work'));
    return mocks.streamChat.mock.calls[0].slice(2, 4);
  }

  it('talks to the provider and model the session was created with', async () => {
    expect(await resume('ollama', 'llama')).toEqual(['ollama', 'llama']);
  });

  it('uses the current provider when none was available at creation', async () => {
    expect(await resume('ollama', 'none')).toEqual(['anthropic', 'claude']);
  });
});

describe('orion security', () => {
  it('lists critical findings first', async () => {
    fs.writeFileSync('a.js', [
      'const r = Math.random();',
      'document.body.innerHTML = r;',
      'const password = "hunter2hunter2";',
      'eval(r);',
    ].join('\n'));
    mocks.askAI.mockResolvedValue('');
    await run(securityCommand('a.js'));
    const plain = output.replace(/\x1b\[[0-9;]*m/g, '');
    const order = [...plain.matchAll(/(CRITICAL|HIGH|MEDIUM|LOW)\s+Line \d+/g)].map(m => m[1]);
    const rank = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
    expect(new Set(order).size).toBeGreaterThan(1);
    expect(order).toContain('CRITICAL');
    expect(order).toEqual([...order].sort((a, b) => rank.indexOf(a) - rank.indexOf(b)));
  });
});
