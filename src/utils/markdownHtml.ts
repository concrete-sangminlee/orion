/**
 * Markdown to HTML for the preview and the HTML export.
 *
 * `marked` reads the Markdown; everything written out is made here, because
 * the result goes into the page: text is escaped, HTML in the source stays
 * text except for the tags listed below, of which no attribute is passed on
 * as written, and links and images only keep addresses that cannot run code.
 */
import { Marked, type Token, type Tokens } from 'marked'
import { headingId, resolveMarkdownLink } from './markdownLinks'
import { filePathToFileUrl } from './pathSegments'
import { escapeHtml, highlightCode } from './highlightCode'

export interface MarkdownOptions {
  /** Path of the Markdown file; relative image srcs are resolved against it. */
  filePath?: string
}

export interface TocEntry {
  level: number
  text: string
  id: string
}

// ─── Links and images ────────────────────────────────────────────────────────

const DISALLOWED_MARKDOWN_URL_CHARS = /[\x00-\x1F\x7F<>"'`\\]/
const ALLOWED_MARKDOWN_LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:'])
const ALLOWED_MARKDOWN_IMAGE_PROTOCOLS = new Set(['http:', 'https:'])
const SAFE_DATA_IMAGE_URL = /^data:image\/(?:png|gif|jpe?g|webp);base64,[a-z0-9+/=]+$/i
/** Links the preview hands to the OS (browser, mail client, dialer) rather than the workspace. */
const EXTERNAL_LINK = /^(?:https?|mailto|tel):/i

/** A file:// URL for an image path relative to the Markdown file, or null to keep `src` as is. */
function resolveImageSrc(src: string, filePath: string | undefined): string | null {
  if (!filePath || src === '#' || src.startsWith('#') || src.startsWith('?')) return null
  const resolved = resolveMarkdownLink(filePath, src)
  return resolved ? filePathToFileUrl(resolved) : null
}

function decodeEscapedAttribute(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function safeMarkdownUrl(url: string, allowedProtocols: Set<string>, allowDataImage = false): string {
  const decoded = decodeEscapedAttribute(url).trim()
  if (!decoded) return '#'
  if (DISALLOWED_MARKDOWN_URL_CHARS.test(decoded) || /\s/.test(decoded)) return '#'
  if (allowDataImage && SAFE_DATA_IMAGE_URL.test(decoded)) return decoded

  const normalized = decoded.toLowerCase()
  if (normalized.startsWith('//')) return '#'
  if (normalized.startsWith('#') || normalized.startsWith('/') || normalized.startsWith('./') || normalized.startsWith('../') || normalized.startsWith('?')) {
    return decoded
  }

  const scheme = normalized.match(/^[a-z][a-z0-9+.-]*:/)?.[0]
  if (!scheme) return decoded
  if (!allowedProtocols.has(scheme)) return '#'

  return decoded
}

// ─── Mermaid Diagram Renderer (SVG-based) ────────────────────────────────────

function renderMermaidSvg(code: string): string {
  const trimmed = code.trim()
  const type = trimmed.split(/[\s\n]/)[0]?.toLowerCase() || ''

  // Parse nodes and edges from common diagram types
  if (type === 'graph' || type === 'flowchart') {
    return renderFlowchartSvg(trimmed)
  }
  if (type === 'sequencediagram' || trimmed.startsWith('sequenceDiagram')) {
    return renderSequenceSvg(trimmed)
  }
  if (type === 'pie') {
    return renderPieSvg(trimmed)
  }

  return renderMermaidPlaceholder(code)
}

/**
 * The source itself, for a diagram type not drawn here or one with nothing to
 * draw yet (`pie` on its own). Not renderMermaidSvg, which picks the renderer
 * by type and would call the one that gave up again, without end.
 */
function renderMermaidPlaceholder(code: string): string {
  const type = code.trim().split(/\s/)[0].toLowerCase()
  return `<div class="md-mermaid-placeholder"><div class="md-mermaid-header"><span class="md-mermaid-icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg></span>Mermaid Diagram<span class="md-mermaid-badge">${escapeHtml(type || 'diagram')}</span></div><pre class="md-mermaid-code"><code>${escapeHtml(code)}</code></pre></div>`
}

function renderFlowchartSvg(code: string): string {
  // Parse simple nodes like A[Text] --> B[Text]
  const nodeMap = new Map<string, { label: string; x: number; y: number }>()
  const edges: Array<{ from: string; to: string; label?: string }> = []
  const nodeRegex = /(\w+)\s*[[({]([^}\])]+)[\])}]/g
  const edgeRegex = /(\w+)\s*(?:-->|==>|-.->|--[>|])\s*(?:\|([^|]*)\|)?\s*(\w+)/g
  let m: RegExpExecArray | null

  while ((m = nodeRegex.exec(code)) !== null) {
    if (!nodeMap.has(m[1])) {
      nodeMap.set(m[1], { label: m[2], x: 0, y: 0 })
    }
  }
  while ((m = edgeRegex.exec(code)) !== null) {
    edges.push({ from: m[1], to: m[3], label: m[2] })
    if (!nodeMap.has(m[1])) nodeMap.set(m[1], { label: m[1], x: 0, y: 0 })
    if (!nodeMap.has(m[3])) nodeMap.set(m[3], { label: m[3], x: 0, y: 0 })
  }

  // Layout nodes in a grid
  const nodes = Array.from(nodeMap.entries())
  const cols = Math.max(2, Math.ceil(Math.sqrt(nodes.length)))
  nodes.forEach(([, node], i) => {
    node.x = 60 + (i % cols) * 180
    node.y = 40 + Math.floor(i / cols) * 100
  })

  const width = 60 + cols * 180
  const height = 40 + Math.ceil(nodes.length / cols) * 100 + 40

  let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" style="max-width:100%;height:auto">`
  svg += '<defs><marker id="arrowhead" markerWidth="10" markerHeight="7" refX="10" refY="3.5" orient="auto"><polygon points="0 0, 10 3.5, 0 7" fill="var(--accent-blue, #388bfd)"/></marker></defs>'

  // Draw edges
  for (const edge of edges) {
    const fromNode = nodeMap.get(edge.from)
    const toNode = nodeMap.get(edge.to)
    if (fromNode && toNode) {
      svg += `<line x1="${fromNode.x + 60}" y1="${fromNode.y + 18}" x2="${toNode.x}" y2="${toNode.y + 18}" stroke="var(--accent-blue, #388bfd)" stroke-width="1.5" marker-end="url(#arrowhead)" opacity="0.7"/>`
      if (edge.label) {
        const mx = (fromNode.x + 60 + toNode.x) / 2
        const my = (fromNode.y + toNode.y) / 2 + 14
        svg += `<text x="${mx}" y="${my}" fill="var(--text-muted)" font-size="10" text-anchor="middle">${escapeHtml(edge.label)}</text>`
      }
    }
  }

  // Draw nodes
  for (const [, node] of nodes) {
    svg += `<rect x="${node.x}" y="${node.y}" width="120" height="36" rx="6" fill="var(--bg-tertiary, #2d2d30)" stroke="var(--accent-blue, #388bfd)" stroke-width="1.5"/>`
    svg += `<text x="${node.x + 60}" y="${node.y + 22}" fill="var(--text-primary, #ccc)" font-size="12" text-anchor="middle" font-family="sans-serif">${escapeHtml(node.label)}</text>`
  }

  svg += '</svg>'
  return `<div class="md-mermaid-rendered">${svg}</div>`
}

function renderSequenceSvg(code: string): string {
  const participants: string[] = []
  const messages: Array<{ from: string; to: string; text: string; dashed: boolean }> = []
  const lines = code.split('\n')

  for (const line of lines) {
    const pMatch = line.match(/participant\s+(\w+)/)
    if (pMatch && !participants.includes(pMatch[1])) participants.push(pMatch[1])
    const mMatch = line.match(/(\w+)\s*(->>|-->>|->|-->)\s*(\w+)\s*:\s*(.+)/)
    if (mMatch) {
      if (!participants.includes(mMatch[1])) participants.push(mMatch[1])
      if (!participants.includes(mMatch[3])) participants.push(mMatch[3])
      messages.push({ from: mMatch[1], to: mMatch[3], text: mMatch[4].trim(), dashed: mMatch[2].includes('--') })
    }
  }

  if (participants.length === 0) return renderMermaidPlaceholder(code)

  const colW = 160
  const width = participants.length * colW + 40
  const height = 80 + messages.length * 50 + 40
  const getX = (p: string) => 20 + participants.indexOf(p) * colW + colW / 2

  let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" style="max-width:100%;height:auto">`
  svg += '<defs><marker id="seq-arrow" markerWidth="8" markerHeight="6" refX="8" refY="3" orient="auto"><polygon points="0 0, 8 3, 0 6" fill="var(--accent-blue, #388bfd)"/></marker></defs>'

  // Participant boxes and lifelines
  for (const p of participants) {
    const x = getX(p)
    svg += `<rect x="${x - 40}" y="10" width="80" height="30" rx="4" fill="var(--bg-tertiary)" stroke="var(--border)" stroke-width="1"/>`
    svg += `<text x="${x}" y="30" fill="var(--text-primary)" font-size="12" text-anchor="middle" font-family="sans-serif">${escapeHtml(p)}</text>`
    svg += `<line x1="${x}" y1="40" x2="${x}" y2="${height - 10}" stroke="var(--border)" stroke-width="1" stroke-dasharray="4,4"/>`
  }

  // Messages
  messages.forEach((msg, i) => {
    const y = 70 + i * 50
    const x1 = getX(msg.from)
    const x2 = getX(msg.to)
    const dash = msg.dashed ? ' stroke-dasharray="6,3"' : ''
    svg += `<line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" stroke="var(--accent-blue, #388bfd)" stroke-width="1.5"${dash} marker-end="url(#seq-arrow)"/>`
    const tx = (x1 + x2) / 2
    svg += `<text x="${tx}" y="${y - 6}" fill="var(--text-secondary)" font-size="11" text-anchor="middle" font-family="sans-serif">${escapeHtml(msg.text)}</text>`
  })

  svg += '</svg>'
  return `<div class="md-mermaid-rendered">${svg}</div>`
}

function renderPieSvg(code: string): string {
  const entries: Array<{ label: string; value: number }> = []
  const lines = code.split('\n')
  let title = 'Chart'
  for (const line of lines) {
    const tMatch = line.match(/title\s+(.+)/)
    if (tMatch) title = tMatch[1].trim()
    const dMatch = line.match(/"([^"]+)"\s*:\s*(\d+\.?\d*)/)
    if (dMatch) entries.push({ label: dMatch[1], value: parseFloat(dMatch[2]) })
  }

  if (entries.length === 0) return renderMermaidPlaceholder(code)

  const total = entries.reduce((s, e) => s + e.value, 0)
  const colors = ['#388bfd', '#f97583', '#56d364', '#e3b341', '#bc8cff', '#79c0ff', '#ff9a00', '#3fb950']
  const cx = 120, cy = 120, r = 90
  let angle = 0

  let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 260" style="max-width:100%;height:auto">`
  svg += `<text x="180" y="20" fill="var(--text-primary)" font-size="14" text-anchor="middle" font-weight="600" font-family="sans-serif">${escapeHtml(title)}</text>`

  entries.forEach((entry, i) => {
    const slice = (entry.value / total) * Math.PI * 2
    const x1 = cx + r * Math.cos(angle)
    const y1 = cy + r * Math.sin(angle) + 30
    const x2 = cx + r * Math.cos(angle + slice)
    const y2 = cy + r * Math.sin(angle + slice) + 30
    const large = slice > Math.PI ? 1 : 0
    svg += `<path d="M${cx},${cy + 30} L${x1},${y1} A${r},${r} 0 ${large},1 ${x2},${y2} Z" fill="${colors[i % colors.length]}" opacity="0.85"/>`
    angle += slice
  })

  // Legend
  entries.forEach((entry, i) => {
    const ly = 30 + i * 20
    svg += `<rect x="250" y="${ly}" width="12" height="12" rx="2" fill="${colors[i % colors.length]}"/>`
    svg += `<text x="268" y="${ly + 10}" fill="var(--text-secondary)" font-size="11" font-family="sans-serif">${escapeHtml(entry.label)} (${Math.round(entry.value / total * 100)}%)</text>`
  })

  svg += '</svg>'
  return `<div class="md-mermaid-rendered">${svg}</div>`
}

// ─── Markdown ────────────────────────────────────────────────────────────────

/** What one run collects besides the HTML. (Runs never overlap: marked is synchronous here.) */
interface Run {
  options: MarkdownOptions
  toc: TocEntry[]
  headingIds: Map<string, number>
  footnotes: Map<string, Token[]>
}
let run: Run

// HTML in the source, as READMEs use it for a centred logo. A tag of these is
// written anew, with only the attributes made here; everything else is text.
/** Shown as they are. */
const INLINE_TAGS = new Set(['b', 'br', 'del', 'em', 'i', 'ins', 'kbd', 's', 'strong', 'sub', 'sup', 'u'])
/** Shown with the class the preview's styles know them by, and their `align`. */
const BLOCK_TAGS: Record<string, string> = {
  blockquote: 'md-blockquote', center: '', details: '', div: '', h1: 'md-h1', h2: 'md-h2', h3: 'md-h3', h4: 'md-h4', h5: 'md-h5', h6: 'md-h6',
  hr: 'md-hr', li: 'md-li', ol: 'md-ol', p: 'md-p', summary: '', table: 'md-table', tbody: '', td: 'md-td', th: 'md-th', thead: '', tr: '', ul: 'md-ul',
}
/** Left out, but not what is in them: `<picture>` offers other sources for its `<img>`. */
const DROPPED_TAGS = new Set(['picture', 'source'])
const HTML_TAG = /<(\/?)([a-z][a-z0-9]*)((?:\s+[a-z][\w:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/gi

function htmlAttribute(attributes: string, name: string): string | undefined {
  for (const [, key, doubled, single, bare] of attributes.matchAll(/([a-z][\w:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gi)) {
    if (key.toLowerCase() === name) return decodeEscapedAttribute(doubled ?? single ?? bare ?? '')
  }
  return undefined
}

/** A tag from the source as it is written into the page, or null to show its source. */
function renderTag(closing: boolean, name: string, attributes: string): string | null {
  if (DROPPED_TAGS.has(name)) return ''
  if (name === 'img') return closing ? '' : renderImage(htmlAttribute(attributes, 'src') ?? '', escapeHtml(htmlAttribute(attributes, 'alt') ?? ''), htmlAttribute(attributes, 'width'))
  if (name === 'a') return closing ? '</a>' : linkTag(htmlAttribute(attributes, 'href') ?? '')
  if (INLINE_TAGS.has(name)) return closing ? `</${name}>` : `<${name}>`
  if (!Object.hasOwn(BLOCK_TAGS, name)) return null
  if (closing) return `</${name}>`
  const align = htmlAttribute(attributes, 'align')?.toLowerCase()
  return `<${name}${BLOCK_TAGS[name] && ` class="${BLOCK_TAGS[name]}"`}${align === 'center' || align === 'right' || align === 'left' ? ` style="text-align:${align}"` : ''}>`
}

function renderHtml(source: string): string {
  const text = source.replace(/<!--[\s\S]*?(?:-->|$)/g, '')
  let html = ''
  let end = 0
  for (const match of text.matchAll(HTML_TAG)) {
    const tag = renderTag(match[1] === '/', match[2].toLowerCase(), match[3])
    if (tag === null) continue
    html += escapeHtml(text.slice(end, match.index)) + tag
    end = match.index + match[0].length
  }
  return html + escapeHtml(text.slice(end))
}

function linkTag(href: string): string {
  const safeHref = safeMarkdownUrl(href, ALLOWED_MARKDOWN_LINK_PROTOCOLS)
  const escapedHref = escapeHtml(safeHref)
  return `<a href="${escapedHref}" class="md-link" data-link-type="${EXTERNAL_LINK.test(safeHref) ? 'external' : 'internal'}" title="${escapedHref}">`
}

/** `alt` is escaped. */
function renderImage(href: string, alt: string, width?: string): string {
  const safeSrc = safeMarkdownUrl(href, ALLOWED_MARKDOWN_IMAGE_PROTOCOLS, true)
  const src = resolveImageSrc(safeSrc, run.options.filePath) ?? safeSrc
  const size = width && /^\d{1,4}(?:px|%)?$/.test(width) ? ` width="${width}"` : ''
  return `<span class="md-image-container"><img src="${escapeHtml(src)}" alt="${alt}"${size} class="md-image" loading="lazy" /><span class="md-image-placeholder" hidden><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg><span>${alt || 'Image'}</span></span></span>`
}

/** The text a reader sees in `tokens`, for the table of contents and heading ids. */
function plainText(tokens: Token[]): string {
  return tokens.map((token) => {
    if (token.type === 'html') return ''
    if ('tokens' in token && token.tokens) return plainText(token.tokens)
    return 'text' in token ? decodeEscapedAttribute(String(token.text)) : ''
  }).join('')
}

/** An id no earlier heading has: like GitHub, `-1`, `-2`, … for the same text again. */
function uniqueHeadingId(text: string): string {
  const id = headingId(text)
  const count = run.headingIds.get(id)
  run.headingIds.set(id, (count ?? 0) + 1)
  if (count === undefined) return id
  const numbered = `${id}-${count}`
  if (run.headingIds.has(numbered)) return uniqueHeadingId(`${text}-${count}`)
  run.headingIds.set(numbered, 1)
  return numbered
}

const COPY_ICON = '<svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor"><path d="M0 6.75C0 5.784.784 5 1.75 5h1.5a.75.75 0 010 1.5h-1.5a.25.25 0 00-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 00.25-.25v-1.5a.75.75 0 011.5 0v1.5A1.75 1.75 0 019.25 16h-7.5A1.75 1.75 0 010 14.25v-7.5z"/><path d="M5 1.75C5 .784 5.784 0 6.75 0h7.5C15.216 0 16 .784 16 1.75v7.5A1.75 1.75 0 0114.25 11h-7.5A1.75 1.75 0 015 9.25v-7.5zm1.75-.25a.25.25 0 00-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 00.25-.25v-7.5a.25.25 0 00-.25-.25h-7.5z"/></svg>'

function renderCode(code: string, lang: string): string {
  if (lang.toLowerCase() === 'mermaid') return renderMermaidSvg(code)
  const numberedLines = highlightCode(code, lang || 'text').split('\n').map((line, i) =>
    `<span class="md-code-line"><span class="md-code-ln">${i + 1}</span>${line || '<span class="md-code-blank"> </span>'}</span>`
  ).join('\n')
  return `<div class="md-code-wrapper"><div class="md-code-header"><span class="md-code-lang">${escapeHtml(lang || 'text')}</span><button class="md-code-copy" type="button">${COPY_ICON}<span class="md-copy-text">Copy</span></button></div><pre class="md-code-block"><code>${numberedLines}</code></pre></div>`
}

const markdown = new Marked({ gfm: true })

markdown.use({
  // Not CommonMark: math, ==highlight==, footnotes and definition lists.
  extensions: [
    {
      name: 'mathBlock',
      level: 'block',
      start: (src) => /\n\$\$/.exec(src)?.index,
      tokenizer(src) {
        const match = /^\$\$([\s\S]+?)\$\$[ \t]*(?:\n+|$)/.exec(src)
        return match ? { type: 'mathBlock', raw: match[0], text: match[1].trim() } : undefined
      },
      renderer: (token) => `<div class="md-math-block"><div class="md-math-header"><span class="md-math-icon">&#8721;</span> LaTeX Math</div><pre class="md-math-content"><code>${escapeHtml(token.text)}</code></pre></div>`,
    },
    {
      name: 'mathInline',
      level: 'inline',
      start: (src) => src.indexOf('$'),
      tokenizer(src) {
        // As Pandoc has it, so that "$5 and $10" stays money.
        const match = /^\$(?!\s)([^$\n]*[^$\s\\])\$(?!\d)/.exec(src) ?? /^\$\$(?!\s)([^$\n]+)\$\$/.exec(src)
        return match ? { type: 'mathInline', raw: match[0], text: match[1] } : undefined
      },
      renderer: (token) => `<code class="md-math-inline">${escapeHtml(token.text)}</code>`,
    },
    {
      name: 'highlight',
      level: 'inline',
      start: (src) => src.indexOf('=='),
      tokenizer(src) {
        const match = /^==(?![\s=])([^\n]{0,1000}?[^\s=])==(?!=)/.exec(src)
        return match ? { type: 'highlight', raw: match[0], text: match[1], tokens: this.lexer.inlineTokens(match[1]) } : undefined
      },
      renderer(token) {
        return `<mark class="md-mark">${this.parser.parseInline(token.tokens ?? [])}</mark>`
      },
    },
    {
      name: 'footnoteDefinition',
      level: 'block',
      start: (src) => /\n\[\^[^\]\s]+\]:/.exec(src)?.index,
      tokenizer(src) {
        // The text goes on in indented lines.
        const match = /^\[\^([^\]\s]+)\]:[ \t]*([^\n]*(?:\n[ \t]+\S[^\n]*)*)(?:\n+|$)/.exec(src)
        if (!match) return undefined
        if (!run.footnotes.has(match[1])) run.footnotes.set(match[1], this.lexer.inlineTokens(match[2].replace(/\n[ \t]+/g, '\n')))
        return { type: 'footnoteDefinition', raw: match[0] }
      },
      renderer: () => '',
    },
    {
      name: 'footnoteReference',
      level: 'inline',
      start: (src) => src.indexOf('[^'),
      tokenizer(src) {
        const match = /^\[\^([^\]\s]+)\]/.exec(src)
        return match ? { type: 'footnoteReference', raw: match[0], text: match[1] } : undefined
      },
      renderer(token) {
        const id = escapeHtml(token.text)
        if (!run.footnotes.has(token.text)) return `[^${id}]`
        return `<sup class="md-footnote-ref"><a href="#fn-${id}" id="fnref-${id}">[${id}]</a></sup>`
      },
    },
    {
      name: 'definitionList',
      level: 'block',
      start: (src) => /\n[^\n]+\n:[ \t]/.exec(src)?.index,
      tokenizer(src) {
        const match = /^(?![\s#>|:]|```|~~~|[-*+][ \t]|\d+[.)][ \t])([^\n]+)((?:\n:[ \t]+[^\n]+)+)(?:\n+|$)/.exec(src)
        if (!match) return undefined
        const definitions = match[2].slice(1).split('\n').map((line) => this.lexer.inlineTokens(line.replace(/^:[ \t]+/, '')))
        return { type: 'definitionList', raw: match[0], tokens: this.lexer.inlineTokens(match[1]), definitions }
      },
      renderer(token) {
        const definitions = (token.definitions as Token[][]).map((d) => `<dd class="md-dd">${this.parser.parseInline(d)}</dd>`).join('')
        return `<dl class="md-dl"><dt class="md-dt">${this.parser.parseInline(token.tokens ?? [])}</dt>${definitions}</dl>`
      },
    },
  ],
  renderer: {
    code: ({ text, lang }) => renderCode(text, lang?.trim().split(/\s+/)[0] ?? ''),
    codespan: ({ text }) => `<code class="md-inline-code">${escapeHtml(text)}</code>`,
    html: ({ text, block }: Tokens.HTML | Tokens.Tag) => {
      const html = renderHtml(text)
      // Blocks need no paragraph, and a <details> or <div> goes on over what follows.
      if (!block || !html.trim() || /<\/?(?:blockquote|center|details|div|h\d|hr|li|ol|p|summary|table|tbody|td|th|thead|tr|ul)\b/.test(html)) return html
      return `<p class="md-p">${html.trim().replace(/\n/g, '<br>')}</p>`
    },
    heading({ tokens, depth }) {
      const text = plainText(tokens).trim()
      const id = uniqueHeadingId(text)
      run.toc.push({ level: depth, text, id })
      return `<h${depth} class="md-h${depth}" id="${escapeHtml(id)}">${this.parser.parseInline(tokens)}</h${depth}>`
    },
    paragraph({ tokens }) {
      return `<p class="md-p">${this.parser.parseInline(tokens)}</p>`
    },
    blockquote({ tokens }) {
      return `<blockquote class="md-blockquote">${this.parser.parse(tokens)}</blockquote>`
    },
    hr: () => '<hr class="md-hr" />',
    br: () => '<br>',
    del({ tokens }) {
      return `<del class="md-del">${this.parser.parseInline(tokens)}</del>`
    },
    list(token) {
      const items = token.items.map((item) => this.listitem(item)).join('\n')
      if (!token.ordered) return `<ul class="md-ul">${items}</ul>`
      const start = Number(token.start)
      return `<ol class="md-ol"${start === 1 ? '' : ` start="${start}"`}>${items.replace(/^<li class="md-li/gm, '<li class="md-oli')}</ol>`
    },
    listitem({ task, checked, tokens }) {
      if (!task) return `<li class="md-li">${this.parser.parse(tokens)}</li>`
      // The text next to the box is one element, struck through when ticked.
      const [first, ...rest] = tokens.filter((t) => t.type !== 'checkbox')
      const hasText = first !== undefined && (first.type === 'text' || first.type === 'paragraph')
      const inline = hasText ? (first as Tokens.Text).tokens?.filter((t) => t.type !== 'checkbox') ?? [] : []
      const more = this.parser.parse(hasText || first === undefined ? rest : [first, ...rest])
      return `<li class="md-li md-task-li"><input type="checkbox"${checked ? ' checked' : ''} disabled class="md-checkbox" /><span>${this.parser.parseInline(inline)}</span>${more && `<div class="md-task-more">${more}</div>`}</li>`
    },
    table({ header, rows }) {
      const row = (cells: Tokens.TableCell[], tag: 'th' | 'td') => cells.map((cell) =>
        `<${tag} class="md-${tag}" style="text-align:${cell.align ?? 'left'}">${this.parser.parseInline(cell.tokens)}</${tag}>`).join('')
      const body = rows.map((cells, i) => `<tr class="${i % 2 === 1 ? 'md-tr-striped' : ''}">${row(cells, 'td')}</tr>`).join('')
      return `<div class="md-table-wrapper"><table class="md-table"><thead><tr>${row(header, 'th')}</tr></thead><tbody>${body}</tbody></table></div>`
    },
    link({ href, tokens }) {
      return `${linkTag(href)}${this.parser.parseInline(tokens)}</a>`
    },
    image: ({ href, tokens, text }) => renderImage(href, escapeHtml(tokens ? plainText(tokens) : text)),
  },
})

/** The HTML of a Markdown text (without front matter) and its headings. */
export function renderMarkdown(content: string, options: MarkdownOptions = {}): { html: string; toc: TocEntry[] } {
  run = { options, toc: [], headingIds: new Map(), footnotes: new Map() }
  try {
    let html = markdown.parser(markdown.lexer(content))
    if (run.footnotes.size > 0) {
      const items = [...run.footnotes].map(([name, tokens]) => {
        const id = escapeHtml(name)
        return `<li id="fn-${id}" class="md-footnote-item"><span class="md-footnote-text">${markdown.parser([{ type: 'text', raw: '', text: '', tokens }])}</span> <a href="#fnref-${id}" class="md-footnote-backref">&#8617;</a></li>`
      })
      html += `<section class="md-footnotes"><hr class="md-hr" /><ol class="md-footnote-list">${items.join('')}</ol></section>`
    }
    return { html, toc: run.toc }
  } catch (err) {
    // Thousands of nested quotes, say, are too deep for the parser.
    console.error('Could not render the Markdown:', err)
    return { html: `<pre class="md-code-block"><code>${escapeHtml(content)}</code></pre>`, toc: [] }
  }
}

export function parseMarkdown(content: string, options: MarkdownOptions = {}): string {
  return renderMarkdown(content, options).html
}
