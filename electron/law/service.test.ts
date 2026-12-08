import { describe, expect, it, vi } from 'vitest'
import { CACHE_FRESH_MS, createLawService, MAX_CACHE_ENTRIES } from './service'

const SEARCH = { LawSearch: { totalCnt: '1', law: { 법령일련번호: '1', 현행연혁코드: '현행', 법령명한글: '국세기본법', 법령ID: '001586', 시행일자: '20260101' } } }
const ARTICLE = { 법령: { 기본정보: { 법령ID: '001586', 법령명_한글: '국세기본법', 시행일자: '20260101' }, 조문: { 조문단위: { 조문번호: '45', 조문가지번호: '2', 조문여부: '조문', 조문내용: '제45조의2(경정 등의 청구)' } } } }

function setup({ key = 'me' as string | undefined, responses = [SEARCH, ARTICLE] as unknown[] } = {}) {
  let file: string | null = null
  let clock = Date.parse('2026-12-08T00:00:00Z')
  const urls: string[] = []
  let queue = [...responses]
  const fetch = vi.fn(async (url: string) => {
    urls.push(url)
    if (!queue.length) throw new TypeError('fetch failed')
    const next = queue.shift()
    if (next instanceof Error) throw next
    return { ok: true, status: 200, text: async () => (typeof next === 'string' ? next : JSON.stringify(next)) }
  })
  const deps = { fetch, getKey: () => key, cache: { read: () => file, write: (c: string) => void (file = c) }, now: () => clock }
  return {
    service: createLawService(deps),
    reopen: () => createLawService(deps),
    urls,
    fetch,
    advance: (ms: number) => void (clock += ms),
    respond: (...next: unknown[]) => void (queue = next),
    file: () => file,
    setKey: (k: string | undefined) => void (key = k),
  }
}

describe('law service', () => {
  it('finds the law by exact name, then fetches the one article', async () => {
    const t = setup()
    const { value, stale } = await t.service.article('국세기본법', 45, 2)
    expect([value.lawName, value.title, value.text, stale]).toEqual(['국세기본법', '', '제45조의2(경정 등의 청구)', false])
    expect(decodeURIComponent(t.urls[0])).toContain('query="국세기본법"')
    expect(t.urls[1]).toContain('ID=001586&JO=004502')
  })

  it('never puts the key in what it returns or caches', async () => {
    const t = setup({ key: 'secret-oc-id' })
    const { value } = await t.service.article('국세기본법', 45, 2)
    expect(JSON.stringify(value)).not.toContain('secret-oc-id')
    expect(t.file()).not.toContain('secret-oc-id')
  })

  it('serves a fresh cached article without a request, also after a restart', async () => {
    const t = setup()
    await t.service.article('국세기본법', 45, 2)
    t.advance(CACHE_FRESH_MS - 1)
    await t.reopen().article('국세 기본법', 45, 2)
    expect(t.fetch).toHaveBeenCalledTimes(2)
  })

  it('refreshes an old entry, and falls back to it (stale) when offline', async () => {
    const t = setup()
    await t.service.article('국세기본법', 45, 2)
    t.advance(CACHE_FRESH_MS + 1)
    t.respond()
    const offline = await t.service.article('국세기본법', 45, 2)
    expect(offline.stale).toBe(true)
    expect(offline.fetchedAt).toBe('2026-12-08T00:00:00.000Z')
  })

  it('does not hide a real answer behind the cache: not-found is reported', async () => {
    const t = setup()
    await t.service.article('국세기본법', 45, 2)
    t.advance(CACHE_FRESH_MS + 1)
    t.respond({ LawSearch: { totalCnt: '0' } }, { LawSearch: { totalCnt: '0' } })
    await expect(t.service.article('국세기본법', 45, 2)).rejects.toMatchObject({ code: 'not-found' })
  })

  it('asks for a key when none is set and nothing is cached', async () => {
    const t = setup()
    t.setKey(undefined)
    await expect(t.service.article('국세기본법', 45, 2)).rejects.toMatchObject({ code: 'no-key' })
    expect(t.fetch).not.toHaveBeenCalled()
  })

  it('reports a refused key and HTML pages clearly', async () => {
    const t = setup({ responses: [{ result: '사용자 정보 검증에 실패하였습니다.', msg: 'IP주소 및 도메인주소를 등록해 주세요.' }] })
    await expect(t.service.search('국세기본법')).rejects.toMatchObject({ code: 'auth' })
    t.respond('<html>오류</html>')
    await expect(t.service.search('소득세법')).rejects.toMatchObject({ code: 'not-found' })
  })

  it('rejects bad input before any request', async () => {
    const t = setup()
    await expect(t.service.article('', 1)).rejects.toThrow('법령명')
    await expect(t.service.article('국세기본법', 0)).rejects.toThrow('조문 번호')
    await expect(t.service.article('국세기본법', 1, 100)).rejects.toThrow('조문 번호')
    expect(t.fetch).not.toHaveBeenCalled()
  })

  it('survives a damaged cache file and bounds its size', async () => {
    const t = setup()
    const damaged = createLawService({ fetch: t.fetch, getKey: () => 'me', cache: { read: () => '{oops', write: () => {} } })
    t.respond(SEARCH)
    expect((await damaged.search('국세기본법')).value).toHaveLength(1)
    expect(MAX_CACHE_ENTRIES).toBeGreaterThan(100)
  })
})
