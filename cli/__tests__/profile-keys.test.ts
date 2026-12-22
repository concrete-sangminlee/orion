/**
 * An API key in a stored profile may be the only copy the user has: switching
 * profiles and importing must not lose one, whatever state an earlier version
 * left behind.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let home: string;
let savedCwd: string;
let output: string;
const savedHome = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };

beforeEach(() => {
  savedCwd = process.cwd();
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'orion-profile-keys-'));
  // os.homedir() reads HOME, or USERPROFILE on Windows; the modules read it when loaded.
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  vi.resetModules();
  // Never the real home, whatever the environment does with the variables.
  expect(os.homedir()).toBe(home);
  fs.mkdirSync(orionPath('profiles'), { recursive: true });
  process.chdir(home);
  output = '';
  const collect = (...args: unknown[]) => { output += `${args.join(' ')}\n`; };
  for (const method of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation(collect);
});

afterEach(() => {
  vi.restoreAllMocks();
  process.chdir(savedCwd);
  // One by one: os.homedir() does not see variables of a replaced process.env.
  for (const [name, value] of Object.entries(savedHome)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  fs.rmSync(home, { recursive: true, force: true });
  // No key is ever printed.
  expect(output).not.toContain('KEY-');
});

const orionPath = (...parts: string[]) => path.join(home, '.orion', ...parts);
const settings = (key?: string) => ({ provider: 'anthropic', model: 'm', ...(key ? { anthropicApiKey: key } : {}) });
const writeProfile = (name: string, key?: string) =>
  fs.writeFileSync(orionPath('profiles', `${name}.json`), JSON.stringify({ name, createdAt: '', updatedAt: '', config: settings(key) }));
const inUse = (key: string, active?: string) => {
  fs.writeFileSync(orionPath('config.json'), JSON.stringify(settings(key)));
  if (active) fs.writeFileSync(orionPath('active-profile'), active);
};
const profileKeys = () => Object.fromEntries(fs.readdirSync(orionPath('profiles')).filter(f => f.endsWith('.json')).map(f =>
  [f.replace('.json', ''), JSON.parse(fs.readFileSync(orionPath('profiles', f), 'utf-8')).config.anthropicApiKey]));
const keyInUse = () => JSON.parse(fs.readFileSync(orionPath('config.json'), 'utf-8')).anthropicApiKey;
const activeProfile = () => fs.existsSync(orionPath('active-profile')) ? fs.readFileSync(orionPath('active-profile'), 'utf-8') : null;
const profile = async (...args: [string, string]) => (await import('../commands/profile.js')).profileCommand(...args);
const importBundle = async (activeProfileName: string | null, config: object = settings()) => {
  fs.writeFileSync('bundle.json', JSON.stringify({ version: '1.0', config, aliases: {}, activeProfile: activeProfileName }));
  await (await import('../commands/config-export.js')).configExportCommand({ import: 'bundle.json' });
};

describe('config-export --import', () => {
  it('does not tie the keys in use to a local profile of the bundle\'s name', async () => {
    writeProfile('work', 'KEY-WORK');
    writeProfile('personal', 'KEY-PERSONAL');
    inUse('KEY-PERSONAL', 'personal');
    await importBundle('work');
    expect(activeProfile()).toBe('personal');
    await profile('use', 'work');
    await profile('use', 'personal');
    expect(profileKeys()).toEqual({ work: 'KEY-WORK', personal: 'KEY-PERSONAL' });
  });

  it('names no profile active when the imported settings are none\'s', async () => {
    writeProfile('personal', 'KEY-PERSONAL');
    inUse('KEY-PERSONAL', 'personal');
    await importBundle('work', { provider: 'openai', model: 'other' });
    expect(activeProfile()).toBeNull();
    await profile('use', 'personal');
    expect(profileKeys()).toEqual({ personal: 'KEY-PERSONAL', default: 'KEY-PERSONAL' });
  });

  it('names the bundle\'s profile when it is what is in use', async () => {
    writeProfile('work', 'KEY-WORK');
    inUse('KEY-WORK');
    await importBundle('work');
    expect(activeProfile()).toBe('work');
  });
});

describe('profile use', () => {
  it('keeps the default profile\'s own key when an earlier version left a deleted profile\'s in use', async () => {
    writeProfile('default', 'KEY-DEFAULT');
    writeProfile('home', 'KEY-HOME');
    inUse('KEY-DELETED', 'default');
    await profile('use', 'home');
    expect(profileKeys()).toEqual({ default: 'KEY-DELETED', 'default-2': 'KEY-DEFAULT', home: 'KEY-HOME' });
    expect(output).toContain('kept in profile "default-2"');
    expect(keyInUse()).toBe('KEY-HOME');
  });

  it('does not give a profile the key of another one that an earlier import left in use', async () => {
    writeProfile('work', 'KEY-WORK');
    writeProfile('personal', 'KEY-PERSONAL');
    inUse('KEY-PERSONAL', 'work');
    await profile('use', 'personal');
    expect(profileKeys()).toEqual({ work: 'KEY-WORK', personal: 'KEY-PERSONAL' });
  });

  it('does not overwrite a profile file it cannot read', async () => {
    writeProfile('home', 'KEY-HOME');
    fs.writeFileSync(orionPath('profiles', 'work.json'), '{"config":{"anthropicApiKey":"KEY-WORK"},}');
    inUse('KEY-NOW', 'work');
    await profile('use', 'home');
    expect(fs.readFileSync(orionPath('profiles', 'work.json'), 'utf-8')).toContain('KEY-WORK');
    expect(fs.readFileSync(orionPath('profiles', 'work-2.json'), 'utf-8')).toContain('KEY-NOW');
  });
});

describe('profile import over an existing profile', () => {
  const importProfile = async (key?: string) => {
    fs.writeFileSync('work-profile.json', JSON.stringify({ name: 'work', config: { ...settings(), model: 'new', ...(key ? { anthropicApiKey: key } : {}) } }));
    const { setPipelineOptions } = await import('../pipeline.js');
    setPipelineOptions({ yes: true });
    await profile('import', 'work-profile.json');
  };

  it('keeps the profile\'s key when the file has none, as exports do', async () => {
    writeProfile('work', 'KEY-WORK');
    await importProfile();
    expect(profileKeys()).toEqual({ work: 'KEY-WORK' });
  });

  it('keeps a replaced key, and leaves the profile inactive while the old settings are in use', async () => {
    writeProfile('work', 'KEY-WORK');
    inUse('KEY-WORK', 'work');
    // maskApiKey shows the ends of an imported key.
    await importProfile('NEW-1234567890-NEW');
    expect(profileKeys()).toEqual({ work: 'NEW-1234567890-NEW', 'work-2': 'KEY-WORK' });
    expect(activeProfile()).toBeNull();
    await profile('use', 'work');
    expect(keyInUse()).toBe('NEW-1234567890-NEW');
    expect(profileKeys()).toMatchObject({ work: 'NEW-1234567890-NEW', 'work-2': 'KEY-WORK' });
  });
});
