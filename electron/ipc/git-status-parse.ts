/**
 * Parser for `git status --porcelain=v1 -z` output.
 *
 * Why `-z`:
 *  - Entries are NUL-terminated, so paths containing spaces, quotes, or
 *    non-ASCII characters arrive verbatim instead of C-quoted.
 *  - Renames/copies carry the original path in a separate NUL field instead
 *    of an ambiguous `old -> new` string.
 *
 * Callers MUST pass the raw stdout. Trimming it strips the leading space of
 * the first entry (e.g. ` M src/a.ts`), which shifts the XY columns: the file
 * is then misreported as staged and its path loses its first character.
 */

import type { GitFileState, GitStatusFile } from '../../shared/ipc-contract'

export interface ParsedGitStatus {
  files: GitStatusFile[]
  staged: GitStatusFile[]
  unstaged: GitStatusFile[]
  /** Unmerged paths. They are in `files` but in neither `staged` nor `unstaged`. */
  conflicted: GitStatusFile[]
}

/** XY codes git uses for unmerged paths: DD AU UD UA DU AA UU. */
function isUnmerged(x: string, y: string): boolean {
  return x === 'U' || y === 'U' || (x === y && (x === 'A' || x === 'D'))
}

/**
 * Rewrites a path relative to the repository root (as porcelain prints it) to
 * one relative to `prefix`, the workspace folder's path inside the repository
 * (`git rev-parse --show-prefix`, e.g. `packages/app/`).
 */
export function repoPathToRelative(repoPath: string, prefix: string): string {
  if (!prefix) return repoPath
  const from = prefix.replace(/\/+$/, '').split('/')
  const to = repoPath.split('/')
  let common = 0
  while (common < from.length && common < to.length - 1 && from[common] === to[common]) common++
  return [...Array(from.length - common).fill('..'), ...to.slice(common)].join('/')
}

export function parseGitPorcelainStatusZ(raw: string, prefix = ''): ParsedGitStatus {
  const files: GitStatusFile[] = []
  const staged: GitStatusFile[] = []
  const unstaged: GitStatusFile[] = []
  const conflicted: GitStatusFile[] = []

  const fields = raw.split('\0')
  for (let i = 0; i < fields.length; i++) {
    const entry = fields[i]
    // Minimum entry is "XY p". Anything shorter is the trailing empty field
    // after the final NUL (or garbage) and is skipped.
    if (entry.length < 4 || entry[2] !== ' ') continue

    const x = entry[0] // index (staging area) status
    const y = entry[1] // working tree status
    const path = repoPathToRelative(entry.slice(3), prefix)

    // Renames and copies are followed by a field holding the source path.
    let origPath: string | undefined
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      i++
      if (fields[i]) origPath = repoPathToRelative(fields[i], prefix)
    }
    const from = origPath === undefined ? {} : { origPath }

    // A conflicted path is neither staged nor unstaged: unstaging it would
    // drop the conflict and leave its markers in the file.
    if (isUnmerged(x, y)) {
      files.push({ path, state: 'modified' })
      conflicted.push({ path, state: 'modified' })
      continue
    }

    let state: GitFileState = 'modified'
    if (x === '?' && y === '?') state = 'untracked'
    else if (x === 'A' || y === 'A') state = 'added'
    else if (x === 'D' || y === 'D') state = 'deleted'
    else if (x === 'R' || y === 'R') state = 'renamed'
    files.push({ path, state, ...from })

    if (x !== ' ' && x !== '?') {
      let stagedState: GitFileState = 'modified'
      if (x === 'A') stagedState = 'added'
      else if (x === 'D') stagedState = 'deleted'
      else if (x === 'R') stagedState = 'renamed'
      staged.push({ path, state: stagedState, ...(x === 'R' || x === 'C' ? from : {}) })
    }

    if (y !== ' ') {
      let unstagedState: GitFileState = 'modified'
      if (x === '?' && y === '?') unstagedState = 'untracked'
      else if (y === 'D') unstagedState = 'deleted'
      unstaged.push({ path, state: unstagedState })
    }
  }

  return { files, staged, unstaged, conflicted }
}
