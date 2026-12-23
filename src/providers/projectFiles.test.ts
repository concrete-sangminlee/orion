import { describe, expect, it } from 'vitest'
import type { FileNode } from '@shared/types'
import { exportsName, exportsSeparately, FileIndex, importedModules, mentions, modulesNaming, modulesRequiredFor, parseImportAliases, resolveImport } from './projectFiles'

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

  it('lists the modules a name is required from', () => {
    expect(modulesRequiredFor("const { a, helper: h } = require('./x')", 'helper')).toEqual(['./x'])
    expect(modulesRequiredFor("const { a: helper } = require('./x')", 'helper')).toEqual([])
    expect(modulesRequiredFor("const x = require('./x')\nx.helper()", 'helper')).toEqual(['./x'])
    expect(modulesRequiredFor("const x = require('./x')\ny.helper()", 'helper')).toEqual([])
    expect(modulesRequiredFor("require('./x').helper()", 'helper')).toEqual(['./x'])
  })

  it.each([
    ['export const a = 1', true],
    ['export default async function a() {}', true],
    ['export const { a = 1, b } = x', false],
    ['export const { b, a } = x', true],
    ['export const { a: c } = x', false],
    ['export { c as a }', true],
    ['export { a as c }', false],
    ['module.exports = { b, a: c }', true],
    ['module.exports = { b: a }', false],
    ['exports.a = 1', true],
    ['export const api = { a: c }', false],
  ])('%s exports a: %s', (text, expected) => {
    expect(exportsName(text, 'a')).toBe(expected)
  })

  it('matches whole identifiers, with $ part of them', () => {
    expect(mentions('a.$b()', '$b')).toBe(true)
    expect(mentions('$bc + a$b', '$b')).toBe(false)
  })

  it('looks through a file with a long string of data at once', () => {
    // Tried again from every character, this took minutes.
    const data = 'ab12'.repeat(75_000)
    expect(modulesRequiredFor(`const data = '${data}'\nconst a = require('./a')\na.b()\n`, 'b')).toEqual(['./a'])
  })

  it('sees exports away from the declaration', () => {
    expect(exportsSeparately('const a = 1\nexport { b, a as c }', 'a')).toBe(true)
    expect(exportsSeparately('const a = 1\nexport default a', 'a')).toBe(true)
    expect(exportsSeparately('export function f() { const a = 1 }', 'a')).toBe(false)
  })
})
