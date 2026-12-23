import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const listeners = new Map<string, (filePath: string) => void>()
const emitted: unknown[][] = []

vi.mock('chokidar', () => {
  const watcher = {
    on(event: string, listener: (filePath: string) => void) {
      listeners.set(event, listener)
      return watcher
    },
    close: async () => {},
  }
  return { default: { watch: () => watcher } }
})
vi.mock('../ipc/typed-ipc', () => ({ emit: (...args: unknown[]) => emitted.push(args) }))

const { moveKnownContent, recordKnownContent, startWatching, stopWatching, trackSave } = await import('./watcher')

let dir: string
const at = (...parts: string[]) => path.join(dir, ...parts)
const externalChanges = () => emitted.filter((args) => args[1] === 'fs:external-change').map((args) => args[2])
const settle = () => new Promise((resolve) => setTimeout(resolve, 700))

beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orion-watch-')))
  emitted.length = 0
  startWatching(dir, () => null)
})

afterEach(async () => {
  stopWatching()
  await fs.rm(dir, { recursive: true, force: true })
})

describe('renaming a folder with files the editor knows', () => {
  it('does not report the files at their new location as external changes', async () => {
    await fs.mkdir(at('src'))
    await fs.writeFile(at('src', 'a.ts'), 'saved by the editor')
    recordKnownContent(at('src', 'a.ts'), Buffer.from('saved by the editor'))

    await fs.rename(at('src'), at('lib'))
    await moveKnownContent(at('src'), at('lib'))
    listeners.get('unlink')!(at('src', 'a.ts'))
    listeners.get('add')!(at('lib', 'a.ts'))
    await settle()

    expect(externalChanges()).toEqual([{ path: at('src', 'a.ts').replace(/\\/g, '/'), type: 'delete' }])
  })

  it('still reports a file that had changed on disk before the rename', async () => {
    await fs.writeFile(at('a.ts'), 'saved by the editor')
    recordKnownContent(at('a.ts'), Buffer.from('saved by the editor'))
    await fs.writeFile(at('a.ts'), 'edited elsewhere')

    await fs.rename(at('a.ts'), at('b.ts'))
    await moveKnownContent(at('a.ts'), at('b.ts'))
    listeners.get('add')!(at('b.ts'))
    await settle()

    expect(externalChanges()).toEqual([{ path: at('b.ts').replace(/\\/g, '/'), type: 'add' }])
  })
})

describe('a changed file', () => {
  it('is reported without being read when the editor does not know it', async () => {
    await fs.writeFile(at('server.log'), 'a line')
    const readFile = vi.spyOn(fs, 'readFile')
    try {
      listeners.get('change')!(at('server.log'))
      await settle()
      expect(readFile).not.toHaveBeenCalled()
    } finally {
      readFile.mockRestore()
    }
    expect(externalChanges()).toEqual([{ path: at('server.log').replace(/\\/g, '/'), type: 'change' }])
  })

  it('is still told apart by content when the editor knows it', async () => {
    await fs.writeFile(at('a.ts'), 'saved')
    recordKnownContent(at('a.ts'), 'saved')
    listeners.get('change')!(at('a.ts'))
    await settle()
    expect(externalChanges()).toEqual([])

    await fs.writeFile(at('a.ts'), 'edited elsewhere')
    listeners.get('change')!(at('a.ts'))
    await settle()
    expect(externalChanges()).toHaveLength(1)
  })

  it('is not reported while its first save is still being written', async () => {
    let finish = () => {}
    const saving = trackSave(at('new.ts'), Buffer.from('all of it'), async () => {
      await fs.writeFile(at('new.ts'), 'all')
      await new Promise<void>((resolve) => { finish = resolve })
      await fs.writeFile(at('new.ts'), 'all of it')
    })
    listeners.get('add')!(at('new.ts'))
    await settle()
    expect(externalChanges()).toEqual([])
    finish()
    await saving
    await settle()
    expect(externalChanges()).toEqual([])
  })
})
