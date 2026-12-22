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
const PRUNE_TARGET_CHARS = Math.floor(MAX_STORED_CHARS * 0.8)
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
    if (Array.isArray(value)) {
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

/** Save snapshots to localStorage, pruning if needed */
function saveToStorage(snapshots: Map<string, FileSnapshot[]>) {
  try {
    const serialized = JSON.stringify(serializeSnapshots(snapshots))

    // Check total size and prune oldest entries if over limit
    if (serialized.length > MAX_STORED_CHARS) {
      // Down to 80%, not just under the cap: otherwise once the history is
      // full every later save goes over again and pays for another prune.
      pruneOldest(snapshots, PRUNE_TARGET_CHARS)
      const pruned = JSON.stringify(serializeSnapshots(snapshots))
      localStorage.setItem(STORAGE_KEY, pruned)
    } else {
      localStorage.setItem(STORAGE_KEY, serialized)
    }
  } catch (err) {
    if (isQuotaError(err)) storeNewestThatFit(snapshots)
  }
}

export function isQuotaError(err: unknown): boolean {
  if (!(err instanceof Error) && !(typeof DOMException !== 'undefined' && err instanceof DOMException)) return false
  const e = err as { name?: string; code?: number }
  return e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' || e.code === 22 || e.code === 1014
}

/**
 * Store the newest part of the history that fits next to the other keys,
 * halving it until it does. The snapshots in memory stay for this session.
 */
function storeNewestThatFit(snapshots: Map<string, FileSnapshot[]>) {
  const kept = new Map(snapshots)
  let limit = JSON.stringify(serializeSnapshots(kept)).length
  while (kept.size > 0) {
    limit = Math.floor(limit / 2)
    pruneOldest(kept, limit)
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(serializeSnapshots(kept)))
      return
    } catch (err) {
      if (!isQuotaError(err)) return
    }
  }
}

/**
 * `localStorage.setItem` for data that matters more than local history
 * (settings, chats, crash recovery): when the storage is full, the oldest
 * snapshots make room. Throws like setItem when it does not fit even then,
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
    storeNewestThatFit(useFileHistoryStore.getState().snapshots)
  }
}

/**
 * Remove the oldest snapshots across all files until the serialized map fits
 * in `limit` characters. Serializes once, then subtracts each dropped
 * snapshot's share of the JSON; arrays are replaced, never spliced, because
 * the previous store state may still hold them.
 */
export function pruneOldest(snapshots: Map<string, FileSnapshot[]>, limit = MAX_STORED_CHARS) {
  let total = JSON.stringify(serializeSnapshots(snapshots)).length
  if (total <= limit) return

  const allSnapshots: { path: string; snapshot: FileSnapshot; size: number }[] = []
  for (const [path, snaps] of snapshots) {
    for (const snapshot of snaps) allSnapshots.push({ path, snapshot, size: JSON.stringify(snapshot).length })
  }
  // Oldest first (stable sort keeps map order for equal timestamps)
  allSnapshots.sort((a, b) => a.snapshot.timestamp - b.snapshot.timestamp)

  const remaining = new Map<string, number>()
  for (const [path, snaps] of snapshots) remaining.set(path, snaps.length)
  let entries = snapshots.size
  const dropped = new Set<FileSnapshot>()

  for (const { path, snapshot, size } of allSnapshots) {
    if (total <= limit) break
    dropped.add(snapshot)
    const left = remaining.get(path)! - 1
    remaining.set(path, left)
    if (left > 0) {
      total -= size + 1 // the snapshot and its separating comma
    } else {
      // The whole `"path":[snapshot]` entry goes, with its comma if others remain
      total -= JSON.stringify(path).length + 1 + 2 + size + (entries > 1 ? 1 : 0)
      entries--
    }
  }

  for (const [path, snaps] of snapshots) {
    if (snaps.length > 0 && remaining.get(path) === 0) {
      snapshots.delete(path)
    } else if (remaining.get(path) !== snaps.length) {
      snapshots.set(path, snaps.filter((s) => !dropped.has(s)))
    }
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
  _hydrated: true,

  addSnapshot: (path: string, content: string, label: string, trigger?: SnapshotTrigger, previousContent?: string) => {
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
      saveToStorage(newMap)

      return { snapshots: newMap }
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
          saveToStorage(newMap)
          return { snapshots: newMap }
        }
      }
      return state
    })
  },

  clearFileHistory: (path: string) => {
    set((state) => {
      const newMap = new Map(state.snapshots)
      newMap.delete(path)
      saveToStorage(newMap)
      return { snapshots: newMap }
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
      saveToStorage(newMap)
      return { snapshots: newMap }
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
      saveToStorage(newMap)
      return { snapshots: newMap }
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
