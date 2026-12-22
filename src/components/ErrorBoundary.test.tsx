/** @vitest-environment jsdom */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import ErrorBoundary from './ErrorBoundary'

function Preview({ fail }: { fail: boolean }) {
  if (fail) throw new Error('bad preview')
  return <p>shown</p>
}

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('keeps what is outside it, and tries again when the reset key changes', () => {
  const ui = (key: string, fail: boolean) => (
    <div>
      <p>tabs</p>
      <ErrorBoundary inline resetKey={key}><Preview fail={fail} /></ErrorBoundary>
    </div>
  )
  const { rerender } = render(ui('a.md', true))
  expect(screen.getByText('tabs')).toBeTruthy()
  expect(screen.getByRole('alert').textContent).toContain('bad preview')

  // The same file: still failing, not retried on every render.
  rerender(ui('a.md', false))
  expect(screen.queryByText('shown')).toBeNull()
  rerender(ui('b.md', false))
  expect(screen.getByText('shown')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
})
