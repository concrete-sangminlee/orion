import type { FileNode } from '@shared/types'

/**
 * Explorer exclude patterns:
 *  - without a slash, a pattern matches the name of a file or folder anywhere
 *    (`node_modules`, `*.log`);
 *  - with one, it matches the path from the workspace folder (`src/gen`,
 *    `**` + `/dist`, `/build` for only the top-level one).
 * `*` and `?` stop at a slash, `**` spans any number of folders, `[ab]` is one
 * of those characters; anything else stands for itself.
 */
export interface ExcludePattern {
  /** Compare with the workspace-relative path instead of the name. */
  byPath: boolean
  regExp: RegExp
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')

/** One path segment as RegExp source. */
function segmentSource(segment: string): string {
  return segment.replace(/\*+|\?|\[!?[^\]]+\]|[^*?[]+|\[/g, (token) => {
    if (token.startsWith('*')) return '[^/]*'
    if (token === '?') return '[^/]'
    if (token.length > 1 && token.startsWith('[')) {
      const negated = token[1] === '!' || token[1] === '^'
      const source = `[${negated ? '^' : ''}${token.slice(negated ? 2 : 1, -1).replace(/[\\[\]^]/g, '\\$&')}]`
      try {
        new RegExp(source)
        return source
      } catch {
        // Not a valid range (`[z-a]`): the characters themselves.
      }
    }
    return escapeRegExp(token)
  })
}

/** Null for a pattern that names nothing. Never throws: patterns are typed by hand. */
export function compileExcludePattern(pattern: string): ExcludePattern | null {
  // A trailing slash only says "folder"; a leading one, "from the workspace folder".
  const normalized = pattern.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/+$/, '')
  const segments = normalized.split('/').filter(Boolean)
  if (segments.length === 0) return null
  if (!normalized.includes('/')) {
    // A plain name is compared as written, one with wildcards in any case.
    const flags = /[*?]/.test(normalized) ? 'i' : ''
    const source = flags ? segmentSource(normalized) : escapeRegExp(normalized)
    return { byPath: false, regExp: new RegExp(`^${source}$`, flags) }
  }
  let source = ''
  segments.forEach((segment, i) => {
    const last = i === segments.length - 1
    if (segment !== '**') source += segmentSource(segment) + (last ? '' : '/')
    // Repeated `**` mean the same as one.
    else if (last) source += '.+'
    else if (segments[i + 1] !== '**') source += '(?:[^/]+/)*'
  })
  return { byPath: true, regExp: new RegExp(`^${source}$`, 'i') }
}

export function compileExcludePatterns(patterns: readonly string[]): ExcludePattern[] {
  return patterns.map(compileExcludePattern).filter((p): p is ExcludePattern => p !== null)
}

/** `tree` (the workspace folder's children) without the files and folders that match. */
export function filterTreeByExcludes(tree: FileNode[], patterns: readonly ExcludePattern[], parent = ''): FileNode[] {
  if (patterns.length === 0) return tree
  const kept: FileNode[] = []
  for (const node of tree) {
    const path = parent + node.name
    if (patterns.some(({ byPath, regExp }) => regExp.test(byPath ? path : node.name))) continue
    kept.push(node.type === 'directory' && node.children
      ? { ...node, children: filterTreeByExcludes(node.children, patterns, `${path}/`) }
      : node)
  }
  return kept
}
