import { beforeEach, describe, expect, it, vi } from 'vitest'

interface FakePty {
  file: string
  args: string[]
  options: { cols: number; rows: number }
  write: ReturnType<typeof vi.fn>
  resize: ReturnType<typeof vi.fn>
  kill: ReturnType<typeof vi.fn>
  pause: ReturnType<typeof vi.fn>
  resume: ReturnType<typeof vi.fn>
  onData: (cb: (data: string) => void) => void
  emitData: (data: string) => void
  onExit: (cb: (event: { exitCode: number }) => void) => void
  emitExit: (exitCode: number) => void
}

const spawned: FakePty[] = []

function spawn(file: string, args: string[], options: { cols: number; rows: number }): FakePty {
  let exitListener: ((event: { exitCode: number }) => void) | undefined
  let dataListener: ((data: string) => void) | undefined
  const pty: FakePty = {
    file,
    args,
    options,
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    onData: (cb) => { dataListener = cb },
    emitData: (data) => dataListener?.(data),
    onExit: (cb) => { exitListener = cb },
    emitExit: (exitCode) => exitListener?.({ exitCode }),
  }
  spawned.push(pty)
  return pty
}

// manager.ts loads the native addon through createRequire; hand it a fake.
vi.mock('module', async (importOriginal) => {
  const actual = await importOriginal<typeof import('module')>()
  return { ...actual, createRequire: () => (id: string) => (id === 'node-pty' ? { spawn } : actual.createRequire(import.meta.url)(id)) }
})

const manager = await import('./manager')

function callbacks() {
  return { onData: vi.fn(), onExit: vi.fn() }
}

beforeEach(() => {
  manager.killAllTerminals()
  spawned.length = 0
})

describe('the default shell on macOS', () => {
  it('is a login shell, so tools the profile puts on PATH are found', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const spawnOn = async (value: string, options?: { shellPath: string; shellArgs?: string[] }) => {
      Object.defineProperty(process, 'platform', { ...platform, value })
      try {
        await manager.createTerminal('mac', callbacks(), options)
      } finally {
        Object.defineProperty(process, 'platform', platform)
      }
      return spawned.at(-1)!.args
    }
    expect(await spawnOn('darwin')).toEqual(['-l'])
    expect(await spawnOn('linux')).toEqual([])
    expect(await spawnOn('win32')).toEqual([])
    // A chosen shell keeps the arguments it was chosen with.
    expect(await spawnOn('darwin', { shellPath: '/bin/zsh', shellArgs: ['--login'] })).toEqual(['--login'])
  })

  it('gets a UTF-8 locale when the app was started without one', () => {
    const has = (name: string) => name === 'ko_KR.UTF-8'
    expect(manager.shellEnv({ HOME: '/u' }, 'darwin', 'ko-KR', has)).toEqual({ HOME: '/u', LANG: 'ko_KR.UTF-8' })
    expect(manager.shellEnv({}, 'darwin', 'en-KR', has)).toEqual({ LANG: 'en_US.UTF-8' })
    for (const env of [{ LANG: 'C' }, { LC_ALL: 'ja_JP.UTF-8' }, { LC_CTYPE: 'UTF-8' }]) expect(manager.shellEnv(env, 'darwin', 'ko-KR', has)).toBe(env)
    expect(manager.shellEnv({}, 'linux', 'ko-KR', has)).toEqual({})
  })
})

describe('terminal manager', () => {
  it('spawns the pty at the size of the view', async () => {
    await manager.createTerminal('t1', callbacks(), { shellPath: '/bin/bash' }, { cols: 140, rows: 12 })
    expect(spawned[0].options).toMatchObject({ cols: 140, rows: 12 })
  })

  it('falls back to 80x24 when no size is given', async () => {
    await manager.createTerminal('t1', callbacks(), { shellPath: '/bin/bash' })
    expect(spawned[0].options).toMatchObject({ cols: 80, rows: 24 })
  })

  it('reports a shell that exits by itself and forgets it', async () => {
    const cb = callbacks()
    await manager.createTerminal('t1', cb, { shellPath: '/bin/bash' })
    spawned[0].emitExit(3)
    expect(cb.onExit).toHaveBeenCalledWith(3)
    manager.writeToTerminal('t1', 'ls\r')
    expect(spawned[0].write).not.toHaveBeenCalled()
  })

  it('does not report an exit for a terminal that was killed on purpose', async () => {
    const cb = callbacks()
    await manager.createTerminal('t1', cb, { shellPath: '/bin/bash' })
    manager.killTerminal('t1')
    spawned[0].emitExit(0)
    expect(spawned[0].kill).toHaveBeenCalledTimes(1)
    expect(cb.onExit).not.toHaveBeenCalled()
  })

  it('kills the old shell when an id is created again, and ignores its late exit', async () => {
    const first = callbacks()
    const second = callbacks()
    await manager.createTerminal('t1', first, { shellPath: '/bin/bash' })
    await manager.createTerminal('t1', second, { shellPath: '/bin/bash' })
    expect(spawned[0].kill).toHaveBeenCalledTimes(1)
    spawned[0].emitExit(0)
    expect(first.onExit).not.toHaveBeenCalled()
    expect(second.onExit).not.toHaveBeenCalled()
    manager.writeToTerminal('t1', 'x')
    expect(spawned[1].write).toHaveBeenCalledWith('x')
  })

  it('kills only the terminals of the window that went away', async () => {
    await manager.createTerminal('a', callbacks(), { shellPath: '/bin/bash' }, undefined, 1)
    await manager.createTerminal('b', callbacks(), { shellPath: '/bin/bash' }, undefined, 2)
    manager.killTerminalsOwnedBy(1)
    expect(spawned[0].kill).toHaveBeenCalledTimes(1)
    expect(spawned[1].kill).not.toHaveBeenCalled()
  })

  it('killAllTerminals kills every shell', async () => {
    await manager.createTerminal('a', callbacks(), { shellPath: '/bin/bash' }, undefined, 1)
    await manager.createTerminal('b', callbacks(), { shellPath: '/bin/bash' }, undefined, 2)
    manager.killAllTerminals()
    expect(spawned.map((p) => p.kill.mock.calls.length)).toEqual([1, 1])
  })

  it('survives a resize racing with the shell exiting', async () => {
    await manager.createTerminal('t1', callbacks(), { shellPath: '/bin/bash' })
    spawned[0].resize.mockImplementation(() => { throw new Error('ioctl(2) failed, EBADF') })
    expect(() => manager.resizeTerminal('t1', 100, 30)).not.toThrow()
  })

  it('sends output in batches rather than one message per chunk', async () => {
    vi.useFakeTimers()
    try {
      const cb = callbacks()
      await manager.createTerminal('t1', cb, { shellPath: '/bin/bash' })
      spawned[0].emitData('a')
      spawned[0].emitData('b')
      expect(cb.onData).not.toHaveBeenCalled()
      vi.advanceTimersByTime(manager.OUTPUT_BATCH_MS)
      expect(cb.onData).toHaveBeenCalledTimes(1)
      expect(cb.onData).toHaveBeenCalledWith('ab')
    } finally {
      vi.useRealTimers()
    }
  })

  it('sends buffered output before reporting that the shell exited', async () => {
    const cb = callbacks()
    await manager.createTerminal('t1', cb, { shellPath: '/bin/bash' })
    spawned[0].emitData('bye')
    spawned[0].emitExit(0)
    expect(cb.onData).toHaveBeenCalledWith('bye')
    expect(cb.onData.mock.invocationCallOrder[0]).toBeLessThan(cb.onExit.mock.invocationCallOrder[0])
  })

  it('drops late output from a shell that was replaced under the same id', async () => {
    vi.useFakeTimers()
    try {
      const first = callbacks()
      const second = callbacks()
      await manager.createTerminal('t1', first, { shellPath: '/bin/bash' })
      await manager.createTerminal('t1', second, { shellPath: '/bin/bash' })
      spawned[0].emitData('old prompt$ ')
      vi.advanceTimersByTime(manager.OUTPUT_BATCH_MS)
      expect(first.onData).not.toHaveBeenCalled()
      expect(second.onData).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('pauses a shell that runs ahead of the view and resumes once the view catches up', async () => {
    const cb = callbacks()
    await manager.createTerminal('t1', cb, { shellPath: '/bin/bash' })
    const big = 'x'.repeat(64 * 1024)
    spawned[0].emitData(big)
    spawned[0].emitData(big)
    expect(spawned[0].pause).toHaveBeenCalledTimes(1)

    manager.acknowledgeTerminalData('t1', big.length)
    expect(spawned[0].resume).not.toHaveBeenCalled()
    manager.acknowledgeTerminalData('t1', big.length)
    expect(spawned[0].resume).toHaveBeenCalledTimes(1)
  })
})
