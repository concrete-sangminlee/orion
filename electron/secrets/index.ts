import { app, safeStorage } from 'electron'
import fs from 'fs'
import path from 'path'
import { createApiKeyStore, createSecretStore, type ApiKeyStore, type KeyFileIO, type SecretCipher, type SecretStore } from './api-key-store'

// The async API: the synchronous one is deprecated in Electron 45 and
// removed in 46. It also decrypts keys stored by the synchronous one.
const cipher: SecretCipher = {
  isAvailable: () => safeStorage.isAsyncEncryptionAvailable(),
  encrypt: (plainText) => safeStorage.encryptStringAsync(plainText),
  decrypt: (cipherText) => safeStorage.decryptStringAsync(cipherText),
}

function userDataFile(name: string): KeyFileIO {
  const file = path.join(app.getPath('userData'), name)
  return {
    read: () => {
      try {
        return fs.readFileSync(file, 'utf8')
      } catch (err: any) {
        if (err?.code === 'ENOENT') return null
        throw err
      }
    },
    write: (contents) => {
      // Write-then-rename so a crash never leaves a truncated key file.
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const temp = `${file}.${process.pid}.tmp`
      fs.writeFileSync(temp, contents, { mode: 0o600 })
      fs.renameSync(temp, file)
    },
  }
}

let store: ApiKeyStore | null = null

/**
 * The process-wide API key store, backed by Electron safeStorage (macOS
 * Keychain, Windows DPAPI, libsecret/kwallet on Linux). On Linux without a
 * keyring, safeStorage falls back to its "basic_text" backend, which only
 * obfuscates; keys still never reach the renderer.
 *
 * Call after app 'ready' (safeStorage is unavailable before it), and await
 * `ready()` once before reading keys.
 */
export function getApiKeyStore(): ApiKeyStore {
  store ??= createApiKeyStore({ cipher, io: userDataFile('api-keys.json'), onWarning: (message) => console.warn('[Secrets]', message) })
  return store
}

let lawStore: SecretStore<'oc'> | null = null

/**
 * The 국가법령정보센터 Open API key (OC), kept apart from the AI keys so it
 * never reaches the AI bridge.
 */
export function getLawKeyStore(): SecretStore<'oc'> {
  lawStore ??= createSecretStore(['oc'] as const, { cipher, io: userDataFile('law-api-key.json'), onWarning: (message) => console.warn('[Secrets]', message) })
  return lawStore
}
