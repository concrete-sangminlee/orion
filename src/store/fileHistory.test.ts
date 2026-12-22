/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pruneOldest, setItemOverHistory, useFileHistoryStore, type FileSnapshot } from './fileHistory'

function snap(path: string, id: string, timestamp: number, content: string): FileSnapshot {
  return { id, path, content, timestamp, label: 'Saved', size: content.length, trigger: 'save', linesAdded: 0, linesRemoved: 0 }
}

const serializedLength = (map: Map<string, FileSnapshot[]>) => JSON.stringify(Object.fromEntries(map)).length

function sample(): Map<string, FileSnapshot[]> {
  return new Map([
    ['/w/a.ts', [snap('/w/a.ts', 'a3', 30, 'x'.repeat(40)), snap('/w/a.ts', 'a2', 20, 'y'.repeat(25)), snap('/w/a.ts', 'a1', 10, 'z')]],
    ['/w/b.ts', [snap('/w/b.ts', 'b2', 25, 'q'.repeat(60)), snap('/w/b.ts', 'b1', 5, 'r'.repeat(10))]],
    ['/w/"c".ts', [snap('/w/"c".ts', 'c1', 15, 's'.repeat(5))]],
  ])
}

const ids = (map: Map<string, FileSnapshot[]>) => [...map].map(([path, snaps]) => [path, snaps.map((s) => s.id)])

describe('pruneOldest', () => {
  it('fits every limit, and drops nothing more once it does', () => {
    const full = serializedLength(sample())
    for (let limit = 2; limit <= full + 10; limit += 7) {
      const map = sample()
      pruneOldest(map, limit)
      expect(serializedLength(map)).toBeLessThanOrEqual(limit)
      const kept = new Set([...map.values()].flat().map((s) => s.id))
      for (const { id } of [...sample().values()].flat().filter((s) => !kept.has(s.id))) {
        const withOneMore = new Map([...sample()]
          .map(([path, snaps]) => [path, snaps.filter((s) => kept.has(s.id) || s.id === id)] as const)
          .filter(([, snaps]) => snaps.length > 0))
        expect(serializedLength(withOneMore)).toBeGreaterThan(limit)
      }
    }
  })

  it('takes only from files over their share, however new their snapshots are', () => {
    const map = sample()
    const small = serializedLength(map)
    map.set('/w/big.csv', [snap('/w/big.csv', 'g3', 99, 'g'.repeat(900)), snap('/w/big.csv', 'g2', 98, 'g'.repeat(900)), snap('/w/big.csv', 'g1', 97, 'g'.repeat(900))])
    pruneOldest(map, small + 1200)
    expect(ids(map)).toEqual([...ids(sample()), ['/w/big.csv', ['g3']]])
    pruneOldest(map, small + 200)
    expect(ids(map)).toEqual(ids(sample()))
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
    expect(map.get('/w/a.ts')!.map((s) => s.id)).toEqual(['a3', 'a2'])
    expect(map.get('/w/a.ts')).not.toBe(originalA)
    expect(map.get('/w/b.ts')).toBe(originalB)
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

  const storedPaths = () => Object.keys(JSON.parse(store.get(HISTORY) ?? '{}'))
  const small = ['/w/0.ts', '/w/1.ts', '/w/2.ts', '/w/3.ts', '/w/4.ts']

  it.each([1_900_000, 3_000_000])('a file of %i characters costs no other file its history', (size) => {
    saveVersions(20, 1000)
    for (const version of ['a', 'b']) useFileHistoryStore.getState().addSnapshot('/w/big.csv', version.repeat(size), 'Saved')
    const { getSnapshots, sessionOnly } = useFileHistoryStore.getState()
    for (const path of small) {
      expect(getSnapshots(path)).toHaveLength(4)
      expect(getSnapshots(path).some((s) => sessionOnly.has(s.id))).toBe(false)
    }
    expect(storedVersions().filter((v) => v >= 0)).toHaveLength(20)
    // The newest that fits is stored; the rest can be restored until the app closes.
    const fits = size < 2_000_000
    expect(storedPaths().includes('/w/big.csv')).toBe(fits)
    expect(getSnapshots('/w/big.csv').map((s) => sessionOnly.has(s.id))).toEqual([!fits, true])
  })

  it('bounds what it keeps in memory', () => {
    saveVersions(5, 1000)
    for (const version of ['a', 'b', 'c', 'd']) useFileHistoryStore.getState().addSnapshot('/w/big.csv', version.repeat(3_000_000), 'Saved')
    useFileHistoryStore.getState().addSnapshot('/w/huge.log', 'h'.repeat(9_000_000), 'Saved')
    const { getSnapshots, snapshots } = useFileHistoryStore.getState()
    expect(getSnapshots('/w/big.csv').map((s) => s.content[0])).toEqual(['d', 'c'])
    expect(snapshots.has('/w/huge.log')).toBe(false)
    for (const path of small) expect(getSnapshots(path)).toHaveLength(1)
  })

  it('makes room for a more important write from the big file, not the small ones', () => {
    saveVersions(20, 1000)
    useFileHistoryStore.getState().addSnapshot('/w/mid.csv', 'm'.repeat(900_000), 'Saved')
    setItemOverHistory('orion-chat', 'c'.repeat(quota - 600_000))
    expect(storedVersions().filter((v) => v >= 0)).toHaveLength(20)
    const { getSnapshots, sessionOnly } = useFileHistoryStore.getState()
    expect(sessionOnly).toEqual(new Set(getSnapshots('/w/mid.csv').map((s) => s.id)))
  })

  it('cuts a history an older version stored only down to the cap', async () => {
    const old = Object.fromEntries(Array.from({ length: 48 }, (_, i) => [`/w/${i}.ts`, [snap(`/w/${i}.ts`, `s${i}`, i, `v${i} ${'x'.repeat(100_000)}`)]]))
    store.set(HISTORY, JSON.stringify(old))
    vi.resetModules()
    const fresh = await import('./fileHistory')
    fresh.useFileHistoryStore.getState().addSnapshot('/w/new.ts', 'v999 new', 'Saved')
    expect(fresh.useFileHistoryStore.getState().snapshots.size).toBe(49)
    const stored = storedVersions()
    expect(stored[0]).toBe(999)
    // About 2 Mi characters of 100,000 each, the newest ones.
    expect(stored.slice(1)).toEqual(Array.from({ length: 20 }, (_, i) => 47 - i))
  })

  it('gives up, rather than looping, when nothing at all can be stored', () => {
    store.set('orion-chat', 'c'.repeat(quota - 10))
    useFileHistoryStore.setState({ snapshots: new Map([['/w/empty.ts', []]]) })
    saveVersions(1, 10)
    expect(useFileHistoryStore.getState().sessionOnly.size).toBe(1)
  })
})
