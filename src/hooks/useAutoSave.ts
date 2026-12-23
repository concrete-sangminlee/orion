import { useEffect, useRef, useCallback } from 'react'
import { useEditorStore } from '@/store/editor'
import { useToastStore } from '@/store/toast'
import { setItemOverHistory, useFileHistoryStore } from '@/store/fileHistory'
import { ipcErrorMessage, writeFileChecked } from '@/utils/ipcResult'
import { canAutoSave, needsSaveLocation } from '@/utils/saveGuards'
import { useFileStore } from '@/store/files'
import { useWorkspaceStore } from '@/store/workspace'
import { openWorkspaceFolder } from '@/workspace/opener'

/** Whether `filePath` lies inside `folder` (either separator, case-insensitive on Windows drive paths). */
function isInside(filePath: string, folder: string): boolean {
  const norm = (p: string) => {
    const n = p.replace(/\\/g, '/').replace(/\/+$/, '')
    return /^[A-Za-z]:\//.test(n) ? n.toLowerCase() : n
  }
  const f = norm(folder)
  return norm(filePath).startsWith(`${f}/`)
}

// ── Types ──────────────────────────────────────────────
export type AutoSaveMode = 'off' | 'afterDelay' | 'onFocusChange' | 'onWindowChange'

export interface AutoSaveSettings {
  autoSaveMode: AutoSaveMode
  autoSaveDelay: number // ms, only used for 'afterDelay'
}

const DEFAULTS: AutoSaveSettings = {
  autoSaveMode: 'afterDelay',
  autoSaveDelay: 1000,
}

function normalizeAutoSaveDelay(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULTS.autoSaveDelay
  if (!Number.isInteger(value) || value < 0) return DEFAULTS.autoSaveDelay
  return value
}

// ── Recovery helpers ──────────────────────────────────
const RECOVERY_INDEX_KEY = 'orion-recovery-index'
const MAX_RECOVERY_FILES = 10
/** Keys of the copies earlier sessions left, until the user restores or discards them. */
const PREVIOUS_KEYS_KEY = 'orion-recovery-previous'

/**
 * Part of every key this session writes. Copies an earlier session left keep
 * their own keys, so typing in one of those files cannot overwrite them.
 */
let sessionId = newSessionId()

function newSessionId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
}

function recoveryKey(filePath: string): string {
  // Simple hash to avoid special characters in keys
  let h = 0
  for (let i = 0; i < filePath.length; i++) {
    h = ((h << 5) - h + filePath.charCodeAt(i)) | 0
  }
  return `orion-recovery-${(h >>> 0).toString(36)}-${sessionId}`
}

function getRecoveryIndex(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(RECOVERY_INDEX_KEY) ?? '{}')
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, string> : {}
  } catch {
    return {}
  }
}

function setRecoveryIndex(index: Record<string, string>) {
  try {
    setItemOverHistory(RECOVERY_INDEX_KEY, JSON.stringify(index))
  } catch {
    // localStorage full or unavailable
  }
}

/** Where the fingerprint of the file as it was on disk when its edits began is kept. */
function baseKey(entryKey: string): string {
  return `${entryKey}-base`
}

function storeBaseHash(filePath: string, hash: string) {
  try {
    setItemOverHistory(baseKey(recoveryKey(filePath)), hash)
  } catch {}
}

function setRecoveryBase(filePath: string, diskContent: string) {
  storeBaseHash(filePath, contentHash(diskContent))
}

function removeEntry(entryKey: string) {
  try {
    localStorage.removeItem(entryKey)
    localStorage.removeItem(baseKey(entryKey))
  } catch {}
}

/** A fingerprint of file text. It only tells whether the text changed; it is not cryptographic. */
function contentHash(text: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return `${text.length}:${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}`
}

/** Keys of the copies set aside at this start: the last session ended without its edits being saved or discarded. */
let lastSessionKeys: string[] = []

/** What each recovery copy last held, so an unchanged buffer is not serialized again. */
const lastStored = new Map<string, string>()

/** Store file content for crash recovery. Limits to MAX_RECOVERY_FILES entries. */
function storeRecovery(filePath: string, content: string) {
  const key = recoveryKey(filePath)
  const index = getRecoveryIndex()
  // The copy is still there and holds this text (an evicted or discarded one is not).
  if (index[filePath] && lastStored.get(filePath) === content) return

  const getRecoveryTimestamp = (path: string, recoveryKey: string): number | null => {
    try {
      const raw = localStorage.getItem(recoveryKey)
      if (!raw) return null
      const parsed = JSON.parse(raw) as RecoveryEntry
      return typeof parsed.timestamp === 'number' ? parsed.timestamp : null
    } catch {
      return null
    }
  }

  // If this file isn't already tracked and we're at the limit, evict the oldest
  if (!index[filePath]) {
    const entries = Object.entries(index)
    if (entries.length >= MAX_RECOVERY_FILES) {
      let oldest: { path: string; key: string; timestamp: number } | null = null
      for (const [trackedPath, trackedKey] of entries) {
        const ts = getRecoveryTimestamp(trackedPath, trackedKey)
        if (ts === null) continue
        if (!oldest || ts < oldest.timestamp) {
          oldest = { path: trackedPath, key: trackedKey, timestamp: ts }
        }
      }

      if (!oldest && entries.length > 0) {
        oldest = {
          path: entries[0][0],
          key: entries[0][1],
          timestamp: Date.now(),
        }
      }

      if (oldest) {
        removeEntry(oldest.key)
        delete index[oldest.path]
      }
    }
  }

  index[filePath] = key
  setRecoveryIndex(index)

  try {
    const root = useFileStore.getState().rootPath
    setItemOverHistory(key, JSON.stringify({ path: filePath, content, timestamp: Date.now(), ...(root ? { root } : {}) }))
    lastStored.set(filePath, content)
  } catch {
    // localStorage full – silently skip
  }
}

/**
 * Clear this session's recovery entry for a file (its buffer was saved or
 * discarded). What an earlier session left for it stays until the user decides.
 */
export function clearRecovery(filePath: string) {
  lastStored.delete(filePath)
  const index = getRecoveryIndex()
  if (index[filePath]) {
    delete index[filePath]
    setRecoveryIndex(index)
  }
  removeEntry(recoveryKey(filePath))
}

// ── Copies earlier sessions left ──────────────────────
function getPreviousKeys(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(PREVIOUS_KEYS_KEY) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter((key): key is string => typeof key === 'string') : []
  } catch {
    return []
  }
}

function setPreviousKeys(keys: string[]) {
  if (keys.length > 0) setItemOverHistory(PREVIOUS_KEYS_KEY, JSON.stringify(keys))
  else localStorage.removeItem(PREVIOUS_KEYS_KEY)
}

/**
 * Set the copies the last session left aside, with any from before it that are
 * still undecided. Runs when the app starts, before anything can be typed: the
 * question about them comes seconds later and may stay unanswered.
 */
export function setPreviousSessionAside() {
  try {
    sessionId = newSessionId()
    lastStored.clear()
    lastSessionKeys = []
    const index = localStorage.getItem(RECOVERY_INDEX_KEY)
    const left = Object.values(getRecoveryIndex())
    if (!index || left.length === 0) return
    // Only the list of keys moves, not the copies: there may be no room for them twice.
    localStorage.removeItem(RECOVERY_INDEX_KEY)
    try {
      setPreviousKeys([...new Set([...getPreviousKeys(), ...left])].filter((key) => localStorage.getItem(key) !== null))
      lastSessionKeys = left
    } catch {
      localStorage.setItem(RECOVERY_INDEX_KEY, index)
    }
  } catch {
    // localStorage unavailable
  }
}

setPreviousSessionAside()

/** Drop copies an earlier session left: they were restored or discarded. */
function forgetPreviousEntries(entries: RecoveryEntry[]) {
  const gone = new Set(entries.map((entry) => entry.key))
  try {
    setPreviousKeys(getPreviousKeys().filter((key) => !gone.has(key)))
  } catch {
    // Without its copies the list says nothing.
  }
  for (const key of gone) removeEntry(key)
}

// A recovery copy belongs to a buffer that is open with unsaved edits. Once the
// buffer is closed or reverted (Don't Save, Reload) its edits were discarded on
// purpose: a copy left behind would come back at the next launch as "unsaved
// changes" and then be auto-saved over the file. (A renamed buffer gets a new
// copy under its new path with its next change or backup.) Closing a clean tab
// discards nothing, so it keeps a copy the last session left for that file.
//
// When a buffer's edits begin, its clean content is what it last loaded from
// or saved to disk: that fingerprint lets a restore tell whether the file
// changed since. (Reading the disk instead would mark that content as seen by
// the editor, and the watcher would then drop a real external change.)
useEditorStore.subscribe((state, prev) => {
  if (state.openFiles === prev.openFiles) return
  const current = new Map(state.openFiles.map((f) => [f.path, f]))
  for (const before of prev.openFiles) {
    const after = current.get(before.path)
    if (before.isModified && !after?.isModified) clearRecovery(before.path)
    else if (after && !before.isModified && after.isModified && !needsSaveLocation(before.path)) {
      setRecoveryBase(before.path, before.content)
    }
  }
})

export interface RecoveryEntry {
  /** The localStorage key of the copy. */
  key: string
  path: string
  content: string
  timestamp: number
  /** Fingerprint of the buffer's clean (on-disk) content when the edits began, if known. */
  baseHash?: string
  /** The workspace folder that was open when the edits were made, if any. */
  root?: string
}

/** The copy under `key`; null when there is none that can be read. */
function readEntry(key: string): RecoveryEntry | null {
  try {
    const { path, content, timestamp, root } = JSON.parse(localStorage.getItem(key) ?? 'null') as RecoveryEntry
    if (typeof path !== 'string' || typeof content !== 'string') return null
    const baseHash = localStorage.getItem(baseKey(key)) ?? undefined
    return { key, path, content, timestamp, baseHash, ...(typeof root === 'string' && root ? { root } : {}) }
  } catch {
    return null
  }
}

/** What earlier sessions left and the user has neither restored nor discarded, newest first. */
export function getPreviousSessionEntries(): RecoveryEntry[] {
  return getPreviousKeys()
    .map(readEntry)
    .filter((entry): entry is RecoveryEntry => entry !== null)
    .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
}

/** Of those, only what the session just before this one left, not older undecided copies. */
export function getLastSessionEntries(): RecoveryEntry[] {
  return getPreviousSessionEntries().filter((entry) => lastSessionKeys.includes(entry.key))
}

/** The copies of this session's unsaved buffers. */
export function getRecoveryEntries(): RecoveryEntry[] {
  const index = getRecoveryIndex()
  const entries: RecoveryEntry[] = []

  for (const [filePath, key] of Object.entries(index)) {
    const entry = readEntry(key)
    if (entry) entries.push(entry)
    else {
      // Stale index entry
      removeEntry(key)
      delete index[filePath]
    }
  }

  setRecoveryIndex(index)
  return entries
}

/**
 * Reopen the buffers of `entries` with their unsaved edits. Auto-save may then
 * write a restored buffer only when the file is still exactly what it was when
 * those edits began; otherwise the tab is flagged as changed on disk, so the
 * user compares, keeps or reloads it first. Text that cannot go back into its
 * file's tab opens in a new untitled one instead of being left out. An earlier
 * session's copy goes away only once its buffer has a copy of its own.
 */
export async function restoreRecoveryEntries(entries: RecoveryEntry[]): Promise<void> {
  const notes: string[] = []
  const handled: Array<{ entry: RecoveryEntry; buffer?: string }> = []
  // At launch no folder is open, and files can only be read inside one: reopen
  // the folder the edits were made in (one the user already chose, so the main
  // process allows it). A folder the user opened since is left as it is.
  if (!useFileStore.getState().rootPath) {
    const root = entries.find((e) => e.root && isInside(e.path, e.root))?.root
    if (root) await openWorkspaceFolder(root)
  }
  for (const entry of entries) {
    const name = entry.path.split(/[\\/]/).pop() || entry.path
    let language = guessLanguage(name)
    let changedOnDisk = false
    let deletedOnDisk = false
    let ownTabReason: string | null = null
    if (!needsSaveLocation(entry.path)) {
      try {
        const disk = await window.api.readFile(entry.path)
        if (disk.content === entry.content && !disk.binary) {
          // Nothing unsaved: the file already holds this text.
          handled.push({ entry })
          continue
        }
        language = disk.language
        changedOnDisk = entry.baseHash !== contentHash(disk.content)
      } catch (err) {
        const message = ipcErrorMessage(err)
        deletedOnDisk = /\bENOENT\b/.test(message)
        if (!deletedOnDisk) ownTabReason = `it could not be read (${message})`
      }
    }
    const { openFiles, openFile, updateFileContent, markExternalChange, markDeletedOnDisk } = useEditorStore.getState()
    const tab = openFiles.find((f) => f.path === entry.path)
    // A tab with edits of its own made since launch keeps them.
    if (tab?.isModified) {
      if (tab.content === entry.content) {
        handled.push({ entry, buffer: tab.path })
        continue
      }
      ownTabReason ??= 'it has newer edits'
    }
    if (ownTabReason) {
      const path = `untitled-${Date.now()}-${handled.length}`
      openFile({ path, name: `${name} (recovered)`, content: entry.content, language, isModified: true, aiModified: false })
      notes.push(`Opened the recovered text of ${name} in a new tab: ${ownTabReason}`)
      handled.push({ entry, buffer: path })
      continue
    }
    openFile({ path: entry.path, name, content: entry.content, language, isModified: true, aiModified: false })
    // openFile only activates a tab that is already open.
    updateFileContent(entry.path, entry.content)
    if (changedOnDisk) markExternalChange(entry.path)
    if (deletedOnDisk) {
      markDeletedOnDisk(entry.path)
      notes.push(`${name} no longer exists on disk; save the restored text to create it again`)
    }
    // The file as it was when these edits began (unknown: ''), not as it is
    // now: after another crash it still tells that the file changed since.
    storeBaseHash(entry.path, entry.baseHash ?? '')
    handled.push({ entry, buffer: entry.path })
  }
  for (const { buffer } of handled) {
    const file = buffer && useEditorStore.getState().openFiles.find((f) => f.path === buffer)
    if (file && file.isModified) storeRecovery(file.path, file.content)
  }
  // Storage can be full, and holds copies of a limited number of buffers.
  // (A buffer that is gone or clean by now was discarded or saved.)
  const copied = getRecoveryIndex()
  const isUnsaved = (path: string) => useEditorStore.getState().openFiles.some((f) => f.path === path && f.isModified)
  forgetPreviousEntries(handled
    .filter(({ buffer }) => !buffer || !isUnsaved(buffer) || (copied[buffer] && readEntry(copied[buffer])))
    .map(({ entry }) => entry))
  if (notes.length > 0) useToastStore.getState().addToast({ type: 'warning', message: notes.join('. ') })
}

// ── Read settings from localStorage ──────────────────
export function getAutoSaveSettings(): AutoSaveSettings {
  try {
    const stored = localStorage.getItem('orion-editor-settings')
    if (stored) {
      const parsed = JSON.parse(stored)
      // Handle migration from old boolean autoSave
      let mode: AutoSaveMode = DEFAULTS.autoSaveMode
      if (parsed.autoSaveMode && ['off', 'afterDelay', 'onFocusChange', 'onWindowChange'].includes(parsed.autoSaveMode)) {
        mode = parsed.autoSaveMode
      } else if (typeof parsed.autoSave === 'boolean') {
        mode = parsed.autoSave ? 'afterDelay' : 'off'
      }
      return {
        autoSaveMode: mode,
        autoSaveDelay: normalizeAutoSaveDelay(parsed.autoSaveDelay),
      }
    }
  } catch {}
  return { ...DEFAULTS }
}

/**
 * The user's mode, unless the open folder's .orion/settings.json sets
 * `autoSave`: false turns it off, true turns it on for a user who has it off.
 * Asked for whenever it matters, as the folder can change at any time.
 */
function effectiveMode(userMode: AutoSaveMode): AutoSaveMode {
  const autoSave: unknown = useWorkspaceStore.getState().workspaceOverrides?.autoSave
  if (autoSave === false) return 'off'
  if (autoSave === true && userMode === 'off') return 'afterDelay'
  return userMode
}

// ── Auto-save status event ──────────────────────────
function emitAutoSaved() {
  window.dispatchEvent(new CustomEvent('orion:auto-saved'))
}

// ── Failures ────────────────────────────────────────
// A failed auto-save used to be silent, so edits to a file the app can no
// longer write (its folder was closed, it became read-only) were never saved
// and nobody knew. Each file's failure is reported once, until it saves again.
const reportedFailures = new Map<string, string>()

function reportSaveFailure(filePath: string, err: unknown) {
  const message = ipcErrorMessage(err)
  if (reportedFailures.get(filePath) === message) return
  reportedFailures.set(filePath, message)
  const name = filePath.split(/[\\/]/).pop() || filePath
  useToastStore.getState().addToast({ type: 'error', message: `Auto-save could not write ${name}: ${message}` })
}

function saveSucceeded(filePath: string) {
  reportedFailures.delete(filePath)
}

// ── Writing ─────────────────────────────────────────
// A rename or Replace All leaves hundreds of files to save in the same moment.
// They are written a few at a time and marked as saved together: marking each
// on its own re-rendered the app once per file, until React gave up (error #185).
const WRITES_AT_ONCE = 8
/** Files already written wait at most this long (ms) for the rest to be marked. */
const MARK_SAVED_DELAY = 100

/** Path -> the text to write, and the buffer then. A newer save of a waiting file replaces its text. */
const waiting = new Map<string, { content: string; buffer: string | undefined; snapshot: boolean }>()
const writing = new Set<string>()
/** Path -> the text now on disk, of files not marked as saved yet. */
const written = new Map<string, string>()
let markTimer: ReturnType<typeof setTimeout> | null = null

const openFile = (filePath: string) => useEditorStore.getState().openFiles.find((f) => f.path === filePath)

function queueSave(filePath: string, content: string, snapshot: boolean) {
  waiting.set(filePath, { content, buffer: openFile(filePath)?.content, snapshot })
  startWrites()
}

function startWrites() {
  for (const [filePath, { content, buffer, snapshot }] of waiting) {
    if (writing.size >= WRITES_AT_ONCE) return
    // Two writes of one file could end in the wrong order.
    if (writing.has(filePath)) continue
    waiting.delete(filePath)
    // Re-check at fire time: the file may have changed on disk since the save
    // was scheduled. Overwriting it then would silently discard that version.
    const file = openFile(filePath)
    if (!file || !canAutoSave(file)) continue
    writing.add(filePath)
    // Edited while it waited: the older text could land after a Ctrl+S of the newer one.
    void writeOne(filePath, file.content === buffer ? content : file.content, snapshot).finally(() => {
      writing.delete(filePath)
      startWrites()
      if (writing.size === 0) markWrittenSaved()
      else if (written.size > 0) markTimer ??= setTimeout(markWrittenSaved, MARK_SAVED_DELAY)
    })
  }
}

async function writeOne(filePath: string, content: string, snapshot: boolean) {
  try {
    // Take auto-save snapshot (throttled to 5 min intervals in the store)
    if (snapshot) useFileHistoryStore.getState().addSnapshot(filePath, content, 'Auto-saved')
    await writeFileChecked(filePath, content, 'Auto-save', { onConflict: 'fail' })
  } catch (err) {
    // The recovery copy is still in place.
    reportSaveFailure(filePath, err)
    return
  }
  saveSucceeded(filePath)
  written.set(filePath, content)
}

function markWrittenSaved() {
  if (markTimer) clearTimeout(markTimer)
  markTimer = null
  if (written.size === 0) return
  // Edits typed while the write was in flight are still unsaved.
  const saved = useEditorStore.getState().openFiles.filter((f) => written.get(f.path) === f.content).map((f) => f.path)
  written.clear()
  if (saved.length === 0) return
  useEditorStore.getState().markAllSaved(saved)
  for (const path of saved) clearRecovery(path)
  emitAutoSaved()
}

/** Save all modified files. */
function saveAllModified() {
  for (const f of useEditorStore.getState().openFiles) {
    if (canAutoSave(f)) queueSave(f.path, f.content, false)
  }
}

// ── Recovery backup interval (every 5 seconds for modified files) ──
const RECOVERY_INTERVAL = 5000
/** Pause in typing after which a changed buffer's recovery copy is written. */
const RECOVERY_DEBOUNCE = 1000

// ── Hook ──────────────────────────────────────────────
export function useAutoSave() {
  const settingsRef = useRef<AutoSaveSettings>(getAutoSaveSettings())
  const delayTimerRefs = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  const recoveryTimerRefs = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())

  // Re-read settings when they change
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail
      if (detail) {
        let mode: AutoSaveMode = settingsRef.current.autoSaveMode
        if (detail.autoSaveMode && ['off', 'afterDelay', 'onFocusChange', 'onWindowChange'].includes(detail.autoSaveMode)) {
          mode = detail.autoSaveMode
        } else if (typeof detail.autoSave === 'boolean') {
          mode = detail.autoSave ? 'afterDelay' : 'off'
        }
        settingsRef.current = {
          autoSaveMode: mode,
          autoSaveDelay:
            detail.autoSaveDelay !== undefined
              ? normalizeAutoSaveDelay(detail.autoSaveDelay)
              : settingsRef.current.autoSaveDelay,
        }
      }
    }
    window.addEventListener('orion:editor-config', handler)
    return () => window.removeEventListener('orion:editor-config', handler)
  }, [])

  // Refresh settings on mount
  useEffect(() => {
    settingsRef.current = getAutoSaveSettings()
  }, [])

  // ── afterDelay: called from EditorPanel on content change ──
  const scheduleAutoSave = useCallback((filePath: string, content: string) => {
    // The first change is copied at once; further changes while typing are
    // copied once it pauses. Serializing the whole buffer to localStorage on
    // every keystroke made large files stutter.
    const recoveryTimers = recoveryTimerRefs.current
    const pending = recoveryTimers.get(filePath)
    if (pending) clearTimeout(pending)
    else storeRecovery(filePath, content)
    recoveryTimers.set(filePath, setTimeout(() => {
      recoveryTimers.delete(filePath)
      // Saved, discarded (closed with Don't Save) or renamed meanwhile: no
      // copy to keep. A closed tab is not in the list at all, and a copy
      // stored for it would come back at the next launch.
      if (!useEditorStore.getState().openFiles.find((f) => f.path === filePath)?.isModified) return
      storeRecovery(filePath, content)
    }, RECOVERY_DEBOUNCE))

    const { autoSaveMode, autoSaveDelay } = settingsRef.current
    if (effectiveMode(autoSaveMode) !== 'afterDelay') return

    const existingTimer = delayTimerRefs.current.get(filePath)
    if (existingTimer) clearTimeout(existingTimer)

    const timer = setTimeout(() => {
      delayTimerRefs.current.delete(filePath)
      if (effectiveMode(settingsRef.current.autoSaveMode) !== 'afterDelay') return
      queueSave(filePath, content, true)
    }, autoSaveDelay)
    delayTimerRefs.current.set(filePath, timer)
  }, [])

  // ── onFocusChange: save when editor blurs ──
  useEffect(() => {
    const handler = () => {
      if (effectiveMode(settingsRef.current.autoSaveMode) !== 'onFocusChange') return
      saveAllModified()
    }
    window.addEventListener('orion:editor-blur', handler)
    return () => window.removeEventListener('orion:editor-blur', handler)
  }, [])

  // ── onWindowChange: save when window loses focus ──
  useEffect(() => {
    const handler = () => {
      if (effectiveMode(settingsRef.current.autoSaveMode) !== 'onWindowChange') return
      saveAllModified()
    }
    window.addEventListener('blur', handler)
    return () => window.removeEventListener('blur', handler)
  }, [])

  // ── Recovery backup: periodically store modified files ──
  useEffect(() => {
    const interval = setInterval(() => {
      const { openFiles } = useEditorStore.getState()
      const modified = openFiles.filter((f) => f.isModified)
      for (const f of modified) {
        storeRecovery(f.path, f.content)
      }
    }, RECOVERY_INTERVAL)
    return () => clearInterval(interval)
  }, [])

  // Clean up timer on unmount
  useEffect(() => {
    const timers = delayTimerRefs.current
    const recoveryTimers = recoveryTimerRefs.current
    return () => {
      for (const timer of [...timers.values(), ...recoveryTimers.values()]) {
        clearTimeout(timer)
      }
      timers.clear()
      recoveryTimers.clear()
    }
  }, [])

  return { scheduleAutoSave }
}

// ── Startup recovery check hook ──────────────────────
export function useRecoveryCheck() {
  const restoring = useRef(false)
  useEffect(() => {
    // Short delay so the app is fully rendered
    const timer = setTimeout(() => {
      const entries = getPreviousSessionEntries()
      if (entries.length === 0) return
      // The question stays in the notification list too: a second answer finds only what is left.
      const shown = new Set(entries.map((entry) => entry.key))
      const undecided = () => getPreviousSessionEntries().filter((entry) => shown.has(entry.key))

      const { addToast } = useToastStore.getState()
      addToast({
        type: 'info',
        message: `Found unsaved changes to ${entries.length} file(s) from the last session.`,
        action: {
          label: 'Restore',
          onClick: () => {
            if (restoring.current) return
            restoring.current = true
            void restoreRecoveryEntries(undecided()).finally(() => { restoring.current = false })
          },
        },
        secondaryAction: {
          label: 'Discard',
          onClick: () => {
            if (!restoring.current) forgetPreviousEntries(undecided())
          },
        },
        duration: 15000, // show for 15 seconds
      })
    }, 2000)

    return () => clearTimeout(timer)
  }, [])
}

function guessLanguage(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase()
  const map: Record<string, string> = {
    ts: 'typescript', tsx: 'typescriptreact',
    js: 'javascript', jsx: 'javascriptreact',
    py: 'python', rb: 'ruby', rs: 'rust', go: 'go',
    java: 'java', kt: 'kotlin', swift: 'swift',
    cpp: 'cpp', c: 'c', cs: 'csharp', php: 'php',
    html: 'html', css: 'css', scss: 'scss', less: 'less',
    json: 'json', md: 'markdown', yml: 'yaml', yaml: 'yaml',
    xml: 'xml', sql: 'sql', sh: 'shell', ps1: 'powershell',
  }
  return ext ? (map[ext] || 'plaintext') : 'plaintext'
}
