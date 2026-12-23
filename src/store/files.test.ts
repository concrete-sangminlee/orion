import { beforeEach, describe, expect, it } from 'vitest'
import type { FileNode } from '@shared/types'
import { useFileStore } from './files'

const file = (path: string): FileNode => ({ name: path.split('/').pop()!, path, type: 'file' })
const dir = (path: string, ...children: FileNode[]): FileNode => ({ ...file(path), type: 'directory', children })

const make = () => [
  dir('/w/lib', dir('/w/lib/deep', file('/w/lib/deep/x.ts')), file('/w/lib/a.ts')),
  dir('/w/src', file('/w/src/b.ts'), file('/w/src/c.ts')),
  file('/w/notes.txt'),
]

/** Sets `next` and returns the trees before and after. */
function refresh(next: FileNode[]) {
  const before = useFileStore.getState().fileTree
  useFileStore.getState().setFileTree(next)
  return { before, after: useFileStore.getState().fileTree }
}

describe('setFileTree', () => {
  beforeEach(() => useFileStore.setState({ fileTree: make() }))

  it('keeps the tree when nothing changed', () => {
    const { before, after } = refresh(make())
    expect(after).toBe(before)
  })

  it('keeps the unchanged nodes around an added file', () => {
    const next = make()
    next[1].children!.splice(1, 0, file('/w/src/bb.ts'))
    const { before, after } = refresh(next)
    expect(after).toEqual(next)
    expect(after[0]).toBe(before[0])
    expect(after[1]).not.toBe(before[1])
    expect(after[1].children![0]).toBe(before[1].children![0])
    expect(after[1].children![2]).toBe(before[1].children![1])
    expect(after[2]).toBe(before[2])
  })

  it.each<[string, (tree: FileNode[]) => void]>([
    ['a removed file', (tree) => { tree[1].children!.pop() }],
    ['a removed file deep down', (tree) => { tree[0].children![0].children = [] }],
    ['another order', (tree) => { tree[1].children!.reverse() }],
    ['a new git status', (tree) => { tree[0].children![0].children![0].gitStatus = 'modified' }],
    ['a file that became a folder', (tree) => { tree[2] = dir('/w/notes.txt') }],
    ['a folder that lost its listing', (tree) => { delete tree[1].children }],
    ['a name in another case', (tree) => { tree[2].name = 'Notes.txt' }],
    ['another folder', (tree) => { tree.splice(0, 3, file('/other/a.ts')) }],
  ])('takes over %s, without changing the old tree', (_, change) => {
    const next = make()
    change(next)
    const { before, after } = refresh(next)
    expect(after).toStrictEqual(next)
    expect(before).toStrictEqual(make())
  })
})
