function hasControlOrNull(input: string): boolean {
  return /[\x00-\x1F\x7F]/.test(input)
}

/**
 * Validate a path passed to `shell.showItemInFolder()`. This call only opens
 * the file manager and selects the target — it does NOT execute the file —
 * so we only screen for outright malformed input (NUL injection, non-strings,
 * empty values). Extension filtering is intentionally not applied.
 */
export function isSafeRevealPath(filePath: unknown): filePath is string {
  if (typeof filePath !== 'string') return false
  const trimmed = filePath.trim()
  if (!trimmed) return false
  if (hasControlOrNull(trimmed)) return false
  return true
}
