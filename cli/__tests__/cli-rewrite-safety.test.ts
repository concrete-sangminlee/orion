/**
 * Regression tests for commands that rewrite files: --dry-run honoured by
 * `format`, formatter arguments never passed through a shell, formatter
 * failures reported as failures, existing files backed up before `migrate`
 * and `generate` replace them, `fix --auto` not committing failing code,
 * `refactor --rename` refusing instead of silently renaming part of a
 * codebase, binary / non-UTF-8 files refused, and AI replies keeping the
 * file's indentation and final newline.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const mocks = vi.hoisted(() => ({ replies: [] as string[], askAI: vi.fn(), prompt: vi.fn() }));

vi.mock('inquirer', () => ({ default: { prompt: mocks.prompt } }));
vi.mock('../ai-client.js', () => ({ askAI: mocks.askAI }));
vi.mock('../stdin.js', () => ({ readStdin: async () => null }));
vi.mock('../utils.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils.js')>()),
  loadProjectContext: () => '',
}));

import {
  cleanAIFileOutput,
  commitWithMessage,
  decodeUtf8Strict,
  readFileContent,
} from '../utils.js';
import { formatCommand, FORMATTERS, nativeFormat, resolveInvocation } from '../commands/format.js';
import { migrateCommand } from '../commands/migrate.js';
import { generateCommand } from '../commands/generate.js';
import { fixCommand } from '../commands/fix.js';
import { collectSourceFiles, findFilesContaining, refactorCommand, MAX_RENAME_FILES } from '../commands/refactor.js';
import { listBackups } from '../backup.js';
import { setPipelineOptions } from '../pipeline.js';

let tmp: string;
let savedCwd: string;
const savedEnv = { ...process.env };

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf-8' }).trim();
}

beforeEach(() => {
  savedCwd = process.cwd();
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orion-rewrite-')));
  process.chdir(tmp);
  process.env.GIT_AUTHOR_NAME = 't';
  process.env.GIT_AUTHOR_EMAIL = 't@example.com';
  process.env.GIT_COMMITTER_NAME = 't';
  process.env.GIT_COMMITTER_EMAIL = 't@example.com';

  mocks.replies = [];
  mocks.askAI.mockReset().mockImplementation(async (_sys, _user, callbacks) => {
    const reply = mocks.replies.shift() ?? '';
    callbacks?.onComplete?.(reply);
    return reply;
  });
  mocks.prompt.mockReset();
  setPipelineOptions({ yes: true, dryRun: false, json: false, quiet: true });
  vi.spyOn(process, 'exit').mockImplementation(((code: number) => {
    throw new Error(`exit ${code}`);
  }) as never);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});

afterEach(() => {
  process.chdir(savedCwd);
  process.env = { ...savedEnv };
  process.exitCode = undefined;
  setPipelineOptions({ yes: false, dryRun: false, quiet: false, json: false });
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

// ─── AI reply cleanup ───────────────────────────────────────────────────────

describe('cleanAIFileOutput', () => {
  it('keeps the indentation of line 1 and restores the final newline', () => {
    expect(cleanAIFileOutput('\n    indented();\n  done();\n\n', 'x\n')).toBe('    indented();\n  done();\n');
  });

  it('strips a code fence and the blank lines around it', () => {
    expect(cleanAIFileOutput('\n```ts\n  const a = 1;\n```\n', 'old\n')).toBe('  const a = 1;\n');
  });

  it('adds no newline when the original had none', () => {
    expect(cleanAIFileOutput('const a = 1;\n', 'const a = 0;')).toBe('const a = 1;');
  });

  it('restores a CRLF final line ending and a UTF-8 BOM', () => {
    expect(cleanAIFileOutput('a\r\nb\r\n', '﻿a\r\nc\r\n')).toBe('﻿a\r\nb\r\n');
  });

  it('ends a new file with a newline', () => {
    expect(cleanAIFileOutput('export {};', null)).toBe('export {};\n');
  });

  it('returns an empty string for a reply with no code', () => {
    expect(cleanAIFileOutput('```js\n```', 'x\n')).toBe('');
    expect(cleanAIFileOutput('  \n\n', null)).toBe('');
  });
});

// ─── Strict reads ───────────────────────────────────────────────────────────

describe('decodeUtf8Strict / readFileContent strict', () => {
  it('refuses a file that contains NUL bytes', () => {
    expect(() => decodeUtf8Strict(Buffer.from([0x61, 0x00, 0x62]), 'bin.dat')).toThrow(/binary/);
  });

  it('refuses a file that is not valid UTF-8', () => {
    const latin1 = Buffer.from('caf\xe9\n', 'latin1');
    fs.writeFileSync(path.join(tmp, 'latin1.ts'), latin1);
    expect(() => readFileContent('latin1.ts', { strict: true })).toThrow(/not valid UTF-8/);
    // Read-only callers still get a lossy decode.
    expect(readFileContent('latin1.ts').content).toContain('caf');
  });

  it('keeps a UTF-8 BOM', () => {
    fs.writeFileSync(path.join(tmp, 'bom.ts'), '﻿const a = 1;\n');
    expect(readFileContent('bom.ts', { strict: true }).content).toBe('﻿const a = 1;\n');
  });
});

// ─── git commit message ─────────────────────────────────────────────────────

describe('commitWithMessage', () => {
  it('passes the message on stdin, verbatim', () => {
    git(tmp, 'init', '-q');
    fs.writeFileSync(path.join(tmp, 'a.txt'), 'a\n');
    git(tmp, 'add', 'a.txt');
    commitWithMessage('subject with $(touch pwned) and "quotes"\n\nbody line');
    expect(git(tmp, 'log', '-1', '--format=%B')).toBe('subject with $(touch pwned) and "quotes"\n\nbody line');
    expect(fs.existsSync(path.join(tmp, 'pwned'))).toBe(false);
  });
});

// ─── format ─────────────────────────────────────────────────────────────────

/**
 * Installs a fake `prettier` in tmp/node_modules: it records its argv and
 * exits with the code in tmp/exitcode (0 by default).
 */
function installFakePrettier(): string {
  const log = path.join(tmp, 'prettier-args.log');
  const pkgDir = path.join(tmp, 'node_modules', 'prettier');
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: 'prettier', bin: './bin.cjs' }));
  fs.writeFileSync(path.join(pkgDir, 'bin.cjs'), [
    "const fs = require('fs');",
    `fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n');`,
    `const codeFile = ${JSON.stringify(path.join(tmp, 'exitcode'))};`,
    "const code = fs.existsSync(codeFile) ? Number(fs.readFileSync(codeFile, 'utf-8')) : 0;",
    "if (code) console.error('[error] fake prettier failed');",
    'process.exit(code);',
  ].join('\n'));
  fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ devDependencies: { prettier: '*' } }));
  return log;
}

function loggedArgs(log: string): string[][] {
  return fs.readFileSync(log, 'utf-8').trim().split('\n').map(line => JSON.parse(line));
}

describe('format: native formatter', () => {
  const prettier = () => ({ formatter: FORMATTERS.find(f => f.name === 'prettier')! });

  it('passes the target as one argument, without a shell', () => {
    const log = installFakePrettier();
    const target = path.join(tmp, '$(touch pwned)-$postId.ts');
    fs.writeFileSync(target, 'x\n');

    const { file, args } = resolveInvocation(prettier().formatter.formatCommand(target), tmp);
    expect(file).toBe(process.execPath);
    expect(args.at(-1)).toBe(target);

    expect(nativeFormat(target, prettier(), false, tmp).success).toBe(true);
    expect(loggedArgs(log)).toEqual([['--write', target]]);
    expect(fs.existsSync(path.join(tmp, 'pwned'))).toBe(false);
  });

  it('reports a formatter that exits non-zero as a failure', () => {
    installFakePrettier();
    fs.writeFileSync(path.join(tmp, 'exitcode'), '2');
    const result = nativeFormat(path.join(tmp, 'a.ts'), prettier(), false, tmp);
    expect(result.success).toBe(false);
    expect(result.output).toContain('fake prettier failed');
  });

  it('tells "needs formatting" (exit 1) apart from a tool failure (exit 2) in check mode', () => {
    installFakePrettier();
    fs.writeFileSync(path.join(tmp, 'exitcode'), '1');
    expect(nativeFormat('a.ts', prettier(), true, tmp)).toMatchObject({ success: true, needsFormatting: true });
    fs.writeFileSync(path.join(tmp, 'exitcode'), '2');
    expect(nativeFormat('a.ts', prettier(), true, tmp)).toMatchObject({ success: false, needsFormatting: false });
  });

  it('a failing formatter makes `orion format` exit 1', async () => {
    installFakePrettier();
    fs.writeFileSync(path.join(tmp, 'a.ts'), 'x\n');
    fs.writeFileSync(path.join(tmp, 'exitcode'), '2');
    await formatCommand('a.ts');
    expect(process.exitCode).toBe(1);
    expect(mocks.askAI).not.toHaveBeenCalled();
  });

  it('--dry-run runs the check instead of --write', async () => {
    const log = installFakePrettier();
    fs.writeFileSync(path.join(tmp, 'a.ts'), 'x\n');
    setPipelineOptions({ dryRun: true });
    await formatCommand('a.ts');
    const calls = loggedArgs(log);
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe('--check');
    expect(process.exitCode).toBeUndefined();
  });
});

describe('format: AI over a directory', () => {
  beforeEach(() => {
    fs.mkdirSync(path.join(tmp, 'src'));
    fs.writeFileSync(path.join(tmp, 'src', 'a.rb'), 'def a\n1\nend\n');
    fs.writeFileSync(path.join(tmp, 'src', 'b.rb'), 'def b\n2\nend\n');
  });

  it('asks before sending and rewriting the files, and stops on "no"', async () => {
    setPipelineOptions({ yes: false });
    mocks.prompt.mockResolvedValueOnce({ proceed: false });
    await formatCommand('src');
    expect(mocks.prompt).toHaveBeenCalledTimes(1);
    expect(mocks.askAI).not.toHaveBeenCalled();
    expect(fs.readFileSync(path.join(tmp, 'src', 'a.rb'), 'utf-8')).toBe('def a\n1\nend\n');
  });

  it('--dry-run writes nothing', async () => {
    setPipelineOptions({ dryRun: true });
    mocks.replies = ['def x\n  1\nend', 'def y\n  2\nend'];
    await formatCommand('src');
    expect(mocks.askAI).toHaveBeenCalledTimes(2);
    expect(fs.readFileSync(path.join(tmp, 'src', 'a.rb'), 'utf-8')).toBe('def a\n1\nend\n');
    expect(fs.readFileSync(path.join(tmp, 'src', 'b.rb'), 'utf-8')).toBe('def b\n2\nend\n');
  });

  it('writes the formatted files, keeping their final newline', async () => {
    mocks.replies = ['def a\n  1\nend', 'def b\n  2\nend'];
    await formatCommand('src');
    const written = [
      fs.readFileSync(path.join(tmp, 'src', 'a.rb'), 'utf-8'),
      fs.readFileSync(path.join(tmp, 'src', 'b.rb'), 'utf-8'),
    ].sort();
    expect(written).toEqual(['def a\n  1\nend\n', 'def b\n  2\nend\n']);
  });
});

// ─── migrate ────────────────────────────────────────────────────────────────

describe('migrate onto an existing different file', () => {
  beforeEach(() => {
    fs.writeFileSync(path.join(tmp, 'index.js'), 'module.exports = 1;\n');
    fs.writeFileSync(path.join(tmp, 'index.ts'), 'export const handWritten = true;\n');
  });

  it('refuses under --yes without --force, before asking the AI', async () => {
    await migrateCommand('index.js', { to: 'typescript' });
    expect(process.exitCode).toBe(1);
    expect(mocks.askAI).not.toHaveBeenCalled();
    expect(fs.readFileSync(path.join(tmp, 'index.ts'), 'utf-8')).toBe('export const handWritten = true;\n');
  });

  it('with --force, backs up the existing file before replacing it', async () => {
    mocks.replies = ['---MIGRATED---\nexport default 1;'];
    await migrateCommand('index.js', { to: 'typescript', force: true });
    expect(fs.readFileSync(path.join(tmp, 'index.ts'), 'utf-8')).toBe('export default 1;\n');
    const backups = listBackups(path.join(tmp, 'index.ts'));
    expect(backups).toHaveLength(1);
    expect(fs.readFileSync(backups[0].path, 'utf-8')).toBe('export const handWritten = true;\n');
  });
});

// ─── generate ───────────────────────────────────────────────────────────────

describe('generate', () => {
  const generated = () => path.join(tmp, 'src', 'components', 'Button.jsx');

  it('asks for a complete reply and never writes an empty one', async () => {
    mocks.replies = ['```jsx\n```'];
    await expect(generateCommand('component', 'Button')).rejects.toThrow('exit 1');
    expect(mocks.askAI.mock.calls[0][3]).toEqual({ requireComplete: true });
    expect(fs.existsSync(generated())).toBe(false);
  });

  it('does not overwrite an existing file under --yes alone', async () => {
    fs.mkdirSync(path.dirname(generated()), { recursive: true });
    fs.writeFileSync(generated(), 'mine\n');
    await generateCommand('component', 'Button');
    expect(process.exitCode).toBe(1);
    expect(mocks.askAI).not.toHaveBeenCalled();
    expect(fs.readFileSync(generated(), 'utf-8')).toBe('mine\n');
  });

  it('with --force, backs up the existing file first', async () => {
    fs.mkdirSync(path.dirname(generated()), { recursive: true });
    fs.writeFileSync(generated(), 'mine\n');
    mocks.replies = ['export default function Button() {}'];
    await generateCommand('component', 'Button', { force: true });
    expect(fs.readFileSync(generated(), 'utf-8')).toBe('export default function Button() {}\n');
    const backups = listBackups(generated());
    expect(backups).toHaveLength(1);
    expect(fs.readFileSync(backups[0].path, 'utf-8')).toBe('mine\n');
  });
});

// ─── fix --auto ─────────────────────────────────────────────────────────────

describe('fix --auto with tests still failing', () => {
  it('exits 1 and does not auto-commit under --yes', async () => {
    git(tmp, 'init', '-q');
    fs.writeFileSync(path.join(tmp, 'a.js'), 'const a = 1\n');
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ scripts: { test: 'exit 1' } }));
    git(tmp, 'add', '.');
    git(tmp, 'commit', '-q', '-m', 'init');
    mocks.replies = ['[ERROR] missing semicolon\n---FIX---\nconst a = 1;'];

    await fixCommand('a.js', { auto: true, maxIterations: 1 });

    expect(fs.readFileSync(path.join(tmp, 'a.js'), 'utf-8')).toBe('const a = 1;\n');
    expect(process.exitCode).toBe(1);
    expect(git(tmp, 'rev-list', '--count', 'HEAD')).toBe('1');
  });

  it('refuses a binary file', async () => {
    fs.writeFileSync(path.join(tmp, 'a.js'), Buffer.from([0x61, 0x00, 0x62]));
    await expect(fixCommand('a.js', {})).rejects.toThrow('exit 1');
    expect(mocks.askAI).not.toHaveBeenCalled();
  });
});

// ─── refactor --rename ──────────────────────────────────────────────────────

describe('refactor --rename limits', () => {
  it('reports a scan that stopped at its limit', () => {
    fs.mkdirSync(path.join(tmp, 'src'));
    for (const n of [1, 2, 3]) fs.writeFileSync(path.join(tmp, 'src', `f${n}.ts`), 'oldName\n');
    expect(collectSourceFiles(path.join(tmp, 'src'), 3).truncated).toBe(false);
    expect(collectSourceFiles(path.join(tmp, 'src'), 2).truncated).toBe(true);
    expect(findFilesContaining(path.join(tmp, 'src'), 'oldName', 2).scanTruncated).toBe(true);
  });

  it('refuses instead of renaming only some of the files', async () => {
    fs.mkdirSync(path.join(tmp, 'src'));
    for (let n = 0; n <= MAX_RENAME_FILES; n++) {
      fs.writeFileSync(path.join(tmp, 'src', `f${n}.ts`), 'export const oldName = 1;\n');
    }
    expect(findFilesContaining(path.join(tmp, 'src'), 'oldName').matches).toHaveLength(MAX_RENAME_FILES + 1);

    await refactorCommand('src', { rename: ['oldName', 'newName'] });

    expect(process.exitCode).toBe(1);
    expect(mocks.askAI).not.toHaveBeenCalled();
  });
});
