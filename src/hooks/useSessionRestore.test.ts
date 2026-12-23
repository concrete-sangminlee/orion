/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useEditorStore } from '@/store/editor'
import { useFileStore } from '@/store/files'
import { useToastStore } from '@/store/toast'
import { useRecentFilesStore } from '@/store/recentFiles'
import { getLastSessionEntries } from './useAutoSave'
import { RESTORE_DELAY_MS, RESTORE_SESSION_KEY, useSessionRestore } from './useSessionRestore'

vi.mock('./useAutoSave', () => ({ getLastSessionEntries: vi.fn(() => []) }))

/** Delivers synchronously, to the other channels only, as another window would see it. */
class FakeChannel {
  static open = new Set<FakeChannel>()
  onmessage: ((event: { data: unknown }) => void) | null = null
  constructor(public name: string) { FakeChannel.open.add(this) }
  postMessage(data: unknown) {
    for (const other of [...FakeChannel.open]) if (other !== this && other.name === this.name) other.onmessage?.({ data })
  }
  close() { FakeChannel.open.delete(this) }
}

const readFile = vi.fn()
const openFolder = vi.fn()

const file = (path: string, content = 'typed') =>
  ({ path, name: path, content, language: 'plaintext', isModified: false, aiModified: false })
const tabs = () => useEditorStore.getState().openFiles.map((f) => f.path)
const saved = () => JSON.parse(localStorage.getItem('orion-last-session') ?? 'null')
const saveSession = (session: object = {}) =>
  localStorage.setItem('orion-last-session', JSON.stringify({ root: '/w', files: ['/w/a.ts', '/w/b.ts', '/w/c.ts'], active: '/w/b.ts', pinned: ['/w/a.ts'], ...session }))

const crashedIn = (root: string) => vi.mocked(getLastSessionEntries).mockReturnValue([
  { key: 'k', path: `${root}/x.ts`, content: '', timestamp: 1, root },
])

const start = () => renderHook(() => useSessionRestore(openFolder)).result.current
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(RESTORE_DELAY_MS) })

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('BroadcastChannel', FakeChannel)
  localStorage.clear()
  useFileStore.setState({ rootPath: null })
  useEditorStore.setState({ openFiles: [], activeFilePath: null, pinnedTabs: [] })
  vi.mocked(getLastSessionEntries).mockReturnValue([])
  useToastStore.setState({ toasts: [], queuedToasts: [], notifications: [] })
  readFile.mockReset().mockImplementation(async (path: string) => ({ content: `disk ${path}`, language: 'typescript' }))
  openFolder.mockReset().mockImplementation(async (root: string) => {
    useFileStore.setState({ rootPath: root })
    return true
  })
  ;(window as unknown as { api: unknown }).api = { readFile }
})

afterEach(() => {
  cleanup()
  FakeChannel.open.clear()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('useSessionRestore', () => {
  it('reopens what the last run had open: folder, tab order, active and pinned tab', async () => {
    start()
    await settle()
    act(() => {
      useFileStore.setState({ rootPath: '/w' })
      for (const path of ['/w/a.ts', '/w/b.ts', 'untitled-1']) useEditorStore.getState().openFile(file(path), { preview: false })
      useEditorStore.getState().setActiveFile('/w/a.ts')
      useEditorStore.getState().pinTab('/w/a.ts')
    })
    cleanup()
    useFileStore.setState({ rootPath: null })
    useEditorStore.setState({ openFiles: [], activeFilePath: null, pinnedTabs: [] })

    start()
    await settle()
    expect(openFolder).toHaveBeenCalledWith('/w')
    expect(tabs()).toEqual(['/w/a.ts', '/w/b.ts'])
    expect(useEditorStore.getState()).toMatchObject({ activeFilePath: '/w/a.ts', pinnedTabs: ['/w/a.ts'] })
    expect(useEditorStore.getState().openFiles[0]).toMatchObject({ content: 'disk /w/a.ts', isModified: false })
  })

  it('leaves out files that are gone', async () => {
    saveSession()
    readFile.mockImplementation(async (path: string) => {
      if (path === '/w/b.ts') throw new Error('ENOENT')
      return { content: '', language: 'typescript' }
    })
    start()
    await settle()
    expect(tabs()).toEqual(['/w/a.ts', '/w/c.ts'])
    expect(useEditorStore.getState().activeFilePath).toBe('/w/c.ts')
    expect(useToastStore.getState().toasts).toEqual([])
  })

  it('names the files that still exist but could not be reopened', async () => {
    saveSession({ files: ['/w/a.ts', '/other/b.ts', '/w/gone.ts'] })
    readFile.mockImplementation(async (path: string) => {
      if (path === '/other/b.ts') throw new Error("Error invoking remote method 'fs:read-file': WorkspacePathAccessError: Refused file path: outside workspace root")
      if (path === '/w/gone.ts') throw new Error("ENOENT: no such file or directory, open '/w/gone.ts'")
      return { content: '', language: 'typescript' }
    })
    start()
    await settle()
    expect(tabs()).toEqual(['/w/a.ts'])
    const messages = useToastStore.getState().toasts.map((t) => t.message)
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain('/other/b.ts')
    expect(messages[0]).not.toContain('gone.ts')
  })

  it('leaves the recent files as they were', async () => {
    saveSession()
    const before = [{ path: '/w/z.ts', name: 'z.ts', timestamp: 1 }]
    useRecentFilesStore.setState({ recentFiles: before } as never)
    start()
    await settle()
    await act(async () => { await vi.advanceTimersByTimeAsync(10) })
    expect(tabs()).toHaveLength(3)
    expect(useRecentFilesStore.getState().recentFiles).toEqual(before)
  })

  it('opens nothing and keeps the record when the folder is gone', async () => {
    saveSession()
    openFolder.mockReset().mockResolvedValue(false)
    start()
    await settle()
    expect(readFile).not.toHaveBeenCalled()
    expect(tabs()).toEqual([])
    expect(saved().files).toHaveLength(3)
  })

  it.each(['folder', 'file'] as const)('does nothing when a %s was asked for first', async (what) => {
    saveSession()
    start().markOpened(what)
    await settle()
    expect(openFolder).not.toHaveBeenCalled()
  })

  it('does nothing when a folder is open already or the setting is off', async () => {
    saveSession()
    useFileStore.setState({ rootPath: '/other' })
    start()
    await settle()
    cleanup()
    expect(openFolder).not.toHaveBeenCalled()

    saveSession()
    useFileStore.setState({ rootPath: null })
    localStorage.setItem(RESTORE_SESSION_KEY, 'false')
    start()
    await settle()
    expect(openFolder).not.toHaveBeenCalled()
  })

  it('adds no tabs of the old folder once the user opened another', async () => {
    saveSession()
    let finish = () => {}
    readFile.mockImplementation(() => new Promise((resolve) => { finish = () => resolve({ content: '', language: '' }) }))
    const { markOpened } = start()
    await settle()
    markOpened('folder')
    await act(async () => finish())
    await settle()
    expect(tabs()).toEqual([])
  })

  it('keeps a file opened meanwhile in front, with its edits', async () => {
    saveSession()
    openFolder.mockImplementation(async (root: string) => {
      useFileStore.setState({ rootPath: root })
      useEditorStore.getState().openFile(file('/w/c.ts', 'mine'), { preview: false })
      return true
    })
    start()
    await settle()
    expect(useEditorStore.getState().activeFilePath).toBe('/w/c.ts')
    expect(tabs().sort()).toEqual(['/w/a.ts', '/w/b.ts', '/w/c.ts'])
    expect(useEditorStore.getState().openFiles.find((f) => f.path === '/w/c.ts')?.content).toBe('mine')
  })

  it('does not reopen a folder another window shows', async () => {
    saveSession()
    const other = new FakeChannel('orion-windows')
    other.onmessage = () => other.postMessage({ type: 'folder', root: '/w' })
    start()
    await settle()
    expect(openFolder).not.toHaveBeenCalled()
  })

  it('tells other windows which folder it shows', async () => {
    useFileStore.setState({ rootPath: '/w' })
    start()
    const other = new FakeChannel('orion-windows')
    const heard: unknown[] = []
    other.onmessage = (event) => heard.push(event.data)
    other.postMessage({ type: 'which-folder' })
    expect(heard).toEqual([{ type: 'folder', root: '/w' }])
  })

  it('opens the folder of unsaved edits a crash left, so that they can be restored', async () => {
    saveSession()
    crashedIn('/crashed')
    start()
    await settle()
    expect(openFolder.mock.calls).toEqual([['/crashed']])
    expect(tabs()).toEqual([])
    // Nobody chose that folder: the last one and its tabs stay on record...
    expect(saved()).toMatchObject({ root: '/w', active: '/w/b.ts' })
    expect(saved().files).toHaveLength(3)
    // ...until something is opened in it.
    act(() => useEditorStore.getState().openFile(file('/crashed/y.ts'), { preview: false }))
    expect(saved()).toMatchObject({ root: '/crashed', files: ['/crashed/y.ts'] })
  })

  it('reopens the last folder and its tabs when the folder of those edits is gone', async () => {
    saveSession()
    crashedIn('/crashed')
    openFolder.mockImplementation(async (root: string) => {
      if (root === '/crashed') return false
      useFileStore.setState({ rootPath: root })
      return true
    })
    start()
    await settle()
    expect(openFolder.mock.calls).toEqual([['/crashed'], ['/w']])
    expect(tabs()).toEqual(['/w/a.ts', '/w/b.ts', '/w/c.ts'])
  })

  it('reopens the tabs too when the unsaved edits are in the last folder', async () => {
    saveSession()
    crashedIn('/w')
    start()
    await settle()
    expect(openFolder.mock.calls).toEqual([['/w']])
    expect(tabs()).toHaveLength(3)
  })

  it('survives a corrupt record', async () => {
    localStorage.setItem('orion-last-session', '{"root":5')
    start()
    await settle()
    expect(openFolder).not.toHaveBeenCalled()
  })
})
