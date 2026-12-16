import { describe, expect, it } from 'vitest'
import { isSafeRevealPath } from './path-safety'

describe('isSafeRevealPath', () => {
  // showItemInFolder only opens the file manager — it does not execute the
  // target. So this validator only needs to block NUL injection and bogus
  // input; extension filtering is not required.
  it('allows ordinary paths regardless of extension', () => {
    expect(isSafeRevealPath('C:/tmp/payload.exe')).toBe(true)
    expect(isSafeRevealPath('/home/user/photo.png')).toBe(true)
    expect(isSafeRevealPath('script.bat')).toBe(true)
  })

  it('rejects non-string input', () => {
    expect(isSafeRevealPath(null)).toBe(false)
    expect(isSafeRevealPath(undefined)).toBe(false)
    expect(isSafeRevealPath(123)).toBe(false)
  })

  it('rejects empty and whitespace-only strings', () => {
    expect(isSafeRevealPath('')).toBe(false)
    expect(isSafeRevealPath('   ')).toBe(false)
  })

  it('rejects paths with NUL or control characters', () => {
    expect(isSafeRevealPath('foo\x00.txt')).toBe(false)
    expect(isSafeRevealPath('foo\x07.txt')).toBe(false)
    expect(isSafeRevealPath('foo\x1b.txt')).toBe(false)
  })
})
