/**
 * Rebuild paths from their segments without losing the root. Splitting on
 * separators drops what makes a path absolute: `C:` alone is drive-relative,
 * and `\\server\share` loses its leading backslashes, so the main process's
 * workspace guard refused the result and the UI silently showed nothing.
 */

function isUnc(p: string): boolean {
  return /^[\\/]{2}[^\\/]/.test(p)
}

/** The path's segments (no empty ones), e.g. `C:\a\b` → ['C:', 'a', 'b']. */
export function pathSegments(p: string): string[] {
  return p.split(/[\\/]/).filter(Boolean)
}

/** The path made of the first `count` segments of `original`, keeping its root. */
export function pathFromSegments(original: string, count: number): string {
  const sep = original.includes('\\') ? '\\' : '/'
  const all = pathSegments(original)
  if (isUnc(original)) {
    const parts = all.slice(0, Math.max(count, 2))
    // \\server\share is the root and cannot be shortened further.
    const root = sep + sep + parts.slice(0, 2).join(sep)
    return parts.length > 2 ? root + sep + parts.slice(2).join(sep) : root + sep
  }
  const parts = all.slice(0, count)
  if (/^[A-Za-z]:/.test(parts[0] ?? '')) {
    return parts[0] + sep + parts.slice(1).join(sep)
  }
  return (original.startsWith('/') || original.startsWith('\\') ? sep : '') + parts.join(sep)
}

/** The folder above `p`, or null when `p` is already a root (/, C:\, \\server\share). */
export function parentPath(p: string): string | null {
  const count = pathSegments(p).length
  const minimum = isUnc(p) ? 2 : /^[A-Za-z]:/.test(p) ? 1 : 0
  if (count <= minimum) return null
  return pathFromSegments(p, count - 1)
}

/** The last segment, or the root itself (`D:\`, `/`) for a root. */
export function baseNameOrRoot(p: string): string {
  const parts = pathSegments(p)
  if (isUnc(p) && parts.length <= 2) return p
  if (parts.length === 1 && /^[A-Za-z]:$/.test(parts[0])) return parts[0] + (p.includes('/') ? '/' : '\\')
  return parts[parts.length - 1] ?? p
}

/** A file:// URL for a local path, with every segment percent-encoded (#, ?, %). */
export function filePathToFileUrl(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/')
  if (isUnc(filePath)) {
    const [host, ...rest] = normalized.replace(/^\/+/, '').split('/')
    return `file://${host}/${rest.map(encodeURIComponent).join('/')}`
  }
  const encoded = normalized.split('/').map((part, i) => (i === 0 && /^[A-Za-z]:$/.test(part) ? part : encodeURIComponent(part))).join('/')
  return /^[A-Za-z]:/.test(normalized) ? `file:///${encoded}` : `file://${encoded}`
}

/** True when `p` is `base` or inside it (a whole-segment match: /a/src is not inside /a/sr). */
export function isSameOrInside(p: string, base: string): boolean {
  if (p === base) return true
  const next = p.charAt(base.length)
  return p.startsWith(base) && (next === '/' || next === '\\')
}
