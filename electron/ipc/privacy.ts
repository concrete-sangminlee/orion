import { PiiVault, maskPii, type PiiKind } from '../../shared/pii'
import { getPrivacyStore, installPrivacyGate } from '../privacy'
import { handle } from './typed-ipc'

/** Longest text the settings screen may preview. */
export const MAX_PREVIEW_CHARS = 200_000
export const MAX_RECENT_TRANSMISSIONS = 1_000

/** Register the privacy handlers and install the persisted gate. Call after app 'ready'. */
export function registerPrivacyHandlers(): void {
  installPrivacyGate()
  const store = getPrivacyStore()

  handle('privacy:get-settings', () => store.settings())
  handle('privacy:set-settings', (_event, settings: unknown) => store.update(settings))
  handle('privacy:recent-transmissions', (_event, limit: unknown) => {
    const n = typeof limit === 'number' && Number.isFinite(limit) ? Math.floor(limit) : 100
    return store.recent(Math.min(MAX_RECENT_TRANSMISSIONS, Math.max(1, n)))
  })
  // Shows what masking would send. Runs locally; the text goes nowhere.
  handle('privacy:preview', (_event, text: unknown) => {
    if (typeof text !== 'string') return { text: '', counts: {} }
    const settings = store.settings()
    const kinds = new Set<PiiKind>([...settings.kinds, 'custom'])
    return maskPii(text.slice(0, MAX_PREVIEW_CHARS), new PiiVault(), { kinds, customTerms: settings.customTerms })
  })
}
