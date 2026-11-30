/**
 * `orion generate test <file>` must show the AI the file it is writing tests
 * for, and must fail when that file does not exist.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const mocks = vi.hoisted(() => ({ askAI: vi.fn(), prompt: vi.fn() }));

vi.mock('inquirer', () => ({ default: { prompt: mocks.prompt } }));
vi.mock('../ai-client.js', () => ({ askAI: mocks.askAI }));

import { generateCommand } from '../commands/generate.js';
import { setPipelineOptions } from '../pipeline.js';

const SOURCE = 'export function add(a: number, b: number): number {\n  return a + b; // SOURCE_MARKER\n}\n';

let tmp: string;
let savedCwd: string;

beforeEach(() => {
  savedCwd = process.cwd();
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orion-gen-test-')));
  fs.mkdirSync(path.join(tmp, 'src'));
  fs.writeFileSync(path.join(tmp, 'src', 'math.ts'), SOURCE);
  process.chdir(tmp);

  mocks.askAI.mockReset().mockImplementation(async (_sys, _user, callbacks) => {
    callbacks.onComplete?.('test("adds", () => {});');
    return 'test("adds", () => {});';
  });
  mocks.prompt.mockReset();
  setPipelineOptions({ yes: true, dryRun: true, quiet: true, json: false });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  vi.spyOn(process, 'exit').mockImplementation(((code: number) => {
    throw new Error(`exit ${code}`);
  }) as never);
});

afterEach(() => {
  process.chdir(savedCwd);
  setPipelineOptions({ yes: false, dryRun: false, quiet: false, json: false });
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('generateCommand test', () => {
  it('includes the source file content in the prompt', async () => {
    await generateCommand('test', 'src/math.ts');

    expect(mocks.askAI).toHaveBeenCalledTimes(1);
    const userMessage: string = mocks.askAI.mock.calls[0][1];
    expect(userMessage).toContain('SOURCE_MARKER');
    expect(userMessage).toContain(path.join('src', 'math.ts'));
  });

  it('exits 1 without asking the AI when the source file does not exist', async () => {
    await expect(generateCommand('test', 'src/nope.ts')).rejects.toThrow('exit 1');

    expect(mocks.askAI).not.toHaveBeenCalled();
  });
});
