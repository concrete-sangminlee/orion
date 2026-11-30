import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Regression tests for the CLI audit. Each one imports the real module; the
// home directory is a temporary one so ~/.orion is never touched.

let home: string;
const savedHome = process.env.HOME;
const savedUserProfile = process.env.USERPROFILE;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'orion-home-'));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  vi.resetModules();
});

afterEach(() => {
  process.env.HOME = savedHome;
  process.env.USERPROFILE = savedUserProfile;
  process.exitCode = undefined;
  vi.restoreAllMocks();
  vi.doUnmock('../ai-client.js');
  fs.rmSync(home, { recursive: true, force: true });
});

describe('config.json', () => {
  it('holds no provider or model the user did not choose', async () => {
    const { readConfig, writeConfig } = await import('../utils.js');
    const config = readConfig();
    expect(config.provider).toBeUndefined();
    expect(config.model).toBeUndefined();

    config.anthropicApiKey = 'sk-ant-test';
    writeConfig(config);
    const stored = JSON.parse(fs.readFileSync(path.join(home, '.orion', 'config.json'), 'utf-8'));
    expect(stored).not.toHaveProperty('model');
    expect(stored).not.toHaveProperty('provider');
  });

  it.skipIf(process.platform === 'win32')('is readable by its owner only, also when it already existed', async () => {
    const { writeConfig } = await import('../utils.js');
    const file = path.join(home, '.orion', 'config.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{}', { mode: 0o644 });
    writeConfig({ anthropicApiKey: 'sk-ant-test' });
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });
});

describe('failed commands exit non-zero', () => {
  it('printCommandError and a missing file set a failing exit code', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { printCommandError, readAndValidateFile } = await import('../shared.js');
    printCommandError(new Error('No AI provider available'), 'security');
    expect(process.exitCode).toBe(1);

    process.exitCode = undefined;
    expect(readAndValidateFile(path.join(home, 'missing.ts'))).toBeNull();
    expect(process.exitCode).toBe(1);
  });
});

describe('orion clean', () => {
  it('cleans chat history where orion chat saves it', async () => {
    const { getHistoryDir } = await import('../utils.js');
    const { getDataCategories } = await import('../commands/clean.js');
    const history = getDataCategories().find(c => c.name === 'history');
    expect(history?.path).toBe(getHistoryDir());
  });
});

describe('orion scaffold', () => {
  it('only treats a directory with nothing in it as empty', async () => {
    const { isEmptyDirectory } = await import('../commands/scaffold.js');
    const dir = path.join(home, 'project');
    fs.mkdirSync(dir);
    expect(isEmptyDirectory(dir)).toBe(true);
    fs.writeFileSync(path.join(dir, 'package.json'), '{}');
    expect(isEmptyDirectory(dir)).toBe(false);
    expect(isEmptyDirectory(path.join(home, 'missing'))).toBe(false);
  });
});

describe('chat compaction', () => {
  it('keeps recent messages from a user turn and puts the summary first', async () => {
    vi.doMock('../ai-client.js', async (importOriginal) => ({
      ...(await importOriginal<typeof import('../ai-client.js')>()),
      askAI: vi.fn(async (_system: string, _text: string, callbacks: { onComplete?: (t: string) => void }) => {
        callbacks.onComplete?.('SUMMARY');
        return 'SUMMARY';
      }),
    }));
    const { compactHistory } = await import('../commands/chat.js');
    // 21 messages: user, assistant, …, user. Keeping the last 6 would start
    // with an assistant turn.
    const history = Array.from({ length: 21 }, (_, i) => ({
      role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `m${i}`,
    }));
    const compacted = await compactHistory(history);
    expect(compacted[0]).toEqual({ role: 'system', content: 'Previous conversation summary:\nSUMMARY' });
    expect(compacted[1].role).toBe('user');
    expect(compacted.at(-1)?.content).toBe('m20');
  });
});

describe('orion pr', () => {
  it('diffs against the merge base, not the tip of the base branch', async () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'orion-pr-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
    git('init', '-q', '-b', 'main');
    git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'root');
    git('checkout', '-q', '-b', 'feature');
    fs.writeFileSync(path.join(repo, 'f.txt'), 'feature\n');
    git('add', 'f.txt');
    git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', 'feature');
    git('checkout', '-q', 'main');
    fs.writeFileSync(path.join(repo, 'm.txt'), 'main moved on\n');
    git('add', 'm.txt');
    git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '-m', 'main');
    git('checkout', '-q', 'feature');

    const cwd = process.cwd();
    try {
      process.chdir(repo);
      const { getBranchDiffStat } = await import('../commands/pr.js');
      const stat = getBranchDiffStat('main');
      expect(stat).toContain('f.txt');
      expect(stat).not.toContain('m.txt');
    } finally {
      process.chdir(cwd);
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});
