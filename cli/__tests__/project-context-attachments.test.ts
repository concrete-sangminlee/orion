/**
 * `orion learn` writes .orion/patterns.md and `orion context add` lists files in
 * .orion/context-files.json. Both promise the AI will see them, so
 * loadProjectContext (what every AI command sends) must include them, without
 * ever reading outside the project or sending an unbounded amount of text.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { loadProjectContext } from '../utils.js';

let tmp: string;
let project: string;
let savedCwd: string;

function write(rel: string, content: string | Buffer): void {
  const file = path.join(project, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function listContextFiles(files: string[]): void {
  write('.orion/context-files.json', JSON.stringify({ files, addedAt: {} }));
}

beforeEach(() => {
  savedCwd = process.cwd();
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orion-ctx-')));
  project = path.join(tmp, 'project');
  fs.mkdirSync(project);
  process.chdir(project);
});

afterEach(() => {
  process.chdir(savedCwd);
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('loadProjectContext attachments', () => {
  it('includes .orion/patterns.md and files from .orion/context-files.json', () => {
    write('.orion/patterns.md', '# Project Patterns\nUse barrel exports.');
    write('src/api.ts', 'export const API_MARKER = 1;\n');
    listContextFiles(['src/api.ts', 'src/missing.ts']);

    const ctx = loadProjectContext();

    expect(ctx).toContain('Use barrel exports.');
    expect(ctx).toContain('export const API_MARKER = 1;');
    expect(ctx).toContain('src/api.ts');
    expect(ctx).not.toContain('missing.ts');
  });

  it('leaves them out when asked to, so `orion context` can count them separately', () => {
    write('.orion/patterns.md', 'PATTERN_MARKER');
    write('a.ts', 'FILE_MARKER');
    listContextFiles(['a.ts']);

    const ctx = loadProjectContext(undefined, { attachments: false });

    expect(ctx).not.toContain('PATTERN_MARKER');
    expect(ctx).not.toContain('FILE_MARKER');
  });

  it('never reads outside the project: `..` paths, absolute paths and outward symlinks are skipped', () => {
    fs.writeFileSync(path.join(tmp, 'secret.txt'), 'OUTSIDE_SECRET');
    write('inside.ts', 'INSIDE_OK');
    fs.symlinkSync(path.join(tmp, 'secret.txt'), path.join(project, 'link.txt'));
    listContextFiles(['../secret.txt', path.join(tmp, 'secret.txt'), 'link.txt', 'inside.ts']);

    const ctx = loadProjectContext();

    expect(ctx).toContain('INSIDE_OK');
    expect(ctx).not.toContain('OUTSIDE_SECRET');
  });

  it('caps each file and the total so a huge file cannot blow up the prompt', () => {
    write('huge.txt', 'x'.repeat(5 * 1024 * 1024));
    for (let i = 0; i < 10; i++) write(`big${i}.txt`, `${i}`.repeat(100 * 1024));
    listContextFiles(['huge.txt', ...Array.from({ length: 10 }, (_, i) => `big${i}.txt`)]);

    const ctx = loadProjectContext();

    expect(ctx).toContain('truncated');
    expect(ctx.length).toBeLessThan(200 * 1024);
  });
});
