import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

// The real config functions in utils.ts, run against a temporary home
// directory (they resolve ~/.orion when the module loads).

let tmpDir: string;
let configDir: string;
let configFile: string;
let utils: typeof import('../utils.js');
const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, cwd: process.cwd() };

beforeEach(async () => {
  tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orion-config-test-')));
  configDir = path.join(tmpDir, '.orion');
  configFile = path.join(configDir, 'config.json');
  process.env.HOME = tmpDir;
  process.env.USERPROFILE = tmpDir;
  vi.resetModules();
  utils = await import('../utils.js');
});

afterEach(() => {
  process.env.HOME = saved.HOME;
  process.env.USERPROFILE = saved.USERPROFILE;
  process.chdir(saved.cwd);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('ensureConfigDir', () => {
  it('creates ~/.orion if it does not exist, and tolerates it existing', () => {
    expect(fs.existsSync(configDir)).toBe(false);
    utils.ensureConfigDir();
    expect(fs.statSync(configDir).isDirectory()).toBe(true);
    expect(() => utils.ensureConfigDir()).not.toThrow();
  });
});

describe('readConfig', () => {
  it('returns the defaults, without a provider or model, when there is no file', () => {
    const config = utils.readConfig();
    expect(config).toMatchObject({ ollamaHost: 'http://localhost:11434', maxTokens: 4096, temperature: 0.7, theme: 'dark' });
    expect(config.provider).toBeUndefined();
    expect(config.model).toBeUndefined();
  });

  // The defaults have no provider, so code went to whichever cloud key was set.
  it.each([
    ['a syntax error', '{"provider":"ollama","openaiApiKey":"sk-SECRET",}'],
    ['a value that is not an object', '["sk-SECRET"]'],
    ['an empty file', ''],
  ])('refuses a config file with %s, without quoting its contents', (_name, content) => {
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(configFile, content);
    expect(() => utils.readConfig()).toThrow(/config\.json is not valid JSON/);
    try { utils.readConfig(); } catch (err) { expect(String(err)).not.toContain('SECRET'); }
  });

  it('accepts a file saved with a byte order mark (Windows Notepad)', () => {
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(configFile, '\uFEFF{"provider":"openai"}');
    expect(utils.readConfig()).toMatchObject({ provider: 'openai' });
  });

  it('merges a partial config over the defaults', () => {
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(configFile, JSON.stringify({ provider: 'openai', model: 'gpt-4o' }));
    expect(utils.readConfig()).toMatchObject({ provider: 'openai', model: 'gpt-4o', maxTokens: 4096, temperature: 0.7 });
  });

  it('creates the config directory as a side effect', () => {
    utils.readConfig();
    expect(fs.existsSync(configDir)).toBe(true);
  });
});

describe('writeConfig', () => {
  it('writes JSON that readConfig reads back, replacing the previous file', () => {
    utils.writeConfig({ provider: 'ollama', model: 'llama3.2' });
    utils.writeConfig({ provider: 'anthropic', model: 'claude-sonnet-5-5', anthropicApiKey: 'sk-ant-test', maxTokens: 8192, temperature: 0.5 });
    expect(JSON.parse(fs.readFileSync(configFile, 'utf-8'))).toEqual({
      provider: 'anthropic', model: 'claude-sonnet-5-5', anthropicApiKey: 'sk-ant-test', maxTokens: 8192, temperature: 0.5,
    });
    expect(utils.readConfig()).toMatchObject({ provider: 'anthropic', model: 'claude-sonnet-5-5' });
  });

  it('keeps a private copy of an invalid file before replacing it', () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const broken = '{"openaiApiKey":"sk-MINE",}';
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(configFile, broken);

    utils.writeConfig({ provider: 'ollama' });

    vi.restoreAllMocks();
    const [backup] = fs.readdirSync(configDir).filter(f => f.endsWith('.bak'));
    expect(fs.readFileSync(path.join(configDir, backup), 'utf-8')).toBe(broken);
    if (process.platform !== 'win32') {
      expect(fs.statSync(path.join(configDir, backup)).mode & 0o777).toBe(0o600);
    }
    expect(utils.readConfig()).toMatchObject({ provider: 'ollama' });
  });

  it('leaves no temporary file behind', () => {
    utils.writeConfig({ provider: 'openai' });
    expect(fs.readdirSync(configDir)).toEqual(['config.json']);
  });
});

describe('maskApiKey', () => {
  it.each([
    ['sk-ant-api03-abcdefghijklmnop', 'sk-a****mnop'],
    ['12345678', '1234****5678'],
    ['short', '****'],
    ['', '****'],
  ])('masks %j as %j', (key, masked) => {
    expect(utils.maskApiKey(key)).toBe(masked);
  });
});

describe('loadProjectContext', () => {
  it('is empty without context files, and combines global and project context', () => {
    const project = path.join(tmpDir, 'project');
    fs.mkdirSync(path.join(project, '.orion'), { recursive: true });
    process.chdir(project);
    expect(utils.loadProjectContext().trim()).toBe('');

    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, 'global-context.md'), 'GLOBAL RULE');
    fs.writeFileSync(path.join(project, '.orion', 'context.md'), 'PROJECT RULE');
    const context = utils.loadProjectContext();
    expect(context).toContain('GLOBAL RULE');
    expect(context).toContain('PROJECT RULE');
    expect(context.indexOf('GLOBAL RULE')).toBeLessThan(context.indexOf('PROJECT RULE'));
  });
});

describe('validateModelName', () => {
  it('rejects an empty or blank name', () => {
    expect(utils.validateModelName('').valid).toBe(false);
    expect(utils.validateModelName('   ').valid).toBe(false);
  });

  it.each([
    ['claude-opus-5-5', 'anthropic'],
    ['claude-fable-5-2', 'anthropic'],
    ['gpt-4o', 'openai'],
    ['llama3.2', 'ollama'],
  ])('knows %s for %s', (model, provider) => {
    expect(utils.validateModelName(model, provider)).toEqual({ valid: true });
  });

  it('accepts an unknown model with a note when the provider is set, and anything without one', () => {
    const result = utils.validateModelName('my-finetune', 'openai');
    expect(result.valid).toBe(true);
    expect(result.suggestion).toMatch(/not a recognized openai model/);
    expect(utils.validateModelName('anything')).toEqual({ valid: true });
  });
});
