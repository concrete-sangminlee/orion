/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { getLastSessionEntries, getPreviousSessionEntries, getRecoveryEntries, restoreRecoveryEntries, setPreviousSessionAside, useAutoSave, useRecoveryCheck } from './useAutoSave'
import { useEditorStore } from '@/store/editor'
import { useToastStore } from '@/store/toast'
import { canAutoSave, needsSaveLocation } from '@/utils/saveGuards'
import { useFileStore } from '@/store/files'
import { useWorkspaceStore } from '@/store/workspace'
import { setWorkspaceOpener } from '@/workspace/opener'

/** Auto-save runs for files open in the editor with unsaved changes. */
function openModifiedFiles(...paths: string[]) {
  useEditorStore.setState({
    openFiles: paths.map((path) => ({
      path,
      name: path.split('/').pop() ?? path,
      content: '',
      language: 'typescript',
      isModified: true,
      aiModified: false,
    })),
  })
}

describe('useAutoSave', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    ;(globalThis as unknown as { api: { writeFile: ReturnType<typeof vi.fn> } }).api = {
      writeFile: vi.fn().mockResolvedValue({ success: true }),
    }
    openModifiedFiles('/workspace/a.ts', '/workspace/b.ts')
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    ['afterDelay', false, 0],
    ['off', true, 1],
    ['onFocusChange', true, 0],
    ['afterDelay', 'no', 1],
  ])('with the mode %s and the workspace setting autoSave: %s, saves after a pause %i time(s)', async (autoSaveMode, autoSave, saves) => {
    localStorage.setItem('orion-editor-settings', JSON.stringify({ autoSaveMode }))
    useWorkspaceStore.setState({ workspaceOverrides: { autoSave } })
    const { result } = renderHook(() => useAutoSave())
    await act(async () => {
      result.current.scheduleAutoSave('/workspace/a.ts', 'A')
      await vi.advanceTimersByTimeAsync(2000)
    })
    useWorkspaceStore.setState({ workspaceOverrides: {} })
    const { api } = globalThis as unknown as { api: { writeFile: ReturnType<typeof vi.fn> } }
    expect(api.writeFile).toHaveBeenCalledTimes(saves)
    expect(JSON.parse(localStorage.getItem('orion-editor-settings')!)).toEqual({ autoSaveMode })
  })

  it('schedules auto-save independently per file', async () => {
    const { result } = renderHook(() => useAutoSave())
    const apiWrite = (globalThis as unknown as { api: { writeFile: ReturnType<typeof vi.fn> } }).api.writeFile

    act(() => {
      result.current.scheduleAutoSave('/workspace/a.ts', 'A')
      result.current.scheduleAutoSave('/workspace/b.ts', 'B')
      vi.advanceTimersByTime(999)
    })
    expect(apiWrite).not.toHaveBeenCalled()

    await act(async () => {
      vi.advanceTimersByTime(1)
      // timer callbacks are async; flush promise queue
      await Promise.resolve()
    })

    expect(apiWrite).toHaveBeenCalledTimes(2)
    expect(apiWrite).toHaveBeenNthCalledWith(1, '/workspace/a.ts', 'A')
    expect(apiWrite).toHaveBeenNthCalledWith(2, '/workspace/b.ts', 'B')
  })

  it('does not overwrite a file that changed on disk after the save was scheduled', async () => {
    const { result } = renderHook(() => useAutoSave())
    const apiWrite = (globalThis as unknown as { api: { writeFile: ReturnType<typeof vi.fn> } }).api.writeFile

    act(() => {
      result.current.scheduleAutoSave('/workspace/a.ts', 'local edit')
      result.current.scheduleAutoSave('/workspace/b.ts', 'other edit')
      // The watcher reports an external change to a.ts before the timer fires.
      useEditorStore.getState().markExternalChange('/workspace/a.ts')
      useEditorStore.getState().markDeletedOnDisk('/workspace/b.ts')
    })

    await act(async () => {
      vi.advanceTimersByTime(1000)
      await Promise.resolve()
    })

    expect(apiWrite).not.toHaveBeenCalled()
  })

  it('stops when the main process finds the file changed on disk', async () => {
    const { result } = renderHook(() => useAutoSave())
    const apiWrite = (globalThis as unknown as { api: { writeFile: ReturnType<typeof vi.fn> } }).api.writeFile
    apiWrite.mockResolvedValue({ success: false, conflict: true, error: 'changed' })
    const confirm = vi.spyOn(window, 'confirm')
    for (const edit of ['one', 'two']) {
      act(() => result.current.scheduleAutoSave('/workspace/a.ts', edit))
      await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    }
    expect(apiWrite).toHaveBeenCalledTimes(1)
    expect(confirm).not.toHaveBeenCalled()
    expect(useEditorStore.getState().openFiles[0]).toMatchObject({ hasExternalChange: true, isModified: true })
    confirm.mockRestore()
  })

  it('keeps an untitled buffer for an explicit Save As instead of writing a relative path', async () => {
    openModifiedFiles('untitled-1700000000000')
    const { result } = renderHook(() => useAutoSave())
    const apiWrite = (globalThis as unknown as { api: { writeFile: ReturnType<typeof vi.fn> } }).api.writeFile

    act(() => {
      result.current.scheduleAutoSave('untitled-1700000000000', 'draft')
    })
    await act(async () => {
      vi.advanceTimersByTime(1000)
      await Promise.resolve()
    })

    expect(apiWrite).not.toHaveBeenCalled()
    // Its text is still kept for crash recovery.
    expect(getRecoveryEntries()).toEqual([expect.objectContaining({ path: 'untitled-1700000000000', content: 'draft' })])
  })

  it('debounces repeated changes for the same file', async () => {
    const { result } = renderHook(() => useAutoSave())
    const apiWrite = (globalThis as unknown as { api: { writeFile: ReturnType<typeof vi.fn> } }).api.writeFile

    act(() => {
      result.current.scheduleAutoSave('/workspace/a.ts', 'first')
      vi.advanceTimersByTime(500)
      result.current.scheduleAutoSave('/workspace/a.ts', 'second')
      vi.advanceTimersByTime(500)
    })
    expect(apiWrite).not.toHaveBeenCalled()

    await act(async () => {
      vi.advanceTimersByTime(500)
      await Promise.resolve()
    })

    expect(apiWrite).toHaveBeenCalledTimes(1)
    expect(apiWrite).toHaveBeenLastCalledWith('/workspace/a.ts', 'second')
  })

  it('cancels all pending timers when hook unmounts', async () => {
    const { result, unmount } = renderHook(() => useAutoSave())
    const apiWrite = (globalThis as unknown as { api: { writeFile: ReturnType<typeof vi.fn> } }).api.writeFile

    act(() => {
      result.current.scheduleAutoSave('/workspace/a.ts', 'A')
      result.current.scheduleAutoSave('/workspace/b.ts', 'B')
    })

    unmount()

    await act(async () => {
      vi.advanceTimersByTime(2000)
      await Promise.resolve()
    })

    expect(apiWrite).not.toHaveBeenCalled()
  })

  it('uses defaults for invalid persisted autoSaveDelay values', async () => {
    localStorage.setItem(
      'orion-editor-settings',
      JSON.stringify({ autoSaveMode: 'afterDelay', autoSaveDelay: 'abc' })
    )

    const { result } = renderHook(() => useAutoSave())
    const apiWrite = (globalThis as unknown as { api: { writeFile: ReturnType<typeof vi.fn> } }).api.writeFile

    act(() => {
      result.current.scheduleAutoSave('/workspace/a.ts', 'A')
      vi.advanceTimersByTime(0)
    })
    expect(apiWrite).toHaveBeenCalledTimes(0)

    await act(async () => {
      vi.advanceTimersByTime(1000)
      await Promise.resolve()
    })

    expect(apiWrite).toHaveBeenCalledTimes(1)
  })

  it('ignores invalid autoSaveDelay events and keeps the previous delay', async () => {
    const { result } = renderHook(() => useAutoSave())
    const apiWrite = (globalThis as unknown as { api: { writeFile: ReturnType<typeof vi.fn> } }).api.writeFile

    act(() => {
      window.dispatchEvent(
        new CustomEvent('orion:editor-config', {
          detail: { autoSaveMode: 'afterDelay', autoSaveDelay: -100 },
        })
      )
      result.current.scheduleAutoSave('/workspace/a.ts', 'A')
      vi.advanceTimersByTime(0)
    })

    expect(apiWrite).toHaveBeenCalledTimes(0)
    await act(async () => {
      vi.advanceTimersByTime(1000)
      await Promise.resolve()
    })
    expect(apiWrite).toHaveBeenCalledTimes(1)
  })

  it('evicts the oldest recovery entry by timestamp when capacity is exceeded', async () => {
    const nowValues = [
      1000, 1100, 1200, 1300, 1400, 1500, 1600, 1700, 1800, 1900,
      2000, 2100, 2200, 2300,
    ]
    let nowIndex = 0
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => {
      const value = nowValues[nowIndex]
      nowIndex += 1
      return value
    })

    // The refreshed file is open with unsaved edits, as it is when typed in.
    useEditorStore.setState({ openFiles: [{ path: '/workspace/file-1.ts', name: 'file-1.ts', content: 'v1-updated', language: 'typescript', isModified: true, aiModified: false }] })
    const { result, unmount } = renderHook(() => useAutoSave())

    act(() => {
      for (let i = 1; i <= 10; i++) {
        result.current.scheduleAutoSave(`/workspace/file-${i}.ts`, `v${i}`)
      }
      // Refresh the oldest path so it should not be evicted on overflow. Its
      // copy is rewritten once typing in it pauses.
      result.current.scheduleAutoSave('/workspace/file-1.ts', 'v1-updated')
      vi.advanceTimersByTime(1000)
      result.current.scheduleAutoSave('/workspace/file-11.ts', 'v11')
    })

    const entries = getRecoveryEntries()
    expect(entries).toHaveLength(10)
    expect(entries.some((entry) => entry.path === '/workspace/file-1.ts')).toBe(true)
    expect(entries.some((entry) => entry.path === '/workspace/file-2.ts')).toBe(false)
    expect(entries.some((entry) => entry.path === '/workspace/file-11.ts')).toBe(true)

    unmount()
    spy.mockRestore()
  })

  it('removes stale recovery entries when stored recovery payload is invalid', async () => {
    const { result, unmount } = renderHook(() => useAutoSave())
    const recoveryKey = '/workspace/stale.ts'

    act(() => {
      result.current.scheduleAutoSave(recoveryKey, 'stale')
      vi.advanceTimersByTime(0)
    })

    const recoveryIndex = JSON.parse(localStorage.getItem('orion-recovery-index') || '{}') as Record<string, string>
    const entryKey = recoveryIndex[recoveryKey]
    expect(entryKey).toBeTruthy()

    localStorage.setItem(entryKey, '{broken-json')

    const entries = getRecoveryEntries()
    expect(entries).toHaveLength(0)
    expect(localStorage.getItem(entryKey)).toBeNull()
    expect(localStorage.getItem('orion-recovery-index')).toBe('{}')

    unmount()
  })
})

describe('recovery copies of discarded edits', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    useEditorStore.setState({ pinnedTabs: [], closeRequest: null })
    openModifiedFiles('/workspace/a.ts', '/workspace/b.ts')
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('forgets the copy of a buffer closed with Don\'t Save', () => {
    const { result } = renderHook(() => useAutoSave())
    act(() => {
      result.current.scheduleAutoSave('/workspace/a.ts', 'discard me')
      result.current.scheduleAutoSave('/workspace/b.ts', 'keep me')
      useEditorStore.getState().closeFile('/workspace/a.ts')
      useEditorStore.getState().confirmCloseRequest()
    })
    expect(getRecoveryEntries().map((e) => e.path)).toEqual(['/workspace/b.ts'])
  })

  it('does not bring a buffer closed with Don\'t Save back when the typing pause ends', () => {
    const { result } = renderHook(() => useAutoSave())
    act(() => {
      result.current.scheduleAutoSave('/workspace/a.ts', 'discard')
      result.current.scheduleAutoSave('/workspace/a.ts', 'discard me')
      useEditorStore.getState().closeFile('/workspace/a.ts')
      useEditorStore.getState().confirmCloseRequest()
    })
    act(() => { vi.advanceTimersByTime(5000) })
    expect(getRecoveryEntries().map((e) => e.path)).not.toContain('/workspace/a.ts')
  })

  it('keeps the copy the last session left when a clean tab of that file is closed', () => {
    const { result } = renderHook(() => useAutoSave())
    act(() => result.current.scheduleAutoSave('/workspace/a.ts', 'unsaved last session'))
    // The next launch starts with an empty editor and this localStorage...
    const leftBehind = { ...localStorage }
    useEditorStore.setState({ openFiles: [] })
    for (const [key, value] of Object.entries(leftBehind)) localStorage.setItem(key, value)
    setPreviousSessionAside()
    // ...and the file is opened from disk (clean) and closed again.
    useEditorStore.getState().openFile({ path: '/workspace/a.ts', name: 'a.ts', content: 'disk', language: 'typescript', isModified: false, aiModified: false })
    useEditorStore.getState().closeFile('/workspace/a.ts')
    expect(useEditorStore.getState().openFiles).toEqual([])
    expect(getPreviousSessionEntries().map((e) => e.content)).toEqual(['unsaved last session'])
  })

  it('tells what the last session left from copies still undecided from before it', () => {
    const { result } = renderHook(() => useAutoSave())
    const restart = () => {
      const leftBehind = { ...localStorage }
      useEditorStore.setState({ openFiles: [] })
      for (const [key, value] of Object.entries(leftBehind)) localStorage.setItem(key, value)
      setPreviousSessionAside()
    }
    act(() => result.current.scheduleAutoSave('/workspace/a.ts', 'crashed'))
    restart()
    expect(getLastSessionEntries().map((e) => e.path)).toEqual(['/workspace/a.ts'])
    restart()
    expect(getLastSessionEntries()).toEqual([])
    expect(getPreviousSessionEntries().map((e) => e.path)).toEqual(['/workspace/a.ts'])
  })

  it('forgets the copy of a buffer reloaded from disk', () => {
    const { result } = renderHook(() => useAutoSave())
    act(() => {
      result.current.scheduleAutoSave('/workspace/a.ts', 'discard me')
      useEditorStore.getState().reloadFileContent('/workspace/a.ts', 'disk version')
    })
    expect(getRecoveryEntries()).toEqual([])
  })
})

describe('restoreRecoveryEntries', () => {
  let readFile: ReturnType<typeof vi.fn>

  /** What a session leaves behind when it crashes while `/workspace/a.ts` holds unsaved edits. */
  function crashWithUnsavedEdit(diskWhenEditing: string, edit: string) {
    useEditorStore.setState({
      openFiles: [{ path: '/workspace/a.ts', name: 'a.ts', content: diskWhenEditing, language: 'typescript', isModified: false, aiModified: false }],
    })
    const { result, unmount } = renderHook(() => useAutoSave())
    act(() => {
      useEditorStore.getState().updateFileContent('/workspace/a.ts', edit)
      result.current.scheduleAutoSave('/workspace/a.ts', edit)
    })
    unmount()
    // The next launch starts with an empty editor and this localStorage.
    const leftBehind = { ...localStorage }
    useEditorStore.setState({ openFiles: [], activeFilePath: null })
    for (const [key, value] of Object.entries(leftBehind)) localStorage.setItem(key, value)
    setPreviousSessionAside()
    // A file read here would mark the disk text as seen by the editor.
    expect(readFile).not.toHaveBeenCalled()
  }

  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    readFile = vi.fn()
    ;(globalThis as unknown as { api: Record<string, unknown> }).api = {
      writeFile: vi.fn().mockResolvedValue({ success: true }),
      readFile,
    }
    useEditorStore.setState({ openFiles: [], activeFilePath: null, previewPath: null, pinnedTabs: [] })
    useToastStore.setState({ toasts: [] })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  const restored = () => useEditorStore.getState().openFiles.find((f) => f.path === '/workspace/a.ts')

  it('restores edits to a file that is unchanged since they began, ready for auto-save', async () => {
    crashWithUnsavedEdit('original', 'my edit')
    readFile.mockResolvedValue({ content: 'original', language: 'typescript' })
    await restoreRecoveryEntries(getPreviousSessionEntries())
    expect(restored()).toMatchObject({ content: 'my edit', isModified: true })
    expect(restored()?.hasExternalChange).toBeFalsy()
  })

  it('flags a file that changed on disk since, so auto-save does not write over it', async () => {
    crashWithUnsavedEdit('original', 'my edit')
    readFile.mockResolvedValue({ content: 'changed by git pull', language: 'typescript' })
    await restoreRecoveryEntries(getPreviousSessionEntries())
    expect(restored()).toMatchObject({ content: 'my edit', isModified: true, hasExternalChange: true })
    expect(canAutoSave(restored())).toBe(false)
  })

  it('drops a copy the file already holds', async () => {
    crashWithUnsavedEdit('original', 'saved elsewhere')
    readFile.mockResolvedValue({ content: 'saved elsewhere', language: 'typescript' })
    await restoreRecoveryEntries(getPreviousSessionEntries())
    expect(restored()).toBeUndefined()
    expect(getPreviousSessionEntries()).toEqual([])
  })

  it('opens the text of a file that cannot be read in a new tab, and says so', async () => {
    crashWithUnsavedEdit('original', 'my edit')
    readFile.mockRejectedValue(new Error('Refused file path: outside workspace root'))
    await restoreRecoveryEntries(getPreviousSessionEntries())
    expect(restored()).toBeUndefined()
    const [tab] = useEditorStore.getState().openFiles
    expect(tab).toMatchObject({ name: 'a.ts (recovered)', content: 'my edit', isModified: true })
    // Saved only where the user says, never over the file that could not be read.
    expect(needsSaveLocation(tab.path)).toBe(true)
    expect(useToastStore.getState().toasts.map((t) => t.message)).toEqual([
      'Opened the recovered text of a.ts in a new tab: it could not be read (Refused file path: outside workspace root)',
    ])
    // The new tab has a copy of its own now.
    expect(getPreviousSessionEntries()).toEqual([])
    expect(getRecoveryEntries()).toMatchObject([{ path: tab.path, content: 'my edit' }])
  })

  it('restores a file that was deleted since, marked as deleted so auto-save does not write it', async () => {
    crashWithUnsavedEdit('original', 'my edit')
    readFile.mockRejectedValue(new Error("Error invoking remote method 'fs:read-file': Error: ENOENT: no such file or directory, stat '/workspace/a.ts'"))
    await restoreRecoveryEntries(getPreviousSessionEntries())
    expect(restored()).toMatchObject({ content: 'my edit', isModified: true, isDeletedOnDisk: true })
    expect(canAutoSave(restored())).toBe(false)
    expect(useToastStore.getState().toasts[0].message).toContain('a.ts no longer exists on disk')
  })

  it('keeps what the last session left when the file is edited, saved or closed before the user answers', async () => {
    crashWithUnsavedEdit('original', 'my edit')
    const { result } = renderHook(() => useAutoSave())
    const type = (text: string) => act(() => {
      useEditorStore.getState().updateFileContent('/workspace/a.ts', text)
      result.current.scheduleAutoSave('/workspace/a.ts', text)
    })
    useEditorStore.getState().openFile({ path: '/workspace/a.ts', name: 'a.ts', content: 'original', language: 'typescript', isModified: false, aiModified: false })
    type('typed at once')
    await act(async () => { await vi.advanceTimersByTimeAsync(6000) })
    expect(restored()?.isModified).toBe(false) // auto-saved
    expect(getPreviousSessionEntries()).toMatchObject([{ content: 'my edit' }])

    // The tab has edits of its own when the user says Restore: both texts stay.
    type('typed later')
    readFile.mockResolvedValue({ content: 'typed at once', language: 'typescript' })
    await restoreRecoveryEntries(getPreviousSessionEntries())
    expect(useEditorStore.getState().openFiles.map((f) => f.content)).toEqual(['typed later', 'my edit'])
    expect(useToastStore.getState().toasts.at(-1)?.message).toBe('Opened the recovered text of a.ts in a new tab: it has newer edits')
  })

  it('offers copies nobody answered about again at the next launch, with the newer ones', () => {
    crashWithUnsavedEdit('original', 'first crash')
    vi.advanceTimersByTime(1000)
    crashWithUnsavedEdit('original', 'second crash')
    expect(getPreviousSessionEntries().map((e) => e.content)).toEqual(['second crash', 'first crash'])
  })

  it('still knows the file changed since after a second crash', async () => {
    crashWithUnsavedEdit('original', 'my edit')
    readFile.mockResolvedValue({ content: 'changed by git pull', language: 'typescript' })
    useEditorStore.getState().openFile({ path: '/workspace/a.ts', name: 'a.ts', content: 'changed by git pull', language: 'typescript', isModified: false, aiModified: false })
    await restoreRecoveryEntries(getPreviousSessionEntries())
    setPreviousSessionAside()
    useEditorStore.setState({ openFiles: [] })
    await restoreRecoveryEntries(getPreviousSessionEntries())
    expect(restored()).toMatchObject({ content: 'my edit', hasExternalChange: true })
  })

  it('keeps the last session\'s copy when storage has no room for the restored buffer\'s own', async () => {
    crashWithUnsavedEdit('original', 'my edit')
    readFile.mockResolvedValue({ content: 'original', language: 'typescript' })
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })
    try {
      await restoreRecoveryEntries(getPreviousSessionEntries())
    } finally {
      setItem.mockRestore()
    }
    expect(restored()?.content).toBe('my edit')
    expect(getPreviousSessionEntries()).toMatchObject([{ content: 'my edit' }])
  })

  it('asks after launch: Discard drops only the old copies, and answering twice does nothing more', async () => {
    crashWithUnsavedEdit('original', 'my edit')
    readFile.mockResolvedValue({ content: 'original', language: 'typescript' })
    const autoSave = renderHook(() => useAutoSave())
    renderHook(() => useRecoveryCheck())
    act(() => {
      autoSave.result.current.scheduleAutoSave('/workspace/b.ts', 'this session')
      vi.advanceTimersByTime(2000)
    })
    const question = useToastStore.getState().toasts.find((t) => t.message.startsWith('Found unsaved changes to 1 file'))!
    question.secondaryAction!.onClick()
    expect(getPreviousSessionEntries()).toEqual([])
    expect(getRecoveryEntries()).toMatchObject([{ path: '/workspace/b.ts' }])
    await act(async () => { question.action!.onClick() })
    expect(restored()).toBeUndefined()
  })

  it('reopens the folder the edits were made in when no folder is open yet', async () => {
    useFileStore.setState({ rootPath: '/workspace' })
    crashWithUnsavedEdit('original', 'my edit')
    // The next launch starts with no folder open, and reads need one.
    useFileStore.setState({ rootPath: null })
    const opener = vi.fn(async (root: string) => {
      useFileStore.setState({ rootPath: root })
      return true
    })
    setWorkspaceOpener(opener)
    readFile.mockImplementation(async () => {
      if (!useFileStore.getState().rootPath) throw new Error('No workspace root is open')
      return { content: 'original', language: 'typescript' }
    })
    try {
      await restoreRecoveryEntries(getPreviousSessionEntries())
    } finally {
      setWorkspaceOpener(null)
      useFileStore.setState({ rootPath: null })
    }
    expect(opener).toHaveBeenCalledWith('/workspace')
    expect(restored()).toMatchObject({ content: 'my edit', isModified: true })
  })

  it('leaves a folder the user opened since alone', async () => {
    useFileStore.setState({ rootPath: '/workspace' })
    crashWithUnsavedEdit('original', 'my edit')
    useFileStore.setState({ rootPath: '/other' })
    const opener = vi.fn(async () => true)
    setWorkspaceOpener(opener)
    readFile.mockResolvedValue({ content: 'original', language: 'typescript' })
    try {
      await restoreRecoveryEntries(getPreviousSessionEntries())
    } finally {
      setWorkspaceOpener(null)
      useFileStore.setState({ rootPath: null })
    }
    expect(opener).not.toHaveBeenCalled()
  })
})

describe('auto-save while typing', () => {
  let writeFile: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    writeFile = vi.fn().mockResolvedValue({ success: true })
    ;(globalThis as unknown as { api: Record<string, unknown> }).api = { writeFile }
    useToastStore.setState({ toasts: [] })
    openModifiedFiles('/workspace/a.ts')
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('copies a buffer for recovery when typing starts and when it pauses, not on every keystroke', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const { result } = renderHook(() => useAutoSave())
    const copies = () => setItem.mock.calls.filter(([key]) => key.startsWith('orion-recovery-') && !key.includes('index') && !key.includes('base')).map(([, v]) => JSON.parse(v).content)
    act(() => {
      for (const text of ['a', 'ab', 'abc', 'abcd']) {
        useEditorStore.getState().updateFileContent('/workspace/a.ts', text)
        result.current.scheduleAutoSave('/workspace/a.ts', text)
        vi.advanceTimersByTime(100)
      }
    })
    expect(copies()).toEqual(['a'])
    act(() => { vi.advanceTimersByTime(1000) })
    expect(copies()).toEqual(['a', 'abcd'])
    expect(getRecoveryEntries().map((e) => e.content)).toEqual(['abcd'])
    setItem.mockRestore()
  })

  it('keeps a recovery copy when local history has filled the storage', () => {
    // Full as long as the local history is stored.
    const realSetItem = Storage.prototype.setItem
    localStorage.setItem('orion-file-history', '{"/w/a.ts":[]}')
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (key !== 'orion-file-history' && this.getItem('orion-file-history')) throw new DOMException('full', 'QuotaExceededError')
      realSetItem.call(this, key, value)
    })
    try {
      const { result } = renderHook(() => useAutoSave())
      act(() => {
        useEditorStore.getState().updateFileContent('/workspace/a.ts', 'unsaved')
        result.current.scheduleAutoSave('/workspace/a.ts', 'unsaved')
        vi.advanceTimersByTime(100)
      })
      expect(getRecoveryEntries().map((e) => e.content)).toEqual(['unsaved'])
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('writes many files a few at a time and marks them as saved in few updates', async () => {
    const paths = Array.from({ length: 60 }, (_, i) => `/workspace/m${i}.ts`)
    openModifiedFiles(...paths)
    const finish: Array<() => void> = []
    writeFile.mockImplementation(() => new Promise((resolve) => { finish.push(() => resolve({ success: true })) }))
    const updates = vi.fn()
    const unsubscribe = useEditorStore.subscribe(updates)
    const { result } = renderHook(() => useAutoSave())
    const contentOf = (path: string) => useEditorStore.getState().openFiles.find((f) => f.path === path)!.content
    await act(async () => {
      for (const path of paths) result.current.scheduleAutoSave(path, contentOf(path))
      await vi.advanceTimersByTimeAsync(1000)
    })
    let most = 0
    while (finish.length > 0) {
      most = Math.max(most, finish.length)
      await act(async () => {
        finish.splice(0).forEach((done) => done())
        await vi.advanceTimersByTimeAsync(0)
      })
    }
    unsubscribe()
    expect(most).toBeLessThanOrEqual(8)
    expect(writeFile).toHaveBeenCalledTimes(60)
    expect(useEditorStore.getState().openFiles.some((f) => f.isModified)).toBe(false)
    expect(getRecoveryEntries()).toEqual([])
    expect(updates.mock.calls.length).toBeLessThan(10)
  })

  it('writes the newest text of a file that was edited while it waited for its turn', async () => {
    const paths = Array.from({ length: 9 }, (_, i) => `/workspace/m${i}.ts`)
    openModifiedFiles(...paths)
    const finish: Array<() => void> = []
    writeFile.mockImplementation(() => new Promise((resolve) => { finish.push(() => resolve({ success: true })) }))
    const { result } = renderHook(() => useAutoSave())
    await act(async () => {
      for (const path of paths) result.current.scheduleAutoSave(path, '')
      await vi.advanceTimersByTimeAsync(1000)
    })
    expect(writeFile).toHaveBeenCalledTimes(8)
    useEditorStore.getState().updateFileContent(paths[8], 'newer')
    while (finish.length > 0) {
      await act(async () => {
        finish.splice(0).forEach((done) => done())
        await vi.advanceTimersByTimeAsync(0)
      })
    }
    expect(writeFile.mock.calls.filter(([path]) => path === paths[8]).map(([, text]) => text)).toEqual(['newer'])
    expect(useEditorStore.getState().openFiles.some((f) => f.isModified)).toBe(false)
  })

  it('does not report a write that worked as failed when marking it as saved throws', async () => {
    const markAllSaved = vi.spyOn(useEditorStore.getState(), 'markAllSaved')
    const { result } = renderHook(() => useAutoSave())
    act(() => {
      useEditorStore.getState().updateFileContent('/workspace/a.ts', 'x')
      result.current.scheduleAutoSave('/workspace/a.ts', 'x')
    })
    const failure = new Error('Minified React error #185')
    markAllSaved.mockImplementationOnce(() => { throw failure })
    const uncaught: unknown[] = []
    const onRejection = (reason: unknown) => { uncaught.push(reason) }
    process.on('unhandledRejection', onRejection)
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    vi.useRealTimers()
    await new Promise((resolve) => setTimeout(resolve, 0))
    process.off('unhandledRejection', onRejection)
    markAllSaved.mockRestore()
    expect(uncaught).toEqual([failure])
    expect(useToastStore.getState().toasts).toEqual([])
  })

  it('reports a file it cannot write once, instead of failing silently', async () => {
    writeFile.mockResolvedValue({ success: false, error: 'outside workspace root' })
    const { result } = renderHook(() => useAutoSave())
    for (const text of ['x', 'xy']) {
      useEditorStore.getState().updateFileContent('/workspace/a.ts', text)
      act(() => { result.current.scheduleAutoSave('/workspace/a.ts', text) })
      await act(async () => {
        vi.advanceTimersByTime(1000)
        await Promise.resolve()
        await Promise.resolve()
      })
    }
    expect(writeFile).toHaveBeenCalledTimes(2)
    const errors = useToastStore.getState().toasts.filter((t) => t.type === 'error').map((t) => t.message)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatch(/^Auto-save could not write a\.ts: .*outside workspace root/)
  })
})
