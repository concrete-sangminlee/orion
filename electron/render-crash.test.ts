import { describe, expect, it, vi } from 'vitest'
import { createRenderCrashHandler } from './render-crash'

function fakeWindow(answers: Array<'reload' | 'close'>) {
  let destroyed = false
  return {
    isDestroyed: () => destroyed,
    log: vi.fn(),
    killTerminals: vi.fn(),
    ask: vi.fn(async () => answers.shift()!),
    reload: vi.fn(),
    destroy: vi.fn(() => { destroyed = true }),
  }
}

const crash = { reason: 'crashed' as const, exitCode: 5 }

describe('render process crash', () => {
  it('logs it, ends the shells and reloads when the user says so', async () => {
    const win = fakeWindow(['reload'])
    await createRenderCrashHandler(win)(crash)
    expect(win.log).toHaveBeenCalledWith('crashed (exit code 5)')
    expect(win.killTerminals).toHaveBeenCalledTimes(1)
    expect(win.reload).toHaveBeenCalledTimes(1)
    expect(win.destroy).not.toHaveBeenCalled()
  })

  it('asks again for a page that crashes again, and closes the window without asking the dead page', async () => {
    const win = fakeWindow(['reload', 'close'])
    const onGone = createRenderCrashHandler(win)
    await onGone(crash)
    await onGone(crash)
    expect(win.ask).toHaveBeenCalledTimes(2)
    expect(win.reload).toHaveBeenCalledTimes(1)
    expect(win.destroy).toHaveBeenCalledTimes(1)
  })

  it('never reloads by itself or stacks questions while one is open', async () => {
    const win = fakeWindow([])
    win.ask.mockImplementation(() => new Promise(() => {}))
    const onGone = createRenderCrashHandler(win)
    void onGone(crash)
    void onGone(crash)
    expect(win.ask).toHaveBeenCalledTimes(1)
    expect(win.reload).not.toHaveBeenCalled()
  })

  it('ignores a page that ended normally, and a window closed while the question was open', async () => {
    const win = fakeWindow(['reload'])
    await createRenderCrashHandler(win)({ reason: 'clean-exit', exitCode: 0 })
    expect(win.ask).not.toHaveBeenCalled()
    win.ask.mockImplementation(async () => { win.destroy(); return 'reload' })
    await createRenderCrashHandler(win)(crash)
    expect(win.reload).not.toHaveBeenCalled()
  })
})
