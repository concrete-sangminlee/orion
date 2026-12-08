/**
 * Persistence for the privacy settings and the transmission log.
 *
 * Settings: one JSON file. A missing or unreadable file means the defaults
 * (mask), never `allow`. Log: JSON Lines, one record per cloud request,
 * rotated to `<file>.1` past a size limit so it cannot grow without bound.
 * Pure module: file access is injected.
 */
import { normalizePrivacySettings, type AiTransmissionRecord, type PrivacySettings } from '../../shared/privacy'
import { DEFAULT_PRIVACY_SETTINGS } from './gate'

export interface PrivacyFiles {
  readSettings(): string | null
  writeSettings(contents: string): void
  appendLog(line: string): void
  readLog(): string
  /** Bytes in the current log file (0 when missing). */
  logSize(): number
  rotateLog(): void
}

export const MAX_LOG_BYTES = 2 * 1024 * 1024

export interface PrivacyStore {
  settings(): PrivacySettings
  update(raw: unknown): PrivacySettings
  record(entry: AiTransmissionRecord): void
  /** The newest records first, at most `limit`. */
  recent(limit: number): AiTransmissionRecord[]
}

export function createPrivacyStore(files: PrivacyFiles, onWarning: (message: string) => void = () => {}): PrivacyStore {
  let current: PrivacySettings | null = null

  const load = (): PrivacySettings => {
    if (current) return current
    let loaded = DEFAULT_PRIVACY_SETTINGS
    try {
      const text = files.readSettings()
      if (text !== null) loaded = normalizePrivacySettings(JSON.parse(text), DEFAULT_PRIVACY_SETTINGS)
    } catch (err) {
      onWarning(`Privacy settings could not be read; using the defaults (mask): ${err instanceof Error ? err.message : String(err)}`)
    }
    current = { ...loaded, kinds: [...loaded.kinds], customTerms: [...loaded.customTerms] }
    return current
  }

  return {
    settings: () => {
      const s = load()
      return { ...s, kinds: [...s.kinds], customTerms: [...s.customTerms] }
    },
    update(raw) {
      const next = normalizePrivacySettings(raw, load())
      files.writeSettings(JSON.stringify(next, null, 2))
      current = next
      return { ...next, kinds: [...next.kinds], customTerms: [...next.customTerms] }
    },
    record(entry) {
      if (files.logSize() > MAX_LOG_BYTES) files.rotateLog()
      files.appendLog(`${JSON.stringify(entry)}\n`)
    },
    recent(limit) {
      const lines = files.readLog().split('\n').filter(Boolean)
      const out: AiTransmissionRecord[] = []
      for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
        try {
          out.push(JSON.parse(lines[i]) as AiTransmissionRecord)
        } catch {
          // A line cut short by a crash; skip it.
        }
      }
      return out
    },
  }
}
