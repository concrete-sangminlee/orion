/**
 * `orion ask --max-turns N` reads follow-up turns from stdin, one per line.
 * Stdin must therefore not be swallowed as context for the first turn, and
 * each request must carry the conversation with the newest message once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PassThrough } from 'stream';

type Msg = { role: string; content: string };

const mocks = vi.hoisted(() => ({
  requests: [] as Msg[][],
  askAI: vi.fn(),
  streamChat: vi.fn(),
}));

vi.mock('../ai-client.js', () => ({ askAI: mocks.askAI, streamChat: mocks.streamChat }));

import { askCommand } from '../commands/ask.js';

let tmp: string;
let savedCwd: string;
let printed: string[];

function reply(callbacks: { onComplete?: (t: string) => void }): string {
  const text = `answer ${mocks.requests.length}`;
  callbacks.onComplete?.(text);
  return text;
}

beforeEach(() => {
  savedCwd = process.cwd();
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orion-ask-')));
  process.chdir(tmp);
  mocks.requests = [];
  // Record every request as the message list the provider would receive.
  mocks.askAI.mockReset().mockImplementation(async (system: string, user: string, callbacks = {}) => {
    mocks.requests.push([{ role: 'system', content: system }, { role: 'user', content: user }]);
    return reply(callbacks);
  });
  mocks.streamChat.mockReset().mockImplementation(async (messages: Msg[], callbacks = {}) => {
    mocks.requests.push(messages.map(m => ({ ...m })));
    return reply(callbacks);
  });
  printed = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { printed.push(args.join(' ')); });
});

afterEach(() => {
  process.chdir(savedCwd);
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('askCommand --max-turns', () => {
  it('runs one turn per piped line, each request holding the history once', async () => {
    const stdin = new PassThrough();
    stdin.end('second question\nthird question\nfourth question\n');
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(stdin as unknown as typeof process.stdin);

    await askCommand('first question', [], { maxTurns: 3 });

    expect(mocks.requests).toHaveLength(3);
    expect(printed).toEqual(['answer 1', 'answer 2', 'answer 3']);

    const [first, second, third] = mocks.requests;
    expect(first.at(-1)).toEqual({ role: 'user', content: 'first question' });

    const userText = (req: Msg[]) => req.filter(m => m.role !== 'system').map(m => m.content).join('\n');
    // The newest message is sent exactly once, after the earlier exchange.
    expect(userText(second).split('second question')).toHaveLength(2);
    expect(userText(second)).toContain('first question');
    expect(userText(second)).toContain('answer 1');
    expect(userText(second).trimEnd().endsWith('second question')).toBe(true);
    expect(userText(third).split('third question')).toHaveLength(2);
    expect(userText(third)).toContain('answer 2');
    // --max-turns 3 stops before the fourth line.
    expect(mocks.requests.flat().some(m => m.content.includes('fourth question'))).toBe(false);
  });
});
