import { describe, expect, it } from 'vitest'
import { highlightCode } from './highlightCode'

/** The text a browser shows for `html`. Only tags this module writes may appear. */
function shownText(html: string): string {
  const stripped = html.replace(/<span class="md-hl-(?:keyword|string|comment|number|decorator|function)">|<\/span>/g, '')
  expect(stripped).not.toMatch(/[<>"']/)
  return stripped.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
}

describe('highlightCode', () => {
  it('shows exactly the code, whatever it holds', () => {
    const samples = [
      "const a = 'hi' + \"x\" // it's 1 < 2 && 3 > 2",
      'class A { b = 0x1F /* multi\nline */ }',
      "grep 'foo$' x; kill $$ && echo \"$&\" $` $'",
      '</span></code><script>alert(1)</script><img src=x onerror="alert(1)">',
      '&lt;b&gt; &#39; &amp;quot;',
      '"unclosed <b>\n\'also <i>\n/* never closed </span>',
      '@dec<script> #include <a> # <b>',
      '한글 = "값" # 주석 <x> 😀1',
      '',
    ]
    for (const lang of ['js', 'ts', 'py', 'c', 'css', 'sql', 'bash', 'text', '"><script>']) {
      for (const sample of samples) expect(shownText(highlightCode(sample, lang))).toBe(sample)
    }
  })

  it('marks strings, comments, numbers, keywords and calls', () => {
    expect(highlightCode("const a = foo(1, 'x') // c", 'js')).toBe(
      '<span class="md-hl-keyword">const</span> a = <span class="md-hl-function">foo</span>(<span class="md-hl-number">1</span>, <span class="md-hl-string">&#39;x&#39;</span>) <span class="md-hl-comment">// c</span>',
    )
  })

  it('takes # and // as comments only where the language has them', () => {
    expect(highlightCode('curl https://a.b # c', 'bash')).toMatch(/https:\/\/a\.b <span class="md-hl-comment"># c<\/span>$/)
    expect(highlightCode('a { color: #fff; }', 'css')).not.toContain('md-hl-comment')
  })

  it('closes every span at a line break, so each line can be wrapped on its own', () => {
    for (const line of highlightCode('/* a\n\nb */ x', 'js').split('\n')) {
      expect((line.match(/<span/g) ?? []).length).toBe((line.match(/<\/span>/g) ?? []).length)
    }
  })

  it('stays linear on delimiters that are never closed', () => {
    const size = 200_000
    const hostile = ['/*', '\\"', "'\\", '"', '@', '#', '1.', '0x', 'a ', '(', 'é1', '$'].map((s) => s.repeat(size / s.length))
    const start = performance.now()
    for (const code of hostile) highlightCode(code, 'text')
    // About 0.3 s; the quadratic versions of these take minutes.
    expect(performance.now() - start).toBeLessThan(10_000)
  })
})
