import { describe, expect, it } from 'vitest'
import type { FileNode } from '@shared/types'
import { exportsSeparately, FileIndex, importedModules, mentions, modulesNaming, parseImportAliases, resolveImport } from './projectFiles'

const index = (...paths: string[]) => new FileIndex(paths.map((path): FileNode => ({ path, name: path.split(/[\\/]/).pop()!, type: 'file' })))

describe('FileIndex', () => {
  it('leaves out installed and generated folders', () => {
    const dir = (name: string, child: string): FileNode => ({ name, path: `/w/${name}`, type: 'directory', children: [{ name: child, path: `/w/${name}/${child}`, type: 'file' }] })
    expect(new FileIndex([dir('src', 'a.ts'), dir('dist', 'a.js'), dir('node_modules', 'b.js'), dir('.cache', 'c.js')]).paths()).toEqual(['/w/src/a.ts'])
  })
})

describe('resolveImport', () => {
  it('finds files as TypeScript does', () => {
    const files = index('/w/a.ts', '/w/lib/index.tsx', '/w/types.d.ts', '/w/old.js')
    const from = '/w/lib/x.ts'
    expect(resolveImport(files, '../a', from, null)).toBe('/w/a.ts')
    expect(resolveImport(files, '../a.js', from, null)).toBe('/w/a.ts')
    expect(resolveImport(files, '.', from, null)).toBe('/w/lib/index.tsx')
    expect(resolveImport(files, '../types', from, null)).toBe('/w/types.d.ts')
    expect(resolveImport(files, '../old.js', from, null)).toBe('/w/old.js')
    expect(resolveImport(files, 'react', from, null)).toBeUndefined()
  })

  it('finds them with Windows paths, whatever their case', () => {
    expect(resolveImport(index('C:\\w\\src\\A.ts'), './a', 'c:\\w\\src\\b.ts', null)).toBe('C:\\w\\src\\A.ts')
  })

  it('follows tsconfig paths and baseUrl', () => {
    const files = index('/w/src/a.ts', '/w/src/config.ts')
    const aliases = parseImportAliases('{ "compilerOptions": { "baseUrl": "./src", "paths": { "@/*": ["*"], "cfg": ["config.ts"], }, } }', '/w')
    expect(aliases).toEqual({ '@/*': ['/w/src/*'], cfg: ['/w/src/config.ts'], '*': ['/w/src/*'] })
    for (const [spec, found] of [['@/a', '/w/src/a.ts'], ['cfg', '/w/src/config.ts'], ['a', '/w/src/a.ts'], ['other', undefined]] as const) {
      expect(resolveImport(files, spec, '/w/x.ts', aliases)).toBe(found)
    }
    expect(parseImportAliases('{}', '/w')).toBeNull()
    expect(parseImportAliases('{ broken', '/w')).toBeNull()
  })
})

describe('reading source text', () => {
  it('lists imported modules, and those a name is imported from', () => {
    const text = "import a from 'a'\nimport './b'\nexport * from \"c\"\nconst d = require('d')\nimport('e')\nimport x, {\n  type helper as h,\n} from 'f'"
    expect(importedModules(text)).toEqual(['a', './b', 'c', 'd', 'e', 'f'])
    expect(modulesNaming(text, 'helper')).toEqual(['f'])
    expect(modulesNaming(text, 'help')).toEqual([])
  })

  it('matches whole identifiers, with $ part of them', () => {
    expect(mentions('a.$b()', '$b')).toBe(true)
    expect(mentions('$bc + a$b', '$b')).toBe(false)
  })

  it('sees exports away from the declaration', () => {
    expect(exportsSeparately('const a = 1\nexport { b, a as c }', 'a')).toBe(true)
    expect(exportsSeparately('const a = 1\nexport default a', 'a')).toBe(true)
    expect(exportsSeparately('export function f() { const a = 1 }', 'a')).toBe(false)
  })
})
