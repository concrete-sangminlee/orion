import { describe, it, expect, vi } from 'vitest';

// ─── Mock External Dependencies ──────────────────────────────────────────────

// Real chalk and ora, without colors.
vi.hoisted(() => {
  process.env.NO_COLOR = '1';
  process.env.FORCE_COLOR = '0';
});

vi.mock('@anthropic-ai/sdk', () => ({ default: vi.fn() }));
vi.mock('openai', () => ({ default: vi.fn() }));

// The real module, not a copy: a copy kept passing when the code changed.
import {
  resolveModelShortcut,
  listAvailableModels,
  getProviderDisplay,
} from '../ai-client.js';

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('resolveModelShortcut', () => {
  it('resolves "claude" to anthropic claude-opus-5-5', () => {
    const result = resolveModelShortcut('claude');
    expect(result).toEqual({ provider: 'anthropic', model: 'claude-opus-5-5' });
  });

  it('resolves "claude-opus" to anthropic claude-opus-5-5', () => {
    const result = resolveModelShortcut('claude-opus');
    expect(result).toEqual({ provider: 'anthropic', model: 'claude-opus-5-5' });
  });

  it('resolves "claude-haiku" to anthropic claude-haiku-5-5', () => {
    const result = resolveModelShortcut('claude-haiku');
    expect(result).toEqual({ provider: 'anthropic', model: 'claude-haiku-5-5' });
  });

  it('resolves "gpt" to openai gpt-4o', () => {
    const result = resolveModelShortcut('gpt');
    expect(result).toEqual({ provider: 'openai', model: 'gpt-4o' });
  });

  it('resolves "gpt-4o-mini" to openai gpt-4o-mini', () => {
    const result = resolveModelShortcut('gpt-4o-mini');
    expect(result).toEqual({ provider: 'openai', model: 'gpt-4o-mini' });
  });

  it('resolves "o3" to openai o3', () => {
    const result = resolveModelShortcut('o3');
    expect(result).toEqual({ provider: 'openai', model: 'o3' });
  });

  it('resolves "ollama" to ollama llama3.2', () => {
    const result = resolveModelShortcut('ollama');
    expect(result).toEqual({ provider: 'ollama', model: 'llama3.2' });
  });

  it('resolves "llama" to ollama llama3.2', () => {
    const result = resolveModelShortcut('llama');
    expect(result).toEqual({ provider: 'ollama', model: 'llama3.2' });
  });

  it('resolves "deepseek" to ollama deepseek-coder-v2', () => {
    const result = resolveModelShortcut('deepseek');
    expect(result).toEqual({ provider: 'ollama', model: 'deepseek-coder-v2' });
  });

  it('resolves "mistral" to ollama mistral', () => {
    const result = resolveModelShortcut('mistral');
    expect(result).toEqual({ provider: 'ollama', model: 'mistral' });
  });

  it('resolves "codex" to openai gpt-4o', () => {
    const result = resolveModelShortcut('codex');
    expect(result).toEqual({ provider: 'openai', model: 'gpt-4o' });
  });

  it('is case-insensitive', () => {
    const result = resolveModelShortcut('CLAUDE');
    expect(result).toEqual({ provider: 'anthropic', model: 'claude-opus-5-5' });
  });

  it('trims whitespace', () => {
    const result = resolveModelShortcut('  gpt  ');
    expect(result).toEqual({ provider: 'openai', model: 'gpt-4o' });
  });

  it('does not turn an unknown name into an Ollama model (typos stay typos)', () => {
    expect(resolveModelShortcut('my-custom-model')).toBeNull();
    // A tagged Ollama name is recognizable as one.
    expect(resolveModelShortcut('my-custom-model:latest')).toEqual({ provider: 'ollama', model: 'my-custom-model:latest' });
  });

  it('returns null for inputs that look like API keys', () => {
    const result = resolveModelShortcut('sk-1234567890');
    expect(result).toBeNull();
  });
});

describe('listAvailableModels', () => {
  it('returns an array of model shortcut names', () => {
    const models = listAvailableModels();
    expect(Array.isArray(models)).toBe(true);
    expect(models.length).toBeGreaterThan(0);
  });

  it('includes all major provider shortcuts', () => {
    const models = listAvailableModels();
    expect(models).toContain('claude');
    expect(models).toContain('gpt');
    expect(models).toContain('ollama');
    expect(models).toContain('llama');
    expect(models).toContain('mistral');
  });

  it('includes all anthropic shortcuts', () => {
    const models = listAvailableModels();
    expect(models).toContain('claude-opus');
    expect(models).toContain('claude-sonnet');
    expect(models).toContain('claude-haiku');
    expect(models).toContain('claude-fable');
  });

  it('includes all openai shortcuts', () => {
    const models = listAvailableModels();
    expect(models).toContain('gpt-4o');
    expect(models).toContain('gpt-4o-mini');
    expect(models).toContain('o3');
    expect(models).toContain('o3-mini');
  });

  it('includes ollama model shortcuts', () => {
    const models = listAvailableModels();
    expect(models).toContain('deepseek');
    expect(models).toContain('codellama');
    expect(models).toContain('phi3');
    expect(models).toContain('gemma2');
  });
});

describe('getProviderDisplay', () => {
  it('returns Claude info for anthropic', () => {
    const display = getProviderDisplay('anthropic');
    expect(display.name).toBe('Claude');
    expect(display.badge).toContain('Claude');
  });

  it('returns GPT info for openai', () => {
    const display = getProviderDisplay('openai');
    expect(display.name).toBe('GPT');
    expect(display.badge).toContain('GPT');
  });

  it('returns Ollama info for ollama', () => {
    const display = getProviderDisplay('ollama');
    expect(display.name).toBe('Ollama');
    expect(display.badge).toContain('Ollama');
  });
});
