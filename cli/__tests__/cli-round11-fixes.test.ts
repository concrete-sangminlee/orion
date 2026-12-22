/**
 * Regression tests: line endings of AI rewrites, brace globs, quoted aliases,
 * code fences in commit messages, `ask` under --json, `todo --fix` exit
 * status, the imports `deps --unused` sends, `pr` without a local base branch,
 * plan/agent under --dry-run, and `orion config` on a broken config file.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const mocks = vi.hoisted(() => ({ reply: '', askAI: vi.fn(), streamChat: vi.fn(), prompt: vi.fn() }));
vi.mock('inquirer', () => ({ default: { prompt: mocks.prompt, Separator: class {} } }));
vi.mock('../stdin.js', () => ({ readStdin: async () => null }));
vi.mock('../ai-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ai-client.js')>()),
  askAI: mocks.askAI,
  streamChat: mocks.streamChat,
  getAvailableProviders: async () => [{ provider: 'ollama', model: 'm', available: true }],
}));

import { splitAliasExpansion } from '../commands/alias.js';
import { agentCommand } from '../commands/agent.js';
import { askCommand } from '../commands/ask.js';
import { commitCommand, stripMessageFence } from '../commands/commit.js';
import { depsCommand, extractImports } from '../commands/deps.js';
import { planCommand } from '../commands/plan.js';
import { prCommand } from '../commands/pr.js';
import { todoCommand } from '../commands/todo.js';
import { globBase, resolveWatchTarget } from '../commands/watch.js';
import { setPipelineOptions } from '../pipeline.js';
import { cleanAIFileOutput, matchGlob } from '../utils.js';

class ExitError extends Error {}

let tmp: string;
let savedCwd: string;
let stdout: string;
let human: string;
const original = { log: console.log, info: console.info };
const savedHome = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };

const git = (cwd: string, ...args: string[]) => execFileSync('git', [
  '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args,
], { cwd, encoding: 'utf-8', stdio: 'pipe' });

/** Run a command; process.exit (mocked to throw, as the real one never returns) ends it. */
async function run(command: Promise<void>): Promise<void> {
  await command.catch((err) => { if (!(err instanceof ExitError)) throw err; });
}

beforeEach(() => {
  savedCwd = process.cwd();
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orion-round11-')));
  process.chdir(tmp);
  process.env.HOME = process.env.USERPROFILE = tmp;
  stdout = '';
  human = '';
  const capture = (...args: unknown[]) => { human += args.join(' ') + '\n'; };
  vi.spyOn(console, 'error').mockImplementation(capture);
  // Plain assignment: the code under test replaces console.log under --json.
  console.log = console.info = capture;
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { stdout += String(chunk); return true; });
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  vi.spyOn(process, 'exit').mockImplementation(((code: number) => {
    process.exitCode = code;
    throw new ExitError();
  }) as never);
  mocks.prompt.mockReset();
  mocks.askAI.mockReset().mockImplementation(async (_system, _user, callbacks) => {
    callbacks.onComplete?.(mocks.reply);
    return mocks.reply;
  });
  setPipelineOptions({ yes: true, dryRun: false, json: false, quiet: false });
});

afterEach(() => {
  process.chdir(savedCwd);
  for (const [name, value] of Object.entries(savedHome)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  process.exitCode = undefined;
  setPipelineOptions({ yes: false, dryRun: false, json: false });
  Object.assign(console, original);
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('cleanAIFileOutput line endings', () => {
  it.each([
    ['CRLF original, LF reply', 'a\r\nb\r\nc\r\n', 'a\nB\nc', 'a\r\nB\r\nc\r\n'],
    ['LF original, CRLF reply', 'a\nb\n', 'a\r\nB\r\n', 'a\nB\n'],
    ['mostly CRLF original', 'a\r\nb\r\nc\n', 'a\nB\nc', 'a\r\nB\r\nc\r\n'],
    ['no final newline', 'a\r\nb', 'a\nB', 'a\r\nB'],
  ])('%s', (_name, before, reply, after) => {
    expect(cleanAIFileOutput(reply, before)).toBe(after);
  });
});

describe('brace globs', () => {
  it('matches any of the alternatives', () => {
    expect(matchGlob('src/**/*.{ts,tsx}', 'src/a/b.tsx')).toBe(true);
    expect(matchGlob('src/**/*.{ts,tsx}', 'src/a/b.css')).toBe(false);
    expect(matchGlob('*.{ts,{js,mjs}}', 'x/b.mjs')).toBe(true);
    expect(matchGlob('{id}.ts', '{id}.ts')).toBe(true);
  });

  it('watches the directory above the braces', () => {
    expect(globBase('src/**/*.{ts,tsx}')).toBe('src');
    expect(globBase('pkg/{a/x,b}/*.ts')).toBe('pkg');
    const target = resolveWatchTarget('{src,lib}/a.ts', [], tmp);
    expect(target.base).toBe('.');
    expect(target.matches(path.join('lib', 'a.ts'))).toBe(true);
    expect(target.matches(path.join('test', 'a.ts'))).toBe(false);
  });
});

describe('splitAliasExpansion', () => {
  it.each([
    ['review --quiet  a.ts', ['review', '--quiet', 'a.ts']],
    ['run "echo A B"', ['run', 'echo A B']],
    [`ask 'say "hi" now'`, ['ask', 'say "hi" now']],
    ['run "node -e \\"1 + 1\\""', ['run', 'node -e "1 + 1"']],
    ['csv f.csv --query="a b"', ['csv', 'f.csv', '--query=a b']],
    ["ask what's this", ['ask', "what's", 'this']],
    ['explain "C:\\my dir\\a.ts"', ['explain', 'C:\\my dir\\a.ts']],
  ])('%s', (expansion, words) => {
    expect(splitAliasExpansion(expansion)).toEqual(words);
  });
});

describe('orion commit', () => {
  it('commits the message without the code fence around it', async () => {
    git(tmp, 'init', '-q');
    git(tmp, 'config', 'user.name', 't');
    git(tmp, 'config', 'user.email', 't@example.com');
    git(tmp, 'config', 'commit.gpgsign', 'false');
    fs.writeFileSync('a.txt', 'a\n');
    git(tmp, 'add', 'a.txt');
    mocks.reply = '```text\nfeat: add a\n\nBody with `code`.\n```\n';
    await run(commitCommand());
    expect(git(tmp, 'log', '-1', '--format=%B').trim()).toBe('feat: add a\n\nBody with `code`.');
  });

  it('leaves a message without a surrounding fence alone', () => {
    expect(stripMessageFence('fix: x\n\n```\ncode\n```')).toBe('fix: x\n\n```\ncode\n```');
  });
});

describe('orion ask --json', () => {
  const documents = () => stdout.split('\n').filter(Boolean).map(line => JSON.parse(line));

  it('prints the answer as the only thing on stdout, also with file references', async () => {
    setPipelineOptions({ json: true });
    fs.writeFileSync('a.ts', 'export {};\n');
    mocks.reply = 'Yes.';
    await run(askCommand('ok?', ['@a.ts']));
    expect(documents()).toMatchObject([{ role: 'assistant', content: 'Yes.' }]);
    expect(human).toContain('Referenced Files');
  });

  it('reports a failure once, with exit code 1', async () => {
    mocks.askAI.mockImplementation(async (_s, _u, callbacks) => {
      const err = new Error('no provider');
      callbacks.onError?.(err);
      throw err;
    });
    await run(askCommand('ok?', [], { outputFormat: 'json' }));
    expect(documents()).toMatchObject([{ role: 'error', error: 'no provider' }]);
    expect(process.exitCode).toBe(1);
  });
});

describe('orion todo', () => {
  it.each([{ fix: true }, { prioritize: true }])('exits 1 when the AI request fails (%o)', async (options) => {
    fs.writeFileSync('a.ts', '// TODO: x\n');
    mocks.askAI.mockRejectedValue(new Error('down'));
    await run(todoCommand(options));
    expect(process.exitCode).toBe(1);
  });
});

describe('orion deps --unused', () => {
  it('finds the module of every kind of import', () => {
    const source = [
      'import {', '  useState,', '} from "react";', "import 'side-effect';", "export * from 'reexported';",
      "const x = await import('lazy');", "const y = require('common/sub');", "import z from './local';",
    ].join('\r\n');
    expect(extractImports(source, '.ts')).toEqual(['react', 'side-effect', 'reexported', 'lazy', 'common/sub']);
    expect(extractImports('import (\n\t"fmt"\n\tx "example.com/y"\n)\n', '.go')).toEqual(['fmt', 'example.com/y']);
    expect(extractImports('import os\n  from a import b\nx = 1\n', '.py')).toEqual(['import os', 'from a import b']);
  });

  it('reads every source file, not the first 100', async () => {
    fs.writeFileSync('package.json', '{"dependencies":{"last-one":"1"}}');
    for (let i = 0; i < 105; i++) fs.writeFileSync(`f${String(i).padStart(3, '0')}.js`, "import 'common';\n");
    fs.writeFileSync('z.js', "import 'last-one';\n");
    mocks.reply = 'ok';
    await run(depsCommand({ unused: true }));
    expect(mocks.askAI.mock.calls[0][1]).toContain('last-one  (z.js)');
  });
});

describe('orion pr', () => {
  /** A clone of a repository's feature branch: no local main, only origin/main. */
  function cloneFeature(): string {
    const upstream = path.join(tmp, 'upstream');
    fs.mkdirSync(upstream);
    git(upstream, 'init', '-q', '-b', 'main');
    git(upstream, 'commit', '-q', '--allow-empty', '-m', 'base');
    git(upstream, 'checkout', '-q', '-b', 'feat');
    fs.writeFileSync(path.join(upstream, 'f.txt'), 'x\n');
    git(upstream, 'add', 'f.txt');
    git(upstream, 'commit', '-q', '-m', 'add f');
    git(tmp, 'clone', '-q', '-b', 'feat', upstream, 'clone');
    return path.join(tmp, 'clone');
  }

  it('compares with origin/main without a local main, and puts the review in the JSON', async () => {
    process.chdir(cloneFeature());
    setPipelineOptions({ json: true });
    mocks.reply = '[INFO] Looks fine.';
    await run(prCommand({ review: true }));
    expect(mocks.askAI.mock.calls[0][1]).toContain('add f');
    expect(JSON.parse(stdout)).toMatchObject({ type: 'pr-review', data: { baseBranch: 'origin/main', commitCount: 1, review: mocks.reply } });
  });

  it('exits 1 with the reason when git cannot compare the branches', async () => {
    git(tmp, 'init', '-q', '-b', 'main');
    git(tmp, 'commit', '-q', '--allow-empty', '-m', 'one');
    git(tmp, 'checkout', '-q', '--orphan', 'other');
    git(tmp, 'commit', '-q', '--allow-empty', '-m', 'unrelated');
    await run(prCommand({ title: true }));
    expect(process.exitCode).toBe(1);
    expect(human).toContain('merge base');

    git(tmp, 'branch', '-q', '-D', 'main');
    process.exitCode = undefined;
    human = '';
    await run(prCommand({ title: true }));
    expect(process.exitCode).toBe(1);
    expect(human).toContain('No base branch found');
    expect(mocks.askAI).not.toHaveBeenCalled();
  });
});

describe('--dry-run', () => {
  it('does not save plans or agent results', async () => {
    setPipelineOptions({ dryRun: true });
    mocks.reply = 'Step 1: do it';
    mocks.streamChat.mockResolvedValue(undefined);
    await run(planCommand('a task'));
    await run(agentCommand(['a task'], { provider: 'ollama' }));
    expect(human.match(/Dry run: would/g)).toHaveLength(2);
    expect(fs.existsSync(path.join('.orion', 'plans'))).toBe(false);
    expect(fs.existsSync(path.join('.orion', 'agents'))).toBe(false);
  });
});

describe('orion config', () => {
  it('opens with a broken config file and keeps a copy when a setting is saved', async () => {
    vi.resetModules(); // the config path is resolved when utils loads
    const { configCommand } = await import('../commands/config.js');
    const broken = '{"openaiApiKey":"sk-MINE",}';
    fs.mkdirSync('.orion');
    fs.writeFileSync(path.join('.orion', 'config.json'), broken);
    mocks.prompt
      .mockResolvedValueOnce({ action: 'max_tokens' }).mockResolvedValueOnce({ tokens: 512 })
      .mockResolvedValueOnce({ action: 'exit' });

    await run(configCommand());

    expect(human).toContain('is not valid JSON');
    expect(human).not.toContain('sk-MINE');
    expect(JSON.parse(fs.readFileSync(path.join('.orion', 'config.json'), 'utf-8'))).toEqual({ maxTokens: 512 });
    const [backup] = fs.readdirSync('.orion').filter(f => f.endsWith('.bak'));
    expect(fs.readFileSync(path.join('.orion', backup), 'utf-8')).toBe(broken);
  });
});
