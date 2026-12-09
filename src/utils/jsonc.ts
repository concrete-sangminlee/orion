/**
 * Parse JSON with comments and trailing commas (JSONC), the format VS Code
 * writes for settings and snippet files. Strings are left untouched.
 */
export function parseJsonc(text: string): unknown {
  let out = ''
  let i = 0
  const n = text.length
  while (i < n) {
    const c = text[i]
    if (c === '"') {
      const start = i++
      while (i < n && text[i] !== '"') i += text[i] === '\\' ? 2 : 1
      out += text.slice(start, ++i)
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < n && text[i] !== '\n') i++
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      i = end < 0 ? n : end + 2
    } else {
      out += c
      i++
    }
  }
  // Trailing commas before a closing bracket or brace.
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'))
}
