import type { OmoBridgeMessage, OmoEvent } from './protocol'
import type { Agent } from '../../shared/types'
import { PrivacyBlockedError } from '../privacy/gate'
import { ASSISTANT_AGENT_ID, callAI, callAIStreaming, canRespond, checkOllama, ollamaLacksLocalModel, refreshOllama, setCustomPrompts, type ChatMessage } from './ai-client'

let messageHandler: ((event: OmoEvent) => void) | null = null
let apiKeys: Record<string, string> = {}

// The chat assistant is the only agent: one provider request per turn, no
// planning or verification steps. Its status is real: working while a request
// is being handled, idle otherwise.
const ASSISTANT: Agent = { id: ASSISTANT_AGENT_ID, name: 'Orion AI', role: 'Chat assistant', status: 'idle' }

/** Abort controllers of the turns being handled, with the renderer's request id (if it sent one). */
const inFlight = new Map<AbortController, string | undefined>()

const NO_PROVIDER_TEXT = `**Ollama가 실행되지 않고 있습니다.**

로컬 AI를 사용하려면:

1. **Ollama 설치**: [ollama.com](https://ollama.com) 에서 다운로드
2. **모델 다운로드**: 터미널에서 \`ollama pull llama3.2\` 실행
3. **Ollama 실행**: \`ollama serve\` 또는 앱 실행

Ollama를 실행한 뒤 메시지를 다시 보내면 자동으로 감지됩니다.

또는 Settings(⚙️)에서 API 키를 입력할 수도 있습니다.`

const NO_LOCAL_MODEL_TEXT = `**Ollama에 이 컴퓨터에서 실행되는 대화용 모델이 없습니다.**

터미널에서 \`ollama pull llama3.2\` 를 실행한 뒤 메시지를 다시 보내세요.

이름이 \`-cloud\`로 끝나는 모델은 내용을 ollama.com으로 보내므로 자동으로 선택하지 않습니다. 임베딩 모델(예: \`nomic-embed-text\`)은 대화에 답할 수 없습니다. 클라우드 AI를 쓰려면 Settings(⚙️)에서 API 키를 입력하세요.`

function emit(event: OmoEvent) {
  try { messageHandler?.(event) } catch (err) { console.error('[OMO] emit error:', err) }
}

function emitAssistantStatus() {
  const working = inFlight.size > 0
  emit({
    type: 'agent-status',
    payload: { agents: [{ ...ASSISTANT, status: working ? 'working' : 'idle', ...(working && { currentTask: 'Generating a reply' }) }] },
  })
}

function log(message: string, logType: string = 'info') {
  emit({ type: 'agent-log', payload: { agentId: ASSISTANT_AGENT_ID, message, logType } })
}

/** Spread into a chat event so the renderer can route it; omitted for requests that sent no id. */
function tagged(requestId: string | undefined) {
  return requestId === undefined ? {} : { requestId }
}

function chatResponse(requestId: string | undefined, content: string, agentName: string, model: string) {
  emit({ type: 'chat-response', payload: { ...tagged(requestId), content, agentName, model } })
}

interface ChatRequest {
  message: string
  model: string
  requestId?: string
  /** Untrusted renderer data: the AI client validates and caps it. */
  history?: readonly ChatMessage[]
  systemPrompt?: string
}

/**
 * A provider that answered with a 4xx (bad key, bad request, rate limit)
 * gives the same answer without streaming, so retrying only doubles the
 * request, the charge and the transmission log.
 */
function isProviderRefusal(err: unknown): boolean {
  const status = (err as { status?: unknown } | null)?.status
  return typeof status === 'number' && status >= 400 && status < 500
}

async function handleWithAI({ message, model, requestId, history, systemPrompt }: ChatRequest) {
  const controller = new AbortController()
  const { signal } = controller
  inFlight.set(controller, requestId)
  emitAssistantStatus()
  try {
    log(`Received: "${message.slice(0, 80)}"`, 'info')

    // Ollama may have been started, or its models changed, since the last probe.
    await refreshOllama(model, apiKeys, (payload) => emit({ type: 'ollama-status', payload }))
    signal.throwIfAborted()
    if (!canRespond(model, apiKeys)) {
      chatResponse(requestId, ollamaLacksLocalModel() ? NO_LOCAL_MODEL_TEXT : NO_PROVIDER_TEXT, 'System', 'System')
      return
    }

    const options = { signal, history, systemPrompt }
    emit({ type: 'chat-stream', payload: { ...tagged(requestId), status: 'start', agentName: 'AI Assistant' } })
    let result: { content: string; model: string } | null
    try {
      result = await callAIStreaming(model, message, apiKeys, messageHandler, (chunk: string) => {
        emit({ type: 'chat-stream', payload: { ...tagged(requestId), status: 'chunk', content: chunk } })
      }, options)
    } catch (streamErr: any) {
      // A cancelled or refused turn is not retried
      if (signal.aborted || streamErr instanceof PrivacyBlockedError || isProviderRefusal(streamErr)) throw streamErr
      console.log('[OMO] Streaming failed, falling back to non-streaming:', streamErr.message)
      result = await callAI(model, message, apiKeys, messageHandler, options)
    }
    emit({ type: 'chat-stream', payload: { ...tagged(requestId), status: 'end' } })
    chatResponse(requestId, result?.content || 'Failed to get response.', 'AI Assistant', result?.model || model)
  } catch (err: any) {
    // Cancelled: cancelInFlight() already ended the stream
    if (signal.aborted) return
    if (err instanceof PrivacyBlockedError) {
      emit({ type: 'chat-stream', payload: { ...tagged(requestId), status: 'end' } })
      chatResponse(requestId, err.message, 'System', 'System')
      return
    }
    console.error('[OMO] error:', err)
    const hint = model === 'Ollama' ? '\n\nOllama가 실행 중인지 확인해주세요 (`ollama serve`).' : ''
    chatResponse(requestId, `**Error:** ${err.message || err}${hint}`, 'System', model)
  } finally {
    if (inFlight.delete(controller)) emitAssistantStatus()
  }
}

/** Abort the turn with this request id, or every turn when none is given. */
function cancelInFlight(requestId: string | undefined) {
  for (const [controller, id] of inFlight) {
    if (requestId !== undefined && id !== requestId) continue
    controller.abort()
    inFlight.delete(controller)
  }
  emit({ type: 'chat-stream', payload: { ...tagged(requestId), status: 'end' } })
  emitAssistantStatus()
  log('Request cancelled', 'info')
}

/**
 * Abort every turn without a word to the renderer: the page that asked is gone
 * (reloaded or closed), and its replies would be billed and then dropped.
 */
export function abortAllTurns(): void {
  if (inFlight.size === 0) return
  for (const controller of inFlight.keys()) controller.abort()
  inFlight.clear()
  emitAssistantStatus()
}

/** A string field of a renderer message, or undefined (the renderer may send anything). */
function stringField(value: unknown, maxLength = Infinity): string | undefined {
  return typeof value === 'string' && value.length <= maxLength ? value : undefined
}

export function setApiKeys(keys: Record<string, string>) {
  apiKeys = keys
  console.log('[OMO] API keys updated:', Object.keys(keys).filter((k) => !!keys[k]))
}

/** Untrusted renderer data: the AI client keeps only string prompts. */
export function setPrompts(prompts: unknown) {
  setCustomPrompts(prompts)
}

export async function startOmo(onMessage: (event: OmoEvent) => void): Promise<void> {
  console.log('[OMO] Starting...')
  messageHandler = onMessage

  emitAssistantStatus()

  // Check Ollama availability
  const ollama = await checkOllama()
  if (ollama.available) {
    log(`Ollama detected: ${ollama.models.length} model(s) available [${ollama.models.slice(0, 3).join(', ')}]`, 'info')
    emit({ type: 'ollama-status', payload: { available: true, models: ollama.models } })
  } else {
    log('Ollama not detected. Install from ollama.com for free local AI.', 'info')
    emit({ type: 'ollama-status', payload: { available: false, models: [] } })
  }
}

export function sendToOmo(message: OmoBridgeMessage): void {
  console.log('[OMO] sendToOmo:', message?.type)
  if (!messageHandler) return

  const payload: OmoBridgeMessage['payload'] = message?.payload && typeof message.payload === 'object' ? message.payload : {}
  const requestId = stringField(payload.requestId, 200)

  switch (message?.type) {
    case 'cancel':
      cancelInFlight(requestId)
      return
    case 'chat':
    case 'agent-command': {
      handleWithAI({
        message: stringField(payload.message) ?? '',
        model: stringField(payload.model, 200) ?? 'Ollama',
        requestId,
        history: payload.history,
        systemPrompt: stringField(payload.systemPrompt),
      })
      return
    }
    default:
      // Unknown message types are ignored
      return
  }
}

export function stopOmo(): void {
  abortAllTurns()
  messageHandler = null
}
