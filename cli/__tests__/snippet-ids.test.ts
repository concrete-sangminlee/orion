/**
 * Snippet ids name the files in ~/.orion/snippets. Names in non-Latin scripts
 * must get distinct ids, and saving must never silently replace a different
 * snippet that happens to map to the same id.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

type SnippetModule = typeof import('../commands/snippet.js');

let home: string;
let project: string;
let savedHome: string | undefined;
let savedUserProfile: string | undefined;
let savedCwd: string;
let snippet: SnippetModule;

beforeAll(async () => {
  savedHome = process.env.HOME;
  savedUserProfile = process.env.USERPROFILE;
  savedCwd = process.cwd();
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orion-snippet-home-')));
  project = fs.mkdtempSync(path.join(os.tmpdir(), 'orion-snippet-proj-'));
  // The snippet store lives under the home directory, resolved when the module loads.
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.chdir(project);
  snippet = await import('../commands/snippet.js');
});

afterAll(() => {
  process.chdir(savedCwd);
  process.env.HOME = savedHome;
  if (savedUserProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = savedUserProfile;
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(project, { recursive: true, force: true });
});

afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

const storeFile = (id: string) => path.join(home, '.orion', 'snippets', `${id}.json`);

describe('nameToId', () => {
  it('keeps letters and digits of any script, so different non-Latin names differ', () => {
    expect(snippet.nameToId('Auth Middleware!')).toBe('auth-middleware');
    expect(snippet.nameToId('인증 미들웨어')).toBe('인증-미들웨어');
    expect(snippet.nameToId('認証 ミドルウェア')).toBe('認証-ミドルウェア');
    expect(snippet.nameToId('인증 미들웨어')).not.toBe(snippet.nameToId('로그인 처리'));
  });

  it('falls back to a stable short hash when nothing is left', () => {
    const a = snippet.nameToId('🔥🔥');
    const b = snippet.nameToId('✨✨');
    expect(a).toMatch(/^snippet-[0-9a-f]{8}$/);
    expect(a).toBe(snippet.nameToId('🔥🔥'));
    expect(a).not.toBe(b);
  });
});

describe('snippet save', () => {
  it('saves two non-Latin names as two snippets', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    fs.writeFileSync('a.ts', 'export const a = 1;\n');
    fs.writeFileSync('b.ts', 'export const b = 2;\n');

    await snippet.snippetCommand('save', '인증 미들웨어', { file: 'a.ts' });
    await snippet.snippetCommand('save', '로그인 처리', { file: 'b.ts' });

    expect(JSON.parse(fs.readFileSync(storeFile('인증-미들웨어'), 'utf-8')).code).toContain('const a');
    expect(JSON.parse(fs.readFileSync(storeFile('로그인-처리'), 'utf-8')).code).toContain('const b');
  });

  it('refuses to overwrite a different snippet whose name maps to the same id', async () => {
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { logs.push(args.join(' ')); });
    fs.writeFileSync('first.ts', 'FIRST\n');
    fs.writeFileSync('second.ts', 'SECOND\n');

    await snippet.snippetCommand('save', 'Auth Middleware', { file: 'first.ts' });
    await snippet.snippetCommand('save', 'auth-middleware!', { file: 'second.ts' });

    const stored = JSON.parse(fs.readFileSync(storeFile('auth-middleware'), 'utf-8'));
    expect(stored.name).toBe('Auth Middleware');
    expect(stored.code).toBe('FIRST\n');
    expect(process.exitCode).toBe(1);
    expect(logs.join('\n')).toContain('A different snippet already uses this id');
  });

  it('still lets the same name be saved again (an update)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    fs.writeFileSync('v1.ts', 'V1\n');
    fs.writeFileSync('v2.ts', 'V2\n');

    await snippet.snippetCommand('save', 'Retry Helper', { file: 'v1.ts' });
    await snippet.snippetCommand('save', 'Retry Helper', { file: 'v2.ts' });

    expect(JSON.parse(fs.readFileSync(storeFile('retry-helper'), 'utf-8')).code).toBe('V2\n');
    expect(process.exitCode).toBeUndefined();
  });
});
