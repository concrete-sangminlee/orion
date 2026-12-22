/**
 * Whether two texts are equal apart from their line breaks. Monaco gives a
 * buffer one kind of line break, so its text can differ from the same text as
 * read from disk (a file mixing CRLF and LF) with no edit made.
 */
export function sameText(a: string, b: string): boolean {
  if (a === b) return true
  if (!a.includes('\r') && !b.includes('\r')) return false
  return a.replace(/\r\n?/g, '\n') === b.replace(/\r\n?/g, '\n')
}
