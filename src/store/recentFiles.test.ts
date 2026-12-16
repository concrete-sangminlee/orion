/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const KEY = 'orion-recent-files'

async function freshStore() {
  vi.resetModules()
  return (await import('./recentFiles')).useRecentFilesStore
}

beforeEach(() => localStorage.clear())
afterEach(() => vi.restoreAllMocks())

describe('recent files persistence', () => {
  it('starts empty instead of throwing when the stored value is not JSON', async () => {
    localStorage.setItem(KEY, '{not json')
    const store = await freshStore()
    expect(store.getState().recentFiles).toEqual([])
  })

  it('starts empty when the stored value is not an array', async () => {
    localStorage.setItem(KEY, '{"path":"/w/a.ts"}')
    const store = await freshStore()
    expect(store.getState().recentFiles).toEqual([])
  })

  it('keeps only entries with a string path', async () => {
    localStorage.setItem(KEY, JSON.stringify([
      null,
      42,
      { name: 'no-path.ts' },
      { path: 7 },
      { path: '/w/a.ts', name: 'a.ts', timestamp: 5 },
      { path: '/w/b.ts' },
    ]))
    const store = await freshStore()
    expect(store.getState().recentFiles).toEqual([
      { path: '/w/a.ts', name: 'a.ts', timestamp: 5 },
      { path: '/w/b.ts', name: 'b.ts', timestamp: 0 },
    ])
  })

  it('still records a file when storage refuses the write', async () => {
    const store = await freshStore()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError')
    })
    expect(() => store.getState().addRecentFile('/w/a.ts', 'a.ts')).not.toThrow()
    expect(store.getState().recentFiles.map((f) => f.path)).toEqual(['/w/a.ts'])
  })
})
