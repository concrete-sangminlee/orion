/**
 * Heading ids and link targets for the Markdown preview.
 *
 * Slugs follow GitHub's rules (lowercase, punctuation dropped, spaces to
 * hyphens) but keep every letter, so Korean and other non-Latin headings get
 * distinct ids and `[x](#설치-방법)` works the way it does on GitHub.
 */
export function headingSlug(text: string): string {
  return text
    .replace(/[*_`~[\]]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-')
}

/** The element id the preview gives a heading. */
export function headingId(text: string): string {
  return 'heading-' + headingSlug(text)
}

/** The heading id an in-page link (`#Install Guide`, `#install-guide`) points at. */
export function anchorTargetId(href: string): string {
  let fragment = href.replace(/^#/, '')
  try {
    fragment = decodeURIComponent(fragment)
  } catch {
    // Keep a malformed escape as written.
  }
  return headingId(fragment)
}

/**
 * Resolve a link in a Markdown file to the file it names, or null when it is
 * not a workspace path (a scheme, an absolute path, or an in-page anchor).
 */
export function resolveMarkdownLink(markdownPath: string, href: string): string | null {
  const target = href.replace(/[?#].*$/, '')
  if (!target || /^[a-z][a-z\d+.-]*:/i.test(target) || target.startsWith('/') || target.startsWith('\\')) return null
  let decoded = target
  try {
    decoded = decodeURIComponent(target)
  } catch {
    // Keep a malformed escape as written.
  }
  const sep = markdownPath.includes('\\') && !markdownPath.includes('/') ? '\\' : '/'
  const parts = markdownPath.split(/[\\/]/)
  parts.pop()
  for (const part of decoded.split(/[\\/]/)) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (parts.length <= 1) return null
      parts.pop()
    } else {
      parts.push(part)
    }
  }
  return parts.join(sep)
}
