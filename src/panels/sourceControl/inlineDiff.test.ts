import { describe, expect, it } from 'vitest'
import { MAX_DIFF_LINE_LENGTH, MAX_DIFF_LINES, parseInlineDiff } from './inlineDiff'

const header = (name: string) => `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -1 +1 @@\n`
const added = (count: number) => Array.from({ length: count }, (_, i) => `+${i}`).join('\n')

describe('parseInlineDiff', () => {
  it('counts the hidden lines with and without a final newline', () => {
    const exact = header('a') + added(MAX_DIFF_LINES - 4)
    expect(parseInlineDiff(exact).hiddenLines).toBe(0)
    expect(parseInlineDiff(exact + '\n').hiddenLines).toBe(0)
    expect(parseInlineDiff(exact + '\n+x').hiddenLines).toBe(1)
    expect(parseInlineDiff(exact + '\n+x\n+y\n').hiddenLines).toBe(2)
  })

  it('cuts very long lines: a minified file is a single line', () => {
    const { hunks } = parseInlineDiff(header('a') + '+' + 'x'.repeat(1_000_000))
    expect(hunks[0].lines[1].length).toBeLessThan(MAX_DIFF_LINE_LENGTH + 50)
    expect(hunks[0].lines[1]).toContain('(line cut)')
  })

  it('names the file in its hunk header when the next file is past the cut', () => {
    const { hunks } = parseInlineDiff(`${header('dir/a')}${added(MAX_DIFF_LINES)}\n${header('dir/b')}+x`)
    expect(hunks.map((h) => h.header)).toEqual(['dir/a @@ -1 +1 @@'])
  })
})
