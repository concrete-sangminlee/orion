import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The CLI applies the desktop app's client-data protection: the policy in the
// app's privacy.json, masking before a cloud request, restoring the reply, and
// a line in the app's transmission log.

const mocks = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  anthropicStream: vi.fn(),
}));

vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = { stream: mocks.anthropicStream };
  },
}));

vi.mock('openai', () => ({
  default: class {
    chat = { completions: { create: vi.fn() } };
  },
}));

vi.mock('../utils.js', () => ({
  readConfig: () => ({ ...mocks.config }),
  trackCost: vi.fn(),
  trackTokens: vi.fn(),
  estimateTokens: (text: string) => Math.ceil(text.length / 4),
  colors: new Proxy({}, { get: () => (s: string) => s }),
}));

import { streamChat } from '../ai-client.js';
import { APP_DATA_NAME, appUserDataDir, setCliPrivacyGate } from '../privacy.js';

const RRN = '900101-1234568';

function iterate<T>(items: T[]) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const item of items) yield item;
    },
  };
}

function anthropicChunks(...texts: string[]) {
  return iterate([
    ...texts.map(text => ({ type: 'content_block_delta', delta: { type: 'text_delta', text } })),
    { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
  ]);
}

const savedEnv = { ...process.env };
let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orion-privacy-'));
  process.env.ORION_USER_DATA_DIR = dir;
  process.env.ANTHROPIC_API_KEY = 'sk-ant';
  mocks.config = { provider: 'anthropic' };
  mocks.anthropicStream.mockReset();
  setCliPrivacyGate(null);
});

afterEach(() => {
  process.env = { ...savedEnv };
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true });
});

const writePolicy = (settings: Record<string, unknown>) =>
  fs.writeFileSync(path.join(dir, 'privacy.json'), JSON.stringify(settings));
const logLines = () => fs.readFileSync(path.join(dir, 'ai-transmissions.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));

describe('appUserDataDir', () => {
  it('matches Electron\'s userData path for the app on each platform', () => {
    const env = {} as NodeJS.ProcessEnv;
    expect(appUserDataDir(env, 'linux', '/home/u')).toBe(path.join('/home/u/.config', APP_DATA_NAME));
    expect(appUserDataDir({ XDG_CONFIG_HOME: '/xdg' }, 'linux', '/home/u')).toBe(path.join('/xdg', APP_DATA_NAME));
    expect(appUserDataDir(env, 'darwin', '/Users/u')).toBe(path.join('/Users/u/Library/Application Support', APP_DATA_NAME));
    expect(appUserDataDir({ APPDATA: 'C:\\AppData' }, 'win32', 'C:\\u')).toBe(path.join('C:\\AppData', APP_DATA_NAME));
    expect(appUserDataDir({ ORION_USER_DATA_DIR: '/x' }, 'linux', '/home/u')).toBe('/x');
  });

  it('uses the app\'s product name', () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8'));
    expect(APP_DATA_NAME).toBe(pkg.productName);
  });
});

describe('streamChat privacy gate', () => {
  it('masks identifiers before a cloud request, restores the streamed reply, and logs the request', async () => {
    mocks.anthropicStream.mockImplementation(() => anthropicChunks('확인: [주민등', '록번호-1] 입니다'));
    const tokens: string[] = [];
    const onComplete = vi.fn();

    const reply = await streamChat(
      [{ role: 'system', content: 'sys' }, { role: 'user', content: `고객 ${RRN}` }],
      { onToken: token => tokens.push(token), onComplete }
    );

    const sent = JSON.stringify(mocks.anthropicStream.mock.calls[0][0]);
    expect(sent).not.toContain('900101');
    expect(sent).toContain('[주민등록번호-1]');
    expect(reply).toBe(`확인: ${RRN} 입니다`);
    expect(tokens.join('')).toBe(`확인: ${RRN} 입니다`);
    expect(onComplete).toHaveBeenCalledWith(`확인: ${RRN} 입니다`);
    expect(logLines()).toMatchObject([{ feature: 'chat', provider: 'anthropic (CLI)', policy: 'mask', outcome: 'sent', masked: { rrn: 1 } }]);
    expect(fs.readFileSync(path.join(dir, 'ai-transmissions.jsonl'), 'utf8')).not.toContain('900101');
  });

  it('masks the app\'s custom terms', async () => {
    writePolicy({ cloudAi: 'mask', kinds: [], customTerms: ['오리온상사'] });
    mocks.anthropicStream.mockImplementation(() => anthropicChunks('ok'));
    await streamChat([{ role: 'user', content: `오리온상사 ${RRN}` }]);
    expect(JSON.stringify(mocks.anthropicStream.mock.calls[0][0])).toContain(`[지정어-1] ${RRN}`);
  });

  it('sends nothing under block', async () => {
    writePolicy({ cloudAi: 'block' });
    const onError = vi.fn();
    await expect(streamChat([{ role: 'user', content: RRN }], { onError })).rejects.toThrow(/차단/);
    expect(mocks.anthropicStream).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledOnce();
    expect(logLines()).toMatchObject([{ outcome: 'blocked', policy: 'block' }]);
  });

  it('masks for an Ollama host on another machine, not for a local one', async () => {
    writePolicy({ cloudAi: 'mask' });
    for (const [ollamaHost, masked] of [['http://10.0.0.5:11434', true], ['http://localhost:11434', false]] as const) {
      mocks.config = { provider: 'ollama', ollamaHost };
      const bodies: string[] = [];
      vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith('/api/tags')) return new Response('{"models":[]}', { status: 200 });
        bodies.push(String(init?.body));
        return new Response(JSON.stringify({ message: { content: '[주민등록번호-1]' }, done: true }), { status: 200 });
      }));
      const reply = await streamChat([{ role: 'user', content: RRN }]);
      expect(bodies.join('').includes('900101')).toBe(!masked);
      expect(reply).toBe(masked ? RRN : '[주민등록번호-1]');
    }
  });
});
