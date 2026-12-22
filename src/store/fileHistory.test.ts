/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pruneOldest, setItemOverHistory, useFileHistoryStore, type FileSnapshot } from './fileHistory'

function snap(path: string, id: string, timestamp: number, content: string): FileSnapshot {
  return { id, path, content, timestamp, label: 'Saved', size: content.length, trigger: 'save', linesAdded: 0, linesRemoved: 0 }
}

const serializedLength = (map: Map<string, FileSnapshot[]>) => JSON.stringify(Object.fromEntries(map)).length

/** The original algorithm: re-serialize after every removal. */
function referencePrune(map: Map<string, FileSnapshot[]>, limit: number) {
  const all: { path: string; snapshot: FileSnapshot }[] = []
  for (const [path, snaps] of map) snaps.forEach((snapshot) => all.push({ path, snapshot }))
  all.sort((a, b) => a.snapshot.timestamp - b.snapshot.timestamp)
  for (const { path, snapshot } of all) {
    if (serializedLength(map) <= limit) break
    const snaps = map.get(path)!.filter((s) => s.id !== snapshot.id)
    if (snaps.length === 0) map.delete(path)
    else map.set(path, snaps)
  }
}

function sample(): Map<string, FileSnapshot[]> {
  return new Map([
    ['/w/a.ts', [snap('/w/a.ts', 'a3', 30, 'x'.repeat(40)), snap('/w/a.ts', 'a2', 20, 'y'.repeat(25)), snap('/w/a.ts', 'a1', 10, 'z')]],
    ['/w/b.ts', [snap('/w/b.ts', 'b2', 25, 'q'.repeat(60)), snap('/w/b.ts', 'b1', 5, 'r'.repeat(10))]],
    ['/w/"c".ts', [snap('/w/"c".ts', 'c1', 15, 's'.repeat(5))]],
  ])
}

const ids = (map: Map<string, FileSnapshot[]>) => [...map].map(([path, snaps]) => [path, snaps.map((s) => s.id)])

describe('pruneOldest', () => {
  it('drops the oldest snapshots across files exactly as re-serializing after each removal would', () => {
    const full = serializedLength(sample())
    for (let limit = 0; limit <= full + 10; limit += 7) {
      const expected = sample()
      referencePrune(expected, limit)
      const actual = sample()
      pruneOldest(actual, limit)
      expect(ids(actual)).toEqual(ids(expected))
    }
  })

  it('leaves the map untouched when it already fits', () => {
    const map = sample()
    const before = ids(map)
    pruneOldest(map, serializedLength(map))
    expect(ids(map)).toEqual(before)
  })

  it('replaces arrays instead of mutating ones the previous state may share', () => {
    const map = sample()
    const originalA = map.get('/w/a.ts')!
    const originalB = map.get('/w/b.ts')!
    pruneOldest(map, serializedLength(map) - 1)
    expect(originalA.map((s) => s.id)).toEqual(['a3', 'a2', 'a1'])
    expect(originalB.map((s) => s.id)).toEqual(['b2', 'b1'])
    expect(map.get('/w/b.ts')!.map((s) => s.id)).toEqual(['b2'])
    expect(map.get('/w/b.ts')).not.toBe(originalB)
  })
})

describe('sharing localStorage with the other keys', () => {
  const HISTORY = 'orion-file-history'
  let quota: number
  let store: Map<string, string>

  beforeEach(() => {
    // The browser's own limit counts characters over all keys.
    quota = 5 * 1024 * 1024
    store = new Map()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      removeItem: (key: string) => void store.delete(key),
      setItem: (key: string, value: string) => {
        let used = key.length + value.length
        for (const [k, v] of store) if (k !== key) used += k.length + v.length
        if (used > quota) throw new DOMException('full', 'QuotaExceededError')
        store.set(key, value)
      },
    })
    useFileHistoryStore.setState({ snapshots: new Map() })
  })
  afterEach(() => vi.unstubAllGlobals())

  const saveVersions = (count: number, size: number) => {
    for (let i = 0; i < count; i++) useFileHistoryStore.getState().addSnapshot(`/w/${i % 5}.ts`, `v${i} ${'x'.repeat(size)}`, 'Saved')
  }
  const storedVersions = () =>
    (Object.values(JSON.parse(store.get(HISTORY) ?? '{}')) as FileSnapshot[][]).flat().map((s) => Number(s.content.slice(1).split(' ')[0])).sort((a, b) => b - a)

  it('leaves most of the storage to the other keys', () => {
    saveVersions(150, 50_000)
    expect(store.get(HISTORY)!.length).toBeLessThanOrEqual(2 * 1024 * 1024)
    expect(storedVersions()[0]).toBe(149)
  })

  it('stores the newest snapshots when the other keys leave it little room', () => {
    store.set('orion-chat', 'c'.repeat(quota - 300_000))
    saveVersions(20, 50_000)
    const kept = storedVersions()
    expect(kept[0]).toBe(19)
    expect(kept).toEqual(kept.map((_, i) => 19 - i))
  })

  it('makes room for a more important write by dropping the oldest snapshots', () => {
    saveVersions(20, 50_000)
    quota = store.get(HISTORY)!.length + 1000
    setItemOverHistory('orion-recovery', 'r'.repeat(300_000))
    expect(store.get('orion-recovery')).toHaveLength(300_000)
    expect(storedVersions()[0]).toBe(19)
  })

  it('keeps the history when the write cannot fit even without it', () => {
    saveVersions(3, 1000)
    const before = store.get(HISTORY)
    quota = 10_000
    expect(() => setItemOverHistory('huge', 'h'.repeat(20_000))).toThrow('full')
    expect(store.get(HISTORY)).toBe(before)
  })
})
