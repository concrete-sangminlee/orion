/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import MarkdownPreview, { generateExportHtml, parseMarkdown } from './MarkdownPreview'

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
