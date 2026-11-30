/**
 * `orion undo` must step one change further back each time, must save the
 * content it restores over (so an undo can be undone), and `orion undo --list`
 * must let the user restore a chosen backup.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const mocks = vi.hoisted(() => ({ prompt: vi.fn() }));
vi.mock('inquirer', () => ({ default: { prompt: mocks.prompt } }));

import { createBackup, listBackups } from '../backup.js';
import { undoCommand } from '../commands/undo.js';
import { setPipelineOptions } from '../pipeline.js';

let tmp: string;
let savedCwd: string;
let file: string;

const tick = () => new Promise(resolve => setTimeout(resolve, 5));
const read = () => fs.readFileSync(file, 'utf-8');

/** Simulate three edits that each back the file up first: v0 -> v1 -> v2 -> v3. */
async function editThreeTimes(): Promise<void> {
  fs.writeFileSync(file, 'v0');
  for (const next of ['v1', 'v2', 'v3']) {
    createBackup(file);
    fs.writeFileSync(file, next);
    await tick();
  }
}

beforeEach(() => {
  savedCwd = process.cwd();
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orion-undo-')));
  process.chdir(tmp);
  file = path.join(tmp, 'app.ts');
  mocks.prompt.mockReset();
  setPipelineOptions({ yes: true });
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  process.chdir(savedCwd);
  process.exitCode = undefined;
  setPipelineOptions({ yes: false });
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('orion undo', () => {
  it('steps one change further back on each run, then stops', async () => {
    await editThreeTimes();

    await undoCommand({});
    expect(read()).toBe('v2');
    await tick();
    await undoCommand({});
    expect(read()).toBe('v1');
    await tick();
    await undoCommand({ file });
    expect(read()).toBe('v0');
    await tick();
    await undoCommand({});
    expect(read()).toBe('v0');
  });

  it('backs up the current content before restoring over it', async () => {
    await editThreeTimes();

    await undoCommand({});

    const contents = listBackups(file).map(e => fs.readFileSync(e.path, 'utf-8'));
    expect(contents).toContain('v3');
  });

  it('restores a backup chosen from `orion undo --list`', async () => {
    await editThreeTimes();
    await undoCommand({});
    await tick();
    await undoCommand({});
    expect(read()).toBe('v1');

    // Pick the backup holding v3 (saved by the first undo) and confirm.
    setPipelineOptions({ yes: false });
    const entries = listBackups();
    const v3 = entries.findIndex(e => fs.readFileSync(e.path, 'utf-8') === 'v3');
    expect(v3).toBeGreaterThanOrEqual(0);
    mocks.prompt
      .mockResolvedValueOnce({ choice: v3 })
      .mockResolvedValueOnce({ confirm: true });

    await undoCommand({ list: true });

    expect(read()).toBe('v3');
  });
});
