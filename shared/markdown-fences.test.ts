import { describe, expect, it } from 'vitest'
import { fenced, fencedBlocks } from './markdown-fences'

const codes = (text: string) => fencedBlocks(text).map((b) => b.code)

describe('fencedBlocks', () => {
  it('reads blocks whatever their info string, and never the prose between them', () => {
    const text = '```c++\nint a;\n```\nThen run:\n```bash \nmake\n```\n``` ts title="x"\nlet b\n```'
    expect(fencedBlocks(text).map((b) => [b.language, b.code])).toEqual([['c++', 'int a;'], ['bash', 'make'], ['ts', 'let b']])
  })

  it('keeps a shorter fence inside a longer one', () => {
    expect(codes('````md\n# Doc\n```sh\nls\n```\n````')).toEqual(['# Doc\n```sh\nls\n```'])
  })

  it('does not close on a line that only starts with a fence', () => {
    expect(codes('```js\nconst s = `\n```not a fence\n`\n```')).toEqual(['const s = `\n```not a fence\n`'])
  })

  it('marks a block the text ends inside of', () => {
    expect(fencedBlocks('```ts\nconst a')).toMatchObject([{ code: 'const a', closed: false }])
  })

  it('takes a list item\'s indentation off the code, not the code\'s own', () => {
    expect(codes('1. do\n   ```py\n   def f():\n       pass\n   ```')).toEqual(['def f():\n    pass'])
  })

  it('does not take inline code on one line for a fence', () => {
    expect(codes('```npm i``` then\nprose')).toEqual([])
  })
})

it('fenced() survives fences in the quoted text', () => {
  const text = 'a\n````\nb\n````'
  expect(codes(fenced(text, 'md'))).toEqual([text])
})
