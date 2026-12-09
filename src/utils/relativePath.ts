/**
 * A path relative to the workspace root, with forward slashes, or the full
 * path when it is outside the root (or there is no root).
 */
export function workspaceRelativePath(root: string | null | undefined, target: string): string {
  const t = target.replace(/\\/g, '/')
  if (!root) return t
  const r = root.replace(/\\/g, '/').replace(/\/+$/, '')
  if (t === r) return '.'
  // Compare a whole segment: /a/proj must not match /a/project/x.
  return t.startsWith(r + '/') ? t.slice(r.length + 1) : t
}
