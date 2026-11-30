/**
 * `orion plugin create` must scaffold a plugin that `orion plugin install` can
 * load even inside a `"type": "module"` package, and an install that fails to
 * load must exit non-zero.
 *
 * Vitest's module runner gives every module a CommonJS shim, so whether a file
 * really loads is checked in a plain Node child process (and, when it has been
 * built, through the real CLI).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';

type PluginModule = typeof import('../commands/plugin.js');

let home: string;
let project: string;
let savedHome: string | undefined;
let savedUserProfile: string | undefined;
let savedCwd: string;
let plugin: PluginModule;
let logs: string[];

/** Import `file` with plain Node from `cwd`, as `orion plugin install` does. */
function nodeImports(file: string, cwd: string): { ok: boolean; output: string } {
  const script = 'const m = await import(process.env.PLUGIN_URL); const p = m.default ?? m;'
    + ' if (typeof p.name !== "string" || !Array.isArray(p.commands)) process.exit(2);';
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, PLUGIN_URL: pathToFileURL(file).href },
  });
  return { ok: result.status === 0, output: `${result.stdout}${result.stderr}` };
}

function makeEsmProject(): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orion-plugin-proj-')));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'esm-app', type: 'module' }));
  return dir;
}

function scaffoldedEntry(dir: string): string {
  const entry = fs.readdirSync(dir).find(f => f !== 'README.md');
  expect(entry).toBeDefined();
  return path.join(dir, entry!);
}

beforeAll(async () => {
  savedHome = process.env.HOME;
  savedUserProfile = process.env.USERPROFILE;
  savedCwd = process.cwd();
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orion-plugin-home-')));
  // The plugin store lives under the home directory, resolved when the module loads.
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  plugin = await import('../commands/plugin.js');
});

afterAll(() => {
  process.env.HOME = savedHome;
  if (savedUserProfile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = savedUserProfile;
  fs.rmSync(home, { recursive: true, force: true });
});

beforeEach(() => {
  project = makeEsmProject();
  process.chdir(project);
  logs = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { logs.push(args.join(' ')); });
});

afterEach(() => {
  process.chdir(savedCwd);
  process.exitCode = undefined;
  vi.restoreAllMocks();
  fs.rmSync(project, { recursive: true, force: true });
});

const registry = () => JSON.parse(fs.readFileSync(path.join(home, '.orion', 'plugins.json'), 'utf-8'));

describe('plugin create -> install in a "type": "module" project', () => {
  it('scaffolds a plugin file that plain Node can import there', async () => {
    await plugin.pluginCommand('create', 'greeter');

    const entry = scaffoldedEntry(path.join(project, 'greeter-plugin'));
    const result = nodeImports(entry, project);
    expect(result.output).toBe('');
    expect(result.ok).toBe(true);
  });

  it('installs the scaffolded plugin, keeps it loadable, and runs its command', async () => {
    await plugin.pluginCommand('create', 'greeter');
    const entry = scaffoldedEntry(path.join(project, 'greeter-plugin'));

    await plugin.pluginCommand('install', path.relative(project, entry));

    expect(process.exitCode).toBeUndefined();
    expect(registry().plugins.map((p: { name: string }) => p.name)).toEqual(['greeter']);
    const installed = fs.readdirSync(path.join(home, '.orion', 'plugins')).map(f => path.join(home, '.orion', 'plugins', f));
    expect(installed).toHaveLength(1);
    expect(nodeImports(installed[0], project).ok).toBe(true);

    logs = [];
    expect(await plugin.executePluginCommand('greeter:hello', [])).toBe(true);
    expect(logs.join('\n')).toContain('Hello from greeter plugin!');
    expect(process.exitCode).toBeUndefined();
  });

  it('sets a failing exit code when the plugin cannot be loaded', async () => {
    fs.writeFileSync(path.join(project, 'broken.cjs'), 'module.exports = {\n');

    await plugin.pluginCommand('install', 'broken.cjs');

    expect(process.exitCode).toBe(1);
    expect(logs.join('\n')).toContain('Failed to load plugin');
  });
});

// ─── Through the built CLI (npm test builds it first) ───────────────────────

const CLI = path.resolve(__dirname, '../../dist-cli/index.mjs');

describe.runIf(fs.existsSync(CLI))('built CLI: plugin create -> install', () => {
  function orion(cwd: string, ...args: string[]) {
    const result = spawnSync(process.execPath, [CLI, ...args], {
      cwd,
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1', CI: '1', ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '' },
    });
    return { code: result.status, output: `${result.stdout}${result.stderr}` };
  }

  it('installs and runs a scaffolded plugin, and exits 1 for one that cannot load', () => {
    expect(orion(project, 'plugin', 'create', 'waver').code).toBe(0);
    const entry = scaffoldedEntry(path.join(project, 'waver-plugin'));

    const install = orion(project, 'plugin', 'install', path.relative(project, entry));
    expect(install.output).not.toContain('Failed to load plugin');
    expect(install.code).toBe(0);
    expect(orion(project, 'waver:hello').output).toContain('Hello from waver plugin!');

    // CommonJS in a .js file of a "type": "module" package cannot load.
    fs.writeFileSync(path.join(project, 'cjs-in-esm.js'), 'module.exports = { name: "x", description: "", commands: [] };\n');
    const broken = orion(project, 'plugin', 'install', 'cjs-in-esm.js');
    expect(broken.output).toContain('Failed to load plugin');
    expect(broken.code).toBe(1);
  });
});
