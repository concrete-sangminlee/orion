import type Anthropic from '@anthropic-ai/sdk'
import type { OmoEvent } from './protocol'
import type { AiFeature } from '../../shared/privacy'
import { headWithoutCutIdentifier } from '../../shared/pii'
import { INTERRUPTED_NOTICE, TRUNCATED_NOTICE } from '../../shared/markdown-fences'
import { ollamaRoot } from '../ai/ollama-host'
import { localChatModels } from '../ai/ollama-models'
import { getPrivacyGate } from '../privacy/gate'

type EventHandler = ((event: OmoEvent) => void) | null

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface AIConfig {
  provider: string
  apiKey: string
  model: string
  baseURL?: string
}

/** The chat assistant is the only agent; its logs and status use this id. */
export const ASSISTANT_AGENT_ID = 'assistant'

function emit(handler: EventHandler, event: OmoEvent) {
  try { handler?.(event) } catch (err) { console.error('[AI Client] emit error:', err) }
}

function log(handler: EventHandler, message: string, logType: string = 'info') {
  emit(handler, { type: 'agent-log', payload: { agentId: ASSISTANT_AGENT_ID, message, logType } })
}

// ─── Model catalog ───────────────────────────────────────────────────────────

export const OLLAMA_BASE_URL = 'http://localhost:11434/v1'
export const NVIDIA_BASE_URL = 'https://integrate.api.nvidia.com/v1'
/** Moonshot AI (Kimi) OpenAI-compatible endpoint, international region. */
export const MOONSHOT_BASE_URL = 'https://api.moonshot.ai/v1'
/**
 * The providers' own endpoints. Always passed to the SDKs: without one they
 * read ANTHROPIC_BASE_URL and OPENAI_BASE_URL, and a shell that sets those for
 * another tool had the keys saved in Settings sent to that tool's server.
 */
export const ANTHROPIC_BASE_URL = 'https://api.anthropic.com'
export const OPENAI_BASE_URL = 'https://api.openai.com/v1'
/** Google Gemini API OpenAI-compatibility endpoint. */
export const GEMINI_OPENAI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/'

interface ModelEntry {
  provider: 'anthropic' | 'openai' | 'openai-compat' | 'nvidia'
  model: string
  /** Key in the API-key map the renderer sends via omoSetApiKeys. */
  keyName: string
  baseURL?: string
}

/**
 * UI model names (as sent by the renderer's model selector) mapped to the API
 * model they call. A name must describe the model it calls; every
 * non-OpenAI provider needs its own baseURL, or the OpenAI SDK sends the
 * request (and that provider's key) to api.openai.com.
 */
export const MODEL_CATALOG: Readonly<Record<string, ModelEntry>> = {
  'Claude Opus 5.5': { provider: 'anthropic', model: 'claude-opus-5-5', keyName: 'anthropic' },
  'GPT-6.1 Sol': { provider: 'openai', model: 'gpt-6.1-sol', keyName: 'openai' },
  'Kimi K3.1 Pro': { provider: 'openai-compat', model: 'kimi-k3.1-pro', keyName: 'kimi', baseURL: MOONSHOT_BASE_URL },
  'Gemini 3.6 Flash': { provider: 'openai-compat', model: 'gemini-3.6-flash', keyName: 'gemini', baseURL: GEMINI_OPENAI_BASE_URL },
  // NVIDIA NIM models (build.nvidia.com)
  'NVIDIA Llama': { provider: 'nvidia', model: 'meta/llama-3.3-70b-instruct', keyName: 'nvidia', baseURL: NVIDIA_BASE_URL },
  'NVIDIA Nemotron': { provider: 'nvidia', model: 'nvidia/llama-3.1-nemotron-70b-instruct', keyName: 'nvidia', baseURL: NVIDIA_BASE_URL },
  'DeepSeek R1': { provider: 'nvidia', model: 'deepseek-ai/deepseek-r1', keyName: 'nvidia', baseURL: NVIDIA_BASE_URL },
  'Qwen 2.5': { provider: 'nvidia', model: 'qwen/qwen2.5-72b-instruct', keyName: 'nvidia', baseURL: NVIDIA_BASE_URL },
}

// Map UI model names to actual API configs
export function resolveModel(selectedModel: string, apiKeys: Record<string, string>): AIConfig | null {
  // Ollama - no API key needed
  if (selectedModel === 'Ollama') return ollamaConfig()

  if (!Object.prototype.hasOwnProperty.call(MODEL_CATALOG, selectedModel)) return null
  const cfg = MODEL_CATALOG[selectedModel]

  const apiKey = apiKeys[cfg.keyName]
  if (!apiKey) return null

  return { provider: cfg.provider, apiKey, model: cfg.model, ...(cfg.baseURL && { baseURL: cfg.baseURL }) }
}

// ─── Provider calls ──────────────────────────────────────────────────────────

/**
 * Output cap for Claude. Thinking is always on for Claude Opus 5.5 and its
 * tokens count toward max_tokens, so leave room beyond the visible answer.
 */
const ANTHROPIC_MAX_TOKENS = 16000
/**
 * Output cap for OpenAI. GPT-6.x are reasoning models: they reject
 * `max_tokens` (use `max_completion_tokens`), and reasoning tokens count
 * toward the cap.
 */
const OPENAI_MAX_COMPLETION_TOKENS = 16000
/** Output cap for the other OpenAI-compatible providers (NVIDIA NIM, Moonshot, Gemini). */
const COMPAT_MAX_TOKENS = 4096

type OnChunk = (text: string) => void

/** A provider's reply, and why its end is missing, if it is. */
interface ProviderReply {
  text: string
  cutOff: CutOff | null
}

/** `limit`: stopped at the output cap. `interrupted`: broke off, or was stopped by a content filter. */
type CutOff = 'limit' | 'interrupted'

function anthropicCutOff(stopReason: string | null | undefined): CutOff | null {
  if (stopReason === 'max_tokens' || stopReason === 'model_context_window_exceeded') return 'limit'
  // Null: the stream ended before Claude said why it stopped.
  return stopReason === null || stopReason === 'refusal' ? 'interrupted' : null
}

function openAICutOff(finishReason: string | null | undefined): CutOff | null {
  // Ollama's OpenAI-compatible endpoint also reports its num_predict cap as 'length'.
  if (finishReason === 'length') return 'limit'
  return finishReason === 'content_filter' ? 'interrupted' : null
}

export interface CallOptions {
  /** Aborts the in-flight provider request; the call then rejects even if the reply already arrived. */
  signal?: AbortSignal
  /**
   * Earlier turns of the caller's conversation, oldest first. Nothing is kept
   * between calls, so a one-shot request (inline edit) simply omits it.
   */
  history?: readonly ChatMessage[]
  /** Extra system instructions for this call only, appended to the base system prompt. */
  systemPrompt?: string
  /** Which feature sends the request, for the transmission log. Defaults to `chat`. */
  feature?: AiFeature
}

/** Client options for a key saved in Settings; `authToken: null` keeps ANTHROPIC_AUTH_TOKEN out of it. */
export function anthropicClientOptions(apiKey: string) {
  return { apiKey, authToken: null, baseURL: ANTHROPIC_BASE_URL }
}

function toAnthropicRequest(config: AIConfig, messages: ChatMessage[]): Anthropic.MessageCreateParamsNonStreaming {
  return {
    model: config.model,
    max_tokens: ANTHROPIC_MAX_TOKENS,
    messages: messages.filter(m => m.role !== 'system').map(m => ({ role: m.role as 'user' | 'assistant', content: m.content })),
    system: messages.find(m => m.role === 'system')?.content || '',
  }
}

// Call Anthropic API; streams through onChunk when it is given
async function callAnthropic(config: AIConfig, messages: ChatMessage[], handler: EventHandler, onChunk?: OnChunk, signal?: AbortSignal): Promise<ProviderReply> {
  const AnthropicSDK = (await import('@anthropic-ai/sdk')).default
  const client = new AnthropicSDK(anthropicClientOptions(config.apiKey))
  const request = toAnthropicRequest(config, messages)

  if (!onChunk) {
    log(handler, 'Calling Claude API...', 'action')
    const response = await client.messages.create(request, { signal })
    return {
      text: response.content.map(b => (b.type === 'text' ? b.text : '')).join(''),
      cutOff: anthropicCutOff(response.stop_reason),
    }
  }

  log(handler, 'Calling Claude API (streaming)...', 'action')
  const stream = client.messages.stream(request, { signal })

  let fullText = ''
  stream.on('text', (text) => {
    fullText += text
    onChunk(text)
  })

  const final = await stream.finalMessage()
  return { text: fullText, cutOff: anthropicCutOff(final.stop_reason) }
}

function outputTokenLimit(config: AIConfig): { max_tokens?: number; max_completion_tokens?: number } {
  if (config.provider === 'ollama') return {}
  if (config.provider === 'openai') return { max_completion_tokens: OPENAI_MAX_COMPLETION_TOKENS }
  return { max_tokens: COMPAT_MAX_TOKENS }
}

// Call OpenAI-compatible API (OpenAI, Moonshot, Gemini, NVIDIA NIM, Ollama); streams through onChunk when it is given
async function callOpenAICompat(config: AIConfig, messages: ChatMessage[], handler: EventHandler, onChunk?: OnChunk, signal?: AbortSignal): Promise<ProviderReply> {
  const OpenAI = (await import('openai')).default
  const client = new OpenAI({
    apiKey: config.apiKey,
    baseURL: config.baseURL ?? OPENAI_BASE_URL,
    // The SDK adds OPENAI_ORG_ID and OPENAI_PROJECT_ID to every request; they are no other provider's business.
    ...(config.provider !== 'openai' && { organization: null, project: null }),
  })

  const label = config.provider === 'ollama' ? 'Ollama (local)' : config.provider === 'nvidia' ? `NVIDIA NIM (${config.model})` : config.provider
  const request = {
    model: config.model,
    messages: messages.map(m => ({ role: m.role, content: m.content })),
    ...outputTokenLimit(config),
  }

  if (!onChunk) {
    log(handler, `Calling ${label}...`, 'action')
    const response = await client.chat.completions.create(request, { signal })
    const choice = response.choices[0]
    return { text: choice?.message?.content || '', cutOff: openAICutOff(choice?.finish_reason) }
  }

  log(handler, `Calling ${label} (streaming)...`, 'action')
  const stream = await client.chat.completions.create({ ...request, stream: true }, { signal })

  let fullText = ''
  let finishReason: string | null = null
  for await (const chunk of stream) {
    const choice = chunk.choices[0]
    if (choice?.finish_reason) finishReason = choice.finish_reason
    const text = choice?.delta?.content || ''
    if (text) {
      fullText += text
      onChunk(text)
    }
  }

  // A server or proxy that closes the connection early ends the stream without
  // an error; only the missing finish reason tells the reply is not whole.
  return { text: fullText, cutOff: finishReason === null ? 'interrupted' : openAICutOff(finishReason) }
}

// Check if Ollama is running
let ollamaAvailable: boolean | null = null
let ollamaModels: string[] = []

export async function checkOllama(): Promise<{ available: boolean; models: string[] }> {
  try {
    // OLLAMA_HOST may be an https URL; http.get throws ERR_INVALID_PROTOCOL on one.
    const url = `${ollamaRoot()}/api/tags`
    const client = /^https:/i.test(url) ? await import('https') : await import('http')
    // Awaited: a throw from get() rejects this promise, and un-awaited that
    // rejection skipped the catch below and failed the caller's startOmo.
    return await new Promise((resolve) => {
      const req = client.get(url, { timeout: 2000 }, (res) => {
        let data = ''
        res.on('data', (chunk: string) => { data += chunk })
        res.on('end', () => {
          try {
            const json = JSON.parse(data)
            // Embedding models cannot chat; cloud models, picked here, would send the chat to ollama.com unasked.
            const models = localChatModels(json)
            ollamaAvailable = true
            ollamaModels = models
            console.log('[AI Client] Ollama available, models:', models)
            resolve({ available: true, models })
          } catch {
            ollamaAvailable = false
            resolve({ available: false, models: [] })
          }
        })
      })
      req.on('error', () => {
        ollamaAvailable = false
        resolve({ available: false, models: [] })
      })
      req.on('timeout', () => {
        req.destroy()
        ollamaAvailable = false
        resolve({ available: false, models: [] })
      })
    })
  } catch {
    ollamaAvailable = false
    return { available: false, models: [] }
  }
}

/** How long a turn waits for a fresh model list when it already has one. */
const OLLAMA_REFRESH_WAIT_MS = 300

/**
 * Probe Ollama before a request it will answer: its models change while the
 * app runs (`ollama pull`, `ollama rm`), and calling a removed one failed
 * until a restart. With an earlier list to go by, a slow server does not hold
 * the request up; the answer then counts from the next one. `onStatus` gets
 * the answer whenever it comes.
 */
export async function refreshOllama(
  selectedModel: string,
  apiKeys: Record<string, string>,
  onStatus: (status: { available: boolean; models: string[] }) => void = () => {},
): Promise<void> {
  if (selectedModel !== 'Ollama' && hasApiKey(selectedModel, apiKeys)) return
  const probe = checkOllama().then(onStatus)
  if (!hasApiKey('Ollama', apiKeys)) return probe
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([probe, new Promise<void>((resolve) => { timer = setTimeout(resolve, OLLAMA_REFRESH_WAIT_MS) })])
  clearTimeout(timer)
}

/** Ollama runs, but has no model that can chat on this machine (none at all, or only cloud or embedding ones). */
export function ollamaLacksLocalModel(): boolean {
  return ollamaAvailable === true && ollamaModels.length === 0
}

/** The installed local model the selector shows (`Ollama (<first model>)`), or null when there is none. */
function ollamaConfig(): AIConfig | null {
  if (ollamaLacksLocalModel()) return null
  return { provider: 'ollama', apiKey: 'ollama', model: ollamaModels[0] || 'llama3.2', baseURL: `${ollamaRoot()}/v1` }
}

const DEFAULT_SYSTEM_PROMPT = `You are Orion AI by Bebut, an expert coding assistant integrated into a code editor IDE. You help with code analysis, debugging, feature implementation, and code explanations. Be concise and helpful. Use markdown formatting for code blocks.

IMPORTANT: You MUST always respond in Korean (한국어). All explanations, comments, and descriptions must be written in Korean. Only code itself (variable names, syntax, etc.) should remain in English.`

let customSystemPrompt: string = ''
let customUserTemplate: string = ''

export function setCustomPrompts(prompts: unknown) {
  // Renderer data (parsed from localStorage there): anything but a string would
  // become the provider's system text or break every turn's template replace.
  const { systemPrompt, userPromptTemplate } = (prompts && typeof prompts === 'object' ? prompts : {}) as Record<string, unknown>
  customSystemPrompt = typeof systemPrompt === 'string' ? systemPrompt : ''
  customUserTemplate = typeof userPromptTemplate === 'string' ? userPromptTemplate : ''
  console.log('[AI Client] Custom prompts updated')
}

/**
 * The user's message inside the Settings "User Prompt Template". A template
 * without {message} is prepended (as Settings describes it) rather than
 * replacing what the user typed, and the message is inserted with a replacer
 * function so `$&`, `$'` and the like in it stay literal.
 */
function applyUserTemplate(template: string, message: string): string {
  if (!template.trim()) return message
  if (!template.includes('{message}')) return `${template}\n\n${message}`
  return template.replace('{message}', () => message)
}

// ─── Conversation history ────────────────────────────────────────────────────

/** At most the last 10 exchanges (user + assistant pairs) of the caller's history. */
export const MAX_HISTORY_MESSAGES = 20
/** Character budget for the history, newest turns first, so long chats still fit small local models. */
export const MAX_HISTORY_CHARS = 60_000
/** Cap on a request's extra system prompt (the renderer builds it within an ~8K-token budget). */
export const MAX_REQUEST_SYSTEM_PROMPT_CHARS = 64_000

/**
 * The caller's history as provider turns. It comes from the renderer, so it is
 * validated here: only user/assistant turns with text (Claude rejects empty
 * ones), the most recent within the caps, and starting with a user turn.
 */
function historyTurns(history: unknown): ChatMessage[] {
  if (!Array.isArray(history)) return []
  const kept: ChatMessage[] = []
  let chars = 0
  for (let i = history.length - 1; i >= 0 && kept.length < MAX_HISTORY_MESSAGES; i--) {
    const turn: unknown = history[i]
    if (!turn || typeof turn !== 'object') continue
    const { role, content } = turn as { role?: unknown; content?: unknown }
    if ((role !== 'user' && role !== 'assistant') || typeof content !== 'string' || !content.trim()) continue
    chars += content.length
    if (chars > MAX_HISTORY_CHARS) break
    kept.unshift({ role, content })
  }
  while (kept[0]?.role === 'assistant') kept.shift()
  return kept
}

/** Join consecutive turns of the same role (e.g. a question left unanswered by an error). */
function mergeSameRole(turns: ChatMessage[]): ChatMessage[] {
  const merged: ChatMessage[] = []
  for (const turn of turns) {
    const last = merged[merged.length - 1]
    if (last && last.role === turn.role) merged[merged.length - 1] = { role: last.role, content: `${last.content}\n\n${turn.content}` }
    else merged.push(turn)
  }
  return merged
}

interface PreparedCall {
  config: AIConfig
  messages: ChatMessage[]
}

/** Resolve the model and build the request from this call's own history and system prompt. */
function prepareCall(
  selectedModel: string,
  message: string,
  apiKeys: Record<string, string>,
  handler: EventHandler,
  streaming: boolean,
  { history, systemPrompt: extraSystemPrompt }: CallOptions,
): PreparedCall | null {
  let config = resolveModel(selectedModel, apiKeys)

  // Fallback to Ollama if no API key
  if (!config && ollamaAvailable) {
    config = ollamaConfig()
    if (config) log(handler, `No API key for ${selectedModel}, using Ollama (${config.model})`, 'info')
  }

  if (!config) return null

  console.log(`[AI Client] Calling ${config.provider} / ${config.model}${streaming ? ' (streaming)' : ''}`)

  let processedMessage = applyUserTemplate(customUserTemplate, message)

  // For small local models, prepend Korean instruction directly to user message
  if (config.provider === 'ollama') {
    processedMessage = `(반드시 한국어로 답변하세요. Answer in Korean only.)\n\n${processedMessage}`
  }

  let systemPrompt = customSystemPrompt || DEFAULT_SYSTEM_PROMPT
  if (typeof extraSystemPrompt === 'string' && extraSystemPrompt.trim()) {
    systemPrompt += `\n\n${headWithoutCutIdentifier(extraSystemPrompt, MAX_REQUEST_SYSTEM_PROMPT_CHARS)}`
  }

  return {
    config,
    messages: [
      { role: 'system', content: systemPrompt },
      ...mergeSameRole([...historyTurns(history), { role: 'user', content: processedMessage }]),
    ],
  }
}

interface CallResult {
  config: AIConfig
  reply: ProviderReply
}

async function runCall(
  selectedModel: string,
  message: string,
  apiKeys: Record<string, string>,
  handler: EventHandler,
  onChunk: OnChunk | undefined,
  options: CallOptions = {},
): Promise<CallResult | null> {
  const { signal } = options
  signal?.throwIfAborted()
  const prepared = prepareCall(selectedModel, message, apiKeys, handler, onChunk !== undefined, options)
  if (!prepared) return null

  const { config } = prepared
  // Client identifiers are masked (or the request refused) here, for every
  // part of the request: system prompt, history and message.
  const outbound = getPrivacyGate().prepare({
    feature: options.feature ?? 'chat',
    provider: config.provider,
    model: config.model,
    endpoint: config.baseURL,
    texts: prepared.messages.map((m) => m.content),
  })
  const messages = prepared.messages.map((m, i) => ({ ...m, content: outbound.texts[i] }))
  const restorer = onChunk && outbound.streamRestorer()
  const forward = restorer && ((chunk: string) => {
    const text = restorer.push(chunk)
    if (text) onChunk(text)
  })
  const raw = config.provider === 'anthropic'
    ? await callAnthropic(config, messages, handler, forward, signal)
    : await callOpenAICompat(config, messages, handler, forward, signal)
  const tail = restorer?.flush()
  if (tail) onChunk?.(tail)
  const reply = { ...raw, text: outbound.restore(raw.text) }

  // A cancel that lands as the reply completes still discards it.
  signal?.throwIfAborted()
  return { config, reply }
}

/** The reply as the chat shows it: an empty OpenAI-compatible completion reads as a notice. */
export const EXHAUSTED_NOTICE = '_(모델이 출력 한도를 모두 추론에 써서 답변을 내지 못했습니다.)_'

/**
 * The reply as the chat shows it: an empty OpenAI-compatible completion reads
 * as a notice, and a reply whose end is missing says so.
 */
function chatReply(result: CallResult | null): { content: string; model: string } | null {
  if (!result) return null
  const { config, reply } = result
  if (reply.cutOff === 'limit') {
    const content = reply.text ? reply.text + TRUNCATED_NOTICE : EXHAUSTED_NOTICE
    return { content, model: config.model }
  }
  if (reply.cutOff === 'interrupted' && reply.text) return { content: reply.text + INTERRUPTED_NOTICE, model: config.model }
  const content = reply.text || (config.provider === 'anthropic' ? '' : 'No response generated.')
  return { content, model: config.model }
}

export async function callAI(
  selectedModel: string,
  message: string,
  apiKeys: Record<string, string>,
  handler: EventHandler,
  options?: CallOptions,
): Promise<{ content: string; model: string } | null> {
  return chatReply(await runCall(selectedModel, message, apiKeys, handler, undefined, options))
}

export async function callAIStreaming(
  selectedModel: string,
  message: string,
  apiKeys: Record<string, string>,
  handler: EventHandler,
  onChunk: (text: string) => void,
  options?: CallOptions,
): Promise<{ content: string; model: string } | null> {
  return chatReply(await runCall(selectedModel, message, apiKeys, handler, onChunk, options))
}

export interface AICompletion {
  /** The reply exactly as the model sent it: '' when it sent nothing. */
  content: string
  /** The reply stopped at the output cap or broke off, so its end is missing. */
  truncated: boolean
}

/**
 * One request whose reply is used as data, not shown in the chat (inline
 * edit): an empty reply stays empty instead of becoming the chat's notice,
 * and a reply whose end is missing says so.
 */
export async function completeAI(
  selectedModel: string,
  message: string,
  apiKeys: Record<string, string>,
  handler: EventHandler,
  options?: CallOptions,
): Promise<AICompletion | null> {
  await refreshOllama(selectedModel, apiKeys)
  options?.signal?.throwIfAborted()
  if (!canRespond(selectedModel, apiKeys)) return null
  const result = await runCall(selectedModel, message, apiKeys, handler, undefined, options)
  return result && { content: result.reply.text, truncated: result.reply.cutOff !== null }
}

export function hasApiKey(selectedModel: string, apiKeys: Record<string, string>): boolean {
  if (selectedModel === 'Ollama') return ollamaAvailable === true && !ollamaLacksLocalModel()
  return resolveModel(selectedModel, apiKeys) !== null
}

export function canRespond(selectedModel: string, apiKeys: Record<string, string>): boolean {
  return hasApiKey(selectedModel, apiKeys) || hasApiKey('Ollama', apiKeys)
}
