/**
 * Regression tests for CLI commands that wrote files under --dry-run, hung on
 * a confirmation under --yes, overwrote files without a backup, exited 0 on
 * errors, or committed more than the file they edited.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { commitWithMessage, gitAutoCommit } from '../utils.js';
import { getBackupsDir, createBackup, listBackups } from '../backup.js';
import { prependChangelogSection } from '../commands/changelog.js';

const CLI = path.resolve(__dirname, '../../dist-cli/index.mjs');

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf-8',
  }).trim();
}

function makeTmp(prefix: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

// ─── Unit tests ─────────────────────────────────────────────────────────────

describe('gitAutoCommit', () => {
  let repo: string;
  let savedCwd: string;
  const savedEnv = { ...process.env };

  beforeEach(() => {
    savedCwd = process.cwd();
    repo = makeTmp('orion-autocommit-');
    git(repo, 'init', '-q');
    fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n');
    git(repo, 'add', 'base.txt');
    git(repo, 'commit', '-q', '-m', 'init');
    process.env.GIT_AUTHOR_NAME = 't';
    process.env.GIT_AUTHOR_EMAIL = 't@example.com';
    process.env.GIT_COMMITTER_NAME = 't';
    process.env.GIT_COMMITTER_EMAIL = 't@example.com';
    process.chdir(repo);
  });

  afterEach(() => {
    process.chdir(savedCwd);
    process.env = { ...savedEnv };
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('commits only the edited file and leaves other staged changes staged', () => {
    fs.writeFileSync(path.join(repo, 'other.txt'), 'staged by the user\n');
    git(repo, 'add', 'other.txt');
    fs.writeFileSync(path.join(repo, 'edited.txt'), 'edited by orion\n');

    gitAutoCommit(path.join(repo, 'edited.txt'), 'edit edited.txt');

    expect(git(repo, 'show', '--name-only', '--format=%s', 'HEAD').split('\n').filter(Boolean))
      .toEqual(['ai(orion): edit edited.txt', 'edited.txt']);
    expect(git(repo, 'diff', '--cached', '--name-only')).toBe('other.txt');
  });

  it('commitWithMessage without paths still commits everything staged', () => {
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    fs.writeFileSync(path.join(repo, 'b.txt'), 'b\n');
    git(repo, 'add', 'a.txt', 'b.txt');
    commitWithMessage('both');
    expect(git(repo, 'diff', '--cached', '--name-only')).toBe('');
    expect(git(repo, 'show', '--name-only', '--format=', 'HEAD').split('\n').filter(Boolean).sort()).toEqual(['a.txt', 'b.txt']);
  });
});

describe('backups directory', () => {
  let repo: string;
  let savedCwd: string;

  beforeEach(() => {
    savedCwd = process.cwd();
    // Real path: git prints the long form of a Windows 8.3 temp path (RUNNER~1).
    repo = fs.realpathSync.native(makeTmp('orion-backupdir-'));
    git(repo, 'init', '-q');
    fs.mkdirSync(path.join(repo, 'src', 'deep'), { recursive: true });
  });

  afterEach(() => {
    process.chdir(savedCwd);
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('lives at the git project root, so backups are found from a subdirectory', () => {
    const file = path.join(repo, 'src', 'deep', 'x.ts');
    fs.writeFileSync(file, 'x\n');
    process.chdir(path.join(repo, 'src', 'deep'));
    expect(getBackupsDir()).toBe(path.join(repo, '.orion', 'backups'));
    createBackup(file);
    process.chdir(path.join(repo, 'src'));
    expect(listBackups(file)).toHaveLength(1);
  });

  it('is not created by listing backups', () => {
    process.chdir(path.join(repo, 'src'));
    expect(listBackups()).toEqual([]);
    expect(getBackupsDir()).toBe(path.join(repo, '.orion', 'backups'));
    expect(fs.existsSync(path.join(repo, '.orion'))).toBe(false);
  });
});

describe('prependChangelogSection', () => {
  it('keeps the title and the old entries, with the new section first', () => {
    const merged = prependChangelogSection('# Changelog\n\n## 1.0\n- old entry\n', '## 2.0\n- new entry\n');
    expect(merged).toBe('# Changelog\n\n## 2.0\n- new entry\n\n## 1.0\n- old entry\n');
  });

  it('prepends at the top when there is no title', () => {
    expect(prependChangelogSection('## 1.0\n- old\n', '## 2.0\n- new')).toBe('## 2.0\n- new\n\n## 1.0\n- old\n');
  });
});

// ─── Built CLI ──────────────────────────────────────────────────────────────

describe.runIf(fs.existsSync(CLI))('built CLI', () => {
  let home: string;
  let work: string;

  function orion(args: string[], cwd = work) {
    const result = spawnSync(process.execPath, [CLI, ...args], {
      cwd,
      encoding: 'utf8',
      timeout: 30_000,
      input: '',
      env: {
        ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1', CI: '1', ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '',
        GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com',
      },
    });
    return { code: result.status, output: `${result.stdout}${result.stderr}` };
  }

  beforeAll(() => {
    home = makeTmp('orion-write-safety-home-');
  });

  afterAll(() => {
    fs.rmSync(home, { recursive: true, force: true });
  });

  beforeEach(() => {
    work = makeTmp('orion-write-safety-');
    git(work, 'init', '-q');
  });

  afterEach(() => {
    fs.rmSync(work, { recursive: true, force: true });
  });

  describe('--dry-run writes nothing', () => {
    it('env template', () => {
      fs.writeFileSync(path.join(work, '.env'), 'API_KEY=secret\n');
      fs.writeFileSync(path.join(work, '.env.example'), 'KEEP=\n');
      const { code, output } = orion(['--dry-run', 'env', 'template']);
      expect(code).toBe(0);
      expect(output).toContain('Dry run');
      expect(fs.readFileSync(path.join(work, '.env.example'), 'utf-8')).toBe('KEEP=\n');
      expect(fs.existsSync(path.join(work, '.orion'))).toBe(false);
    });

    it('map --output', () => {
      fs.writeFileSync(path.join(work, 'a.ts'), 'export const a = 1;\n');
      const { code } = orion(['--dry-run', 'map', '--output', 'map.md']);
      expect(code).toBe(0);
      expect(fs.existsSync(path.join(work, 'map.md'))).toBe(false);
    });

    it('csv --convert', () => {
      fs.writeFileSync(path.join(work, 'data.csv'), 'a,b\n1,2\n');
      const { code } = orion(['--dry-run', 'csv', 'data.csv', '--convert', 'json']);
      expect(code).toBe(0);
      expect(fs.existsSync(path.join(work, 'data.json'))).toBe(false);
    });

    it('hooks install', () => {
      const { code } = orion(['--dry-run', 'hooks', 'install']);
      expect(code).toBe(0);
      expect(fs.existsSync(path.join(work, '.git', 'hooks', 'pre-commit'))).toBe(false);
    });

    it('learn --auto', () => {
      const { code } = orion(['--dry-run', 'learn', '--auto']);
      expect(code).toBe(0);
      expect(fs.existsSync(path.join(work, '.orion'))).toBe(false);
    });
  });

  it('env template backs up an existing .env.example before overwriting it', () => {
    fs.writeFileSync(path.join(work, '.env'), 'API_KEY=secret\n');
    fs.writeFileSync(path.join(work, '.env.example'), 'KEEP=\n');
    const { code } = orion(['env', 'template']);
    expect(code).toBe(0);
    expect(fs.readFileSync(path.join(work, '.env.example'), 'utf-8')).toContain('API_KEY=');
    const backups = fs.readdirSync(path.join(work, '.orion', 'backups')).filter((f) => f.endsWith('.bak'));
    expect(backups).toHaveLength(1);
    expect(fs.readFileSync(path.join(work, '.orion', 'backups', backups[0]), 'utf-8')).toBe('KEEP=\n');
  });

  it('hooks install writes to core.hooksPath', () => {
    git(work, 'config', 'core.hooksPath', 'custom-hooks');
    const { code } = orion(['hooks', 'install', '--hook', 'pre-commit']);
    expect(code).toBe(0);
    expect(fs.existsSync(path.join(work, 'custom-hooks', 'pre-commit'))).toBe(true);
    expect(fs.existsSync(path.join(work, '.git', 'hooks', 'pre-commit'))).toBe(false);
  });

  describe('--yes skips confirmations', () => {
    it('metrics --reset', () => {
      fs.mkdirSync(path.join(home, '.orion'), { recursive: true });
      fs.writeFileSync(path.join(home, '.orion', 'metrics.json'), JSON.stringify({ sessionsCount: 3, commandsRun: { ask: 5 } }));
      const { code, output } = orion(['--yes', 'metrics', '--reset']);
      expect(code).toBe(0);
      expect(output).toContain('reset');
      expect(JSON.parse(fs.readFileSync(path.join(home, '.orion', 'metrics.json'), 'utf-8')).sessionsCount).toBe(0);
    });

    it('session delete', () => {
      fs.mkdirSync(path.join(home, '.orion', 'sessions'), { recursive: true });
      const file = path.join(home, '.orion', 'sessions', 'gone.json');
      fs.writeFileSync(file, JSON.stringify({ name: 'gone', messages: [] }));
      const { code } = orion(['--yes', 'session', 'delete', 'gone']);
      expect(code).toBe(0);
      expect(fs.existsSync(file)).toBe(false);
    });

    it('profile delete', () => {
      fs.mkdirSync(path.join(home, '.orion', 'profiles'), { recursive: true });
      const file = path.join(home, '.orion', 'profiles', 'gone.json');
      fs.writeFileSync(file, JSON.stringify({ name: 'gone', config: {} }));
      const { code } = orion(['--yes', 'profile', 'delete', 'gone']);
      expect(code).toBe(0);
      expect(fs.existsSync(file)).toBe(false);
    });

    it('edit fails instead of hanging when no instruction is given', () => {
      fs.writeFileSync(path.join(work, 'a.ts'), 'export const a = 1;\n');
      const { code, output } = orion(['--yes', 'edit', 'a.ts']);
      expect(code).toBe(1);
      expect(output).toContain('--instruction');
    });
  });

  it.each([
    [['context', 'add', 'missing.ts']],
    [['context', 'remove', 'missing.ts']],
    [['context', 'bogus']],
    [['config-export', '--import', 'missing.json']],
    [['snippet', 'use', 'nope']],
    [['alias', 'remove', 'nope']],
    [['cron', '--next', 'not a cron']],
    [['regex', '--test', '/(/', 'abc']],
    [['examples', 'bogus']],
    [['blame', 'untracked.ts']],
    [['undo']],
    [['boilerplate', 'bogus']],
    [['config-export', '--import', 'bad.json']],
    [['config-export', '--import', 'null.json']],
  ])('exits 1 on error: orion %j', (args) => {
    fs.writeFileSync(path.join(work, 'untracked.ts'), 'x\n');
    fs.writeFileSync(path.join(work, 'bad.json'), '{ not json');
    fs.writeFileSync(path.join(work, 'null.json'), 'null');
    expect(orion(args).code).toBe(1);
  });

  it.each([['diff'], ['pr']])('%s in a repository without commits explains instead of printing a git error', (cmd) => {
    const { code, output } = orion([cmd]);
    expect(code).toBe(1);
    expect(output).toContain('no commits yet');
    expect(output).not.toContain('ambiguous argument');
  });
});
