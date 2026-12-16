/** @vitest-environment jsdom */
import { act, cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import ToastContainer from './Toast'
import { useToastStore } from '@/store/toast'

beforeEach(() => {
  useToastStore.setState({ toasts: [], queuedToasts: [], notifications: [], doNotDisturb: false })
})

afterEach(cleanup)

describe('Toast accessibility', () => {
  it('keeps an empty notifications region mounted before any toast arrives', () => {
    render(<ToastContainer />)
    const region = screen.getByRole('region', { name: 'Notifications' })
    expect(region.children).toHaveLength(0)
    expect(region.style.pointerEvents).toBe('none')
  })

  it('announces errors as alerts and other toasts as status', () => {
    render(<ToastContainer />)
    act(() => {
      useToastStore.getState().addToast({ type: 'error', message: 'Build failed' })
      useToastStore.getState().addToast({ type: 'success', message: 'Saved' })
    })
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('Build failed')
    expect(alert.getAttribute('aria-live')).toBe('assertive')
    expect(alert.getAttribute('aria-atomic')).toBe('true')
    const status = screen.getByRole('status')
    expect(status.textContent).toContain('Saved')
    expect(status.getAttribute('aria-live')).toBe('polite')
    expect(within(status).getByRole('button', { name: 'Dismiss notification' })).toBeTruthy()
  })
})
