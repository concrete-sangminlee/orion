import { expect, it } from 'vitest'
import { sameText } from './sameText'

it('ignores the kind of line break and nothing else', () => {
  expect(sameText('a\r\nb\n', 'a\nb\r\n')).toBe(true)
  expect(sameText('a\rb', 'a\nb')).toBe(true)
  expect(sameText('a\nb', 'a\nb ')).toBe(false)
  expect(sameText('a\r\n\r\nb', 'a\nb')).toBe(false)
})
