/** Syntax highlighting for the Markdown preview's code blocks. */

const words = (list: string) => new Set(list.split(' '))

const JS = 'const let var function return if else for while do switch case break continue new this class extends import export default from async await try catch finally throw typeof instanceof in of yield static get set null undefined true false void delete super'
const JS_KEYWORDS = words(JS)
const TS_KEYWORDS = words(`${JS} interface type enum implements namespace abstract declare readonly private protected public as keyof infer never unknown any`)
const PY_KEYWORDS = words('def class return if elif else for while import from as try except finally raise with yield lambda pass break continue and or not in is None True False self global nonlocal assert del print')
const GO_KEYWORDS = words('func return if else for range switch case break continue var const type struct interface map chan go defer select package import nil true false make len cap append copy delete new panic recover')
const RUST_KEYWORDS = words('fn let mut return if else for while loop match break continue struct enum impl trait pub use mod crate self super where async await move ref type const static unsafe extern true false None Some Ok Err Self dyn Box Vec String Option Result')
const JAVA_KEYWORDS = words('public private protected static final abstract class interface extends implements new return if else for while do switch case break continue try catch finally throw throws import package void int long double float boolean char byte short null true false this super instanceof synchronized volatile transient native enum')
const C_KEYWORDS = words('int long short char float double void unsigned signed const static extern auto register volatile return if else for while do switch case break continue struct union enum typedef sizeof NULL true false include define ifdef ifndef endif pragma')
const CSS_KEYWORDS = words('color background margin padding border display position width height font text align flex grid overflow transition transform animation opacity index top left right bottom none auto inherit initial important')
const SQL_KEYWORDS = words('SELECT FROM WHERE INSERT UPDATE DELETE CREATE DROP ALTER TABLE INDEX JOIN LEFT RIGHT INNER OUTER ON AND OR NOT NULL IN BETWEEN LIKE ORDER BY GROUP HAVING LIMIT OFFSET UNION AS INTO VALUES SET COUNT SUM AVG MAX MIN DISTINCT')
const SHELL_KEYWORDS = words('echo cd ls mkdir rm cp mv cat grep sed awk find chmod chown sudo apt yum npm yarn pip git docker curl wget export source alias if then else fi for do done while case esac function return exit')

interface Rules {
  keywords: Set<string>
  /** `# …` comments, `// …` and block comments: only where the language may have them. */
  hash?: boolean
  slash?: boolean
  ignoreCase?: boolean
}

function rulesFor(lang: string): Rules {
  switch (lang.toLowerCase()) {
    case 'javascript': case 'js': case 'jsx': return { keywords: JS_KEYWORDS, slash: true }
    case 'typescript': case 'ts': case 'tsx': return { keywords: TS_KEYWORDS, slash: true }
    case 'python': case 'py': return { keywords: PY_KEYWORDS, hash: true }
    case 'go': case 'golang': return { keywords: GO_KEYWORDS, slash: true }
    case 'rust': case 'rs': return { keywords: RUST_KEYWORDS, slash: true }
    case 'java': case 'kotlin': return { keywords: JAVA_KEYWORDS, slash: true }
    case 'c': case 'cpp': case 'c++': case 'h': return { keywords: C_KEYWORDS, slash: true }
    case 'css': case 'scss': case 'less': return { keywords: CSS_KEYWORDS, slash: true }
    case 'sql': return { keywords: SQL_KEYWORDS, slash: true, ignoreCase: true }
    case 'bash': case 'sh': case 'shell': case 'zsh': return { keywords: SHELL_KEYWORDS, hash: true }
    default: return { keywords: JS_KEYWORDS, hash: true, slash: true }
  }
}

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch])
}

/**
 * `code` as HTML with highlighting spans. One pass over the raw text: each
 * token is escaped as it is written out, so no rule ever sees HTML (rules run
 * over escaped text matched its entities and their own tags). A span never
 * crosses a line break: the caller wraps each line in a tag of its own.
 *
 * Linear in the size of the block, whatever it holds: a delimiter that is
 * never closed is searched for once, not again from every occurrence.
 */
export function highlightCode(code: string, lang: string): string {
  const { keywords, hash, slash, ignoreCase } = rulesFor(lang)
  // Everything no rule starts at; a word with its digits; a number.
  const plain = /[^\p{L}\p{N}_$"'#@/]+/uy
  const word = /[\p{L}\p{N}_$]+/uy
  const number = /(?:0[xX][0-9a-fA-F]+|0[bB][01]+|0[oO][0-7]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)(?![\p{L}\p{N}_$])/uy
  const decorator = /@\w+/y
  const beforeCall = /[ \t]*\(/y
  const out: string[] = []
  const emit = (kind: string | null, text: string) => {
    const escaped = escapeHtml(text)
    if (!kind) out.push(escaped)
    else out.push(escaped.split('\n').map((line) => (line ? `<span class="md-hl-${kind}">${line}</span>` : '')).join('\n'))
  }
  const matchAt = (re: RegExp, at: number) => {
    re.lastIndex = at
    return re.exec(code)?.[0] ?? ''
  }

  // Up to here a quote of that kind is known to have no closing one on its line.
  const unclosedUntil: Record<string, number> = { '"': 0, "'": 0 }
  let noMoreCommentEnds = false
  let lineEnd = -1
  let i = 0
  while (i < code.length) {
    if (lineEnd < i) {
      lineEnd = code.indexOf('\n', i)
      if (lineEnd === -1) lineEnd = code.length
    }
    const ch = code[i]
    if (ch === '"' || ch === "'") {
      let end = -1
      if (i >= unclosedUntil[ch]) {
        let j = i + 1
        while (j < lineEnd && code[j] !== ch) j += code[j] === '\\' ? 2 : 1
        if (j < lineEnd) end = j + 1
        else unclosedUntil[ch] = lineEnd
      }
      emit(end === -1 ? null : 'string', code.slice(i, end === -1 ? i + 1 : end))
      i = end === -1 ? i + 1 : end
      continue
    }
    if (ch === '/') {
      if (slash && code[i + 1] === '/') {
        emit('comment', code.slice(i, lineEnd))
        i = lineEnd
        continue
      }
      if (slash && code[i + 1] === '*' && !noMoreCommentEnds) {
        const close = code.indexOf('*/', i + 2)
        if (close !== -1) {
          emit('comment', code.slice(i, close + 2))
          i = close + 2
          continue
        }
        noMoreCommentEnds = true
      }
    } else if (ch === '#') {
      // Not inside a word ($#, a#b), nor a C preprocessor line in an unnamed block.
      if (hash && (i === 0 || /\s/.test(code[i - 1])) && !/^#(?:include|define|ifdef|ifndef|endif|pragma)\b/.test(code.slice(i, i + 10))) {
        emit('comment', code.slice(i, lineEnd))
        i = lineEnd
        continue
      }
    } else if (ch === '@') {
      const text = matchAt(decorator, i)
      if (text) {
        emit('decorator', text)
        i += text.length
        continue
      }
    } else {
      const other = matchAt(plain, i)
      if (other) {
        emit(null, other)
        i += other.length
        continue
      }
      const num = matchAt(number, i)
      if (num) {
        emit('number', num)
        i += num.length
        continue
      }
      const text = matchAt(word, i)
      if (text) {
        i += text.length
        const kind = keywords.has(ignoreCase ? text.toUpperCase() : text) ? 'keyword'
          : /^[\p{L}_]/u.test(text) && matchAt(beforeCall, i) ? 'function'
            : null
        emit(kind, text)
        continue
      }
    }
    emit(null, ch)
    i++
  }
  return out.join('')
}
