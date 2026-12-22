import { beforeEach, describe, expect, it } from 'vitest'
import { activeFileExcerpt, buildSystemPrompt, getCurrentContext } from './codeContext'
import { useEditorStore } from '@/store/editor'

const open = (content: string) => useEditorStore.setState({
  openFiles: [{ path: '/w/a.ts', name: 'a.ts', content, language: 'typescript', isModified: false, aiModified: false }],
  activeFilePath: '/w/a.ts',
})
const prompt = (place?: Parameters<typeof getCurrentContext>[0]) => buildSystemPrompt(getCurrentContext(place))

describe('buildSystemPrompt', () => {
  beforeEach(() => open(''))

  it('includes the body of the active file, not only its signatures', () => {
    open('function total(items) {\n  return items.length - 1 // off by one\n}\n')
    expect(prompt()).toContain('return items.length - 1 // off by one')
  })

  it('includes the selection and a cursor on the first line', () => {
    open('const a = 1\nconst b = 2\n')
    const text = prompt({ selectionText: 'const a = 1', cursorLine: 0 })
    expect(text).toContain('Current selection:\n```typescript\nconst a = 1\n```')
    expect(text).toContain('cursor is on line 1.')
  })

  it('sends a long file around the cursor and says it is a part', () => {
    const lines = Array.from({ length: 5000 }, (_, i) => `const value${i} = ${i}`)
    open(lines.join('\n'))
    const text = prompt({ cursorLine: 4000 })
    expect(text).toContain('const value4000 = 4000')
    expect(text).toMatch(/Part of the current file \(lines \d+-\d+ of 5000/)
  })
})

describe('activeFileExcerpt', () => {
  it('uses the whole budget next to either end of the file', () => {
    const lines = Array.from({ length: 100 }, () => 'x'.repeat(39))
    for (const cursor of [0, 50, 99]) {
      const { text } = activeFileExcerpt(lines.join('\n'), cursor, 100)
      expect(text.length).toBeGreaterThan(350)
      expect(text.length).toBeLessThanOrEqual(400)
    }
  })

  it('does not cut an identifier in one enormous line', () => {
    const line = `${'x'.repeat(388)} 900101-1234567 ${'x'.repeat(400)}`
    expect(activeFileExcerpt(line, 0, 100).text).toBe(`${'x'.repeat(388)} `)
  })

  it('stays within the budget for one enormous line', () => {
    expect(activeFileExcerpt('x'.repeat(10_000), 0, 100).text).toHaveLength(400)
  })
})
