/**
 * Orion CLI - Unified AI Client
 * Supports Anthropic, OpenAI, and Ollama providers
 * Hot-switching between providers with conversation preservation
 */

import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import chalk from 'chalk';
import { readConfig, colors, trackCost, trackTokens, estimateTokens } from './utils.js';
import { getActiveCommandName, setActiveCommandName } from './pipeline.js';
import { getCliPrivacyGate } from './privacy.js';

// ─── Types ───────────────────────────────────────────────────────────────────

export interface AIMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface AIStreamCallbacks {
  onToken?: (token: string) => void;
  onComplete?: (fullText: string) => void;
  onError?: (error: Error) => void;
}

export type AIProvider = 'anthropic' | 'openai' | 'ollama';

export interface AIRequestOptions {
  /**
   * Reject a reply the provider cut off at the output-token limit. Commands
   * that save the reply as a whole file set this so a truncated file is never
   * written over the original.
   */
  requireComplete?: boolean;
}

/** What a provider stream produced, and whether it stopped at max tokens. */
interface StreamResult {
  text: string;
  truncated: boolean;
  /** The stream ended without the provider's end marker (connection cut). */
  interrupted?: boolean;
}

interface ProviderConfig {
  provider: AIProvider;
  model: string;
  apiKey?: string;
  baseUrl?: string;
  /** Ollama only: the server forwards this model's requests to another host, or that is unknown. */
  remote?: boolean;
  maxTokens: number;
  temperature: number;
}

// ─── Provider Display Names & Colors ─────────────────────────────────────────

const PROVIDER_DISPLAY: Record<AIProvider, { name: string; color: (s: string) => string; badge: string }> = {
  anthropic: { name: 'Claude', color: chalk.hex('#D4A574'), badge: chalk.bgHex('#D4A574').black.bold(' Claude ') },
  openai: { name: 'GPT', color: chalk.hex('#74AA9C'), badge: chalk.bgHex('#74AA9C').black.bold(' GPT ') },
  ollama: { name: 'Ollama', color: chalk.hex('#FFFFFF'), badge: chalk.bgWhite.black.bold(' Ollama ') },
};

// ─── Model IDs ───────────────────────────────────────────────────────────────

/** Current Anthropic model IDs (aliases, no date suffix). */
export const ANTHROPIC_MODELS = {
  opus: 'claude-opus-5-5',
  sonnet: 'claude-sonnet-5-5',
  haiku: 'claude-haiku-5-5',
  fable: 'claude-fable-5-2',
} as const;

/** Default model per provider when neither the user nor the config names one. */
export const DEFAULT_MODELS: Record<AIProvider, string> = {
  anthropic: ANTHROPIC_MODELS.opus,
  openai: 'gpt-4o',
  ollama: 'llama3.2',
};

/** Lighter model per cloud provider, used by the chat `/fast` toggle. */
export const FAST_MODELS = {
  anthropic: ANTHROPIC_MODELS.haiku,
  openai: 'gpt-4o-mini',
} as const;

export const MODEL_SHORTCUTS: Record<string, { provider: AIProvider; model: string }> = {
  'claude': { provider: 'anthropic', model: DEFAULT_MODELS.anthropic },
  'claude-opus': { provider: 'anthropic', model: ANTHROPIC_MODELS.opus },
  'claude-sonnet': { provider: 'anthropic', model: ANTHROPIC_MODELS.sonnet },
  'claude-haiku': { provider: 'anthropic', model: ANTHROPIC_MODELS.haiku },
  'claude-fable': { provider: 'anthropic', model: ANTHROPIC_MODELS.fable },
  'gpt': { provider: 'openai', model: 'gpt-4o' },
  'gpt-4o': { provider: 'openai', model: 'gpt-4o' },
  'gpt-4o-mini': { provider: 'openai', model: 'gpt-4o-mini' },
  'o3': { provider: 'openai', model: 'o3' },
  'o3-mini': { provider: 'openai', model: 'o3-mini' },
  'codex': { provider: 'openai', model: 'gpt-4o' },
  'ollama': { provider: 'ollama', model: 'llama3.2' },
  'llama': { provider: 'ollama', model: 'llama3.2' },
  'llama3': { provider: 'ollama', model: 'llama3.2' },
  'llama3.1': { provider: 'ollama', model: 'llama3.1' },
  'llama3.2': { provider: 'ollama', model: 'llama3.2' },
  'llama3.3': { provider: 'ollama', model: 'llama3.3' },
  'codellama': { provider: 'ollama', model: 'codellama' },
  'deepseek': { provider: 'ollama', model: 'deepseek-coder-v2' },
  'deepseek-coder': { provider: 'ollama', model: 'deepseek-coder-v2' },
  'deepseek-r1': { provider: 'ollama', model: 'deepseek-r1' },
  'mistral': { provider: 'ollama', model: 'mistral' },
  'mixtral': { provider: 'ollama', model: 'mixtral' },
  'gemma': { provider: 'ollama', model: 'gemma2' },
  'gemma2': { provider: 'ollama', model: 'gemma2' },
  'phi': { provider: 'ollama', model: 'phi3' },
  'phi3': { provider: 'ollama', model: 'phi3' },
  'qwen': { provider: 'ollama', model: 'qwen2.5-coder' },
  'qwen2.5': { provider: 'ollama', model: 'qwen2.5-coder' },
  'starcoder': { provider: 'ollama', model: 'starcoder2' },
  'codegemma': { provider: 'ollama', model: 'codegemma' },
  'wizardcoder': { provider: 'ollama', model: 'wizardcoder' },
  'yi': { provider: 'ollama', model: 'yi' },
  'command-r': { provider: 'ollama', model: 'command-r' },
};

export function getProviderDisplay(provider: AIProvider) {
  return PROVIDER_DISPLAY[provider] || PROVIDER_DISPLAY.ollama;
}

/** The shortcut named exactly `input` (e.g. "claude-sonnet", "gpt-4o", "llama3"), if any. */
export function findModelShortcut(input: string): { provider: AIProvider; model: string } | null {
  return MODEL_SHORTCUTS[input.toLowerCase().trim()] ?? null;
}

/**
 * The provider a full model ID belongs to: `claude-…` is Anthropic,
 * `gpt-…`/`o1`…`o9`/`chatgpt-…` is OpenAI, and a tagged name such as
 * `qwen2.5-coder:7b` is Ollama. Other names are not recognized.
 */
export function inferProviderFromModelId(model: string): AIProvider | null {
  const id = model.toLowerCase().trim();
  if (/^claude-[a-z0-9.-]+$/.test(id)) return 'anthropic';
  if (/^(gpt-|chatgpt-|o\d)[a-z0-9.-]*$/.test(id)) return 'openai';
  if (/^[a-z0-9][a-z0-9._-]*:[a-z0-9._-]+$/.test(id)) return 'ollama';
  return null;
}

/**
 * A shortcut, or a full model ID whose provider is recognizable. Anything
 * else is null: a typo such as "hlep" must not become an Ollama model.
 */
export function resolveModelShortcut(input: string): { provider: AIProvider; model: string } | null {
  const shortcut = findModelShortcut(input);
  if (shortcut) return shortcut;
  const model = input.trim();
  const provider = inferProviderFromModelId(model);
  return provider ? { provider, model: model.toLowerCase() } : null;
}

/** List Ollama models installed locally */
export async function listOllamaModels(host?: string): Promise<string[]> {
  try {
    const baseUrl = host || 'http://localhost:11434';
    const res = await fetch(`${baseUrl}/api/tags`);
    if (!res.ok) return [];
    const data = await res.json() as { models?: { name: string }[] };
    return (data.models || []).map(m => m.name);
  } catch { return []; }
}

export function listAvailableModels(): string[] {
  return Object.keys(MODEL_SHORTCUTS);
}

// ─── Ollama Detection ────────────────────────────────────────────────────────

/** The model list of a running Ollama (null when its reply is unusable), or false when none answers. */
async function probeOllama(host: string = 'http://localhost:11434'): Promise<{ tags: unknown } | false> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2000);
  try {
    const response = await fetch(`${host}/api/tags`, { signal: controller.signal });
    if (!response.ok) return false;
    return { tags: await response.json().catch(() => null) };
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

/** `registry.ollama.ai/library/x`, `library/x` and `x` name the same model as `x:latest`. */
function canonicalOllamaName(name: string): string {
  const short = name.trim().toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^registry\.ollama\.ai\//, '')
    .replace(/^library\//, '');
  return /:[^/]*$/.test(short) ? short : `${short}:latest`;
}

/**
 * Whether Ollama forwards `model` to another host (ollama.com). A copy of a
 * cloud model (`ollama cp gpt-oss:120b-cloud mine`) has any name, so only the
 * `/api/tags` reply tells.
 *
 * Without a usable reply this says yes: the text is then masked as for any
 * cloud model (or refused under "block"), which costs a local model little,
 * while a wrong no would send client data out as it is. A model missing from a
 * usable list is not remote: Ollama answers "not found" itself.
 */
export function isForwardedOllamaModel(tags: unknown, model: string): boolean {
  const models = (tags as { models?: unknown } | null)?.models;
  if (!Array.isArray(models)) return true;
  const wanted = canonicalOllamaName(model);
  return (models as Array<{ name?: unknown; model?: unknown; remote_host?: unknown; remote_model?: unknown } | null>)
    .some(tag => !!(tag?.remote_host || tag?.remote_model)
      && [tag.name, tag.model].some(name => typeof name === 'string' && canonicalOllamaName(name) === wanted));
}

// ─── Available Providers ─────────────────────────────────────────────────────

export interface AvailableProvider {
  provider: AIProvider;
  model: string;
  available: boolean;
  reason?: string;
}

export async function getAvailableProviders(): Promise<AvailableProvider[]> {
  const config = readConfig();
  const anthropicKey = process.env.ANTHROPIC_API_KEY || config.anthropicApiKey;
  const openaiKey = process.env.OPENAI_API_KEY || config.openaiApiKey;
  const ollamaHost = config.ollamaHost || 'http://localhost:11434';
  const ollamaUp = !!(await probeOllama(ollamaHost));

  return [
    {
      provider: 'anthropic',
      model: config.provider === 'anthropic' && config.model ? config.model : DEFAULT_MODELS.anthropic,
      available: !!anthropicKey,
      reason: anthropicKey ? undefined : 'No ANTHROPIC_API_KEY',
    },
    {
      provider: 'openai',
      model: config.provider === 'openai' && config.model ? config.model : DEFAULT_MODELS.openai,
      available: !!openaiKey,
      reason: openaiKey ? undefined : 'No OPENAI_API_KEY',
    },
    {
      provider: 'ollama',
      model: config.provider === 'ollama' && config.model ? config.model : DEFAULT_MODELS.ollama,
      available: ollamaUp,
      reason: ollamaUp ? undefined : 'Ollama not running',
    },
  ];
}

// ─── Resolve Provider Config ─────────────────────────────────────────────────

export async function resolveProviderConfig(overrideProvider?: AIProvider, overrideModel?: string): Promise<ProviderConfig> {
  const config = readConfig();

  const anthropicKey = process.env.ANTHROPIC_API_KEY || config.anthropicApiKey;
  const openaiKey = process.env.OPENAI_API_KEY || config.openaiApiKey;
  const ollamaHost = config.ollamaHost || 'http://localhost:11434';
  // `??` so an explicit 0 (e.g. temperature 0 for deterministic output) is kept.
  const maxTokens = config.maxTokens ?? 4096;
  const temperature = config.temperature ?? 0.7;

  // A provider named by the caller, the config, or the model ID itself.
  const targetProvider = overrideProvider
    || config.provider
    || (overrideModel ? inferProviderFromModelId(overrideModel) ?? undefined : undefined);
  // The configured model belongs to the configured provider only.
  const modelFor = (provider: AIProvider) =>
    overrideModel || (config.provider === provider ? config.model : undefined) || DEFAULT_MODELS[provider];

  // A chosen provider that is unavailable is an error. Falling back to
  // another one would send code to a cloud provider (and bill it) when the
  // user chose a local model, or the other way around.
  if (targetProvider === 'anthropic') {
    if (!anthropicKey) {
      throw new Error('Anthropic is selected, but no API key is set. Set ANTHROPIC_API_KEY or add a key with `orion config`.');
    }
    return { provider: 'anthropic', model: modelFor('anthropic'), apiKey: anthropicKey, maxTokens, temperature };
  }

  if (targetProvider === 'openai') {
    if (!openaiKey) {
      throw new Error('OpenAI is selected, but no API key is set. Set OPENAI_API_KEY or add a key with `orion config`.');
    }
    return { provider: 'openai', model: modelFor('openai'), apiKey: openaiKey, maxTokens, temperature };
  }

  if (targetProvider === 'ollama') {
    const ollama = await probeOllama(ollamaHost);
    if (!ollama) {
      throw new Error(`Ollama is selected, but it is not running at ${ollamaHost}. Start it with \`ollama serve\`, or choose another provider with \`orion config\`.`);
    }
    const model = modelFor('ollama');
    return { provider: 'ollama', model, baseUrl: ollamaHost, remote: isForwardedOllamaModel(ollama.tags, model), maxTokens, temperature };
  }

  // No provider chosen: try Anthropic first (best quality), then OpenAI, then Ollama
  if (anthropicKey) {
    return { provider: 'anthropic', model: overrideModel || DEFAULT_MODELS.anthropic, apiKey: anthropicKey, maxTokens, temperature };
  }
  if (openaiKey) {
    return { provider: 'openai', model: overrideModel || DEFAULT_MODELS.openai, apiKey: openaiKey, maxTokens, temperature };
  }
  const ollama = await probeOllama(ollamaHost);
  if (ollama) {
    const model = overrideModel || DEFAULT_MODELS.ollama;
    return { provider: 'ollama', model, baseUrl: ollamaHost, remote: isForwardedOllamaModel(ollama.tags, model), maxTokens, temperature };
  }

  throw new Error(
    `No AI provider available. ` +
    `Set ANTHROPIC_API_KEY, OPENAI_API_KEY, start Ollama, or run orion config.`
  );
}

// ─── Stream via Anthropic ────────────────────────────────────────────────────

/**
 * Anthropic takes one system prompt, outside the message list, and a list
 * that starts with a user turn. Every system message is kept (chat adds its
 * summary of compacted history as a second one), and a list that would start
 * with an assistant turn gets a user turn before it.
 */
export function toAnthropicMessages(messages: AIMessage[]): {
  system: string;
  messages: { role: 'user' | 'assistant'; content: string }[];
} {
  const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
  const chat = messages
    .filter(m => m.role !== 'system')
    .map(m => ({ role: m.role as 'user' | 'assistant', content: m.content }));
  if (chat[0]?.role === 'assistant') {
    chat.unshift({ role: 'user', content: '(Earlier conversation summarized in the system prompt.)' });
  }
  return { system, messages: chat };
}

async function streamAnthropic(
  messages: AIMessage[],
  config: ProviderConfig,
  callbacks: AIStreamCallbacks
): Promise<StreamResult> {
  const client = new Anthropic({ apiKey: config.apiKey });

  const { system, messages: chatMessages } = toAnthropicMessages(messages);

  let fullText = '';
  let truncated = false;

  const stream = client.messages.stream({
    model: config.model,
    max_tokens: config.maxTokens,
    // No temperature for Claude: API version 2026-10-21 (sent by SDK 1.x)
    // rejects sampling parameters on every model. The setting applies to
    // OpenAI and Ollama.
    system,
    messages: chatMessages,
  });

  for await (const event of stream) {
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      const token = event.delta.text;
      fullText += token;
      callbacks.onToken?.(token);
    } else if (event.type === 'message_delta' && event.delta.stop_reason === 'max_tokens') {
      truncated = true;
    }
  }

  return { text: fullText, truncated };
}

// ─── Stream via OpenAI ───────────────────────────────────────────────────────

/**
 * Reasoning models (o1, o3, o4-mini, GPT-5, …) reject `max_tokens` and any
 * temperature but the default; they take `max_completion_tokens`.
 */
export function openAIOutputParams(model: string, maxTokens: number, temperature: number):
  { max_tokens: number; temperature: number } | { max_completion_tokens: number } {
  return /^(o\d|gpt-5)/i.test(model)
    ? { max_completion_tokens: maxTokens }
    : { max_tokens: maxTokens, temperature };
}

async function streamOpenAI(
  messages: AIMessage[],
  config: ProviderConfig,
  callbacks: AIStreamCallbacks
): Promise<StreamResult> {
  const client = new OpenAI({ apiKey: config.apiKey });

  let fullText = '';
  let truncated = false;

  const stream = await client.chat.completions.create({
    model: config.model,
    ...openAIOutputParams(config.model, config.maxTokens, config.temperature),
    messages: messages.map(m => ({ role: m.role, content: m.content })),
    stream: true,
  });

  for await (const chunk of stream) {
    const choice = chunk.choices[0];
    const token = choice?.delta?.content || '';
    if (token) {
      fullText += token;
      callbacks.onToken?.(token);
    }
    if (choice?.finish_reason === 'length') truncated = true;
  }

  return { text: fullText, truncated };
}

// ─── Stream via Ollama ───────────────────────────────────────────────────────

async function streamOllama(
  messages: AIMessage[],
  config: ProviderConfig,
  callbacks: AIStreamCallbacks
): Promise<StreamResult> {
  const baseUrl = config.baseUrl || 'http://localhost:11434';
  const request = (stream: boolean): RequestInit => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: config.model,
      messages: messages.map(m => ({ role: m.role, content: m.content })),
      stream,
      options: { temperature: config.temperature, num_predict: config.maxTokens },
    }),
  });

  // Only a failure to start the stream falls back to a non-streaming request.
  // Once tokens have been handed to the caller, retrying would repeat them.
  let response: Response | undefined;
  try {
    response = await fetch(`${baseUrl}/api/chat`, request(true));
  } catch {
    response = undefined;
  }

  if (!response || !response.ok || !response.body) {
    const fallback = await fetch(`${baseUrl}/api/chat`, request(false));
    const data = await fallback.json().catch(() => ({})) as {
      message?: { content?: string }; done?: boolean; done_reason?: string; error?: string;
    };
    if (data.error) throw new Error(`Ollama error: ${data.error}`);
    if (!fallback.ok) throw new Error(`Ollama error: ${fallback.status} ${fallback.statusText}`);
    const text = data.message?.content || '';
    callbacks.onToken?.(text);
    return { text, truncated: data.done_reason === 'length', interrupted: data.done !== true };
  }

  let fullText = '';
  let truncated = false;
  let finished = false;

  const handleLine = (line: string) => {
    let data: { message?: { content?: string }; done?: boolean; done_reason?: string; error?: string };
    try {
      data = JSON.parse(line);
    } catch {
      return; // not a JSON line
    }
    // Ollama reports failures mid-stream (model unloaded, out of memory) as
    // an {"error": ...} line; the reply so far is not the answer.
    if (data.error) throw new Error(`Ollama error: ${data.error}`);
    if (data.message?.content) {
      fullText += data.message.content;
      callbacks.onToken?.(data.message.content);
    }
    if (data.done_reason === 'length') truncated = true;
    if (data.done === true) finished = true;
  };

  // A network read can end mid-line; keep the partial line for the next
  // read, or its tokens (or the final done_reason) would be lost.
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    pending += decoder.decode(value, { stream: true });
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() ?? '';
    lines.filter(Boolean).forEach(handleLine);
  }
  pending += decoder.decode();
  if (pending.trim()) handleLine(pending);

  // Without a final "done": true line the stream was cut off.
  return { text: fullText, truncated, interrupted: !finished };
}

// ─── Public API ──────────────────────────────────────────────────────────────

// ─── Active Command Tracking (for cost attribution) ──────────────────────────

// The running command is recorded by the CLI entry (pipeline.ts); this setter
// is kept for callers that set it themselves.

/** Set the active command name for cost tracking attribution. */
export function setActiveCommand(command: string): void {
  setActiveCommandName(command);
}

export async function streamChat(
  messages: AIMessage[],
  callbacks: AIStreamCallbacks = {},
  overrideProvider?: AIProvider,
  overrideModel?: string,
  options: AIRequestOptions = {}
): Promise<string> {
  const config = await resolveProviderConfig(overrideProvider, overrideModel);

  try {
    // The app's client-data protection: cloud providers (and an Ollama host on
    // another machine, and a model Ollama forwards) get identifiers masked, or
    // nothing under "block".
    const outbound = getCliPrivacyGate().prepare({
      feature: 'chat',
      provider: `${config.provider} (CLI)`,
      model: config.model,
      endpoint: config.provider === 'ollama' ? (config.baseUrl || 'http://localhost:11434') : config.baseUrl,
      remote: config.remote,
      texts: messages.map(m => m.content),
    });
    const sent: AIMessage[] = messages.map((m, i) => ({ ...m, content: outbound.texts[i] }));
    const restorer = outbound.streamRestorer();
    const streamCallbacks: AIStreamCallbacks = {
      ...callbacks,
      onToken: callbacks.onToken && ((token: string) => {
        const text = restorer.push(token);
        if (text) callbacks.onToken?.(text);
      }),
    };

    // Estimate input tokens from all messages
    const inputTokens = estimateTokens(sent.map(m => m.content).join(''));

    let result: StreamResult;
    switch (config.provider) {
      case 'anthropic':
        result = await streamAnthropic(sent, config, streamCallbacks);
        break;
      case 'openai':
        result = await streamOpenAI(sent, config, streamCallbacks);
        break;
      case 'ollama':
        result = await streamOllama(sent, config, streamCallbacks);
        break;
      default:
        throw new Error(`Unknown provider: ${config.provider}`);
    }
    const rest = restorer.flush();
    if (rest) callbacks.onToken?.(rest);

    // The tokens were spent even if the reply is rejected below.
    const outputTokens = estimateTokens(result.text);
    trackCost(config.provider, config.model, inputTokens, outputTokens, getActiveCommandName());
    trackTokens(config.provider, inputTokens + outputTokens);

    if (result.interrupted && options.requireComplete) {
      throw new Error(
        'The AI response ended before the provider marked it complete (the connection was cut), so it was not used. Try again.'
      );
    }
    if (result.truncated && options.requireComplete) {
      throw new Error(
        `The AI response hit the ${config.maxTokens}-token output limit and is incomplete, so it was not used. ` +
        'Raise "Max Tokens" with `orion config`, or work on a smaller file.'
      );
    }

    const text = outbound.restore(result.text);
    callbacks.onComplete?.(text);
    return text;
  } catch (err: any) {
    callbacks.onError?.(err);
    throw err;
  }
}

// ─── Global system prompt override (--system-prompt) ────────────────────────

let systemPromptOverride: string | undefined;

/** Set by the CLI's `--system-prompt` flag; replaces each command's own system prompt. */
export function setSystemPromptOverride(prompt: string | undefined): void {
  systemPromptOverride = prompt?.trim() ? prompt : undefined;
}

export async function askAI(
  systemPrompt: string,
  userMessage: string,
  callbacks: AIStreamCallbacks = {},
  options: AIRequestOptions = {}
): Promise<string> {
  const messages: AIMessage[] = [
    { role: 'system', content: systemPromptOverride ?? systemPrompt },
    { role: 'user', content: userMessage },
  ];
  return streamChat(messages, callbacks, undefined, undefined, options);
}

export async function getProviderInfo(overrideProvider?: AIProvider): Promise<{ provider: AIProvider; model: string }> {
  try {
    const config = await resolveProviderConfig(overrideProvider);
    return { provider: config.provider, model: config.model };
  } catch {
    return { provider: 'ollama', model: 'none' };
  }
}

export function createTerminalStreamCallbacks(): AIStreamCallbacks {
  return {
    onToken(token: string) {
      process.stdout.write(colors.ai(token));
    },
    onComplete() {
      process.stdout.write('\n');
    },
    onError(error: Error) {
      console.error(colors.error(`\nAI Error: ${error.message}`));
    },
  };
}
