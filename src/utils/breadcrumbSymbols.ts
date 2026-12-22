/* Symbol extraction for the editor breadcrumb (a line-based scan, not a parser). */
export interface BreadcrumbSymbol {
  name: string
  kind: 'function' | 'class' | 'interface' | 'type' | 'variable' | 'const' | 'method' | 'property'
  line: number
  endLine: number
  indent: number
  children: BreadcrumbSymbol[]
  parent: BreadcrumbSymbol | null
}

/** Above these sizes the breadcrumb shows no symbols (a scan would stall typing). */
export const BREADCRUMB_SYMBOL_MAX_CHARS = 1024 * 1024
export const BREADCRUMB_SYMBOL_MAX_LINES = 20_000

const NOT_METHOD_NAMES = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'new', 'else', 'import', 'export', 'from', 'const', 'let', 'var', 'function'])

/** Longest signature, in lines, followed to its closing parenthesis. */
const MAX_SIGNATURE_LINES = 60

/**
 * Whether the `name(` or `name<` on a line starts a method, not a call: both
 * look alike up to the closing parenthesis, but only a definition goes on with
 * a body or a return type. `column` is the 0-based index of that `(` or `<`.
 */
export function isMethodDefinition(lines: readonly string[], index: number, column: number): boolean {
  let open = lines[index][column]
  let depth = 0
  let closed = false
  let closedOn = -1
  const last = Math.min(lines.length, index + MAX_SIGNATURE_LINES)
  for (let l = index; l < last; l++) {
    const line = lines[l]
    for (let i = l === index ? column : 0; i < line.length; i++) {
      const ch = line[i]
      if (closed) {
        if (/\s/.test(ch)) continue
        // `name<T>` is followed by the parameters.
        if (open === '<' && ch === '(') { open = '('; depth = 1; closed = false; continue }
        return open === '(' && (ch === '{' || (ch === ':' && l === closedOn && line.slice(i + 1).trim() !== ''))
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        // A parenthesis in a default value's string is not the end.
        const end = line.indexOf(ch, i + 1)
        if (end > 0) i = end
      } else if (ch === '/' && line[i + 1] === '/') break
      else if (ch === open) depth++
      else if (ch === (open === '(' ? ')' : '>') && !(ch === '>' && line[i - 1] === '=') && --depth === 0) {
        closed = true
        closedOn = l
      }
    }
  }
  return false
}

export function extractBreadcrumbSymbols(content: string, language: string): BreadcrumbSymbol[] {
  if (content.length > BREADCRUMB_SYMBOL_MAX_CHARS) return []
  const lines = content.split('\n')
  if (lines.length > BREADCRUMB_SYMBOL_MAX_LINES) return []
  const symbols: BreadcrumbSymbol[] = []
  lines.forEach((line, idx) => {
    const trimmed = line.trim(); const lineNum = idx + 1
    const indent = line.length - line.trimStart().length
    let match = trimmed.match(/^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+(\w+)/)
    if (match) { symbols.push({ name: match[1], kind: 'function', line: lineNum, endLine: lineNum, indent, children: [], parent: null }); return }
    match = trimmed.match(/^(?:export\s+)?(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s+)?(?:\(|<)/)
    if (match) { symbols.push({ name: match[1], kind: 'function', line: lineNum, endLine: lineNum, indent, children: [], parent: null }); return }
    match = trimmed.match(/^(?:export\s+)?(?:abstract\s+)?class\s+(\w+)/)
    if (match) { symbols.push({ name: match[1], kind: 'class', line: lineNum, endLine: lineNum, indent, children: [], parent: null }); return }
    match = trimmed.match(/^(?:export\s+)?interface\s+(\w+)/)
    if (match) { symbols.push({ name: match[1], kind: 'interface', line: lineNum, endLine: lineNum, indent, children: [], parent: null }); return }
    match = trimmed.match(/^(?:export\s+)?type\s+(\w+)\s*=/)
    if (match) { symbols.push({ name: match[1], kind: 'type', line: lineNum, endLine: lineNum, indent, children: [], parent: null }); return }
    match = trimmed.match(/^(?:export\s+)?enum\s+(\w+)/)
    if (match) { symbols.push({ name: match[1], kind: 'class', line: lineNum, endLine: lineNum, indent, children: [], parent: null }); return }
    // Methods inside classes/objects
    match = trimmed.match(/^(?:(?:public|private|protected|static|async|readonly|override|abstract)\s+)*(\w+)\s*\(/)
    if (match && indent > 0 && !NOT_METHOD_NAMES.has(match[1]) && isMethodDefinition(lines, idx, indent + match[0].length - 1)) {
      symbols.push({ name: match[1], kind: 'method', line: lineNum, endLine: lineNum, indent, children: [], parent: null }); return
    }
    // Arrow function properties
    match = trimmed.match(/^(\w+)\s*[:=]\s*(?:async\s+)?(?:\([^)]*\)|[a-zA-Z_]\w*)\s*=>/)
    if (match && indent > 0) {
      symbols.push({ name: match[1], kind: 'method', line: lineNum, endLine: lineNum, indent, children: [], parent: null }); return
    }
    if (language === 'python') {
      match = trimmed.match(/^def\s+(\w+)/); if (match) { symbols.push({ name: match[1], kind: 'function', line: lineNum, endLine: lineNum, indent, children: [], parent: null }); return }
      match = trimmed.match(/^class\s+(\w+)/); if (match) { symbols.push({ name: match[1], kind: 'class', line: lineNum, endLine: lineNum, indent, children: [], parent: null }); return }
    }
  })
  // Hierarchy by indentation, in one pass: a symbol's parent is the nearest
  // earlier symbol with less indent that is still open, and a symbol's range
  // runs until the next symbol at its own indent or shallower, so a class
  // covers its methods (before, every range stopped at the next symbol and no
  // symbol ever had a parent). The stack holds open symbols, indent increasing.
  const open: BreadcrumbSymbol[] = []
  for (const sym of symbols) {
    while (open.length > 0 && open[open.length - 1].indent >= sym.indent) {
      open.pop()!.endLine = sym.line - 1
    }
    const parent = open[open.length - 1]
    if (parent) { sym.parent = parent; parent.children.push(sym) }
    open.push(sym)
  }
  for (const sym of open) sym.endLine = lines.length
  return symbols
}

export function findSymbolChainAtLine(symbols: BreadcrumbSymbol[], line: number): BreadcrumbSymbol[] {
  // Find deepest symbol containing the line, then walk up to build chain
  let best: BreadcrumbSymbol | null = null
  for (let i = symbols.length - 1; i >= 0; i--) {
    if (line >= symbols[i].line && line <= symbols[i].endLine) {
      if (!best || symbols[i].indent > best.indent) best = symbols[i]
    }
  }
  if (!best) return []
  const chain: BreadcrumbSymbol[] = []
  let current: BreadcrumbSymbol | null = best
  while (current) { chain.unshift(current); current = current.parent }
  return chain
}
