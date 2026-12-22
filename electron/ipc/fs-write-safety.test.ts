/** What fs:* handlers do to files on disk: conflicts, failed saves, trash, and folder switches. */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
const emitted: unknown[][] = []
const trashItem = vi.hoisted(() => vi.fn())

vi.mock('electron', () => ({ shell: { trashItem }, clipboard: {} }))
vi.mock('./typed-ipc', () => ({
  handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler),
  listen: () => {},
  emit: (_target: unknown, ...args: unknown[]) => emitted.push(args),
}))
const treeGate = vi.hoisted(() => ({ slow: null as string | null, open: () => {} }))
vi.mock('../filesystem/operations', async (original) => {
  const actual = await original<typeof import('../filesystem/operations')>()
  return {
    ...actual,
    buildFileTree: async (dir: string) => {
      if (dir === treeGate.slow) await new Promise<void>((resolve) => { treeGate.open = resolve })
      return actual.buildFileTree(dir)
    },
  }
})

const { registerFilesystemHandlers } = await import('./filesystem')
const { getProjectPath, setProjectPath } = await import('../workspace/project-path')
const { grantWorkspaceRoot } = await import('../workspace/granted-roots')
const { clearSessionFiles } = await import('../workspace/session-files')

let base: string
let root: string
const at = (...parts: string[]) => path.join(root, ...parts)
type Result = { success: boolean; error?: string; conflict?: boolean; trashFailed?: boolean }
const call = <T = Result>(channel: string, ...args: unknown[]) => handlers.get(channel)!({ sender: {} }, ...args) as Promise<T>
const text = (file: string) => fs.readFile(file, 'utf8')

beforeAll(async () => {
  base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orion-safety-')))
  registerFilesystemHandlers(() => null)
})
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(base, 'w-'))
  setProjectPath(root)
  clearSessionFiles()
  emitted.length = 0
  trashItem.mockReset()
})
afterAll(() => fs.rm(base, { recursive: true, force: true }))

describe('saving over a file that changed on disk', () => {
  it('writes nothing and reports the conflict, then saves once the user agreed', async () => {
    await fs.writeFile(at('a.ts'), 'one')
    await call('fs:read-file', at('a.ts'))
    await fs.writeFile(at('a.ts'), 'theirs')

    expect(await call('fs:write-file', at('a.ts'), 'mine')).toMatchObject({ success: false, conflict: true })
    expect(await text(at('a.ts'))).toBe('theirs')

    expect(await call('fs:write-file', at('a.ts'), 'mine', undefined, true)).toEqual({ success: true })
    expect(await text(at('a.ts'))).toBe('mine')
  })

  it('does not take its own saves for conflicts, UTF-16 included', async () => {
    await fs.writeFile(at('u.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('a', 'utf16le')]))
    await call('fs:read-file', at('u.txt'))
    for (const next of ['b', 'c', 'd']) expect(await call('fs:write-file', at('u.txt'), next)).toEqual({ success: true })
    expect([...await fs.readFile(at('u.txt'))]).toEqual([0xff, 0xfe, 0x64, 0x00])
  })

  it('keeps the known content through create, rename, and delete-and-recreate', async () => {
    await call('fs:create-file', at('n.ts'))
    expect(await call('fs:write-file', at('n.ts'), 'x')).toEqual({ success: true })
    await call('fs:rename', at('n.ts'), at('m.ts'))
    expect(await call('fs:write-file', at('m.ts'), 'y')).toEqual({ success: true })
    await call('fs:delete', at('m.ts'))
    await fs.writeFile(at('m.ts'), 'restored by git')
    expect(await call('fs:write-file', at('m.ts'), 'z')).toEqual({ success: true })
  })

  it('recreates a deleted file, and accepts one that already holds the text', async () => {
    await fs.writeFile(at('a.ts'), 'one')
    await call('fs:read-file', at('a.ts'))
    await fs.writeFile(at('a.ts'), 'two')
    expect(await call('fs:write-file', at('a.ts'), 'two')).toEqual({ success: true })
    await fs.rm(at('a.ts'))
    expect(await call('fs:write-file', at('a.ts'), 'three')).toEqual({ success: true })
  })

  it('tells the tab when something else reads the changed file first', async () => {
    await fs.writeFile(at('a.ts'), 'one')
    await call('fs:read-file', at('a.ts'))
    expect(emitted).toEqual([])
    await fs.writeFile(at('a.ts'), 'theirs')
    await call('fs:read-file', at('a.ts'))
    expect(emitted).toEqual([['fs:external-change', { path: at('a.ts').replace(/\\/g, '/'), type: 'change' }]])
  })

  it('a failed save is not a conflict the next time', async () => {
    await fs.writeFile(at('a.ts'), 'one')
    await call('fs:read-file', at('a.ts'))
    const realpath = vi.spyOn(fs, 'realpath')
    const writeFile = vi.spyOn(fs, 'writeFile').mockRejectedValueOnce(Object.assign(new Error('EACCES'), { code: 'EACCES' }))
    const access = vi.spyOn(fs, 'access').mockRejectedValueOnce(new Error('EACCES'))
    expect(await call('fs:write-file', at('a.ts'), 'mine')).toEqual({ success: false, error: 'EACCES' })
    for (const spy of [realpath, writeFile, access]) spy.mockRestore()
    expect(await call('fs:write-file', at('a.ts'), 'mine')).toEqual({ success: true })
  })
})

describe('tabs of a workspace opened through a symlink', () => {
  it.skipIf(process.platform === 'win32')('stay savable after another folder is opened, in their encoding, with conflicts seen', async () => {
    await fs.mkdir(at('real'))
    await fs.mkdir(at('other'))
    await fs.symlink(at('real'), at('link'))
    await fs.writeFile(at('real', 'u.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('a', 'utf16le')]))
    setProjectPath(at('link'))
    await call('fs:read-file', at('link', 'u.txt'))
    setProjectPath(at('other'))

    expect(await call('fs:write-file', at('link', 'u.txt'), 'b')).toEqual({ success: true })
    expect([...await fs.readFile(at('real', 'u.txt'))]).toEqual([0xff, 0xfe, 0x62, 0x00])
    await fs.writeFile(at('real', 'u.txt'), 'theirs')
    expect(await call('fs:write-file', at('link', 'u.txt'), 'c')).toMatchObject({ conflict: true })
  })
})

describe('fs:trash', () => {
  it('leaves the item alone when it cannot be moved to the trash', async () => {
    trashItem.mockRejectedValue(new Error('no trash here'))
    await fs.mkdir(at('dir'))
    await fs.writeFile(at('dir', 'keep.ts'), 'keep')
    expect(await call('fs:trash', at('dir'))).toEqual({ success: false, trashFailed: true, error: 'no trash here' })
    expect(await text(at('dir', 'keep.ts'))).toBe('keep')
  })

  it('does not offer permanent deletion of an item that is not there', async () => {
    const result = await call('fs:trash', at('gone.ts'))
    expect(result.success).toBe(false)
    expect(result.trashFailed).toBeUndefined()
  })
})

describe('fs:open-workspace', () => {
  it('a folder that lists slowly does not replace one opened after it', async () => {
    await fs.mkdir(at('slow'))
    await fs.mkdir(at('fast'))
    grantWorkspaceRoot(at('slow'))
    grantWorkspaceRoot(at('fast'))
    treeGate.slow = at('slow')
    const slow = call('fs:open-workspace', at('slow'))
    expect(await call('fs:open-workspace', at('fast'))).toEqual([])
    treeGate.open()
    expect(await slow).toBeNull()
    expect(getProjectPath()).toBe(at('fast'))
    treeGate.slow = null
  })
})
