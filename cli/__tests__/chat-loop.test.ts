/**
 * `orion chat` driven through a fake readline: which provider it talks to,
 * how it handles lines that arrive together, and what /write leaves behind.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const mocks = vi.hoisted(() => ({
  config: {} as { provider?: string },
  rl: null as unknown as EventEmitter & { close: () => void },
  streamChat: vi.fn(),
  getAvailableProviders: vi.fn(),
}));

vi.mock('readline', async (importOriginal) => ({
  ...(await importOriginal<typeof import('readline')>()),
  createInterface: () => mocks.rl,
}));
vi.mock('../ai-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../ai-client.js')>()),
  streamChat: mocks.streamChat,
  getAvailableProviders: mocks.getAvailableProviders,
}));
vi.mock('../utils.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils.js')>()),
  readConfig: () => mocks.config,
  saveChatSession: () => '',
  trackSession: () => {},
  loadProjectContext: () => '',
}));

import { chatCommand } from '../commands/chat.js';
import { listBackups } from '../backup.js';
import { setPipelineOptions } from '../pipeline.js';

const OLLAMA = { provider: 'ollama', model: 'llama', available: true };
const CLAUDE = { provider: 'anthropic', model: 'claude', available: true };

let tmp: string;
let savedCwd: string;
let output: string;
let exit: ReturnType<typeof vi.fn>;
const savedTTY = process.stdin.isTTY;

const tick = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms));

beforeEach(() => {
  savedCwd = process.cwd();
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orion-chat-')));
  process.chdir(tmp);
  process.stdin.isTTY = false;
  output = '';
  const capture = (...args: unknown[]) => { output += args.join(' ') + '\n'; };
  vi.spyOn(console, 'log').mockImplementation(capture);
  vi.spyOn(console, 'error').mockImplementation(capture);
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  exit = vi.fn();
  vi.spyOn(process, 'exit').mockImplementation(exit as never);
  mocks.config = {};
  mocks.rl = Object.assign(new EventEmitter(), { close() {} });
  mocks.getAvailableProviders.mockReset().mockResolvedValue([OLLAMA, CLAUDE]);
  mocks.streamChat.mockReset();
});

afterEach(() => {
  process.chdir(savedCwd);
  process.stdin.isTTY = savedTTY;
  setPipelineOptions({ dryRun: false });
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('orion chat provider', () => {
  it('stops when the configured provider is unavailable instead of using another', async () => {
    mocks.config = { provider: 'ollama' };
    mocks.getAvailableProviders.mockResolvedValue([
      { ...OLLAMA, available: false, reason: 'Ollama not running' }, CLAUDE,
    ]);
    await chatCommand();
    expect(exit).toHaveBeenCalledWith(1);
    expect(output).toContain('Ollama not running');
    expect(mocks.rl.listenerCount('line')).toBe(0);
  });

  it('uses the first available provider when none is configured', async () => {
    mocks.getAvailableProviders.mockResolvedValue([{ ...OLLAMA, available: false }, CLAUDE]);
    await chatCommand();
    expect(exit).not.toHaveBeenCalled();
    expect(mocks.rl.listenerCount('line')).toBe(1);
  });
});

describe('orion chat input', () => {
  it('answers lines one at a time, and all of them before piped input ends the session', async () => {
    let active = 0;
    let maxActive = 0;
    const seen: string[][] = [];
    mocks.streamChat.mockImplementation(async (messages, callbacks) => {
      seen.push(messages.slice(1).map((m: { content: string }) => m.content));
      maxActive = Math.max(maxActive, ++active);
      await tick(10);
      active--;
      callbacks.onComplete(`re:${messages.at(-1).content}`);
    });
    await chatCommand();
    for (const line of ['one', 'two', 'three']) mocks.rl.emit('line', line);
    mocks.rl.emit('close');
    expect(exit).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));

    expect(maxActive).toBe(1);
    expect(seen).toEqual([
      ['one'],
      ['one', 're:one', 'two'],
      ['one', 're:one', 'two', 're:two', 'three'],
    ]);
  });

  it('leaves at once when a terminal session is closed during a reply', async () => {
    process.stdin.isTTY = true;
    mocks.streamChat.mockImplementation(() => new Promise(() => {}));
    await chatCommand();
    mocks.rl.emit('line', 'hello');
    await tick();
    mocks.rl.emit('close');
    expect(exit).toHaveBeenCalledWith(0);
  });
});

describe('/write', () => {
  async function chatWithReplies(...replies: string[]) {
    mocks.streamChat.mockImplementation(async (_messages, callbacks) => {
      callbacks.onComplete('```js\n' + replies.shift() + '\n```');
    });
    await chatCommand();
  }

  it('keeps the original when the same file is written twice', async () => {
    fs.writeFileSync('a.js', 'ORIGINAL');
    await chatWithReplies('first', 'second');
    for (const line of ['go', '/write a.js', 'again', '/write a.js']) {
      mocks.rl.emit('line', line);
      await tick(20);
    }
    expect(fs.readFileSync('a.js', 'utf-8')).toContain('second');
    const saved = listBackups(path.join(tmp, 'a.js')).map(b => fs.readFileSync(b.path, 'utf-8'));
    expect(saved).toContain('ORIGINAL');
    expect(saved).toHaveLength(2);
    expect(fs.existsSync('a.js.bak')).toBe(false);
  });

  it('writes nothing under --dry-run', async () => {
    fs.writeFileSync('a.js', 'ORIGINAL');
    setPipelineOptions({ dryRun: true });
    await chatWithReplies('first');
    for (const line of ['go', '/write a.js']) {
      mocks.rl.emit('line', line);
      await tick(20);
    }
    expect(output).toContain('Dry run');
    expect(fs.readFileSync('a.js', 'utf-8')).toBe('ORIGINAL');
  });
});
