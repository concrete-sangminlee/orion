import { createHash } from 'crypto'
import path from 'path'

// Dependencies, VCS internals, build output, caches and virtualenvs: large
// trees that rebuilds rewrite wholesale, so watching them costs inotify
// watches and a full tree re-read per build. (Not `build` or `out`: some
// projects keep sources or scripts there, and their edits must show.)
// Only the watcher skips them; the
// file tree still lists these folders.
const IGNORED_SEGMENTS = new Set([
  'node_modules',
  '.git',
  'dist',
  'dist-electron',
  '.superpowers',
  'target',
  '.next',
  'coverage',
  '.venv',
  'venv',
  '__pycache__',
])

/** Names of the temporary files a save writes beside the file it saves (see writeFileBytes). */
export const SAVE_TEMP_PREFIX = '.orion-save-'
export const SAVE_TEMP_SUFFIX = '.tmp'

/** Such a file lives for a moment only, unless a save failed halfway: it is neither watched nor listed. */
export function isSaveTempFile(name: string): boolean {
  return name.startsWith(SAVE_TEMP_PREFIX) && name.endsWith(SAVE_TEMP_SUFFIX)
}

/**
 * Whether the workspace watcher should skip `candidate`.
 *
 * Matches whole path segments below the workspace root. The previous regex
 * matched substrings anywhere in the absolute path, so `src/distance.ts`,
 * `.github/`, `.gitignore`, and every file of a workspace that lives under a
 * folder named like `.../dist/...` or `.../redistribute/...` were never watched.
 */
export function isIgnoredWatchPath(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return false
  return relative.split(/[\\/]+/).some((segment) => IGNORED_SEGMENTS.has(segment) || isSaveTempFile(segment))
}

function digest(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex')
}

/**
 * Remembers what the app itself last wrote to each file, so the watcher can
 * tell its own saves from external edits by content instead of by time.
 *
 * A time window (previously 1.5 s after every save) also swallowed genuine
 * external changes that landed right after a save — a formatter or linter
 * running on save, a git checkout — leaving the editor showing stale text that
 * the next save would write back.
 */
export class OwnWriteTracker {
  private readonly written = new Map<string, string>()

  private key(filePath: string): string {
    return path.resolve(filePath).replace(/\\/g, '/')
  }

  record(filePath: string, content: string | Buffer): void {
    this.written.set(this.key(filePath), digest(content))
  }

  /**
   * True when the file now holds exactly what the app last wrote.
   *
   * Once the file is seen holding anything else, the record is dropped: the
   * editor has been told about that change, so if the file later returns to
   * the saved content (a `git checkout`, an undo in another tool) that is an
   * external change too and must be reported, not mistaken for our own save.
   */
  isOwnWrite(filePath: string, currentContent: string | Buffer): boolean {
    const key = this.key(filePath)
    const expected = this.written.get(key)
    if (expected === undefined) return false
    if (expected === digest(currentContent)) return true
    this.written.delete(key)
    return false
  }

  /** Whether the app has read or written this file and nothing else was seen in it since. */
  has(filePath: string): boolean {
    return this.written.has(this.key(filePath))
  }

  forget(filePath: string): void {
    this.written.delete(this.key(filePath))
  }

  clear(): void {
    this.written.clear()
  }
}
