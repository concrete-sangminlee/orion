import { describe, expect, it } from 'vitest'
import { workspaceRelativePath } from './relativePath'

describe('workspaceRelativePath', () => {
  it('strips the workspace root', () => {
    expect(workspaceRelativePath('/home/u/proj', '/home/u/proj/README.md')).toBe('README.md')
    expect(workspaceRelativePath('C:\\ws\\app', 'C:\\ws\\app\\src\\x.ts')).toBe('src/x.ts')
    expect(workspaceRelativePath('/home/u/proj/', '/home/u/proj/a/b.ts')).toBe('a/b.ts')
  })

  it('keeps paths outside the root whole', () => {
    expect(workspaceRelativePath('/a/proj', '/a/project/x.ts')).toBe('/a/project/x.ts')
    expect(workspaceRelativePath(null, '/a/x.ts')).toBe('/a/x.ts')
  })
})
