/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import TimelinePanel from './TimelinePanel'
import { useEditorStore } from '@/store/editor'
import { useFileStore } from '@/store/files'
import { useFileHistoryStore } from '@/store/fileHistory'

describe('TimelinePanel git commits', () => {
  const gitFileLog = vi.fn()

  beforeEach(() => {
    gitFileLog.mockReset().mockResolvedValue({
      commits: [{
        fullHash: 'a'.repeat(40), hash: 'aaaaaaa', author: 'Ada', email: 'ada@example.com',
        date: '2024-01-02 03:04:05 +0000', message: 'Fix the parser',
      }],
      hasMore: false,
    })
    ;(window as unknown as { api: unknown }).api = { gitFileLog }
    useFileHistoryStore.setState({ gitCommits: new Map(), snapshots: new Map() })
    useFileStore.setState({ rootPath: '/w' })
    useEditorStore.setState({
      openFiles: [{ path: '/w/a.ts', name: 'a.ts', content: 'x', language: 'typescript', isModified: false, aiModified: false }],
      activeFilePath: '/w/a.ts',
    })
  })
  afterEach(() => cleanup())

  it('shows the active file\'s real commits, and the toggle hides them', async () => {
    await act(async () => {
      render(<TimelinePanel />)
    })

    expect(gitFileLog).toHaveBeenCalledWith('/w', { file: '/w/a.ts', limit: 20 })
    expect(screen.getByText('Fix the parser')).toBeTruthy()
    expect(useFileHistoryStore.getState().gitCommits.get('/w/a.ts')?.[0]).toMatchObject({
      hash: 'aaaaaaa', author: 'Ada', timestamp: Date.UTC(2024, 0, 2, 3, 4, 5),
    })

    fireEvent.click(screen.getByTitle('Hide git commits'))
    expect(screen.queryByText('Fix the parser')).toBeNull()
  })

  it('keeps showing local history when the folder is not a git repository', async () => {
    gitFileLog.mockRejectedValue(new Error('not a git repository'))
    await act(async () => {
      render(<TimelinePanel />)
    })
    expect(useFileHistoryStore.getState().gitCommits.get('/w/a.ts')).toBeUndefined()
  })

  it('says which versions are gone after a restart', async () => {
    const { addSnapshot } = useFileHistoryStore.getState()
    addSnapshot('/w/a.ts', 'small', 'Saved')
    addSnapshot('/w/a.ts', 'x'.repeat(3_000_000), 'Saved')
    await act(async () => { render(<TimelinePanel />) })
    expect(screen.getAllByText('this session only')).toHaveLength(1)
    expect(useFileHistoryStore.getState().sessionOnly.has(useFileHistoryStore.getState().getSnapshots('/w/a.ts')[0].id)).toBe(true)
  })

  describe('when the active file changes under an open question', () => {
    const contentOf = (path: string) => useEditorStore.getState().openFiles.find((f) => f.path === path)?.content

    beforeEach(async () => {
      const { addSnapshot } = useFileHistoryStore.getState()
      addSnapshot('/w/a.ts', 'old a', 'Saved')
      addSnapshot('/w/b.ts', 'old b', 'Saved')
      useEditorStore.setState((s) => ({ openFiles: [...s.openFiles, { ...s.openFiles[0], path: '/w/b.ts', name: 'b.ts', content: 'b' }] }))
      await act(async () => { render(<TimelinePanel />) })
    })

    it('restores a snapshot into its own file', () => {
      fireEvent.click(screen.getByTitle('Restore this version'))
      fireEvent.click(screen.getByText('Confirm'))
      expect(contentOf('/w/a.ts')).toBe('old a')
      expect(contentOf('/w/b.ts')).toBe('b')
    })

    it.each(['Restore this version', 'Clear all history for this file'])('withdraws "%s" instead of doing it to the other file', async (title) => {
      fireEvent.click(screen.getByTitle(title))
      expect(screen.getByText('Confirm')).toBeTruthy()
      await act(async () => useEditorStore.setState({ activeFilePath: '/w/b.ts' }))
      const confirm = screen.queryByText('Confirm')
      if (confirm) fireEvent.click(confirm)
      expect(confirm).toBeNull()
      expect(contentOf('/w/b.ts')).toBe('b')
      expect(useFileHistoryStore.getState().getSnapshots('/w/b.ts')).toHaveLength(1)
    })
  })
})
