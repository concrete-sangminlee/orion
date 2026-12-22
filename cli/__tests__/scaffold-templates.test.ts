/**
 * Every `orion scaffold` template must hold the files its own code and tools
 * refer to, and the commands it prints must be able to start it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import ts from 'typescript';

const mocks = vi.hoisted(() => ({ prompt: vi.fn() }));
vi.mock('inquirer', () => ({ default: { prompt: mocks.prompt } }));

import { scaffoldCommand } from '../commands/scaffold.js';
import { setPipelineOptions } from '../pipeline.js';

const NODE = ['react', 'next', 'vue', 'svelte', 'express', 'fastify', 'nestjs'];

/** What each template's framework needs besides the files its code imports. */
const REQUIRED: Record<string, string[]> = {
  react: ['index.html', 'src/main.tsx', 'vite.config.ts'],
  next: ['app/layout.tsx', 'app/page.tsx'],
  vue: ['index.html', 'src/main.ts', 'vite.config.ts'],
  svelte: ['svelte.config.js', 'vite.config.ts', 'src/app.html', 'src/routes/+page.svelte'],
  express: ['src/index.ts'],
  fastify: ['src/index.ts'],
  nestjs: ['src/main.ts', 'src/app.module.ts', 'tsconfig.json'],
  'python-flask': ['app/__init__.py', 'app/routes/__init__.py', 'requirements.txt'],
  'python-fastapi': ['app/__init__.py', 'app/main.py', 'requirements.txt'],
  'go-gin': ['main.go', 'go.mod'],
  'rust-axum': ['src/main.rs', 'Cargo.toml'],
};

let tmp: string;
let savedCwd: string;
let output: string;

beforeEach(() => {
  savedCwd = process.cwd();
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orion-scaffold-')));
  process.chdir(tmp);
  output = '';
  setPipelineOptions({ yes: true, dryRun: false });
  mocks.prompt.mockReset();
  vi.spyOn(console, 'log').mockImplementation((...args) => { output += args.join(' ') + '\n'; });
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});

afterEach(() => {
  process.chdir(savedCwd);
  setPipelineOptions({ yes: false });
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Scaffold through the wizard, which is the only way to decline TypeScript or add Docker. */
async function wizard(template: string, typescript: boolean): Promise<string> {
  const answers: Record<string, unknown> = {
    template, projectName: 'app', description: '', typescript, testing: true, docker: true, cicd: true, confirm: true,
  };
  mocks.prompt.mockImplementation(async ([{ name }]: [{ name: string }]) => ({ [name]: answers[name] }));
  await scaffoldCommand();
  return path.join(tmp, 'app');
}

function listFiles(dir: string): string[] {
  return (fs.readdirSync(dir, { recursive: true }) as string[])
    .map(file => file.split(path.sep).join('/'))
    .filter(file => fs.statSync(path.join(dir, file)).isFile());
}

/** Check that JSON, JS and TS files parse, and that what they import is there. */
function checkNodeProject(dir: string): void {
  const files = listFiles(dir);
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8'));
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };

  for (const file of files) {
    const content = fs.readFileSync(path.join(dir, file), 'utf-8');
    if (file.endsWith('.json')) JSON.parse(content);
    if (file.endsWith('.html')) {
      for (const [, src] of content.matchAll(/src="\/([^"]+)"/g)) expect(files).toContain(src);
    }
    if (!/\.[jt]sx?$/.test(file)) continue;

    const { diagnostics } = ts.transpileModule(content, {
      fileName: file,
      reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, experimentalDecorators: true },
    });
    expect(diagnostics?.map(d => `${file}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`)).toEqual([]);

    for (const { fileName: name } of ts.preProcessFile(content).importedFiles) {
      if (name.startsWith('.')) {
        const target = path.posix.join(path.posix.dirname(file), name);
        expect(files.some(f => f === target || f.replace(/\.[jt]sx?$/, '') === target), `${file} imports ${name}`).toBe(true);
      } else {
        const dep = name.split('/').slice(0, name.startsWith('@') ? 2 : 1).join('/');
        expect(Object.keys(deps), `${file} imports ${name}`).toContain(dep);
      }
    }
  }

  // Scripts that name a source file name one that exists.
  for (const script of Object.values<string>(pkg.scripts)) {
    for (const [source] of script.matchAll(/src\/\S+\.[jt]s/g)) expect(files).toContain(source);
    if (/^tsc\b/.test(script)) expect(deps).toHaveProperty('typescript');
  }
}

describe('orion scaffold templates', () => {
  it.each(Object.keys(REQUIRED))('%s has every file it needs', async (template) => {
    await scaffoldCommand(template, 'app');
    const dir = path.join(tmp, 'app');
    expect(listFiles(dir)).toEqual(expect.arrayContaining(REQUIRED[template]));
    if (NODE.includes(template)) checkNodeProject(dir);
  });

  it.each(NODE)('%s is complete without TypeScript', async (template) => {
    checkNodeProject(await wizard(template, false));
  });

  it('nestjs declares what ValidationPipe loads at startup', async () => {
    await scaffoldCommand('nestjs', 'app');
    const pkg = JSON.parse(fs.readFileSync('app/package.json', 'utf-8'));
    expect(pkg.dependencies).toHaveProperty('class-validator');
    expect(pkg.dependencies).toHaveProperty('class-transformer');
  });

  it('flask is started with flask everywhere, not as an ASGI app', async () => {
    const dir = await wizard('python-flask', true);
    expect(output).toContain('flask --app app run');
    expect(output).not.toContain('uvicorn');
    expect(fs.readFileSync(path.join(dir, 'README.md'), 'utf-8')).toContain('flask --app app run');
    const dockerfile = fs.readFileSync(path.join(dir, 'Dockerfile'), 'utf-8');
    expect(dockerfile).toContain('"flask", "--app", "app", "run"');
    expect(dockerfile).not.toContain('uvicorn');
    // The blueprint that create_app imports
    expect(fs.readFileSync(path.join(dir, 'app/__init__.py'), 'utf-8')).toContain('from app.routes import api_bp');
    expect(fs.readFileSync(path.join(dir, 'app/routes/__init__.py'), 'utf-8')).toMatch(/^api_bp = Blueprint\(/m);
  });

  it('the README gives the same start command as the summary', async () => {
    await scaffoldCommand('python-fastapi', 'app');
    const command = 'python -m uvicorn app.main:app --reload';
    expect(output).toContain(command);
    expect(fs.readFileSync('app/README.md', 'utf-8')).toContain(command);
  });

  it('rust initialises tracing through a function that exists', async () => {
    await scaffoldCommand('rust-axum', 'app');
    expect(fs.readFileSync('app/src/main.rs', 'utf-8')).toContain('tracing_subscriber::fmt::init();');
  });

  it.each(['react', 'vue', 'svelte'])('the %s Dockerfile does not expect a Next.js build', async (template) => {
    const dir = await wizard(template, true);
    expect(fs.readFileSync(path.join(dir, 'Dockerfile'), 'utf-8')).not.toContain('.next');
  });
});
