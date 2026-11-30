import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Exercises the real cli/ai-client.ts (not an inline copy) with the SDKs and
// config mocked, so model IDs and request parameters are checked as shipped.

const mocks = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  anthropicStream: vi.fn(),
  openaiCreate: vi.fn(),
}));

vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = { stream: mocks.anthropicStream };
  },
}));

vi.mock('openai', () => ({
  default: class {
    chat = { completions: { create: mocks.openaiCreate } };
  },
}));

vi.mock('../utils.js', () => ({
  readConfig: () => ({ ...mocks.config }),
  trackCost: vi.fn(),
  trackTokens: vi.fn(),
  estimateTokens: (text: string) => Math.ceil(text.length / 4),
  colors: new Proxy({}, { get: () => (s: string) => s }),
}));

import {
  ANTHROPIC_MODELS,
  DEFAULT_MODELS,
  FAST_MODELS,
  anthropicAcceptsSampling,
  askAI,
  findModelShortcut,
  getAvailableProviders,
  listAvailableModels,
  openAIOutputParams,
  resolveModelShortcut,
  resolveProviderConfig,
  setSystemPromptOverride,
  streamChat,
  toAnthropicMessages,
} from '../ai-client.js';

function textStream(text: string) {
  return {
    async *[Symbol.asyncIterator]() {
      yield { type: 'content_block_delta', delta: { type: 'text_delta', text } };
    },
  };
}

const savedEnv = { ...process.env };

beforeEach(() => {
  mocks.config = {};
  mocks.anthropicStream.mockReset().mockImplementation(() => textStream('ok'));
  mocks.openaiCreate.mockReset();
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.OPENAI_API_KEY;
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
});

afterEach(() => {
  process.env = { ...savedEnv };
  vi.unstubAllGlobals();
});

describe('Claude model shortcuts', () => {
  it.each([
    ['claude', 'claude-opus-5-5'],
    ['claude-opus', 'claude-opus-5-5'],
    ['claude-sonnet', 'claude-sonnet-5-5'],
    ['claude-haiku', 'claude-haiku-5-5'],
    ['claude-fable', 'claude-fable-5-2'],
    ['  Claude-Sonnet ', 'claude-sonnet-5-5'],
  ])('resolves "%s" to %s', (input, model) => {
    expect(resolveModelShortcut(input)).toEqual({ provider: 'anthropic', model });
  });

  it('defaults to Claude Opus 5.5 and uses Haiku 5.5 as the fast model', () => {
    expect(DEFAULT_MODELS.anthropic).toBe('claude-opus-5-5');
    expect(FAST_MODELS.anthropic).toBe('claude-haiku-5-5');
    expect(ANTHROPIC_MODELS).toEqual({
      opus: 'claude-opus-5-5',
      sonnet: 'claude-sonnet-5-5',
      haiku: 'claude-haiku-5-5',
      fable: 'claude-fable-5-2',
    });
  });

  it('never resolves a shortcut to a dated or retired Claude ID', () => {
    for (const name of listAvailableModels()) {
      const resolved = resolveModelShortcut(name);
      if (resolved?.provider !== 'anthropic') continue;
      expect(resolved.model, name).toMatch(/^claude-[a-z]+-\d+(-\d)?$/);
      expect(resolved.model, name).not.toMatch(/-20\d{6}$/);
    }
  });
});

describe('anthropicAcceptsSampling', () => {
  it.each([
    'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2', 'claude-fable-5-1', 'claude-fable-5',
    'claude-opus-5', 'claude-sonnet-5', 'claude-opus-4-8', 'claude-opus-4-7', 'claude-mythos-5-1',
    'anthropic.claude-opus-5-5', 'claude-opus-6',
  ])('omits temperature for %s', (model) => {
    expect(anthropicAcceptsSampling(model)).toBe(false);
  });

  it.each([
    'claude-sonnet-4-6', 'claude-opus-4-6', 'claude-haiku-4-5', 'claude-haiku-4-5-20251001',
    'claude-sonnet-4-20250514', 'claude-opus-4-1-20250805', 'claude-3-5-sonnet-20241022', 'claude-3-haiku-20240307',
  ])('keeps temperature for %s', (model) => {
    expect(anthropicAcceptsSampling(model)).toBe(true);
  });
});

describe('resolveProviderConfig', () => {
  it('auto-detects Anthropic with the current default model', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant';
    const config = await resolveProviderConfig();
    expect(config).toMatchObject({ provider: 'anthropic', model: 'claude-opus-5-5', maxTokens: 4096, temperature: 0.7 });
  });

  it('keeps an explicit temperature of 0 and an explicit maxTokens', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant';
    mocks.config = { provider: 'anthropic', temperature: 0, maxTokens: 1024 };
    const config = await resolveProviderConfig();
    expect(config.temperature).toBe(0);
    expect(config.maxTokens).toBe(1024);
  });

  it('still uses a model named in the config', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant';
    mocks.config = { provider: 'anthropic', model: 'claude-sonnet-4-6' };
    expect((await resolveProviderConfig()).model).toBe('claude-sonnet-4-6');
  });

  it('reports the current Anthropic default in getAvailableProviders', async () => {
    const providers = await getAvailableProviders();
    expect(providers.find(p => p.provider === 'anthropic')?.model).toBe('claude-opus-5-5');
  });
});

describe('streamChat → Anthropic request', () => {
  const messages = [
    { role: 'system' as const, content: 'sys' },
    { role: 'user' as const, content: 'hi' },
  ];

  it('does not send temperature to Claude Opus 5.5', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant';
    mocks.config = { provider: 'anthropic', temperature: 0.7 };
    const text = await streamChat(messages);

    expect(text).toBe('ok');
    const [request] = mocks.anthropicStream.mock.calls[0];
    expect(request).toMatchObject({ model: 'claude-opus-5-5', max_tokens: 4096, system: 'sys' });
    expect(request).not.toHaveProperty('temperature');
  });

  it('forwards temperature 0 to a model that still accepts it', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant';
    mocks.config = { provider: 'anthropic', temperature: 0 };
    await streamChat(messages, {}, 'anthropic', 'claude-sonnet-4-6');

    const [request] = mocks.anthropicStream.mock.calls[0];
    expect(request).toMatchObject({ model: 'claude-sonnet-4-6', temperature: 0 });
  });
});

describe('model names typed in chat (/model, /<shortcut>)', () => {
  it.each(['hlep', 'exti', 'undo', 'llama-typo'])('does not turn "%s" into an Ollama model', (name) => {
    expect(resolveModelShortcut(name)).toBeNull();
    expect(findModelShortcut(name)).toBeNull();
  });

  it.each([
    ['claude-sonnet-5-5', 'anthropic'],
    ['claude-opus-4-7', 'anthropic'],
    ['gpt-4-turbo', 'openai'],
    ['o1', 'openai'],
    ['o4-mini', 'openai'],
    ['qwen2.5-coder:7b', 'ollama'],
  ])('recognizes the full model ID %s as %s', (model, provider) => {
    expect(resolveModelShortcut(model)).toEqual({ provider, model });
  });

  it('accepts only exact shortcuts as bare slash commands', () => {
    expect(findModelShortcut('gpt-4o')).toEqual({ provider: 'openai', model: 'gpt-4o' });
    expect(findModelShortcut('claude-sonnet-5-5')).toBeNull();
  });
});

describe('resolveProviderConfig with a chosen provider', () => {
  it('never pairs a provider with another provider\'s model', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant';
    mocks.config = { provider: 'ollama', model: 'llama3.2' };
    const config = await resolveProviderConfig('anthropic');
    expect(config).toMatchObject({ provider: 'anthropic', model: 'claude-opus-5-5' });
  });

  it('reports a chosen provider that is unavailable instead of using another one', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant';
    mocks.config = { provider: 'ollama' };
    await expect(resolveProviderConfig()).rejects.toThrow(/Ollama is selected, but it is not running/);
    await expect(resolveProviderConfig('ollama', 'llama3.2')).rejects.toThrow(/Ollama is selected/);

    mocks.config = { provider: 'openai' };
    await expect(resolveProviderConfig()).rejects.toThrow(/OpenAI is selected, but no API key/);
  });

  it('takes the provider from a full model ID when none is configured', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant';
    process.env.OPENAI_API_KEY = 'sk-oai';
    expect(await resolveProviderConfig(undefined, 'gpt-4o')).toMatchObject({ provider: 'openai', model: 'gpt-4o' });
  });
});

describe('toAnthropicMessages', () => {
  it('keeps every system message, so a compaction summary is not dropped', () => {
    const shaped = toAnthropicMessages([
      { role: 'system', content: 'MAIN' },
      { role: 'system', content: 'Previous conversation summary: SUMMARY' },
      { role: 'assistant', content: 'earlier answer' },
      { role: 'user', content: 'next question' },
    ]);
    expect(shaped.system).toBe('MAIN\n\nPrevious conversation summary: SUMMARY');
    expect(shaped.messages[0].role).toBe('user');
    expect(shaped.messages.slice(1)).toEqual([
      { role: 'assistant', content: 'earlier answer' },
      { role: 'user', content: 'next question' },
    ]);
  });
});

describe('OpenAI reasoning models', () => {
  it.each(['o1', 'o3', 'o3-mini', 'o4-mini', 'gpt-5', 'gpt-5-mini'])('sends max_completion_tokens and no temperature to %s', (model) => {
    expect(openAIOutputParams(model, 4096, 0.7)).toEqual({ max_completion_tokens: 4096 });
  });

  it('keeps max_tokens and temperature for chat models', () => {
    expect(openAIOutputParams('gpt-4o', 1024, 0)).toEqual({ max_tokens: 1024, temperature: 0 });
  });

  it('shapes the request streamChat sends for o3', async () => {
    process.env.OPENAI_API_KEY = 'sk-oai';
    mocks.config = { provider: 'openai' };
    mocks.openaiCreate.mockResolvedValue({
      async *[Symbol.asyncIterator]() {
        yield { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] };
      },
    });
    await streamChat([{ role: 'user', content: 'hi' }], {}, 'openai', 'o3');
    const [request] = mocks.openaiCreate.mock.calls[0];
    expect(request).toMatchObject({ model: 'o3', max_completion_tokens: 4096 });
    expect(request).not.toHaveProperty('max_tokens');
    expect(request).not.toHaveProperty('temperature');
  });
});

describe('--system-prompt', () => {
  afterEach(() => setSystemPromptOverride(undefined));

  it('replaces the system prompt of every askAI call', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant';
    setSystemPromptOverride('MARKER PROMPT');
    await askAI('command prompt', 'question');
    expect(mocks.anthropicStream.mock.calls[0][0].system).toBe('MARKER PROMPT');
  });
});
