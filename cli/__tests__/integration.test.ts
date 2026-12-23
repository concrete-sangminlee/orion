import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';

// ─── Constants ───────────────────────────────────────────────────────────────

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const CLI_DIR = path.join(PROJECT_ROOT, 'cli');
const COMMANDS_DIR = path.join(CLI_DIR, 'commands');
const DIST_CLI_DIR = path.join(PROJECT_ROOT, 'dist-cli');
const BUILT_INDEX = path.join(DIST_CLI_DIR, 'index.mjs');
const PACKAGE_JSON_PATH = path.join(PROJECT_ROOT, 'package.json');

// ─── Helper ──────────────────────────────────────────────────────────────────

function readPackageJson(): Record<string, any> {
  return JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf-8'));
}

const builtFiles = () => fs.readdirSync(DIST_CLI_DIR).sort();
const builtSource = () => builtFiles().map(file => fs.readFileSync(path.join(DIST_CLI_DIR, file), 'utf-8')).join('\n');

/** The built files that index.mjs loads, itself included. */
function reachableFiles({ dynamic }: { dynamic: boolean }): Set<string> {
  const found = new Set(['index.mjs']);
  const imports = dynamic
    ? /(?:\bfrom\s*|\bimport\s*\(?\s*)"\.\/([^"/]+\.mjs)"/g
    : /(?:\bfrom\s*|\bimport\s*)"\.\/([^"/]+\.mjs)"/g;
  for (const file of found) { // also visits what is added on the way
    for (const [, name] of fs.readFileSync(path.join(DIST_CLI_DIR, file), 'utf-8').matchAll(imports)) {
      if (fs.existsSync(path.join(DIST_CLI_DIR, name))) found.add(name);
    }
  }
  return found;
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('CLI build output', () => {
  it('dist-cli directory exists', () => {
    expect(fs.existsSync(DIST_CLI_DIR)).toBe(true);
  });

  it('dist-cli/index.mjs exists', () => {
    expect(fs.existsSync(BUILT_INDEX)).toBe(true);
  });

  it('built file starts with a shebang line', () => {
    const content = fs.readFileSync(BUILT_INDEX, 'utf-8');
    expect(content.startsWith('#!/usr/bin/env node')).toBe(true);
  });

  it('built file contains valid module code', () => {
    const content = fs.readFileSync(BUILT_INDEX, 'utf-8');
    expect(content.length).toBeGreaterThan(1000);
  });

  it('built file contains valid ESM syntax (import/export)', () => {
    const content = fs.readFileSync(BUILT_INDEX, 'utf-8');
    // ESM files contain import statements — verify structure is valid
    const stripped = content.replace(/^#!.*\n/gm, '');
    expect(stripped.length).toBeGreaterThan(100);
    // Should contain ESM markers
    expect(stripped).toMatch(/import\s/);
  });

  it('built file is reasonably sized (> 10KB)', () => {
    const stat = fs.statSync(BUILT_INDEX);
    expect(stat.size).toBeGreaterThan(10 * 1024);
  });

  // The CLI bundles its dependencies (it runs without node_modules, and
  // starts about twice as fast as resolving them at runtime): ~6.5 MB today.
  it('built files are not excessively large (< 8MB)', () => {
    const size = builtFiles().reduce((sum, file) => sum + fs.statSync(path.join(DIST_CLI_DIR, file)).size, 0);
    expect(size).toBeLessThan(8 * 1024 * 1024);
  });

  // Node parses what the entry imports statically for every command, also for
  // --version: the provider SDKs and the commands must stay out of that.
  it('loads less than 1 MB before a command runs', () => {
    const size = [...reachableFiles({ dynamic: false })]
      .reduce((sum, file) => sum + fs.statSync(path.join(DIST_CLI_DIR, file)).size, 0);
    expect(size).toBeLessThan(1024 * 1024);
  });

  // marked-terminal loads terminal-image (and with it jimp, ~2.7 MB of image
  // codecs) only to draw images, which Orion's markdown renderer leaves off.
  it('leaves the unused terminal image renderer out of the bundle', () => {
    const content = builtSource();
    expect(content).not.toContain('node_modules/jimp');
    expect(content).not.toContain('gifwrap');
  });

  it('bundles its dependencies instead of importing them from node_modules', () => {
    const content = builtSource();
    for (const dep of ['chalk', 'commander', 'ora', 'inquirer', 'openai', '@anthropic-ai/sdk']) {
      expect(content, dep).not.toMatch(new RegExp(`from ["']${dep}["']`));
    }
  });

  it('built file contains the version string', () => {
    const content = fs.readFileSync(BUILT_INDEX, 'utf-8');
    const pkg = readPackageJson();
    expect(content).toContain(pkg.version);
  });
});

describe('package.json configuration', () => {
  it('has a bin field', () => {
    const pkg = readPackageJson();
    expect(pkg.bin).toBeDefined();
  });

  it('bin field maps "orion" to dist-cli/index.mjs', () => {
    const pkg = readPackageJson();
    expect(pkg.bin.orion).toBe('dist-cli/index.mjs');
  });

  it('has a name field set to "orion-ide"', () => {
    const pkg = readPackageJson();
    expect(pkg.name).toBe('orion-ide');
  });

  it('version field matches CURRENT_VERSION in index.ts', () => {
    const pkg = readPackageJson();
    const indexSource = fs.readFileSync(path.join(CLI_DIR, 'index.ts'), 'utf-8');
    const match = indexSource.match(/const CURRENT_VERSION = '([^']+)'/);
    expect(match).not.toBeNull();
    expect(pkg.version).toBe(match![1]);
  });

  it('has test script configured', () => {
    const pkg = readPackageJson();
    expect(pkg.scripts.test).toBeDefined();
    expect(pkg.scripts.test).toContain('vitest');
  });

  it('has cli:build script configured', () => {
    const pkg = readPackageJson();
    expect(pkg.scripts['cli:build']).toBeDefined();
    expect(pkg.scripts['cli:build']).toContain('esbuild');
  });

  it('has test:cli script configured', () => {
    const pkg = readPackageJson();
    expect(pkg.scripts['test:cli']).toBeDefined();
    expect(pkg.scripts['test:cli']).toContain('cli/__tests__');
  });

  it('has type set to "module" (ESM)', () => {
    const pkg = readPackageJson();
    expect(pkg.type).toBe('module');
  });

  // inquirer 14 (bundled into the CLI) needs Node 22.22.2 or later.
  it('requires Node.js >= 22.22.2', () => {
    const pkg = readPackageJson();
    expect(pkg.engines.node).toBe('>=22.22.2');
  });
});

describe('command file structure', () => {
  /**
   * All command files that should exist in cli/commands/
   */
  const EXPECTED_COMMAND_FILES = [
    'agent.ts', 'alias.ts', 'api-lookup.ts', 'ask.ts', 'benchmark.ts',
    'changelog.ts', 'chat.ts', 'clean.ts', 'commit.ts', 'compare.ts',
    'completions.ts', 'config.ts', 'context-cmd.ts', 'context.ts',
    'cron-helper.ts', 'debug.ts', 'deps.ts', 'diff.ts', 'docs.ts',
    'doctor.ts', 'edit.ts', 'env.ts', 'examples.ts', 'explain.ts',
    'fetch.ts', 'fix.ts', 'format.ts', 'generate.ts', 'hooks.ts',
    'learn.ts', 'log.ts', 'metrics.ts', 'migrate.ts', 'pair.ts',
    'pipe.ts', 'plan.ts', 'plugin.ts', 'pr.ts', 'profile.ts',
    'refactor.ts', 'regex.ts', 'review.ts', 'run.ts', 'scaffold.ts',
    'search.ts', 'security.ts', 'session.ts', 'shell.ts', 'snippet.ts',
    'status.ts', 'summarize.ts', 'test.ts', 'todo.ts', 'translate.ts',
    'tutorial.ts', 'typecheck.ts', 'undo.ts', 'update.ts', 'version.ts',
    'watch.ts',
  ];

  for (const file of EXPECTED_COMMAND_FILES) {
    it(`cli/commands/${file} exists`, () => {
      expect(fs.existsSync(path.join(COMMANDS_DIR, file))).toBe(true);
    });
  }

  it('commands directory contains only TypeScript files', () => {
    const files = fs.readdirSync(COMMANDS_DIR);
    for (const file of files) {
      expect(file.endsWith('.ts')).toBe(true);
    }
  });
});

describe('command exports', () => {
  /**
   * Map from command file to the primary exported function(s).
   * We verify the export pattern exists in the source.
   */
  const COMMAND_EXPORT_MAP: Record<string, string[]> = {
    'chat.ts': ['chatCommand'],
    'ask.ts': ['askCommand'],
    'review.ts': ['reviewCommand'],
    'fix.ts': ['fixCommand'],
    'edit.ts': ['editCommand'],
    'commit.ts': ['commitCommand'],
    'explain.ts': ['explainCommand'],
    'search.ts': ['searchCommand'],
    'diff.ts': ['diffCommand'],
    'pr.ts': ['prCommand'],
    'run.ts': ['runCommand'],
    'test.ts': ['testCommand'],
    'agent.ts': ['agentCommand'],
    'refactor.ts': ['refactorCommand'],
    'compare.ts': ['compareCommand'],
    'plan.ts': ['planCommand'],
    'generate.ts': ['generateCommand'],
    'docs.ts': ['docsCommand'],
    'snippet.ts': ['snippetCommand'],
    'scaffold.ts': ['scaffoldCommand'],
    'config.ts': ['configCommand', 'initCommand'],
    'alias.ts': ['aliasCommand'],
    'plugin.ts': ['pluginCommand'],
    'version.ts': ['versionCommand'],
  };

  for (const [file, fns] of Object.entries(COMMAND_EXPORT_MAP)) {
    for (const fn of fns) {
      it(`${file} exports ${fn}`, () => {
        const content = fs.readFileSync(path.join(COMMANDS_DIR, file), 'utf-8');
        const pattern = new RegExp(`export\\s+(async\\s+)?function\\s+${fn}\\b`);
        expect(content).toMatch(pattern);
      });
    }
  }
});

describe('source file consistency', () => {
  it('cli/index.ts exists', () => {
    expect(fs.existsSync(path.join(CLI_DIR, 'index.ts'))).toBe(true);
  });

  it('cli/utils.ts exists', () => {
    expect(fs.existsSync(path.join(CLI_DIR, 'utils.ts'))).toBe(true);
  });

  it('cli/shared.ts exists', () => {
    expect(fs.existsSync(path.join(CLI_DIR, 'shared.ts'))).toBe(true);
  });

  it('cli/ai-client.ts exists', () => {
    expect(fs.existsSync(path.join(CLI_DIR, 'ai-client.ts'))).toBe(true);
  });

  it('cli/stdin.ts exists', () => {
    expect(fs.existsSync(path.join(CLI_DIR, 'stdin.ts'))).toBe(true);
  });

  it('cli/pipeline.ts exists', () => {
    expect(fs.existsSync(path.join(CLI_DIR, 'pipeline.ts'))).toBe(true);
  });

  it('cli/markdown.ts exists', () => {
    expect(fs.existsSync(path.join(CLI_DIR, 'markdown.ts'))).toBe(true);
  });

  it('cli/ui.ts exists', () => {
    expect(fs.existsSync(path.join(CLI_DIR, 'ui.ts'))).toBe(true);
  });

  it('cli/tsconfig.json exists', () => {
    expect(fs.existsSync(path.join(CLI_DIR, 'tsconfig.json'))).toBe(true);
  });
});

describe('no circular dependencies in imports', () => {
  /**
   * Verify that shared utility files do not import from command files.
   * This is a basic static check that prevents circular dependency patterns.
   */
  const UTILITY_FILES = ['utils.ts', 'shared.ts', 'pipeline.ts', 'stdin.ts', 'markdown.ts'];

  for (const utilFile of UTILITY_FILES) {
    it(`${utilFile} does not import from commands/`, () => {
      const content = fs.readFileSync(path.join(CLI_DIR, utilFile), 'utf-8');
      expect(content).not.toMatch(/from\s+['"]\.\/commands\//);
      expect(content).not.toMatch(/import\s.*['"]\.\/commands\//);
    });
  }

  it('ui.ts does not import from commands/', () => {
    const content = fs.readFileSync(path.join(CLI_DIR, 'ui.ts'), 'utf-8');
    expect(content).not.toMatch(/from\s+['"]\.\/commands\//);
  });

  it('ai-client.ts does not import from commands/', () => {
    const content = fs.readFileSync(path.join(CLI_DIR, 'ai-client.ts'), 'utf-8');
    expect(content).not.toMatch(/from\s+['"]\.\/commands\//);
  });
});

describe('dist-cli build artifacts', () => {
  // Chunk names change with their content, and the package holds dist-cli/*.mjs:
  // a chunk left from an earlier build would be published.
  it('holds the entry and the chunks it loads, and nothing else', () => {
    expect(builtFiles()).toEqual([...reachableFiles({ dynamic: true })].sort());
  });

  it('is emptied before each build and published whole', () => {
    const pkg = readPackageJson();
    expect(pkg.scripts['cli:build']).toMatch(/^npm run cli:clean && .*--splitting --outdir=dist-cli /);
    expect(pkg.scripts['cli:clean']).toMatch(/^node -e .*rmSync\('dist-cli',\{recursive:true,force:true\}\)/);
    expect(pkg.files).toContain('dist-cli/*.mjs');
  });
});
