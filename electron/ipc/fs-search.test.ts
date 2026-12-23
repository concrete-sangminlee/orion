import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, (...args: unknown[]) => unknown>()

vi.mock('electron', () => ({ shell: {}, clipboard: {} }))
vi.mock('./typed-ipc', () => ({
  handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler),
  listen: () => {},
}))

const { registerFilesystemHandlers, SEARCH_MAX_FILE_BYTES } = await import('./filesystem')
const { searchWorkspace } = await import('./search-matcher')
const { setProjectPath } = await import('../workspace/project-path')

type SearchResult = { matches: { file: string; line: number; content: string }[]; truncated: boolean }

let root: string

function search(query: unknown, options?: unknown): Promise<SearchResult> {
  return handlers.get('fs:search')!({}, root, query, options) as Promise<SearchResult>
}

function searchFrom(sender: object, query: string): Promise<SearchResult> {
  return handlers.get('fs:search')!({ sender }, root, query) as Promise<SearchResult>
}

function fakeSender(id: number) {
  const listeners = new Map<string, () => void>()
  return {
    id,
    once: vi.fn((name: string, listener: () => void) => listeners.set(name, listener)),
    destroy: () => listeners.get('destroyed')?.(),
  }
}

const rel = (result: SearchResult) => result.matches.map((m) => `${path.relative(root, m.file).split(path.sep).join('/')}:${m.line}`)

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'orion-search-'))
  // Sorted first and with more matching lines than the limit, so a filter
  // applied after the limit would never see the other files.
  await fs.mkdir(path.join(root, 'a-many'))
  await fs.writeFile(path.join(root, 'a-many', 'big.ts'), Array.from({ length: 250 }, () => 'needle').join('\n'))
  await fs.mkdir(path.join(root, 'src', 'gen'), { recursive: true })
  await fs.writeFile(path.join(root, 'src', 'style.css'), 'body { color: needle }\n')
  await fs.writeFile(path.join(root, 'src', 'gen', 'out.ts'), 'needle\n')
  await fs.writeFile(path.join(root, 'src', 'words.txt'), 'needles\nneedle here\r\nneedle\r\n')
  await fs.mkdir(path.join(root, 'exact'))
  await fs.writeFile(path.join(root, 'exact', 'limit.md'), Array.from({ length: 200 }, () => 'haystack').join('\n'))
  // Skipped: a NUL byte early on marks a binary, and anything over the size cap.
  await fs.mkdir(path.join(root, 'skip'))
  await fs.writeFile(path.join(root, 'skip', 'blob.bin'), Buffer.concat([Buffer.from([0x89, 0x00, 0x01]), Buffer.from('\ngoldfish\n')]))
  await fs.writeFile(path.join(root, 'skip', 'huge.log'), `goldfish\n${'x'.repeat(SEARCH_MAX_FILE_BYTES)}`)
  await fs.writeFile(path.join(root, 'skip', 'small.txt'), 'goldfish\n')
  setProjectPath(root)
  registerFilesystemHandlers(() => null)
})

afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

describe('fs:search', () => {
  it('stops at the limit and says so', async () => {
    const result = await search('needle')
    expect(result.matches).toHaveLength(200)
    expect(result.truncated).toBe(true)
  })

  it('does not claim more matches when there are exactly as many as the limit', async () => {
    const result = await search('haystack')
    expect(result.matches).toHaveLength(200)
    expect(result.truncated).toBe(false)
  })

  it('applies include patterns and type filters before the limit', async () => {
    expect(rel(await search('needle', { include: ['*.css'] }))).toEqual(['src/style.css:1'])
    expect(rel(await search('needle', { extensions: ['.css'] }))).toEqual(['src/style.css:1'])
    const underSrc = await search('needle', { include: ['src/**'], extensions: ['.ts'] })
    expect(rel(underSrc)).toEqual(['src/gen/out.ts:1'])
    expect(underSrc.truncated).toBe(false)
  })

  it('applies exclude patterns to folders and files', async () => {
    expect(rel(await search('needle', { exclude: ['a-many', 'src/gen', '*.txt'] }))).toEqual(['src/style.css:1'])
  })

  it('honours whole word and anchors ^/$ per line, CRLF included', async () => {
    expect(rel(await search('needle', { include: ['*.txt'], wholeWord: true }))).toEqual(['src/words.txt:2', 'src/words.txt:3'])
    expect(rel(await search('^needle$', { include: ['*.txt'], regex: true }))).toEqual(['src/words.txt:3'])
    // Whole word applies to the whole alternation, as in src/utils/searchReplace.ts: \bneed|xyz\b would match "needle".
    expect(rel(await search('need|xyz', { include: ['*.txt'], regex: true, wholeWord: true }))).toEqual([])
  })

  it('finds the same lines with a regular expression as without', async () => {
    expect(await search('needle', { regex: true })).toEqual(await search('needle'))
    expect(await search('haystack', { regex: true })).toEqual(await search('haystack'))
    await expect(search('(', { regex: true })).rejects.toThrow('Invalid regular expression')
  })

  it('a pattern that never finishes leaves the main process running and stops with the next search', async () => {
    await fs.writeFile(path.join(root, 'skip', 'evil.txt'), `${'a'.repeat(60)}!\n`)
    const sender = fakeSender(105)
    const stuck = handlers.get('fs:search')!({ sender }, root, '^(a+)+$', { regex: true, include: ['evil.txt'] }) as Promise<SearchResult>
    await new Promise((resolve) => setTimeout(resolve, 200))
    const next = searchFrom(sender, 'goldfish')
    expect(await stuck).toEqual({ matches: [], truncated: true })
    expect(rel(await next)).toEqual(['skip/small.txt:1'])
    await fs.rm(path.join(root, 'skip', 'evil.txt'))
  })

  it('skips binary files and files over the size cap', async () => {
    expect(rel(await search('goldfish'))).toEqual(['skip/small.txt:1'])
  })

  it('lists each line trimmed', async () => {
    const [match] = (await search('color', {})).matches
    expect(match.content).toBe('body { color: needle }')
  })

  it('rejects malformed options instead of searching with them', async () => {
    await expect(search('needle', { include: 'src/**' })).rejects.toThrow('Invalid search option include')
    await expect(search('needle', { wholeWord: 'yes' })).rejects.toThrow('Invalid search option wholeWord')
    await expect(search('needle', 'oops')).rejects.toThrow('Invalid search options')
    expect(await search({ not: 'a string' })).toEqual({ matches: [], truncated: false })
  })

  it('aborts the previous search from the same window when a new one starts', async () => {
    const sender = fakeSender(101)
    const first = searchFrom(sender, 'needle')
    const second = searchFrom(sender, 'needle')
    // The superseded walk stops at once and resolves (no error toast), marked truncated.
    expect(await first).toEqual({ matches: [], truncated: true })
    const latest = await second
    expect(latest.matches).toHaveLength(200)
    // One cleanup listener per window, not one per search.
    expect(sender.once).toHaveBeenCalledTimes(1)
    expect(sender.once).toHaveBeenCalledWith('destroyed', expect.any(Function))
  })

  it('does not abort searches from other windows', async () => {
    const [a, b] = await Promise.all([searchFrom(fakeSender(102), 'goldfish'), searchFrom(fakeSender(103), 'goldfish')])
    expect(rel(a)).toEqual(['skip/small.txt:1'])
    expect(rel(b)).toEqual(['skip/small.txt:1'])
    expect(a.truncated).toBe(false)
  })

  it('aborts a running search when its window is destroyed', async () => {
    const sender = fakeSender(104)
    const running = searchFrom(sender, 'goldfish')
    sender.destroy()
    expect(await running).toEqual({ matches: [], truncated: true })
    // A later window reusing nothing from the old entry searches normally.
    expect(rel(await searchFrom(fakeSender(104), 'goldfish'))).toEqual(['skip/small.txt:1'])
  })
})

describe('fs:search on many files', () => {
  it('does not open files one by one through promises in the main process', async () => {
    const open = vi.spyOn(fs, 'open')
    try {
      expect(rel(await search('goldfish'))).toEqual(['skip/small.txt:1'])
      expect(rel(await search('gold(fish)', { regex: true }))).toEqual(['skip/small.txt:1'])
      expect(open).not.toHaveBeenCalled()
    } finally {
      open.mockRestore()
    }
  })

  it.runIf(process.platform !== 'win32')('skips a named pipe, which would block the search for good', async () => {
    const pipe = path.join(root, 'skip', 'pipe.txt')
    execFileSync('mkfifo', [pipe])
    try {
      expect(rel(await search('goldfish'))).toEqual(['skip/small.txt:1'])
    } finally {
      await fs.rm(pipe)
    }
  })
})

describe('searchWorkspace', () => {
  let dir: string
  const slow = `${'a'.repeat(60)}!`
  const options = (pattern: RegExp) => ({
    root: dir, pattern, regex: true, include: [], exclude: [], extensions: [], ignore: [],
    maxResults: 200, maxFileBytes: SEARCH_MAX_FILE_BYTES, binarySniffBytes: 8192,
  })

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orion-search-worker-'))
  })

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true })
  })

  it('gives up on a file that takes too long, with a reason', async () => {
    await fs.writeFile(path.join(dir, 'evil.txt'), slow)
    await expect(searchWorkspace(options(/^(a+)+$/), new AbortController().signal, 200)).rejects.toThrow('takes too long')
  })

  it('limits the time of each file, not of the whole search', async () => {
    for (let i = 0; i < 60; i++) await fs.writeFile(path.join(dir, `${i}.txt`), `${'a'.repeat(21)}!`)
    // How long a file takes depends on the machine (and the first match is
    // several times slower), so the limit is set from the time all of them take.
    const start = performance.now()
    await searchWorkspace(options(/^(a+)+$/), new AbortController().signal, 600_000)
    const limit = (performance.now() - start) / 2
    const result = await searchWorkspace(options(/^(a+)+$/), new AbortController().signal, limit)
    expect(result).toEqual({ matches: [], truncated: false })
  }, 60_000)

  it('returns what it found before it was aborted', async () => {
    await fs.writeFile(path.join(dir, '1.txt'), 'aaa')
    await fs.writeFile(path.join(dir, '2.txt'), slow)
    const controller = new AbortController()
    const running = searchWorkspace(options(/^(a+)+$/), controller.signal, 60_000)
    await new Promise((resolve) => setTimeout(resolve, 1000))
    controller.abort()
    expect(await running).toEqual({ matches: [{ file: path.join(dir, '1.txt'), line: 1, content: 'aaa' }], truncated: true })
  })
})
