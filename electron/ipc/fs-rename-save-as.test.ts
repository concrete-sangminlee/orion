import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
const moveKnownContent = vi.fn(async () => {})

vi.mock('electron', () => ({ shell: {}, clipboard: {} }))
vi.mock('./typed-ipc', () => ({
  handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler),
  listen: () => {},
  emit: () => {},
}))
vi.mock('../filesystem/watcher', () => ({
  startWatching: () => {},
  stopWatching: () => {},
  recordKnownContent: () => {},
  moveKnownContent,
}))

const { registerFilesystemHandlers } = await import('./filesystem')
const { registerFileOperationHandlers } = await import('./file-operations')
const { setProjectPath } = await import('../workspace/project-path')

let root: string
const at = (...parts: string[]) => path.join(root, ...parts)
const call = <T>(channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args) as Promise<T>

beforeAll(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orion-rename-')))
  registerFilesystemHandlers(() => null)
  registerFileOperationHandlers(() => null)
})

beforeEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
  await fs.mkdir(root)
  setProjectPath(root)
  moveKnownContent.mockClear()
})

afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

describe('renames and moves carry the watcher’s known content along', () => {
  it.each(['fs:rename', 'file:rename', 'file:move'])('%s', async (channel) => {
    await fs.mkdir(at('src'))
    await fs.writeFile(at('src', 'a.ts'), 'A')
    const result = await call<{ success: boolean }>(channel, at('src'), at('lib'))
    expect(result.success).toBe(true)
    expect(moveKnownContent).toHaveBeenCalledWith(at('src'), at('lib'))
  })

  it('fs:rename returns the language of the new name', async () => {
    await fs.writeFile(at('notes.txt'), 'x')
    expect(await call('fs:rename', at('notes.txt'), at('notes.md'))).toEqual({ success: true, language: 'markdown' })
  })
})

describe('Save As keeps the encoding', () => {
  it('writes the new file in the encoding of the buffer’s own file', async () => {
    await fs.writeFile(at('legacy.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('a', 'utf16le')]))
    await call('fs:read-file', at('legacy.txt'))
    expect(await call('fs:write-file', at('copy.txt'), 'b', at('legacy.txt'))).toEqual({ success: true })
    expect([...await fs.readFile(at('copy.txt'))]).toEqual([0xff, 0xfe, 0x62, 0x00])
  })

  it('ignores an encoding source outside what the editor may read', async () => {
    expect(await call('fs:write-file', at('fresh.txt'), 'b', '/etc/passwd')).toEqual({ success: true })
    expect(await fs.readFile(at('fresh.txt'), 'utf8')).toBe('b')
  })
})
