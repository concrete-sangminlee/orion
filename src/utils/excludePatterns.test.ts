import { describe, expect, it } from 'vitest'
import type { FileNode } from '@shared/types'
import { compileExcludePattern, compileExcludePatterns, filterTreeByExcludes } from './excludePatterns'

const dir = (name: string, ...children: FileNode[]): FileNode => ({ name, path: `C:\\w\\${name}`, type: 'directory', children })
const file = (name: string): FileNode => ({ name, path: `C:\\w\\${name}`, type: 'file' })
const paths = (nodes: FileNode[], parent = ''): string[] =>
  nodes.flatMap((n) => [parent + n.name, ...paths(n.children ?? [], `${parent}${n.name}/`)])
const tree = [
  dir('src', dir('gen', file('a.ts')), dir('lib', dir('gen', file('b.ts')), file('b.LOG'))),
  dir('dist', file('x.js')),
  dir('packages', dir('one', dir('dist', file('y.js')))),
  file('debug.log'),
]
const left = (...patterns: string[]) => paths(filterTreeByExcludes(tree, compileExcludePatterns(patterns)))

describe('explorer exclude patterns', () => {
  it('without a slash, match a name anywhere', () => {
    expect(left('gen', 'dist', '*.log')).toEqual(['src', 'src/lib', 'packages', 'packages/one'])
    expect(left('dist/')).toEqual(left('dist'))
    // A plain name is compared as written.
    expect(left('Dist')).toEqual(left())
  })

  it('with a slash, match the path from the workspace folder', () => {
    expect(left('src/gen')).not.toContain('src/gen')
    expect(left('src/gen')).toContain('src/lib/gen')
    expect(left('src\\gen')).toEqual(left('src/gen'))
    expect(left('./src/gen')).toEqual(left('src/gen'))
    expect(left('/dist')).toEqual(expect.arrayContaining(['packages/one/dist']))
    expect(left('/dist')).not.toContain('dist')
    // `*` stays within one folder.
    expect(left('src/*.ts')).toEqual(left())
  })

  it('** spans any number of folders, none included', () => {
    expect(left('**/dist')).toEqual(left('dist'))
    expect(left('src/**/gen')).toEqual(left('gen'))
    expect(left('src/**')).toEqual(['src', 'dist', 'dist/x.js', 'packages', 'packages/one', 'packages/one/dist', 'packages/one/dist/y.js', 'debug.log'])
  })

  it('never throws, and takes RegExp characters literally', () => {
    for (const pattern of ['*(', '[', '*[', 'a/(', '*[z-a]', '\\', '/', '', '  ', '**', '*{', '+*', '(?<']) {
      expect(() => compileExcludePattern(pattern)).not.toThrow()
    }
    expect(compileExcludePattern('*(1).txt')!.regExp.test('copy1.txt')).toBe(false)
    expect(compileExcludePattern('*(1).txt')!.regExp.test('copy(1).txt')).toBe(true)
    expect(compileExcludePattern('/')).toBeNull()
    // Worked by accident of the old translation, and is standard: keep it.
    expect(compileExcludePattern('*.[oa]')!.regExp.test('main.o')).toBe(true)
    expect(compileExcludePattern('*.[!oa]')!.regExp.test('main.o')).toBe(false)
  })
})
