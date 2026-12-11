import { describe, expect, it } from 'vitest'
import { baseNameOrRoot, filePathToFileUrl, parentPath, pathFromSegments } from './pathSegments'

describe('pathFromSegments', () => {
  it('keeps POSIX, drive and UNC roots', () => {
    expect(pathFromSegments('/home/u/a.ts', 2)).toBe('/home/u')
    expect(pathFromSegments('C:\\ws\\src\\a.ts', 1)).toBe('C:\\')
    expect(pathFromSegments('C:\\ws\\src\\a.ts', 3)).toBe('C:\\ws\\src')
    expect(pathFromSegments('\\\\srv\\share\\proj\\src\\a.ts', 4)).toBe('\\\\srv\\share\\proj\\src')
    expect(pathFromSegments('\\\\srv\\share\\proj', 1)).toBe('\\\\srv\\share\\')
  })
})

describe('parentPath', () => {
  it('stops at the root', () => {
    expect(parentPath('C:\\x')).toBe('C:\\')
    expect(parentPath('C:\\')).toBeNull()
    expect(parentPath('/a')).toBe('/')
    expect(parentPath('/')).toBeNull()
    expect(parentPath('\\\\srv\\share\\p')).toBe('\\\\srv\\share\\')
    expect(parentPath('\\\\srv\\share')).toBeNull()
  })
})

describe('baseNameOrRoot', () => {
  it('names a drive root instead of returning an empty string', () => {
    expect(baseNameOrRoot('D:\\')).toBe('D:\\')
    expect(baseNameOrRoot('C:\\ws\\proj')).toBe('proj')
    expect(baseNameOrRoot('/home/u/proj/')).toBe('proj')
  })
})

describe('filePathToFileUrl', () => {
  it('percent-encodes # ? and % so the URL names the file', () => {
    const url = filePathToFileUrl('C:\\proj\\#assets\\a%20b.png')
    expect(url).toBe('file:///C:/proj/%23assets/a%2520b.png')
    expect(new URL(url).pathname).toBe('/C:/proj/%23assets/a%2520b.png')
    expect(filePathToFileUrl('/home/u/x y?.png')).toBe('file:///home/u/x%20y%3F.png')
    expect(filePathToFileUrl('\\\\srv\\share\\a.png')).toBe('file://srv/share/a.png')
  })
})

describe('isSameOrInside', () => {
  it('matches whole segments only', async () => {
    const { isSameOrInside } = await import('./pathSegments')
    expect(isSameOrInside('C:\\ws\\src\\a', 'C:\\ws\\src')).toBe(true)
    expect(isSameOrInside('C:\\ws\\src', 'C:\\ws\\src')).toBe(true)
    expect(isSameOrInside('C:\\ws\\src-old', 'C:\\ws\\src')).toBe(false)
    expect(isSameOrInside('/w/ab', '/w/a')).toBe(false)
  })
})
