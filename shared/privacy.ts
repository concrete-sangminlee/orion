/**
 * Client-data protection settings and the record of what was sent to cloud
 * AI providers. Shared by the main process (which enforces them) and the
 * settings screen.
 */
import { PII_KINDS, type PiiCounts, type PiiKind } from './pii'

/** What happens to a request bound for a cloud AI provider. Local models are never affected. */
export type CloudAiPolicy = 'mask' | 'block' | 'allow'

export const CLOUD_AI_POLICIES: readonly CloudAiPolicy[] = ['mask', 'block', 'allow']

export interface PrivacySettings {
  cloudAi: CloudAiPolicy
  /** Identifier kinds masked under `mask`. Terms in `customTerms` are always masked. */
  kinds: PiiKind[]
  /** Client names, company names and other words to mask, one per entry. */
  customTerms: string[]
}

export type AiFeature = 'chat' | 'inline-edit' | 'inline-completion'

/** One request to a cloud provider. Holds no content, only its size and what was masked. */
export interface AiTransmissionRecord {
  at: string
  feature: AiFeature
  provider: string
  model: string
  policy: CloudAiPolicy
  outcome: 'sent' | 'blocked'
  /** Characters sent, after masking. */
  chars: number
  masked: PiiCounts
}

export interface PiiPreview {
  text: string
  counts: PiiCounts
}

export const MAX_CUSTOM_TERMS = 500
export const MAX_CUSTOM_TERM_LENGTH = 100

/** Validate settings from the renderer; anything malformed falls back to the current value. */
export function normalizePrivacySettings(raw: unknown, current: PrivacySettings): PrivacySettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return current
  const { cloudAi, kinds, customTerms } = raw as Record<string, unknown>
  return {
    cloudAi: CLOUD_AI_POLICIES.includes(cloudAi as CloudAiPolicy) ? (cloudAi as CloudAiPolicy) : current.cloudAi,
    kinds: Array.isArray(kinds)
      ? PII_KINDS.filter((kind) => kind !== 'custom' && kinds.includes(kind))
      : current.kinds,
    customTerms: Array.isArray(customTerms)
      ? [...new Set(customTerms
        .filter((term): term is string => typeof term === 'string')
        .map((term) => term.replace(/[\r\n\t]/g, ' ').trim())
        .filter((term) => term.length >= 2 && term.length <= MAX_CUSTOM_TERM_LENGTH))].slice(0, MAX_CUSTOM_TERMS)
      : current.customTerms,
  }
}
