import fs from 'fs'
import path from 'path'

/**
 * Files the editor read or saved inside a workspace during this session, so
 * their tabs stay savable after the user opens another folder.
 *
 * Switching folders moves the active root, and every path under the old one
 * used to be refused from then on: a tab with unsaved edits from the previous
 * folder could neither be saved nor auto-saved, and on quit its edits could
 * only be discarded. Only files the editor already had through the workspace
 * guard are remembered, and only for this session (nothing is written to disk).
 */

const MAX_SESSION_FILES = 2000

/** Lexical path as the renderer names it → the real path it resolved to. */
const files = new Map<string, string>()

/** Remember a path the workspace guard just accepted. */
export function rememberSessionFile(requestedPath: string): void {
  const key = path.resolve(requestedPath)
  // The guard returns the path as spelled, but the check below compares real
  // paths: in a workspace opened through a symlink or junction the two differ.
  // A file not created yet is placed in its folder's real path.
  const dir = realpathOrNull(path.dirname(key))
  const real = realpathOrNull(key) ?? (dir ? path.join(dir, path.basename(key)) : key)
  files.delete(key)
  files.set(key, real)
  if (files.size > MAX_SESSION_FILES) {
    const oldest = files.keys().next().value
    if (oldest !== undefined) files.delete(oldest)
  }
}

function realpathOrNull(target: string): string | null {
  try {
    return fs.realpathSync(target)
  } catch {
    return null
  }
}

/**
 * A remembered file's path, or null. The path must still resolve to the same
 * place: a file swapped for a symlink since is refused. A file deleted since
 * may be written again only into the same real directory. Returned as the
 * renderer spells it (like the workspace guard), since the file's encoding and
 * known content are kept under that path.
 */
export function resolveSessionFile(requestedPath: unknown): string | null {
  if (typeof requestedPath !== 'string' || !path.isAbsolute(requestedPath) || requestedPath.includes('\0')) return null
  const key = path.resolve(requestedPath)
  const real = files.get(key)
  if (!real) return null
  const current = realpathOrNull(key)
  if (current !== null) return current === real ? key : null
  return realpathOrNull(path.dirname(key)) === path.dirname(real) ? key : null
}

/** Test helper. */
export function clearSessionFiles(): void {
  files.clear()
}
