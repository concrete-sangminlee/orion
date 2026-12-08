/**
 * The one checkpoint every AI request passes before it leaves the process.
 *
 * Requests to a model on this machine (Ollama on a loopback address) pass
 * unchanged. Requests to a cloud provider follow the user's policy:
 *
 *  - `mask` (default): identifiers are replaced by placeholders before
 *    sending, and put back into the reply here.
 *  - `block`: nothing is sent; the caller reports why.
 *  - `allow`: sent as is (the user's explicit choice).
 *
 * Every cloud request, sent or blocked, is recorded without its content.
 * Pure module: settings and the log are injected.
 */
import { PII_KINDS, PiiStreamRestorer, PiiVault, addCounts, maskPii, restorePii, type PiiCounts, type PiiKind } from '../../shared/pii'
import type { AiFeature, AiTransmissionRecord, CloudAiPolicy, PrivacySettings } from '../../shared/privacy'

export class PrivacyBlockedError extends Error {
  constructor(model: string, caseTitle?: string) {
    super(caseTitle
      ? `클라우드 AI 전송이 차단되어 있습니다 (사건 '${caseTitle}'의 AI 정책: 차단). ${model} 대신 이 컴퓨터의 Ollama 모델을 선택하거나, 사건·기한 관리에서 그 사건의 정책을 바꾸세요.`
      : `클라우드 AI 전송이 차단되어 있습니다 (개인정보 보호 정책: 차단). ${model} 대신 이 컴퓨터의 Ollama 모델을 선택하거나, 설정 › 개인정보 보호에서 정책을 바꾸세요.`)
    this.name = 'PrivacyBlockedError'
  }
}

export interface OutboundRequest {
  feature: AiFeature
  provider: string
  model: string
  /** Where the request goes; loopback hosts count as this machine. */
  endpoint?: string
  texts: readonly string[]
}

export interface PreparedOutbound {
  texts: string[]
  /** Puts original values back into a whole reply. */
  restore(text: string): string
  /** Restores a streamed reply; call `flush` after the last chunk. */
  streamRestorer(): { push(chunk: string): string; flush(): string }
  masked: PiiCounts
}

export interface PrivacyGate {
  prepare(request: OutboundRequest): PreparedOutbound
}

/** What the open cases in the workspace ask for (shared/cases/model.ts casePrivacy). */
export interface CasePolicy {
  policy: 'mask' | 'block' | null
  policyCase: string | null
  terms: readonly string[]
}

export interface PrivacyGateDeps {
  getSettings: () => PrivacySettings
  /** The open cases' policy; the stricter of it and the settings applies, and their terms are masked too. */
  getCasePolicy?: () => CasePolicy
  record?: (entry: AiTransmissionRecord) => void
  now?: () => Date
}

export const DEFAULT_PRIVACY_SETTINGS: PrivacySettings = {
  cloudAi: 'mask',
  kinds: [...PII_KINDS],
  customTerms: [],
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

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

const passthrough = (texts: readonly string[]): PreparedOutbound => ({
  texts: [...texts],
  restore: (text) => text,
  streamRestorer: () => ({ push: (chunk) => chunk, flush: () => '' }),
  masked: {},
})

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

  return {
    prepare(request) {
      if (isLocalEndpoint(request.endpoint)) return passthrough(request.texts)
      const settings = deps.getSettings()
      let cases: CasePolicy = { policy: null, policyCase: null, terms: [] }
      try {
        cases = deps.getCasePolicy?.() ?? cases
      } catch (err) {
        console.error('[privacy] could not read the cases\' AI policy:', err)
      }
      if (settings.cloudAi === 'block' || cases.policy === 'block') {
        record(request, 'block', 'blocked', [], {})
        throw new PrivacyBlockedError(request.model, settings.cloudAi === 'block' ? undefined : cases.policyCase ?? undefined)
      }
      if (settings.cloudAi === 'allow' && cases.policy !== 'mask') {
        record(request, 'allow', 'sent', request.texts, {})
        return passthrough(request.texts)
      }
      const vault = new PiiVault()
      const kinds = new Set<PiiKind>(settings.kinds)
      kinds.add('custom')
      const masked: PiiCounts = {}
      const texts = request.texts.map((text) => {
        const result = maskPii(text, vault, { kinds, customTerms: [...settings.customTerms, ...cases.terms] })
        addCounts(masked, result.counts)
        return result.text
      })
      record(request, 'mask', 'sent', texts, masked)
      return {
        texts,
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
