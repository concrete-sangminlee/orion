/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ActivityBar from './ActivityBar'
import { useEditorStore } from '@/store/editor'
import { useFileStore } from '@/store/files'
import { useProblemsStore } from '@/store/problems'

beforeEach(() => {
  localStorage.clear()
  useEditorStore.setState({ openFiles: [], activeFilePath: null })
  useFileStore.setState({ fileTree: [] })
  useProblemsStore.setState({ problems: [] })
})

afterEach(cleanup)

describe('ActivityBar accessibility', () => {
  it('marks the active view as pressed', () => {
    render(<ActivityBar activeView="search" onViewChange={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Search' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: 'Explorer' }).getAttribute('aria-pressed')).toBe('false')
  })

  it('includes the badge count in the button name', () => {
    useFileStore.setState({ fileTree: [{ name: 'a.ts', path: '/w/a.ts', type: 'file', gitStatus: 'modified' }] as never })
    render(<ActivityBar activeView="explorer" onViewChange={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Source Control (1)' })).toBeTruthy()
  })

  // Its results are gone once another view is shown, so a count would be stale.
  it('has no badge for search results', () => {
    render(<ActivityBar activeView="explorer" onViewChange={vi.fn()} />)
    act(() => {
      window.dispatchEvent(new CustomEvent('orion:search-results', { detail: { count: 7 } }))
    })
    expect(screen.getByRole('button', { name: 'Search' })).toBeTruthy()
  })
})
