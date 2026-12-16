import fs from 'fs'
import path from 'path'

/**
 * Files the user explicitly opened through a native "Open File" dialog, an OS
 * file association, or the command line.
 *
 * The renderer is otherwise confined to the active workspace. A grant covers
 * exactly one file (never its directory) and is pinned to the file's real path
 * at grant time, so retargeting a symlink afterwards does not widen access.
 *
 * Grants are remembered in a file in the user data directory, like granted
 * workspace roots: the renderer keeps a recent-files list across restarts, and
 * a file opened from outside the workspace used to be refused when it was
 * reopened from that list after a restart.
 */

/** Matches the renderer's recent-files list, which keeps 30 entries. */
const MAX_REMEMBERED_FILES = 50

/** Lexical path → real path at grant time; most recently granted last. */
let grantedFiles = new Map<string, string>()
let storeFile: string | null = null

function realpathOrNull(filePath: string): string | null {
  try {
    return fs.realpathSync(filePath)
  } catch {
    return null
  }
}

function isAbsoluteString(value: unknown): value is string {
  return typeof value === 'string' && path.isAbsolute(value) && !value.includes('\0')
}

/**
 * Load remembered grants from `filePath` and keep it up to date from now on.
 * Grants made before this (a file macOS asked to open before the app was
 * ready) are kept, as the most recent.
 */
export function initGrantedFiles(filePath: string): void {
  storeFile = filePath
  const earlier = grantedFiles
  grantedFiles = new Map()
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (Array.isArray(entry) && entry.length === 2 && isAbsoluteString(entry[0]) && isAbsoluteString(entry[1])) {
          grantedFiles.set(path.resolve(entry[0]), entry[1])
        }
      }
    }
  } catch {
    // No grants yet, or an unreadable store: start empty.
  }
  for (const [lexical, real] of earlier) {
    grantedFiles.delete(lexical)
    grantedFiles.set(lexical, real)
  }
  if (earlier.size > 0) persist()
}

function persist(): void {
  if (!storeFile) return
  try {
    fs.mkdirSync(path.dirname(storeFile), { recursive: true })
    fs.writeFileSync(storeFile, JSON.stringify([...grantedFiles]), { mode: 0o600 })
  } catch {
    // Best effort: the grant still holds for this session.
  }
}

export function grantFileAccess(filePath: string): void {
  if (!isAbsoluteString(filePath)) return
  const lexical = path.resolve(filePath)
  const real = realpathOrNull(lexical)
  if (!real) return
  grantedFiles.delete(lexical)
  grantedFiles.set(lexical, real)
  while (grantedFiles.size > MAX_REMEMBERED_FILES) {
    grantedFiles.delete(grantedFiles.keys().next().value as string)
  }
  persist()
}

export function isGrantedFile(filePath: unknown): filePath is string {
  if (!isAbsoluteString(filePath)) return false
  const lexical = path.resolve(filePath)
  const grantedReal = grantedFiles.get(lexical)
  if (!grantedReal) return false
  return realpathOrNull(lexical) === grantedReal
}

/**
 * Whether `filePath` was granted but no longer exists (deleted or moved), so
 * a read can report the file missing instead of refused.
 */
export function isMissingGrantedFile(filePath: unknown): boolean {
  if (!isAbsoluteString(filePath)) return false
  const lexical = path.resolve(filePath)
  return grantedFiles.has(lexical) && realpathOrNull(lexical) === null
}

/** Test helper. */
export function clearGrantedFiles(): void {
  grantedFiles = new Map()
  storeFile = null
}
