import { create } from 'zustand'

// ── Types ──────────────────────────────────────────────

export type SnapshotTrigger = 'save' | 'auto-save' | 'format' | 'refactor' | 'ai-edit' | 'manual' | 'unknown'

export interface FileSnapshot {
  id: string
  path: string
  content: string
  timestamp: number
  label: string // "Saved", "Auto-saved", "Before AI edit", etc.
  size: number
  trigger: SnapshotTrigger
  linesAdded: number
  linesRemoved: number
}

export interface GitCommitEntry {
  type: 'git-commit'
  id: string
  hash: string
  message: string
  author: string
  timestamp: number
}

export type TimelineEntry =
  | (FileSnapshot & { type: 'snapshot' })
  | GitCommitEntry

interface FileHistoryStore {
  snapshots: Map<string, FileSnapshot[]> // keyed by file path
  gitCommits: Map<string, GitCommitEntry[]> // keyed by file path
  /** Ids of snapshots there was no room to store: they are gone after a restart. */
  sessionOnly: ReadonlySet<string>
  addSnapshot: (path: string, content: string, label: string, trigger?: SnapshotTrigger, previousContent?: string) => void
  getSnapshots: (path: string) => FileSnapshot[]
  getTimeline: (path: string) => TimelineEntry[]
  restoreSnapshot: (id: string) => FileSnapshot | null
  deleteSnapshot: (id: string) => void
  clearFileHistory: (path: string) => void
  deleteOlderThan: (path: string, days: number) => number
  keepLastN: (path: string, n: number) => number
  addGitCommits: (path: string, commits: GitCommitEntry[]) => void
  _hydrated: boolean
}

// ── Constants ──────────────────────────────────────────

const STORAGE_KEY = 'orion-file-history'
const MAX_SNAPSHOTS_PER_FILE = 50
/**
 * In characters, like the quota: localStorage holds about 5 Mi characters for
 * all of the app's keys. History used to be allowed that much for itself, so
 * it filled the storage and chats, settings and crash recovery had no room.
 */
const MAX_STORED_CHARS = 2 * 1024 * 1024
/** In memory the history may hold more than is stored, up to this. */
const MAX_SESSION_CHARS = 8 * 1024 * 1024
const AUTO_SAVE_MIN_INTERVAL_MS = 5 * 60 * 1000 // 5 minutes

// ── Helpers ────────────────────────────────────────────

function generateId(): string {
  return Date.now().toString(36) + '-' + Math.random().toString(36).substring(2, 9)
}

/** Infer trigger from label for backward compat */
function inferTrigger(label: string): SnapshotTrigger {
  const lower = label.toLowerCase()
  if (lower.includes('auto')) return 'auto-save'
  if (lower.includes('format')) return 'format'
  if (lower.includes('refactor')) return 'refactor'
  if (lower.includes('ai')) return 'ai-edit'
  if (lower === 'saved') return 'save'
  return 'unknown'
}

/** Compute simple line diff counts */
function computeLineDiffCounts(oldContent: string, newContent: string): { added: number; removed: number } {
  if (!oldContent) return { added: newContent.split('\n').length, removed: 0 }
  const oldLines = oldContent.split('\n')
  const newLines = newContent.split('\n')
  const oldSet = new Map<string, number>()
  for (const line of oldLines) {
    oldSet.set(line, (oldSet.get(line) || 0) + 1)
  }
  let matched = 0
  const usedNew = new Map<string, number>()
  for (const line of newLines) {
    const available = (oldSet.get(line) || 0) - (usedNew.get(line) || 0)
    if (available > 0) {
      matched++
      usedNew.set(line, (usedNew.get(line) || 0) + 1)
    }
  }
  return {
    added: newLines.length - matched,
    removed: oldLines.length - matched,
  }
}

/** Serialize the snapshots map to a JSON-friendly structure */
function serializeSnapshots(snapshots: Map<string, FileSnapshot[]>): Record<string, FileSnapshot[]> {
  const obj: Record<string, FileSnapshot[]> = {}
  for (const [key, value] of snapshots) {
    obj[key] = value
  }
  return obj
}

/** Deserialize from localStorage JSON */
function deserializeSnapshots(obj: Record<string, FileSnapshot[]>): Map<string, FileSnapshot[]> {
  const map = new Map<string, FileSnapshot[]>()
  for (const [key, value] of Object.entries(obj)) {
    if (Array.isArray(value) && value.length > 0) {
      // Backfill missing fields for older snapshots
      const migrated = value.map((s) => ({
        ...s,
        trigger: s.trigger || inferTrigger(s.label),
        linesAdded: s.linesAdded ?? 0,
        linesRemoved: s.linesRemoved ?? 0,
      }))
      map.set(key, migrated)
    }
  }
  return map
}

/** Load snapshots from localStorage */
function loadFromStorage(): Map<string, FileSnapshot[]> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      return deserializeSnapshots(parsed)
    }
  } catch {
    // Corrupted data - start fresh
  }
  return new Map()
}

/**
 * Bound `snapshots` and store what fits. Returns the ids of those in
 * `snapshots` that are not stored.
 */
function saveToStorage(snapshots: Map<string, FileSnapshot[]>): Set<string> {
  pruneOldest(snapshots, MAX_SESSION_CHARS)
  const stored = storeWhatFits(snapshots)
  const sessionOnly = new Set<string>()
  for (const [path, snaps] of snapshots) {
    const kept = new Set(stored.get(path))
    for (const snapshot of snaps) if (!kept.has(snapshot)) sessionOnly.add(snapshot.id)
  }
  return sessionOnly
}

export function isQuotaError(err: unknown): boolean {
  if (!(err instanceof Error) && !(typeof DOMException !== 'undefined' && err instanceof DOMException)) return false
  const e = err as { name?: string; code?: number }
  return e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' || e.code === 22 || e.code === 1014
}

/**
 * Store as much of the history as the cap allows, and as fits next to the
 * other keys, halving it until it does. Returns what is stored.
 */
function storeWhatFits(snapshots: Map<string, FileSnapshot[]>): Map<string, FileSnapshot[]> {
  const kept = new Map(snapshots)
  for (let limit = MAX_STORED_CHARS; limit > 0;) {
    pruneOldest(kept, limit)
    const serialized = JSON.stringify(serializeSnapshots(kept))
    try {
      localStorage.setItem(STORAGE_KEY, serialized)
      return kept
    } catch (err) {
      if (!isQuotaError(err)) break
    }
    limit = Math.floor(Math.min(limit, serialized.length) / 2)
  }
  return new Map()
}

/**
 * `localStorage.setItem` for data that matters more than local history
 * (settings, chats, crash recovery): when the storage is full, snapshots
 * make room. Throws like setItem when it does not fit even then,
 * and leaves the history as it was.
 */
export function setItemOverHistory(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch (err) {
    const history = isQuotaError(err) ? localStorage.getItem(STORAGE_KEY) : null
    if (!history) throw err
    localStorage.removeItem(STORAGE_KEY)
    try {
      localStorage.setItem(key, value)
    } catch (stillFull) {
      localStorage.setItem(STORAGE_KEY, history)
      throw stillFull
    }
    const snapshots = new Map(useFileHistoryStore.getState().snapshots)
    const sessionOnly = saveToStorage(snapshots)
    useFileHistoryStore.setState({ snapshots, sessionOnly })
  }
}

/** Characters of each snapshot's JSON. Snapshots never change, so each is measured once. */
const snapshotChars = new WeakMap<FileSnapshot, number>()

function charsOf(snapshot: FileSnapshot): number {
  let chars = snapshotChars.get(snapshot)
  if (chars === undefined) {
    chars = JSON.stringify(snapshot).length
    snapshotChars.set(snapshot, chars)
  }
  return chars
}

/**
 * Remove snapshots until the serialized map fits in `limit` characters: the
 * oldest first, but only of the files that hold more than their share. Oldest
 * first over all files let one big file push out the history of every other.
 * The share is the size at which cutting just the bigger files down to it
 * makes everything fit, so a file below it never loses anything. A snapshot
 * too big for the room its file has goes last, after the others gave way to it
 * for nothing, so whatever fits again is then put back, newest first. Arrays are
 * replaced, never spliced, because the previous store state may still hold them.
 */
export function pruneOldest(snapshots: Map<string, FileSnapshot[]>, limit = MAX_STORED_CHARS) {
  // `"path":[a,b],` for each file; the last one's comma and the braces make 1.
  const files = new Map<string, { chars: number; left: number }>()
  let total = 1
  for (const [path, snaps] of snapshots) {
    if (snaps.length === 0) continue
    const chars = JSON.stringify(path).length + 3 + snaps.reduce((sum, s) => sum + charsOf(s) + 1, 0)
    files.set(path, { chars, left: snaps.length })
    total += chars
  }
  if (total <= limit) return

  // Smallest first: each takes what it needs, the rest is split among the others.
  let room = limit - 1
  let share = 0
  const sizes = [...files.values()].map((file) => file.chars).sort((a, b) => a - b)
  for (let i = 0; i < sizes.length; i++) {
    share = room / (sizes.length - i)
    if (sizes[i] > share) break
    room -= sizes[i]
  }

  const oldestFirst = [...snapshots]
    .filter(([path]) => files.has(path) && files.get(path)!.chars > share)
    .flatMap(([path, snaps]) => snaps.map((snapshot) => ({ path, snapshot })))
    // Stable: equal timestamps keep the map's order
    .sort((a, b) => a.snapshot.timestamp - b.snapshot.timestamp)
  const dropped = new Set<FileSnapshot>()
  for (const { path, snapshot } of oldestFirst) {
    if (total <= limit) break
    const file = files.get(path)!
    if (file.chars <= share) continue
    dropped.add(snapshot)
    file.left--
    const freed = file.left > 0 ? charsOf(snapshot) + 1 : file.chars
    file.chars -= freed
    total -= freed
  }
  for (const { path, snapshot } of oldestFirst.reverse()) {
    if (!dropped.has(snapshot)) continue
    const file = files.get(path)!
    const added = charsOf(snapshot) + 1 + (file.left > 0 ? 0 : JSON.stringify(path).length + 3)
    if (total + added > limit) continue
    dropped.delete(snapshot)
    file.left++
    total += added
  }

  for (const [path, snaps] of snapshots) {
    const left = files.get(path)?.left
    if (left === 0) snapshots.delete(path)
    else if (left !== undefined && left !== snaps.length) snapshots.set(path, snaps.filter((s) => !dropped.has(s)))
  }
}

// Track last auto-save timestamp per file (not persisted)
const lastAutoSaveTimestamps = new Map<string, number>()

// ── Trigger display config ──────────────────────────────

export const triggerLabels: Record<SnapshotTrigger, string> = {
  'save': 'Manual save',
  'auto-save': 'Auto-save',
  'format': 'Format document',
  'refactor': 'Refactor',
  'ai-edit': 'AI edit',
  'manual': 'Manual snapshot',
  'unknown': 'Unknown',
}

// ── Store ──────────────────────────────────────────────

export const useFileHistoryStore = create<FileHistoryStore>((set, get) => ({
  snapshots: loadFromStorage(),
  gitCommits: new Map(),
  sessionOnly: new Set(),
  _hydrated: true,

  addSnapshot: (path: string, content: string, label: string, trigger?: SnapshotTrigger, previousContent?: string) => {
    // Would not even fit in memory: not worth measuring and comparing.
    if (content.length > MAX_SESSION_CHARS) return

    // Throttle auto-save snapshots to every 5 minutes max
    if (label === 'Auto-saved') {
      const lastTime = lastAutoSaveTimestamps.get(path) || 0
      if (Date.now() - lastTime < AUTO_SAVE_MIN_INTERVAL_MS) {
        return // Skip - too soon since last auto-save snapshot
      }
      lastAutoSaveTimestamps.set(path, Date.now())
    }

    set((state) => {
      const newMap = new Map(state.snapshots)
      const existing = newMap.get(path) || []

      // Skip duplicate: don't create a snapshot if content is identical to the latest
      if (existing.length > 0 && existing[0].content === content) {
        return state
      }

      // Compute line diff if previous content available
      const prev = previousContent ?? (existing.length > 0 ? existing[0].content : '')
      const { added, removed } = computeLineDiffCounts(prev, content)

      const snapshot: FileSnapshot = {
        id: generateId(),
        path,
        content,
        timestamp: Date.now(),
        label,
        size: new Blob([content]).size,
        trigger: trigger || inferTrigger(label),
        linesAdded: added,
        linesRemoved: removed,
      }

      // Add at front (newest first), cap at MAX_SNAPSHOTS_PER_FILE
      const updated = [snapshot, ...existing].slice(0, MAX_SNAPSHOTS_PER_FILE)
      newMap.set(path, updated)

      // Persist
      const sessionOnly = saveToStorage(newMap)

      return { snapshots: newMap, sessionOnly }
    })
  },

  getSnapshots: (path: string) => {
    const snaps = get().snapshots.get(path) || []
    // Already sorted newest first by construction
    return snaps
  },

  getTimeline: (path: string) => {
    const snaps = get().snapshots.get(path) || []
    const commits = get().gitCommits.get(path) || []

    const entries: TimelineEntry[] = [
      ...snaps.map((s) => ({ ...s, type: 'snapshot' as const })),
      ...commits,
    ]

    // Sort newest first
    entries.sort((a, b) => b.timestamp - a.timestamp)
    return entries
  },

  restoreSnapshot: (id: string) => {
    const { snapshots } = get()
    for (const [, snaps] of snapshots) {
      const found = snaps.find((s) => s.id === id)
      if (found) {
        return found
      }
    }
    return null
  },

  deleteSnapshot: (id: string) => {
    set((state) => {
      const newMap = new Map(state.snapshots)
      for (const [path, snaps] of newMap) {
        const idx = snaps.findIndex((s) => s.id === id)
        if (idx !== -1) {
          const updated = [...snaps]
          updated.splice(idx, 1)
          if (updated.length === 0) {
            newMap.delete(path)
          } else {
            newMap.set(path, updated)
          }
          const sessionOnly = saveToStorage(newMap)
          return { snapshots: newMap, sessionOnly }
        }
      }
      return state
    })
  },

  clearFileHistory: (path: string) => {
    set((state) => {
      const newMap = new Map(state.snapshots)
      newMap.delete(path)
      const sessionOnly = saveToStorage(newMap)
      return { snapshots: newMap, sessionOnly }
    })
  },

  deleteOlderThan: (path: string, days: number) => {
    let deletedCount = 0
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000

    set((state) => {
      const newMap = new Map(state.snapshots)
      const existing = newMap.get(path)
      if (!existing) return state

      const kept = existing.filter((s) => s.timestamp >= cutoff)
      deletedCount = existing.length - kept.length

      if (kept.length === 0) {
        newMap.delete(path)
      } else {
        newMap.set(path, kept)
      }
      const sessionOnly = saveToStorage(newMap)
      return { snapshots: newMap, sessionOnly }
    })

    return deletedCount
  },

  keepLastN: (path: string, n: number) => {
    let deletedCount = 0

    set((state) => {
      const newMap = new Map(state.snapshots)
      const existing = newMap.get(path)
      if (!existing || existing.length <= n) return state

      deletedCount = existing.length - n
      const kept = existing.slice(0, n)

      if (kept.length === 0) {
        newMap.delete(path)
      } else {
        newMap.set(path, kept)
      }
      const sessionOnly = saveToStorage(newMap)
      return { snapshots: newMap, sessionOnly }
    })

    return deletedCount
  },

  addGitCommits: (path: string, commits: GitCommitEntry[]) => {
    set((state) => {
      const newMap = new Map(state.gitCommits)
      newMap.set(path, commits)
      return { gitCommits: newMap }
    })
  },
}))

// ── Utility: format relative time ──────────────────────

export function formatRelativeTime(timestamp: number): string {
  const now = Date.now()
  const diff = now - timestamp

  const seconds = Math.floor(diff / 1000)
  if (seconds < 10) return 'just now'
  if (seconds < 60) return `${seconds}s ago`

  const minutes = Math.floor(diff / 60000)
  if (minutes < 60) return `${minutes} min ago`

  const hours = Math.floor(diff / 3600000)
  if (hours < 24) return `${hours} hour${hours > 1 ? 's' : ''} ago`

  const days = Math.floor(diff / 86400000)
  if (days < 7) return `${days} day${days > 1 ? 's' : ''} ago`

  // Fall back to date
  return new Date(timestamp).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** Format bytes to human readable */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
