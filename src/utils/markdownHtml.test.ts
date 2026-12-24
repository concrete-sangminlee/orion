/** @vitest-environment jsdom */
import { describe, expect, it, vi } from 'vitest'
import { parseMarkdown, renderMarkdown } from './markdownHtml'

const parse = (markdown: string, filePath?: string) => new DOMParser().parseFromString(parseMarkdown(markdown, { filePath }), 'text/html').body
const texts = (root: ParentNode, selector: string) => Array.from(root.querySelectorAll(selector), (el) => el.textContent?.trim())

describe('blocks', () => {
  it('joins the lines of a paragraph', () => {
    expect(texts(parse('one\ntwo **bold\nstill** three\n\nfour'), 'p')).toEqual(['one\ntwo bold\nstill three', 'four'])
  })

  it('keeps a table, a quote and more lists inside their item', () => {
    const body = parse('1. step\n\n   | a | b |\n   |---|:-:|\n   | 1 | x\\|y |\n\n   > note\n2) other')
    expect(texts(body, 'ol > li td')).toEqual(['1', 'x|y'])
    expect(body.querySelector<HTMLElement>('ol > li td:last-child')!.style.textAlign).toBe('center')
    expect(texts(body, 'ol > li blockquote p')).toEqual(['note'])
    expect(body.querySelectorAll('ol')).toHaveLength(2)
  })

  it('reads lists and headings in a quote', () => {
    const body = parse('> ## H\n> - a\n>   1. b\n> - c')
    expect(texts(body, 'blockquote h2')).toEqual(['H'])
    expect(texts(body, 'blockquote > ul > li > ol > li')).toEqual(['b'])
  })

  it('shows reference links, setext headings and indented code', () => {
    const body = parse('Title\n=====\n\n[a][x]\n\n    code <b>\n\n[x]: https://example.com')
    expect(texts(body, 'h1')).toEqual(['Title'])
    expect(body.querySelector('a')?.getAttribute('href')).toBe('https://example.com')
    expect(body.querySelector('.md-code-block .md-code-line')?.textContent).toBe('1code <b>')
  })

  it('strikes through only the text of a ticked task, not what is under it', () => {
    const body = parse('- [x] done **now**\n\n  more\n  - sub\n- [ ]  open')
    const [done, open] = Array.from(body.querySelectorAll('.md-task-li'))
    expect(done.querySelector('input + span')?.textContent).toBe('done now')
    expect(texts(done, '.md-task-more > p, .md-task-more li')).toEqual(['more', 'sub'])
    expect(open.querySelector('input')?.hasAttribute('checked')).toBe(false)
    expect(body.querySelectorAll('input')).toHaveLength(2)
  })
})

describe('extensions', () => {
  it('reads math, and leaves prices alone', () => {
    const body = parse('$$\na < b\n$$\n\nso $x_1*y$ costs $5 and $10, \\$z$')
    expect(texts(body, '.md-math-content')).toEqual(['a < b'])
    expect(texts(body, '.md-math-inline')).toEqual(['x_1*y'])
    expect(body.textContent).toContain('$5 and $10, $z$')
  })

  it('reads ==highlights==, but not comparisons', () => {
    const body = parse('a ==**b** c== d; if x == y or z === w == v')
    expect(texts(body, 'mark')).toEqual(['b c'])
  })

  it('collects footnotes, wherever they are defined', () => {
    const body = parse('a[^1] b[^note] c[^none]\n\n[^1]: First\n  goes on\n[^note]: See `x`\n\nend')
    expect(texts(body, 'sup a')).toEqual(['[1]', '[note]'])
    expect(body.textContent).toContain('c[^none]')
    expect(texts(body, '.md-footnote-text')).toEqual(['First\ngoes on', 'See x'])
    expect(body.querySelector('#fn-note .md-footnote-backref')?.getAttribute('href')).toBe('#fnref-note')
    expect(texts(body, 'p').at(-1)).toBe('end')
  })

  it('reads definition lists', () => {
    const body = parse('**Term**\n: one\n: two\n\ntext')
    expect(texts(body, 'dt')).toEqual(['Term'])
    expect(texts(body, 'dd')).toEqual(['one', 'two'])
    expect(texts(body, 'p')).toEqual(['text'])
  })
})

describe('headings', () => {
  it('are listed with the id they have, the same text again with a number', () => {
    const { html, toc } = renderMarkdown('# Use `a` & **b**\n\n## Same\n\n## Same\n\n> ### [In](x.md) a quote\n\n## Same 1\n\n```\n# not one\n```')
    expect(toc).toEqual([
      { level: 1, text: 'Use a & b', id: 'heading-use-a--b' },
      { level: 2, text: 'Same', id: 'heading-same' },
      { level: 2, text: 'Same', id: 'heading-same-1' },
      { level: 3, text: 'In a quote', id: 'heading-in-a-quote' },
      { level: 2, text: 'Same 1', id: 'heading-same-1-1' },
    ])
    const ids = Array.from(new DOMParser().parseFromString(html, 'text/html').querySelectorAll('[id]'), (el) => el.id)
    expect(ids).toEqual(toc.map((entry) => entry.id))
  })
})

describe('HTML in the source', () => {
  it('shows the centred head of a README', () => {
    const body = parse('<h1 align="center">\n  <img src="./logo.svg" width="120" alt="A &quot;b&quot;" onload="x()">\n  <br>\n  Orion\n</h1>\n\n<p align=center>\n  <a href="#quick-start" target="_top" style="x"><strong>Quick</strong></a> <a href="https://x.y/?a=1&amp;b=2">Web</a>\n</p>\n\n<div align="evil;x">\n\n**md**\n\n</div>', '/w/README.md')
    const heading = body.querySelector('h1')!
    expect(heading.outerHTML.startsWith('<h1 class="md-h1" style="text-align:center">')).toBe(true)
    const img = heading.querySelector('img')!
    expect([img.getAttribute('src'), img.alt, img.getAttribute('width')]).toEqual(['file:///w/logo.svg', 'A "b"', '120'])
    expect(Array.from(body.querySelectorAll('a'), (a) => [a.getAttribute('href'), a.dataset.linkType, a.getAttributeNames().sort().join()])).toEqual([
      ['#quick-start', 'internal', 'class,data-link-type,href,title'], ['https://x.y/?a=1&b=2', 'external', 'class,data-link-type,href,title'],
    ])
    expect(body.querySelector('div strong')?.textContent).toBe('md')
    expect(body.querySelector('div')?.hasAttribute('style')).toBe(false)
  })

  it('leaves out comments and shows harmless tags', () => {
    const body = parse('<!-- hidden\n\nstill -->\n\nPress <kbd>F2</kbd><br>x<!-- no -->\n\n<details>\n<summary>More</summary>\n\n- a\n\n</details>\n\nafter')
    expect(body.textContent).not.toMatch(/hidden|still|no|<|>/)
    expect(texts(body, 'kbd')).toEqual(['F2'])
    expect(texts(body, 'details li')).toEqual(['a'])
    expect(texts(body, 'body > p').at(-1)).toBe('after')
  })

  it.each([
    '<img src=x onerror=alert(1)>',
    '<img src="javascript:alert(1)" srcset="x" width="1 onerror=alert(1)">',
    '<img src=\'x" onerror="alert(1)\' alt=\'" onerror="alert(1)\'>',
    '<a href="java&#115;cript:alert(1)">x</a><a href=" javascript:alert(1)">y</a><a href="data:text/html,x">z</a>',
    '<a href="&quot; onclick=&quot;alert(1)">x</a><p align="center&quot; onclick=&quot;alert(1)">x</p>',
    '<div style="background:url(javascript:alert(1))" class="x" id="y">x</div>',
    '<form action=javascript:alert(1)><input><button formaction=javascript:alert(1)>x</button></form>',
    '<math><a xlink:href="javascript:alert(1)">x</a></math>',
    '<constructor onclick=alert(1)>x</constructor><__proto__>',
    '<img <b>src=x onerror=alert(1)</b>>',
    '<kbd onclick=alert(1)>x</kbd>',
    '<details open ontoggle=alert(1)>x</details>',
    '<br/onmouseover=alert(1)>',
    '<svg><script>alert(1)</script></svg>',
    '<!--><img src=x onerror=alert(1)>-->',
    '<!-- --!><script>alert(1)</script>',
    '<<!-- -->script>alert(1)</script>',
    '<b<!-- -->r onclick=alert(1)>',
    '&lt;img src=x onerror=alert(1)&gt;',
    '# <img src=x onerror=alert(1)>',
    '| <script>x</script> |\n|---|\n| <iframe src=javascript:alert(1)> |',
    '[^"><img/src=x/onerror=alert(1)>]\n\n[^"><img/src=x/onerror=alert(1)>]: x',
    '[a](javascript:alert(1)) [b](JaVaScRiPt:alert(1)) [c](java&#115;cript:alert(1)) [d](&#x6A;avascript:alert(1))',
    '[a](data:text/html,x) [b](vbscript:x) <javascript:alert(1)> [c][r]\n\n[r]: javascript:alert(1)',
    '![a](javascript:x) ![" onerror="alert(1)](x.png) ![b](data:image/svg+xml,<svg/onload=alert(1)>)',
    '[x](https://a.b/"onmouseover="alert(1)) [y](<https://a.b/ onclick=x>)',
    '==<img src=x onerror=alert(1)>== $<img src=x onerror=alert(1)>$\n\n$$<script>1</script>$$',
    'T <img src=x onerror=alert(1)>\n: <script>alert(1)</script>',
    '```<img/src=x/onerror=alert(1)>\n</code><script>alert(1)</script>\n```',
    '- [x] <script>alert(1)</script>\n\n  <img src=x onerror=alert(1)>',
  ])('cannot run code: %s', (markdown) => {
    const body = parse(markdown, '/w/a.md')
    expect(body.querySelectorAll('script, iframe, svg [onload], object, embed, form, math, button:not(.md-code-copy)')).toHaveLength(0)
    for (const el of Array.from(body.querySelectorAll('*'))) {
      for (const { name, value } of Array.from(el.attributes)) {
        expect(name).not.toMatch(/^on|^srcset$|action$|:/)
        if (name === 'style') expect(value).toMatch(/^text-align: ?(?:left|center|right);?$/)
        // As the browser reads it.
        if (name === 'href' || name === 'src') expect(new URL(value, 'https://base/').protocol).toMatch(/^(?:https?|file):$/)
      }
    }
  })
})

it('shows the source of a text nested too deep to read, and goes on afterwards', () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const deep = '>'.repeat(20_000) + ' x'
  expect(parse(deep).textContent).toContain('x')
  expect(texts(parse('ok'), 'p')).toEqual(['ok'])
  error.mockRestore()
})
