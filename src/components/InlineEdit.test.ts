import { describe, expect, it } from 'vitest'
import { computeInlineDiff } from './InlineEdit'

describe('computeInlineDiff', () => {
  it('treats CRLF original lines as equal to the same LF lines in the reply', () => {
    const diff = computeInlineDiff('const a = 1\r\nconst b = 2\r\nconst c = 3', 'const a = 1\nconst b = 20\nconst c = 3\n')
    expect(diff.filter((l) => l.type === 'unchanged').map((l) => l.content)).toEqual(['const a = 1', 'const c = 3'])
    expect(diff.filter((l) => l.type !== 'unchanged')).toEqual([
      { type: 'removed', content: 'const b = 2' },
      { type: 'added', content: 'const b = 20' },
      { type: 'added', content: '' },
    ])
  })
})
