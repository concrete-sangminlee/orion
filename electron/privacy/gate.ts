/**
 * The one checkpoint every AI request passes before it leaves the process.
 *
 * Requests to a model on this machine (Ollama on a loopback address) pass
 * unchanged. Requests to a cloud provider, and to an Ollama cloud model that
 * the server on this machine only forwards, follow the user's policy:
 *
 *  - `mask` (default): identifiers are replaced by placeholders before
 *    sending, and put back into the reply here.
 *  - `block`: nothing is sent; the caller reports why.
 *  - `allow`: sent as is (the user's explicit choice).
 *
 * Every cloud request, sent or blocked, is recorded without its content.
 * Pure module: settings and the log are injected.
 */
import { PII_KINDS, PiiStreamRestorer, PiiVault, addCounts, maskAroundCaret, maskTexts, restorePii, type MaskOptions, type PiiCounts, type PiiKind } from '../../shared/pii'
import type { AiFeature, AiTransmissionRecord, CloudAiPolicy, PrivacySettings } from '../../shared/privacy'

export class PrivacyBlockedError extends Error {
  constructor(model: string) {
    super(`클라우드 AI 전송이 차단되어 있습니다 (개인정보 보호 정책: 차단). ${model} 대신 이 컴퓨터의 Ollama 모델을 선택하거나, 설정 › 개인정보 보호에서 정책을 바꾸세요.`)
    this.name = 'PrivacyBlockedError'
  }
}

export interface OutboundRequest {
  feature: AiFeature
  provider: string
  model: string
  /** Where the request goes; loopback hosts count as this machine. */
  endpoint?: string
  /** The endpoint only forwards this model's requests to another host (Ollama's `remote_host`). */
  remote?: boolean
  texts: readonly string[]
  /**
   * Text before and after an editor caret. Masked as one text, so an
   * identifier the caret splits is still found; returned in `caret`.
   */
  caret?: { prefix: string; suffix: string }
}

export interface PreparedOutbound {
  texts: string[]
  /** The request's `caret`, masked; a masked identifier that spanned the caret ends before it. */
  caret?: { prefix: string; suffix: string }
  /** Puts original values back into a whole reply. */
  restore(text: string): string
  /** Restores a streamed reply; call `flush` after the last chunk. */
  streamRestorer(): { push(chunk: string): string; flush(): string }
  masked: PiiCounts
}

export interface PrivacyGate {
  prepare(request: OutboundRequest): PreparedOutbound
  /** What `mask` looks for, for a check that has to happen before the request is built. */
  maskOptions(): MaskOptions
}

export interface PrivacyGateDeps {
  getSettings: () => PrivacySettings
  record?: (entry: AiTransmissionRecord) => void
  now?: () => Date
}

export const DEFAULT_PRIVACY_SETTINGS: PrivacySettings = {
  cloudAi: 'mask',
  kinds: [...PII_KINDS],
  customTerms: [],
}

// 0.0.0.0 is a common OLLAMA_HOST value; connecting to it reaches this machine.
const LOOPBACK = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]'])

/** True when the endpoint is on this machine. No endpoint means a cloud provider's default host. */
export function isLocalEndpoint(endpoint: string | undefined): boolean {
  if (!endpoint) return false
  try {
    const { hostname } = new URL(endpoint)
    return LOOPBACK.has(hostname) || /^127\.\d+\.\d+\.\d+$/.test(hostname)
  } catch {
    return false
  }
}

/**
 * True for the names Ollama gives its cloud models (`gpt-oss:120b-cloud`,
 * `kimi-k2:cloud`). The local server forwards their requests to ollama.com, so
 * a loopback endpoint does not make them local.
 */
export function isCloudModelName(model: string): boolean {
  return /[:-]cloud$/i.test(model.trim())
}

const staysOnThisMachine = (request: OutboundRequest): boolean =>
  isLocalEndpoint(request.endpoint) && !request.remote && !isCloudModelName(request.model)

const passthrough = (request: OutboundRequest): PreparedOutbound => ({
  texts: [...request.texts],
  ...(request.caret ? { caret: { ...request.caret } } : {}),
  restore: (text) => text,
  streamRestorer: () => ({ push: (chunk) => chunk, flush: () => '' }),
  masked: {},
})

const sentTexts = (texts: readonly string[], caret?: { prefix: string; suffix: string }) => (caret ? [...texts, caret.prefix, caret.suffix] : texts)

export function createPrivacyGate(deps: PrivacyGateDeps): PrivacyGate {
  const now = deps.now ?? (() => new Date())
  const record = (request: OutboundRequest, policy: CloudAiPolicy, outcome: AiTransmissionRecord['outcome'], texts: readonly string[], masked: PiiCounts) => {
    try {
      deps.record?.({
        at: now().toISOString(),
        feature: request.feature,
        provider: request.provider,
        model: request.model,
        policy,
        outcome,
        chars: texts.reduce((sum, text) => sum + text.length, 0),
        masked,
      })
    } catch (err) {
      console.error('[privacy] could not record a transmission:', err)
    }
  }

  const maskOptions = ({ kinds, customTerms }: PrivacySettings): MaskOptions => ({ kinds: new Set<PiiKind>([...kinds, 'custom']), customTerms })

  return {
    maskOptions: () => maskOptions(deps.getSettings()),
    prepare(request) {
      if (staysOnThisMachine(request)) return passthrough(request)
      const settings = deps.getSettings()
      if (settings.cloudAi === 'block') {
        record(request, 'block', 'blocked', [], {})
        throw new PrivacyBlockedError(request.model)
      }
      if (settings.cloudAi === 'allow') {
        record(request, 'allow', 'sent', sentTexts(request.texts, request.caret), {})
        return passthrough(request)
      }
      const vault = new PiiVault()
      const options = maskOptions(settings)
      // Placeholder-shaped text anywhere in the request is never issued, so the
      // reply's copy of it is not "restored" to someone's identifier.
      if (request.caret) vault.reserve(request.caret.prefix + request.caret.suffix)
      const { texts, counts: masked } = maskTexts(request.texts, vault, options)
      let caret: PreparedOutbound['caret']
      if (request.caret) {
        const result = maskAroundCaret(request.caret.prefix, request.caret.suffix, vault, options)
        caret = { prefix: result.prefix, suffix: result.suffix }
        addCounts(masked, result.counts)
      }
      record(request, 'mask', 'sent', sentTexts(texts, caret), masked)
      return {
        texts,
        ...(caret ? { caret } : {}),
        restore: (text) => restorePii(text, vault),
        streamRestorer: () => new PiiStreamRestorer(vault),
        masked,
      }
    },
  }
}

let activeGate: PrivacyGate = createPrivacyGate({ getSettings: () => DEFAULT_PRIVACY_SETTINGS })

/** The gate AI clients use. Masks with the defaults until the main process installs the persisted one. */
export function getPrivacyGate(): PrivacyGate {
  return activeGate
}

export function setPrivacyGate(gate: PrivacyGate): void {
  activeGate = gate
}
