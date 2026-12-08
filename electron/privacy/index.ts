import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import { createPrivacyStore, type PrivacyStore } from './store'
import { createPrivacyGate, setPrivacyGate } from './gate'
import { getCaseStore } from '../cases'

let store: PrivacyStore | null = null

function readOrNull(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch (err: any) {
    if (err?.code === 'ENOENT') return null
    throw err
  }
}

/** The process-wide privacy store in `<userData>`. Call after app 'ready'. */
export function getPrivacyStore(): PrivacyStore {
  if (store) return store
  const dir = app.getPath('userData')
  const settingsFile = path.join(dir, 'privacy.json')
  const logFile = path.join(dir, 'ai-transmissions.jsonl')
  store = createPrivacyStore({
    readSettings: () => readOrNull(settingsFile),
    writeSettings: (contents) => {
      fs.mkdirSync(dir, { recursive: true })
      const temp = `${settingsFile}.${process.pid}.tmp`
      fs.writeFileSync(temp, contents, { mode: 0o600 })
      fs.renameSync(temp, settingsFile)
    },
    appendLog: (line) => {
      fs.mkdirSync(dir, { recursive: true })
      fs.appendFileSync(logFile, line, { mode: 0o600 })
    },
    readLog: () => readOrNull(logFile) ?? '',
    logSize: () => {
      try {
        return fs.statSync(logFile).size
      } catch {
        return 0
      }
    },
    rotateLog: () => fs.renameSync(logFile, `${logFile}.1`),
  }, (message) => console.warn('[privacy]', message))
  return store
}

/** Install the gate backed by the persisted settings and log, and the open workspace's cases. */
export function installPrivacyGate(): void {
  const privacy = getPrivacyStore()
  const cases = getCaseStore()
  setPrivacyGate(createPrivacyGate({
    getSettings: () => privacy.settings(),
    getCasePolicy: () => cases.privacy(),
    record: (entry) => privacy.record(entry),
  }))
}
