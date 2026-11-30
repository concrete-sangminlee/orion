/**
 * `orion commit --dry-run` must never create a commit, whichever menu choice
 * the user makes, including "Edit the message".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const mocks = vi.hoisted(() => ({ askAI: vi.fn(), prompt: vi.fn() }));

vi.mock('inquirer', () => ({ default: { prompt: mocks.prompt } }));
vi.mock('../ai-client.js', () => ({ askAI: mocks.askAI }));

import { commitCommand } from '../commands/commit.js';
import { setPipelineOptions } from '../pipeline.js';

let tmp: string;
let savedCwd: string;

const git = (...args: string[]) => execFileSync('git', args, { cwd: tmp, encoding: 'utf-8' }).trim();
const commitCount = () => Number(git('rev-list', '--all', '--count'));

beforeEach(() => {
  savedCwd = process.cwd();
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orion-commit-')));
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  git('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(tmp, 'a.txt'), 'hello\n');
  git('add', 'a.txt');
  process.chdir(tmp);

  mocks.askAI.mockReset().mockImplementation(async (_sys, _user, callbacks) => {
    callbacks.onComplete?.('feat: add a.txt');
    return 'feat: add a.txt';
  });
  mocks.prompt.mockReset();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});

afterEach(() => {
  process.chdir(savedCwd);
  setPipelineOptions({ yes: false, dryRun: false, json: false, quiet: false });
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('commitCommand --dry-run', () => {
  it('does not commit after "Edit the message"', async () => {
    setPipelineOptions({ yes: false, dryRun: true, json: false, quiet: false });
    mocks.prompt
      .mockResolvedValueOnce({ action: 'edit' })
      .mockResolvedValueOnce({ editedMessage: 'fix: edited message' });

    await commitCommand();

    expect(mocks.prompt).toHaveBeenCalledTimes(2);
    expect(commitCount()).toBe(0);
  });

  it('does not commit when "Commit with this message" is chosen', async () => {
    setPipelineOptions({ yes: false, dryRun: true, json: false, quiet: false });
    mocks.prompt.mockResolvedValueOnce({ action: 'commit' });

    await commitCommand();

    expect(commitCount()).toBe(0);
  });

  it('still commits the edited message without --dry-run', async () => {
    setPipelineOptions({ yes: false, dryRun: false, json: false, quiet: false });
    mocks.prompt
      .mockResolvedValueOnce({ action: 'edit' })
      .mockResolvedValueOnce({ editedMessage: 'fix: edited message' });

    await commitCommand();

    expect(commitCount()).toBe(1);
    expect(git('log', '-1', '--format=%s')).toBe('fix: edited message');
  });
});
