/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startVisiblePoll } from './visiblePoll'

let hidden = false

beforeEach(() => {
  vi.useFakeTimers()
  hidden = false
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
})

afterEach(() => {
  vi.useRealTimers()
})

const flush = async () => { await vi.advanceTimersByTimeAsync(0) }

describe('startVisiblePoll', () => {
  it('polls now and again after each poll finishes', async () => {
    const poll = vi.fn(async () => {})
    const stop = startVisiblePoll(poll, 5000)
    await flush()
    expect(poll).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(poll).toHaveBeenCalledTimes(2)
    stop()
    await vi.advanceTimersByTimeAsync(20000)
    expect(poll).toHaveBeenCalledTimes(2)
  })

  it('never overlaps a slow poll', async () => {
    let finish!: () => void
    const poll = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    const stop = startVisiblePoll(poll, 1000)
    await vi.advanceTimersByTimeAsync(10000)
    window.dispatchEvent(new Event('focus'))
    expect(poll).toHaveBeenCalledTimes(1)
    finish()
    await vi.advanceTimersByTimeAsync(1000)
    expect(poll).toHaveBeenCalledTimes(2)
    stop()
  })

  it('stops while the window is hidden and polls when it is shown again', async () => {
    const poll = vi.fn(async () => {})
    const stop = startVisiblePoll(poll, 5000)
    await flush()
    hidden = true
    await vi.advanceTimersByTimeAsync(60000)
    expect(poll).toHaveBeenCalledTimes(1)
    hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
    await flush()
    expect(poll).toHaveBeenCalledTimes(2)
    stop()
  })
})
