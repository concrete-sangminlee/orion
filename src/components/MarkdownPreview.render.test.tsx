/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import MarkdownPreview, { generateExportHtml, markdownPreviewStyles } from './MarkdownPreview'
import { parseMarkdown } from '@/utils/markdownHtml'

afterEach(cleanup)

function parse(html: string): Document {
  return new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html')
}

/** Every attribute name that is an event handler or inline style on an <a> or <img>. */
function injectedAttributes(doc: Document): string[] {
  const found: string[] = []
  for (const el of Array.from(doc.querySelectorAll('*'))) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase()
      if (name.startsWith('on')) found.push(`${el.tagName.toLowerCase()}[${name}]`)
      if (name === 'style' && (el.tagName === 'A' || el.tagName === 'IMG')) found.push(`${el.tagName.toLowerCase()}[style]`)
    }
  }
  return found
}

const ALLOWED_A_ATTRS = new Set(['href', 'class', 'data-link-type', 'title', 'id'])
const ALLOWED_IMG_ATTRS = new Set(['src', 'alt', 'class', 'loading', 'hidden'])

function unexpectedAttributes(doc: Document): string[] {
  const found: string[] = []
  for (const a of Array.from(doc.querySelectorAll('a'))) {
    for (const attr of Array.from(a.attributes)) if (!ALLOWED_A_ATTRS.has(attr.name)) found.push(`a[${attr.name}]`)
  }
  for (const img of Array.from(doc.querySelectorAll('img'))) {
    for (const attr of Array.from(img.attributes)) if (!ALLOWED_IMG_ATTRS.has(attr.name)) found.push(`img[${attr.name}]`)
  }
  return found
}

describe('bare URL autolinking does not break out of generated attributes', () => {
  const payloads = [
    '![i](./i,https://x/x/onerror=onerror=alert;throw/1///)',
    '[a](./a,https://x/x/onmouseover=alert(1)//)',
    '[a](#a,https://x/x/onmouseover=alert(1)//)',
    '[a](mailto:x?b=a,https://x/x/onmouseover=alert(1)//)',
    '![see https://x/x/onerror=alert(1)//](y.png)',
    '[![i](./i,https://x/onerror=alert(1)//)](./a,https://x/onfocus=alert(1)//)',
    '[x](https://ok.example/a "https://x/onmouseover=alert(1)")',
  ]

  for (const payload of payloads) {
    it(`keeps ${payload} inert`, () => {
      for (const filePath of [undefined, '/repo/README.md']) {
        const doc = parse(parseMarkdown(payload, { filePath }))
        expect(injectedAttributes(doc)).toEqual([])
        expect(unexpectedAttributes(doc)).toEqual([])
      }
    })
  }

  it('applies the same output to the HTML export', () => {
    const exported = generateExportHtml(payloads.join('\n\n'), '', '')
    const doc = new DOMParser().parseFromString(exported, 'text/html')
    expect(injectedAttributes(doc)).toEqual([])
    expect(unexpectedAttributes(doc)).toEqual([])
  })

  it('still links bare URLs in text, but not inside existing links', () => {
    const doc = parse(parseMarkdown('See https://example.com/docs and [site](https://example.org) or <https://example.net>.'))
    const hrefs = Array.from(doc.querySelectorAll('a')).map(a => a.getAttribute('href'))
    expect(hrefs).toEqual(['https://example.com/docs', 'https://example.org', 'https://example.net'])
    expect(doc.querySelectorAll('a a')).toHaveLength(0)
  })
})

describe('relative images', () => {
  it('resolve against the Markdown file as file:// URLs', () => {
    const doc = parse(parseMarkdown('![logo](./docs/logo.png)\n\n![up](../shared/a%20b.png)\n\n![web](https://example.com/x.png)', { filePath: '/repo/pkg/README.md' }))
    const srcs = Array.from(doc.querySelectorAll('img')).map(img => img.getAttribute('src'))
    expect(srcs).toEqual(['file:///repo/pkg/docs/logo.png', 'file:///repo/shared/a%20b.png', 'https://example.com/x.png'])
  })

  it('are left as written without a file path (untitled buffer)', () => {
    const doc = parse(parseMarkdown('![logo](./docs/logo.png)'))
    expect(doc.querySelector('img')?.getAttribute('src')).toBe('./docs/logo.png')
  })

  it('show the placeholder when the image fails to load', () => {
    const { container } = render(<MarkdownPreview content="![missing](./nope.png)" filePath="/repo/README.md" />)
    const img = container.querySelector('img.md-image') as HTMLImageElement
    const placeholder = container.querySelector('.md-image-placeholder') as HTMLElement
    expect(placeholder.hidden).toBe(true)
    fireEvent.error(img)
    expect(img.hidden).toBe(true)
    expect(placeholder.hidden).toBe(false)
  })
})

describe('mailto and tel links', () => {
  it('are external and open through window.open', () => {
    const html = parseMarkdown('[mail](mailto:a@example.com) [call](tel:+123) [file](./other.md)')
    const doc = parse(html)
    const types = Array.from(doc.querySelectorAll('a')).map(a => a.getAttribute('data-link-type'))
    expect(types).toEqual(['external', 'external', 'internal'])

    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const onNavigate = vi.fn()
    const { container } = render(<MarkdownPreview content="[mail](mailto:a@example.com)" onNavigate={onNavigate} />)
    fireEvent.click(container.querySelector('a.md-link') as HTMLElement)
    expect(open).toHaveBeenCalledWith('mailto:a@example.com', '_blank', 'noopener,noreferrer')
    expect(onNavigate).not.toHaveBeenCalled()
    open.mockRestore()
  })
})

describe('Mermaid blocks with nothing to draw yet', () => {
  for (const source of ['pie', 'pie\ntitle Pets', 'sequenceDiagram', 'sequencediagram x']) {
    it(`shows the source of ${JSON.stringify(source)} instead of recursing without end`, () => {
      const doc = parse(parseMarkdown('```mermaid\n' + source + '\n```'))
      expect(doc.querySelector('.md-mermaid-code code')?.textContent).toBe(source)
    })
  }
})

describe('code blocks', () => {
  /** The code of each block as shown, without the line numbers. */
  const codeOf = (markdown: string) => Array.from(parse(parseMarkdown(markdown)).querySelectorAll('.md-code-block code')).map((code) =>
    Array.from(code.querySelectorAll('.md-code-line')).map((line) => {
      line.querySelectorAll('.md-code-ln, .md-code-blank').forEach((el) => el.remove())
      return line.textContent
    }).join('\n'))

  it('show the code as written', () => {
    const code = "kill $$ && grep 'foo$' x $& $` // it's 1\n\nclass A { b = \"<b>\" } /* a\nb */"
    expect(codeOf('```js\n' + code + '\n```')).toEqual([code])
  })

  it('keep hostile code and info strings as text', () => {
    const code = '</span></code></pre><img src=x onerror=alert(1)><script>alert(1)</script>\n"><svg onload=alert(1)> \'onclick=\'x'
    const markdown = '```"><img/src=x/onerror=alert(1)>\n' + code + '\n```\n\n> ~~~html\n> <script>alert(1)</script>\n> ~~~'
    const doc = parse(parseMarkdown(markdown))
    expect(doc.querySelectorAll('script, img, svg[onload]')).toHaveLength(0)
    expect(injectedAttributes(doc)).toEqual([])
    expect(codeOf(markdown)).toEqual([code, '<script>alert(1)</script>'])
  })

  it('open with any info string and end at their own fence', () => {
    expect(codeOf('```c++\nint x;\n```\n\nprose\n\n```js title="a b"\ny\n```\n\n````md\n```\nz\n```\n````')).toEqual(['int x;', 'y', '```\nz\n```'])
    const doc = parse(parseMarkdown('```c++\nint x;\n```\n\nprose'))
    expect(doc.querySelector('.md-code-lang')?.textContent).toBe('c++')
    expect(doc.querySelector('p')?.textContent).toBe('prose')
  })

  it('stay in their list item or quote', () => {
    expect(codeOf('- item\n\n  ```js\n  if (a)\n    b\n  ```\n- ```\n  c\n  ```')).toEqual(['if (a)\n  b', 'c'])
    const quoted = parse(parseMarkdown('> ```js\n> a\n> ```\n\nafter'))
    expect(quoted.querySelector('blockquote .md-code-block')).toBeTruthy()
    expect(codeOf('> ```js\n> a\n> ```\n\nafter')).toEqual(['a'])
  })

  it.each(['>```js\n>let a\n>```', '>> ```js\n>> let a\n>> ```', '>>```js\n>>let a\n>>```', '>  - ```js\n>    let a\n>    ```', '> - ```js\n>   let a\n>   ```'])('are read in a quote: %j', (markdown) => {
    const doc = parse(parseMarkdown(markdown))
    expect(doc.querySelectorAll('blockquote .md-code-block')).toHaveLength(1)
    expect(doc.body.textContent).not.toMatch(/`|>/)
    expect(codeOf(markdown)[0].trim()).toBe('let a')
  })

  it('Copy leaves out the line numbers and keeps blank lines empty', () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const { container } = render(<MarkdownPreview content={'```js\nconst a = 1\n\nb()\n```'} />)
    fireEvent.click(container.querySelector('.md-code-copy')!)
    expect(writeText).toHaveBeenCalledWith('const a = 1\n\nb()')
    expect(container.querySelectorAll('.md-code-ln')).toHaveLength(3)
  })
})

describe('files with Windows line breaks', () => {
  const source = '---\ntitle: T\n---\n# Setup\n\n```js\nlet x\n```\n\n|a|b|\n|-|-|\n|1|2|\n'

  it('render as they do with \\n', () => {
    expect(parseMarkdown(source.replace(/\n/g, '\r\n'))).toBe(parseMarkdown(source))
    const { container } = render(<MarkdownPreview content={source.replace(/\n/g, '\r\n')} />)
    expect(container.querySelector('.md-frontmatter')?.textContent).toContain('title')
    expect(container.querySelector('.md-code-block')).toBeTruthy()
    expect(container.querySelectorAll('table.md-table td')).toHaveLength(2)
    // The table of contents is built from the source too.
    expect(container.querySelector('[title="Table of Contents"]')).toBeTruthy()
  })
})

describe('quotes', () => {
  it('need no space after the marker, and a bare marker is an empty line of the quote', () => {
    const doc = parse(parseMarkdown('>a\n>\n> b\n\n>> c'))
    const quotes = Array.from(doc.querySelectorAll('blockquote'))
    expect(Array.from(quotes[0].querySelectorAll('p')).map((p) => p.textContent)).toEqual(['a', 'b'])
    expect(quotes[0].querySelector('blockquote')).toBeNull()
    expect(doc.querySelector('blockquote blockquote p')?.textContent).toBe('c')
    expect(doc.body.textContent).not.toContain('>')
  })
})

describe('numbered lists', () => {
  /** Each numbered item with the number a browser shows for it. */
  const numbered = (markdown: string) => Array.from(parse(parseMarkdown(markdown)).querySelectorAll('ol.md-ol')).flatMap((ol) =>
    Array.from(ol.children).map((li, i) => `${Number(ol.getAttribute('start') ?? 1) + i}. ${li.firstChild?.textContent?.trim()}`))

  it('go on after a code block inside a step', () => {
    const markdown = '1. One\n   ```bash\n   npm i\n   ```\n2. Two\n\n   ```bash\n   npm t\n   ```\n\n3. Three'
    expect(numbered(markdown)).toEqual(['1. One', '2. Two', '3. Three'])
    expect(parse(parseMarkdown(markdown)).querySelectorAll('ol.md-ol > li .md-code-block')).toHaveLength(2)
    // Steps all written as "1." are counted by the list.
    expect(numbered('1. One\n   ```\n   x\n   ```\n1. Two')).toEqual(['1. One', '2. Two'])
  })

  it('go on after a paragraph, an unindented block or an image', () => {
    expect(numbered('1. One\n\ntext\n\n2. Two\n3. Three')).toEqual(['1. One', '2. Two', '3. Three'])
    expect(numbered('1. One\n```\nx\n```\n2. Two')).toEqual(['1. One', '2. Two'])
    expect(numbered('1. One\n![i](a.png)\n2. Two')).toEqual(['1. One', '2. Two'])
    expect(parseMarkdown('1. One\n2. Two')).not.toContain('data-n')
  })

  it('keep a link at the end of a step apart from the code after it', () => {
    const doc = parse(parseMarkdown('1. See https://example.com\n   ```\n   x\n   ```'))
    expect(doc.querySelector('li a')?.getAttribute('href')).toBe('https://example.com')
    expect(doc.querySelector('li .md-code-block')).toBeTruthy()
  })
})

describe('table of contents', () => {
  it('leaves out lines of code blocks that start with #', () => {
    const { container } = render(<MarkdownPreview content={'# Title\n\n```bash\n# install deps\n```\n\n- ```sh\n  x\n  # in a list\n  ```\n\n## Real'} />)
    fireEvent.click(container.querySelector('[title="Table of Contents"]')!)
    expect(Array.from(container.querySelectorAll('.md-toc-text')).map((el) => el.textContent)).toEqual(['Title', 'Real'])
  })
})

describe('lists', () => {
  /** The lists and blocks of `markdown` in short: `ol2[...]` is an ordered list starting at 2. */
  const outline = (markdown: string) => {
    const walk = (node: Node): string => {
      if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? '').trim().replace(/\s+/g, ' ')
      const el = node as HTMLElement
      if (el.matches('.md-code-wrapper')) return '<code>'
      if (el.matches('table')) return '<table>'
      if (el.matches('input')) return (el as HTMLInputElement).checked ? '[x]' : '[ ]'
      const inner = Array.from(el.childNodes, walk).filter(Boolean).join(' ')
      if (el.matches('ol')) return `ol${el.getAttribute('start') ?? ''}[${inner}]`
      if (el.matches('ul')) return `ul[${inner}]`
      if (el.matches('li')) return `(${inner})`
      if (el.matches('p')) return `<p>${inner}`
      if (el.matches('h2')) return `<h2>${inner}`
      return inner
    }
    return walk(parse(parseMarkdown(markdown)).body)
  }
  const FENCE = '```\ncode\n```'
  const indented = (width: number) => FENCE.split('\n').map((line) => ' '.repeat(width) + line).join('\n')

  it.each([
    ['a numbered step', `1. a\n   - x\n${indented(5)}\n2. b\n3. c`, 'ol[(a ul[(x <code>)]) (b) (c)]'],
    ['a table', `- a\n${indented(2)}\n| h | i |\n|---|---|\n| 1 | 2 |`, 'ul[(a <code>)] <table>'],
    ['a paragraph', `- a\n${indented(2)}\ntext`, 'ul[(a <code>)] <p>text'],
    ['a heading', `1. a\n${indented(3)}\n## H`, 'ol[(a <code>)] <h2>H'],
    ['a line that goes on with the item', '- a\ntext', 'ul[(a text)]'],
  ])('keeps what follows the code of an item: %s', (_, markdown, expected) => {
    expect(outline(markdown)).toBe(expected)
  })

  it.each([
    ['bullets', '- a\n  - b\n    - c\n- d', 'ul[(a ul[(b ul[(c)])]) (d)]'],
    ['numbers, each list counting for itself', '1. a\n   1. x\n   2. y\n2. b', 'ol[(a ol[(x) (y)]) (b)]'],
    ['tabs', '- a\n\t- b\n- c', 'ul[(a ul[(b)]) (c)]'],
    ['tasks', '- [ ] a\n  - [x] b\n- [x] c', 'ul[([ ] a ul[([x] b)]) ([x] c)]'],
    ['an outer item that comes later', '  - a\n1. b', 'ul[(a)] ol[(b)]'],
    ['a different kind at the same level', '- a\n1. b\n- c', 'ul[(a)] ol[(b)] ul[(c)]'],
    ['blank lines between items', '1. a\n\n2. b\n\n\n3. c', 'ol[(<p>a) (<p>b) (<p>c)]'],
  ])('nests %s', (_, markdown, expected) => {
    expect(outline(markdown)).toBe(expected)
  })

  it('counts on where every item is written 1., and starts again after a paragraph of its own', () => {
    expect(outline('1. a\n\n   more\n\n1. b\n\n   - x\n\n   more\n\n1. c\n\ntext\n\n1. d'))
      .toBe('ol[(<p>a <p>more) (<p>b ul[(x)] <p>more) (<p>c)] <p>text ol[(d)]')
  })

  it.each([
    ['a paragraph and sub-steps', '1. a\n\n   Do this:\n\n   1. x\n   2. y\n\n2. b\n3. c', 'ol[(<p>a <p>Do this: ol[(x) (y)]) (<p>b) (<p>c)]'],
    ['the same, every item written 1.', '1. a\n\n   Do this:\n\n   1. x\n   1. y\n\n1. b', 'ol[(<p>a <p>Do this: ol[(x) (y)]) (<p>b)]'],
    ['a sub-step with a paragraph', '1. a\n   1. x\n\n      more\n\n   2. y\n2. b', 'ol[(a ol[(<p>x <p>more) (<p>y)]) (b)]'],
    ['such a sub-step, every item written 1.', '1. a\n   1. x\n\n      more\n\n   1. y\n1. b', 'ol[(a ol[(<p>x <p>more) (<p>y)]) (b)]'],
    ['two lists of sub-steps', '1. a\n   1. x\n   2. y\n\n   Then:\n\n   1. z\n2. b', 'ol[(<p>a ol[(x) (y)] <p>Then: ol[(z)]) (<p>b)]'],
    ['bullets under a paragraph', '- a\n\n  more\n\n  - x\n\n- b', 'ul[(<p>a <p>more ul[(x)]) (<p>b)]'],
  ])('keeps the outer numbers after %s', (_, markdown, expected) => {
    expect(outline(markdown)).toBe(expected)
  })

  it('shows markers, which the app\'s CSS reset takes away', () => {
    const styles = document.createElement('style')
    styles.textContent = `ol, ul { list-style: none }\n${markdownPreviewStyles}`
    document.head.append(styles)
    const { container } = render(<MarkdownPreview content={'- a\n\n1. b\n\n- [ ] c\n\nx[^1]\n\n[^1]: note'} />)
    const marker = (selector: string) => getComputedStyle(container.querySelector(selector)!).listStyleType
    try {
      expect(marker('.md-ul')).toContain('disc')
      expect(marker('.md-ol')).toContain('decimal')
      expect(marker('.md-footnote-list')).toContain('decimal')
      expect(marker('.md-task-li')).toContain('none')
    } finally {
      styles.remove()
    }
  })
})
