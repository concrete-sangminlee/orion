/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useRecentFilesStore } from '@/store/recentFiles'
import { useToastStore } from '@/store/toast'
import { openFileInEditor } from './openFileInEditor'

const readFile = vi.fn()

beforeEach(() => {
  Object.assign(window, { api: { readFile } })
  readFile.mockReset()
  useRecentFilesStore.setState({ recentFiles: [] })
  useToastStore.setState({ toasts: [] } as never)
  useRecentFilesStore.getState().addRecentFile('/x/gone.md', 'gone.md')
  useRecentFilesStore.getState().addRecentFile('/x/locked.md', 'locked.md')
})

describe('openFileInEditor', () => {
  it('drops a recent file that no longer exists', async () => {
    readFile.mockRejectedValue(new Error("Error invoking remote method 'fs:read-file': Error: ENOENT: no such file or directory, open '/x/gone.md'"))
    await expect(openFileInEditor('/x/gone.md')).resolves.toBe(false)
    expect(useRecentFilesStore.getState().recentFiles.map((f) => f.path)).toEqual(['/x/locked.md'])
  })

  it('keeps a recent file that failed for another reason', async () => {
    readFile.mockRejectedValue(new Error('EACCES: permission denied'))
    await openFileInEditor('/x/locked.md')
    expect(useRecentFilesStore.getState().recentFiles.map((f) => f.path)).toEqual(['/x/locked.md', '/x/gone.md'])
  })
})
