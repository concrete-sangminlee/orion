import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, (...args: unknown[]) => unknown>()

vi.mock('electron', () => ({ shell: {}, clipboard: {} }))
vi.mock('./typed-ipc', () => ({
  handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler),
  listen: () => {},
}))
vi.mock('../filesystem/watcher', () => ({ startWatching: () => {}, stopWatching: () => {}, recordKnownContent: () => {} }))

const { registerFilesystemHandlers } = await import('./filesystem')
const { setProjectPath } = await import('../workspace/project-path')
const { clearSessionFiles } = await import('../workspace/session-files')

let base: string
let projA: string
let projB: string

const readFile = (p: string) => handlers.get('fs:read-file')!({}, p) as Promise<{ content: string }>
const writeFile = (p: string, content: string) =>
  handlers.get('fs:write-file')!({}, p, content) as Promise<{ success: boolean; error?: string }>

beforeAll(async () => {
  base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orion-switch-')))
  projA = path.join(base, 'projA')
  projB = path.join(base, 'projB')
  await fs.mkdir(projA)
  await fs.mkdir(projB)
  registerFilesystemHandlers(() => null)
})

beforeEach(async () => {
  clearSessionFiles()
  await fs.writeFile(path.join(projA, 'x.ts'), 'old\n')
  await fs.writeFile(path.join(projA, 'other.ts'), 'other\n')
  await fs.rm(path.join(projA, 'swapped.ts'), { force: true })
  setProjectPath(projA)
})

afterAll(async () => {
  await fs.rm(base, { recursive: true, force: true })
})

describe('switching workspaces with tabs open', () => {
  it('still saves a tab opened from the previous folder', async () => {
    await readFile(path.join(projA, 'x.ts'))
    setProjectPath(projB)

    const result = await writeFile(path.join(projA, 'x.ts'), 'edited\n')

    expect(result).toEqual({ success: true })
    expect(await fs.readFile(path.join(projA, 'x.ts'), 'utf8')).toBe('edited\n')
  })

  it('refuses files of the previous folder that the editor never had open', async () => {
    await readFile(path.join(projA, 'x.ts'))
    setProjectPath(projB)

    const result = await writeFile(path.join(projA, 'other.ts'), 'nope\n')

    expect(result.success).toBe(false)
    expect(await fs.readFile(path.join(projA, 'other.ts'), 'utf8')).toBe('other\n')
  })

  it('refuses a remembered file that was replaced by a symlink to somewhere else', async () => {
    const target = path.join(projA, 'swapped.ts')
    await fs.writeFile(target, 'mine\n')
    await readFile(target)
    setProjectPath(projB)
    await fs.rm(target)
    await fs.symlink(path.join(projA, 'other.ts'), target)

    const result = await writeFile(target, 'nope\n')

    expect(result.success).toBe(false)
    expect(await fs.readFile(path.join(projA, 'other.ts'), 'utf8')).toBe('other\n')
  })
})
