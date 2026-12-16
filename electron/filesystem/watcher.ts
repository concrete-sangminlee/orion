import chokidar, { type FSWatcher } from 'chokidar'
import type { BrowserWindow } from 'electron'
import fs from 'fs/promises'
import path from 'path'
import { IPC } from '../../shared/ipc-channels'
import { emit } from '../ipc/typed-ipc'
import { isIgnoredWatchPath, OwnWriteTracker } from './watch-rules'

let watcher: FSWatcher | null = null

// Debounce map for external file change notifications
const pendingChanges = new Map<string, { type: string; timer: ReturnType<typeof setTimeout> }>()
const DEBOUNCE_MS = 500

// The content the editor last read from or wrote to each file. A watcher event
// whose file still holds exactly that is not news to the editor: its own save,
// or a file that was created and then opened before the event arrived.
// Compared by content, not by time.
const ownWrites = new OwnWriteTracker()

// Every path with a record above (resolved), so a rename can find the records
// under a renamed folder. May hold paths whose record was since dropped.
const knownPaths = new Set<string>()

export function recordKnownContent(filePath: string, content: string | Buffer) {
  ownWrites.record(filePath, content)
  knownPaths.add(path.resolve(filePath))
}

/**
 * Carry the known-content records of `oldPath` and everything under it over to
 * `newPath`, after a rename or move. Otherwise the watcher's 'add' events for
 * the files at their new location look like external changes, and every
 * modified tab inside a renamed folder gets a false "changed on disk" banner
 * (and stops auto-saving).
 */
export async function moveKnownContent(oldPath: string, newPath: string): Promise<void> {
  const from = path.resolve(oldPath)
  const to = path.resolve(newPath)
  if (from === to) return
  const moved = [...knownPaths].filter((key) => key === from || key.startsWith(from + path.sep))
  await Promise.all(moved.map(async (key) => {
    knownPaths.delete(key)
    const target = to + key.slice(from.length)
    try {
      const bytes = await fs.readFile(target)
      // Moved only if the file still holds what the editor knew: a change made
      // before the rename is still reported.
      if (ownWrites.isOwnWrite(key, bytes)) recordKnownContent(target, bytes)
    } catch {
      // Not there (or unreadable): nothing to carry over.
    }
    ownWrites.forget(key)
  }))
}

function sendDebouncedChange(
  filePath: string,
  changeType: 'change' | 'delete' | 'add',
  getWindow: () => BrowserWindow | null
) {
  const normalized = filePath.replace(/\\/g, '/')

  // Clear any pending debounce for this path
  const pending = pendingChanges.get(normalized)
  if (pending) {
    clearTimeout(pending.timer)
  }

  const timer = setTimeout(async () => {
    pendingChanges.delete(normalized)
    if (changeType !== 'delete') {
      try {
        // The file now holds exactly what the app saved: our own write.
        if (ownWrites.isOwnWrite(filePath, await fs.readFile(filePath))) return
      } catch {
        // Unreadable (e.g. removed meanwhile): report the change.
      }
    } else {
      ownWrites.forget(filePath)
      knownPaths.delete(path.resolve(filePath))
    }
    emit(getWindow(), IPC.FS_EXTERNAL_CHANGE, { path: normalized, type: changeType })
  }, DEBOUNCE_MS)

  pendingChanges.set(normalized, { type: changeType, timer })
}

export function startWatching(dirPath: string, getWindow: () => BrowserWindow | null) {
  stopWatching()

  watcher = chokidar.watch(dirPath, {
    ignored: (candidate: string) => isIgnoredWatchPath(dirPath, candidate),
    persistent: true,
    ignoreInitial: true,
  })

  watcher
    .on('add', (filePath: string) => {
      emit(getWindow(), IPC.FS_CHANGE, 'add', filePath)
      sendDebouncedChange(filePath, 'add', getWindow)
    })
    .on('change', (filePath: string) => {
      emit(getWindow(), IPC.FS_CHANGE, 'change', filePath)
      sendDebouncedChange(filePath, 'change', getWindow)
    })
    .on('unlink', (filePath: string) => {
      emit(getWindow(), IPC.FS_CHANGE, 'unlink', filePath)
      sendDebouncedChange(filePath, 'delete', getWindow)
    })
    .on('addDir', (filePath: string) => emit(getWindow(), IPC.FS_CHANGE, 'addDir', filePath))
    .on('unlinkDir', (filePath: string) => emit(getWindow(), IPC.FS_CHANGE, 'unlinkDir', filePath))
}

export function stopWatching() {
  if (watcher) {
    watcher.close()
    watcher = null
  }
  // Clear all pending debounce timers
  for (const { timer } of pendingChanges.values()) {
    clearTimeout(timer)
  }
  pendingChanges.clear()
}
