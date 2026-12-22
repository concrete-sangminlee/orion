import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const emitted: unknown[][] = []
vi.mock('../ipc/typed-ipc', () => ({ emit: (_target: unknown, ...args: unknown[]) => emitted.push(args) }))

const { buildFileTree, writeFileBytes } = await import('./operations')
const { recordKnownContent, startWatching, stopWatching, trackSave } = await import('./watcher')

let dir: string
const at = (name: string) => path.join(dir, name)
const posix = process.platform !== 'win32'
const failWith = (code: string) => Object.assign(new Error(code), { code })

beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orion-atomic-')))
  emitted.length = 0
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(dir, { recursive: true, force: true })
})

describe('writeFileBytes', () => {
  it('never writes into the existing file, and leaves nothing behind', async () => {
    await fs.writeFile(at('a.txt'), 'old')
    const inPlace = vi.spyOn(fs, 'writeFile')
    await writeFileBytes(at('a.txt'), Buffer.from('new'))
    expect(inPlace).not.toHaveBeenCalled()
    expect(await fs.readFile(at('a.txt'), 'utf8')).toBe('new')
    expect(await fs.readdir(dir)).toEqual(['a.txt'])
  })

  it('keeps the old text when the disk is full', async () => {
    await fs.writeFile(at('a.txt'), 'old')
    vi.spyOn(fs, 'rename').mockRejectedValue(failWith('ENOSPC'))
    await expect(writeFileBytes(at('a.txt'), Buffer.from('new'))).rejects.toThrow('ENOSPC')
    expect(await fs.readFile(at('a.txt'), 'utf8')).toBe('old')
    expect(await fs.readdir(dir)).toEqual(['a.txt'])
  })

  it('writes in place when the file cannot be replaced', async () => {
    await fs.writeFile(at('a.txt'), 'old')
    vi.spyOn(fs, 'rename').mockRejectedValue(failWith('EPERM'))
    await writeFileBytes(at('a.txt'), Buffer.from('new'))
    expect(await fs.readFile(at('a.txt'), 'utf8')).toBe('new')
    expect(await fs.readdir(dir)).toEqual(['a.txt'])
  })

  it.skipIf(!posix)('keeps the mode, a symlink, and hard links', async () => {
    await fs.writeFile(at('run.sh'), 'old')
    await fs.chmod(at('run.sh'), 0o754)
    await fs.symlink('run.sh', at('link'))
    await writeFileBytes(at('link'), Buffer.from('new'))
    expect((await fs.lstat(at('link'))).isSymbolicLink()).toBe(true)
    expect((await fs.stat(at('run.sh'))).mode & 0o777).toBe(0o754)
    expect(await fs.readFile(at('run.sh'), 'utf8')).toBe('new')

    await fs.link(at('run.sh'), at('hard'))
    await writeFileBytes(at('run.sh'), Buffer.from('both'))
    expect(await fs.readFile(at('hard'), 'utf8')).toBe('both')
  })
})

describe('the watcher and the explorer during a save', () => {
  it('see neither the temporary file nor a deletion', async () => {
    await fs.writeFile(at('a.txt'), 'old')
    recordKnownContent(at('a.txt'), 'old')
    startWatching(dir, () => null)
    await new Promise((resolve) => setTimeout(resolve, 300))
    for (const next of ['one', 'two', 'three']) {
      await trackSave(at('a.txt'), Buffer.from(next), () => writeFileBytes(at('a.txt'), Buffer.from(next)))
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
    await new Promise((resolve) => setTimeout(resolve, 900))
    stopWatching()
    const kinds = new Set(emitted.map(([channel, kind]) => `${String(channel)} ${String(kind)}`))
    expect([...kinds].filter((kind) => kind !== 'fs:change change')).toEqual([])
  })

  it('do not list a temporary file left by a crash', async () => {
    await fs.writeFile(at('.orion-save-0123456789ab.tmp'), 'x')
    expect(await buildFileTree(dir)).toEqual([])
  })
})
