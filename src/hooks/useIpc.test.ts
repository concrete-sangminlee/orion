/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FsChangeKind } from '@shared/ipc-contract'
import { FILE_TREE_REFRESH_DELAY_MS, useFileWatcher } from './useIpc'
import { useFileStore } from '@/store/files'

describe('useFileWatcher', () => {
  let emit: (kind: FsChangeKind, filePath: string) => void
  const readDir = vi.fn()

  beforeEach(() => {
    vi.useFakeTimers()
    readDir.mockReset()
    readDir.mockResolvedValue([])
    window.api = {
      readDir,
      onFsChange: (cb: typeof emit) => {
        emit = cb
        return () => {}
      },
    } as unknown as typeof window.api
    useFileStore.setState({ rootPath: '/w' })
  })

  afterEach(() => {
    vi.useRealTimers()
    useFileStore.setState({ rootPath: null })
  })

  it('re-lists the workspace once per burst of files added or removed', async () => {
    renderHook(() => useFileWatcher())
    await act(async () => {
      emit('add', '/w/a.ts')
      emit('unlink', '/w/b.ts')
      emit('addDir', '/w/dir')
      vi.advanceTimersByTime(FILE_TREE_REFRESH_DELAY_MS)
    })
    expect(readDir).toHaveBeenCalledTimes(1)
    expect(readDir).toHaveBeenCalledWith('/w')
  })

  it('does not re-list the workspace when only a file content changed (a save)', async () => {
    renderHook(() => useFileWatcher())
    await act(async () => {
      emit('change', '/w/a.ts')
      vi.advanceTimersByTime(FILE_TREE_REFRESH_DELAY_MS * 2)
    })
    expect(readDir).not.toHaveBeenCalled()
  })
})

describe('useExternalFileWatcher', () => {
  it('keeps edits typed while a changed file was being read, and flags the tab', async () => {
    const { useExternalFileWatcher } = await import('./useIpc')
    const { useEditorStore } = await import('@/store/editor')
    let emit!: (data: { path: string; type: 'change' | 'add' | 'delete' }) => void
    let finishRead!: (v: { content: string; language: string }) => void
    window.api = {
      onExternalFileChange: (cb: typeof emit) => {
        emit = cb
        return () => {}
      },
      readFile: () => new Promise((resolve) => { finishRead = resolve }),
    } as unknown as typeof window.api
    useEditorStore.setState({
      openFiles: [{ path: '/w/a.ts', name: 'a.ts', content: 'old', language: 'typescript', isModified: false, aiModified: false }],
      activeFilePath: '/w/a.ts',
    })
    renderHook(() => useExternalFileWatcher())
    emit({ path: '/w/a.ts', type: 'change' })
    useEditorStore.getState().updateFileContent('/w/a.ts', 'typed meanwhile')
    await act(async () => { finishRead({ content: 'from disk', language: 'typescript' }) })
    expect(useEditorStore.getState().openFiles[0]).toMatchObject({ content: 'typed meanwhile', isModified: true, hasExternalChange: true })
  })
})
