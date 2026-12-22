import { execFileSync } from 'child_process'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const emitted: unknown[][] = []
vi.mock('../ipc/typed-ipc', () => ({ emit: (_target: unknown, ...args: unknown[]) => emitted.push(args) }))

const { buildFileTree, writeFileBytes } = await import('./operations')
const { readSettled, recordKnownContent, startWatching, stopWatching, takeUnseenChange, trackSave } = await import('./watcher')

let dir: string
const at = (name: string) => path.join(dir, name)
const posix = process.platform !== 'win32'
const isSpare = (file: unknown) => path.basename(String(file)).startsWith('.orion-save-')
type Handle = fs.FileHandle

/** Let `change` alter each file handle that opening a file (or its temporary copy) gives. */
function onOpen(change: (file: string, handle: Handle) => void) {
  const open = fs.open
  vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
    const handle = await open(...args)
    change(String(args[0]), handle)
    return handle
  })
}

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
  it.each(['new', 'a longer text', '', 'x'])('leaves exactly %j, and nothing beside it', async (next) => {
    await fs.writeFile(at('a.txt'), 'old text')
    await writeFileBytes(at('a.txt'), Buffer.from(next))
    expect(await fs.readFile(at('a.txt'), 'utf8')).toBe(next)
    expect(await fs.readdir(dir)).toEqual(['a.txt'])
  })

  it('stays the same file, as whatever has it open can tell', async () => {
    await fs.writeFile(at('a.txt'), 'old')
    const before = await fs.stat(at('a.txt'), { bigint: true })
    const reader = await fs.open(at('a.txt'), 'r')
    try {
      await writeFileBytes(at('a.txt'), Buffer.from('new'))
      expect((await fs.stat(at('a.txt'), { bigint: true })).ino).toBe(before.ino)
      expect((await reader.readFile()).toString()).toBe('new')
    } finally {
      await reader.close()
    }
  })

  it('keeps extended attributes and the access list', async (context) => {
    await fs.writeFile(at('a.txt'), 'old')
    // POSIX ACL: user 1234 rw, owning group r, mask rw.
    const python = (code: string) => execFileSync('python3', ['-c', code, at('a.txt')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    try {
      python([
        'import os, struct, sys',
        "acl = struct.pack('<I', 2) + b''.join(struct.pack('<HHI', *e) for e in [(1,6,0xffffffff),(2,6,1234),(4,4,0xffffffff),(16,6,0xffffffff),(32,0,0xffffffff)])",
        "os.setxattr(sys.argv[1], 'user.tag', b'v')",
        "os.setxattr(sys.argv[1], 'system.posix_acl_access', acl)",
      ].join('\n'))
    } catch {
      return context.skip() // Linux with Python and a file system that has both.
    }
    const attributes = () => python('import os, sys; print([(n, os.getxattr(sys.argv[1], n)) for n in sorted(os.listxattr(sys.argv[1]))])')
    const before = attributes()
    await writeFileBytes(at('a.txt'), Buffer.from('new'))
    expect(attributes()).toBe(before)
    expect(before).toContain('user.tag')
  })

  it('has all of the new text on disk, readable by the owner only, before it touches the file', async () => {
    await fs.writeFile(at('a.txt'), 'old')
    const seen: string[] = []
    onOpen((file, handle) => {
      const write = handle.write.bind(handle) as (...args: unknown[]) => Promise<unknown>
      handle.write = (async (...args: unknown[]) => {
        if (file === at('a.txt')) {
          const spare = (await fs.readdir(dir)).find(isSpare)!
          seen.push(await fs.readFile(at(spare), 'utf8'))
          if (posix) expect((await fs.stat(at(spare))).mode & 0o077).toBe(0)
        }
        return write(...args)
      }) as Handle['write']
    })
    await writeFileBytes(at('a.txt'), Buffer.from('new text'))
    expect(new Set(seen)).toEqual(new Set(['new text']))
  })

  it('keeps the old text when the disk is full', async () => {
    await fs.writeFile(at('a.txt'), 'old')
    const opened: string[] = []
    onOpen((file, handle) => {
      opened.push(file)
      handle.write = () => Promise.reject(failWith('ENOSPC'))
    })
    await expect(writeFileBytes(at('a.txt'), Buffer.from('new'))).rejects.toThrow('ENOSPC')
    // Found out from the temporary file alone.
    expect(opened).not.toContain(at('a.txt'))
    expect(await fs.readFile(at('a.txt'), 'utf8')).toBe('old')
    expect(await fs.readdir(dir)).toEqual(['a.txt'])
  })

  it.each(['new', 'a longer text than the old one'])('puts the old text back when writing %j fails halfway', async (next) => {
    await fs.writeFile(at('a.txt'), 'old text')
    onOpen((file, handle) => {
      if (file !== at('a.txt')) return
      const sync = handle.sync.bind(handle)
      // Reported only when flushed, with the new text already written.
      handle.sync = async () => {
        handle.sync = sync
        throw failWith('EIO')
      }
    })
    await expect(writeFileBytes(at('a.txt'), Buffer.from(next))).rejects.toThrow(/^EIO$/)
    expect(await fs.readFile(at('a.txt'), 'utf8')).toBe('old text')
    expect(await fs.readdir(dir)).toEqual(['a.txt'])
  })

  it('keeps the new text beside a file it could neither finish nor restore, and says where', async () => {
    await fs.writeFile(at('a.txt'), 'old text')
    onOpen((file, handle) => {
      if (file !== at('a.txt')) return
      const write = handle.write.bind(handle) as (...args: unknown[]) => Promise<unknown>
      handle.write = (async (buffer: Buffer, offset: number) => {
        if (offset > 0) throw failWith('EIO')
        await write(buffer, 0, 1, 0)
        // Nothing more goes through, the restore included.
        handle.write = () => Promise.reject(failWith('EIO'))
        return { bytesWritten: 1, buffer }
      }) as Handle['write']
    })
    const error = await writeFileBytes(at('a.txt'), Buffer.from('new')).then(() => null, (err: Error) => err)
    const spare = (await fs.readdir(dir)).find(isSpare)!
    expect(await fs.readFile(at(spare), 'utf8')).toBe('new')
    expect(error?.message).toContain('"a.txt" was only partly written')
    expect(error?.message).toContain(at(spare))
  })

  it('writes the file itself when the folder takes no new one', async () => {
    await fs.writeFile(at('a.txt'), 'old')
    const open = fs.open
    vi.spyOn(fs, 'open').mockImplementation((...args) => (isSpare(args[0]) ? Promise.reject(failWith('EACCES')) : open(...args)))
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

describe('reads during a save', () => {
  /** A save of `next` that stops with half of it written until `finish()`. */
  async function halfSaved(next: string) {
    let finish = () => {}
    const gate = new Promise<void>((resolve) => { finish = resolve })
    let begun = () => {}
    const half = new Promise<void>((resolve) => { begun = resolve })
    const saved = trackSave(at('a.txt'), Buffer.from(next), async () => {
      await fs.writeFile(at('a.txt'), next.slice(0, 2))
      begun()
      await gate
      await writeFileBytes(at('a.txt'), Buffer.from(next))
    })
    await half
    return { finish, saved }
  }

  it('wait for the whole text, and never take half of it for a change by someone else', async () => {
    await fs.writeFile(at('a.txt'), 'old')
    recordKnownContent(at('a.txt'), 'old')
    const { finish, saved } = await halfSaved('new text')
    const read = readSettled(at('a.txt'), () => fs.readFile(at('a.txt'), 'utf8'))
    const conflict = takeUnseenChange(at('a.txt'), Buffer.from('newer'))
    setTimeout(finish, 30)
    expect(await read).toBe('new text')
    expect(await conflict).toBe(false)
    await saved
  })

  it('are repeated when a save began meanwhile', async () => {
    await fs.writeFile(at('a.txt'), 'old')
    let reads = 0
    const text = await readSettled(at('a.txt'), async () => {
      const read = await fs.readFile(at('a.txt'), 'utf8')
      if (reads++ === 0) await trackSave(at('a.txt'), Buffer.from('new'), () => writeFileBytes(at('a.txt'), Buffer.from('new')))
      return read
    })
    expect(text).toBe('new')
  })

  it('two saves of one file do not mix', async () => {
    await fs.writeFile(at('a.txt'), 'old')
    const { finish, saved } = await halfSaved('first')
    const second = trackSave(at('a.txt'), Buffer.from('second'), () => writeFileBytes(at('a.txt'), Buffer.from('second')))
    finish()
    await Promise.all([saved, second])
    expect(await fs.readFile(at('a.txt'), 'utf8')).toBe('second')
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
