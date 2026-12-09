import { describe, expect, it } from 'vitest'
import { parseJsonc } from './jsonc'

describe('parseJsonc', () => {
  it('reads a VS Code snippet file with its comment header', () => {
    const text = `{
  // Place your snippets for python here. Each snippet is defined under a snippet name
  /* block
     comment */
  "Print": {
    "prefix": "pr",
    "body": ["print('// not a comment', \\"/* nor this */\\")"],
  },
}`
    expect(parseJsonc(text)).toEqual({ Print: { prefix: 'pr', body: [`print('// not a comment', "/* nor this */")`] } })
  })

  it('still rejects invalid JSON', () => {
    expect(() => parseJsonc('{ nope }')).toThrow()
  })
})
