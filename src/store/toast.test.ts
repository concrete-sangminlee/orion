import { describe, expect, it } from 'vitest'
import { toastDuration } from './toast'

describe('toastDuration', () => {
  it('keeps error toasts up until dismissed', () => {
    expect(toastDuration({ type: 'error' })).toBe(0)
  })

  it('uses the type default, or an explicit duration', () => {
    expect(toastDuration({ type: 'info' })).toBe(5000)
    expect(toastDuration({ type: 'warning' })).toBe(10000)
    expect(toastDuration({ type: 'error', duration: 2000 })).toBe(2000)
  })

  it('never times out high-priority or progress toasts', () => {
    expect(toastDuration({ type: 'info', priority: 'high' })).toBe(0)
    expect(toastDuration({ type: 'info', progress: 10 })).toBe(0)
  })
})
