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

/** Forget what `itemPath` (a file, or a folder and everything in it) held: it was deleted. */
export function forgetKnownContent(itemPath: string): void {
  const target = path.resolve(itemPath)
  for (const key of [...knownPaths]) {
    if (key !== target && !key.startsWith(target + path.sep)) continue
    knownPaths.delete(key)
    ownWrites.forget(key)
  }
}

/** Whether `bytes`, just read from the file, are not what the editor last read or wrote there. */
export function differsFromKnownContent(filePath: string, bytes: Buffer): boolean {
  return !savesInFlight.has(path.resolve(filePath)) && ownWrites.has(filePath) && !ownWrites.isOwnWrite(filePath, bytes)
}

/**
 * Whether the file changed on disk since the editor last read or wrote it, in
 * a way the editor has not been told about. The watcher covers only the open
 * workspace, minus generated folders, and reports a moment late, so a save
 * checks this itself. False when the editor's version is not known, when the
 * file is gone, and when it already holds `next`, the bytes about to be saved.
 *
 * The version found counts as known afterwards: the caller reports it, and
 * the save the user then confirms goes through.
 */
export async function takeUnseenChange(filePath: string, next: Buffer): Promise<boolean> {
  if (!ownWrites.has(filePath)) return false
  let bytes: Buffer
  try {
    bytes = await readSettled(filePath, () => fs.readFile(filePath))
  } catch {
    return false
  }
  if (!differsFromKnownContent(filePath, bytes)) return false
  recordKnownContent(filePath, bytes)
  return !bytes.equals(next)
}

/**
 * Files being saved right now, with the end of that save. Whatever they hold
 * meanwhile, half-written text included, is the app's own doing.
 */
const savesInFlight = new Map<string, Promise<void>>()

/** How many saves of each file have begun, so a read can tell that one ran while it was reading. */
const savesBegun = new Map<string, number>()

/**
 * `read`, which reads `filePath`, on a moment when the app is not writing that
 * file: a save writes in place, so a read during it gets a mix of old and new.
 */
export async function readSettled<T>(filePath: string, read: () => Promise<T>): Promise<T> {
  const key = path.resolve(filePath)
  for (;;) {
    while (savesInFlight.has(key)) await savesInFlight.get(key)
    const begun = savesBegun.get(key)
    try {
      const result = await read()
      if (savesBegun.get(key) === begun) return result
    } catch (err) {
      // Half of a UTF-16 save, say, may not even decode.
      if (savesBegun.get(key) === begun) throw err
    }
  }
}

/** Run `write`, which saves `bytes` to `filePath`, keeping what the editor knows of the file right. */
export async function trackSave(filePath: string, bytes: Buffer, write: () => Promise<void>): Promise<void> {
  const key = path.resolve(filePath)
  // One at a time: two saves writing into the same file would mix their texts.
  while (savesInFlight.has(key)) await savesInFlight.get(key)
  let ended = () => {}
  savesInFlight.set(key, new Promise((resolve) => { ended = resolve }))
  savesBegun.set(key, (savesBegun.get(key) ?? 0) + 1)
  try {
    await write()
    recordKnownContent(filePath, bytes)
  } catch (err) {
    // The file holds whatever the attempt left, not what was to be saved.
    // Otherwise the next attempt would take that for someone else's change.
    const left = await fs.readFile(filePath).catch(() => null)
    if (left) recordKnownContent(filePath, left)
    else forgetKnownContent(filePath)
    throw err
  } finally {
    savesInFlight.delete(key)
    ended()
  }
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
    if (changeType === 'delete') {
      ownWrites.forget(filePath)
      knownPaths.delete(path.resolve(filePath))
    } else if (ownWrites.has(filePath) || savesInFlight.has(path.resolve(filePath))) {
      // Only then can the change be the app's own. Any other file is reported
      // unread: a log of gigabytes was read whole each time a line was added.
      try {
        // The file now holds exactly what the app saved: our own write.
        const bytes = await readSettled(filePath, () => fs.readFile(filePath))
        if (savesInFlight.has(path.resolve(filePath)) || ownWrites.isOwnWrite(filePath, bytes)) return
      } catch {
        // Unreadable (e.g. removed meanwhile): report the change.
      }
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
