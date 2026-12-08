/**
 * Statute lookups against the 국가법령정보센터 Open API, from the main process
 * (the renderer's CSP allows no network). Only law names and article numbers
 * are sent; the user's OC key stays here and never appears in a returned URL.
 *
 * Answers are cached on disk, so an article read once stays readable offline:
 * a cached article younger than CACHE_FRESH_MS is served without a request,
 * and an older one is served (marked stale) when the API cannot be reached.
 */
import { LAW_API_BASE, LawApiError, articleUrl, lawPageUrl, parseArticle, parseSearch, pickLaw, searchUrl, type LawArticle, type LawSummary } from '../../shared/law/api'
import { articleLabel } from '../../shared/law/citations'

export const CACHE_FRESH_MS = 7 * 24 * 60 * 60 * 1000
export const MAX_CACHE_ENTRIES = 3_000
export const REQUEST_TIMEOUT_MS = 15_000

export interface CachedAnswer<T> {
  value: T
  /** When it was fetched (ISO). */
  fetchedAt: string
  /** True when served from cache because the API could not be reached. */
  stale: boolean
}

export interface CacheFile {
  read(): string | null
  write(contents: string): void
}

interface Entry { at: number; value: unknown }

export interface LawServiceDeps {
  fetch: (url: string, init: { signal: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>
  getKey: () => string | undefined
  cache: CacheFile
  now?: () => number
  /** The API's base URL (tests point it at a local stand-in). */
  base?: string
}

export interface LawService {
  search(query: string): Promise<CachedAnswer<LawSummary[]>>
  article(law: string, article: number, branch?: number): Promise<CachedAnswer<LawArticle>>
}

export function createLawService({ fetch, getKey, cache, now = Date.now, base = LAW_API_BASE }: LawServiceDeps): LawService {
  let entries: Map<string, Entry> | null = null

  const load = (): Map<string, Entry> => {
    if (entries) return entries
    entries = new Map()
    try {
      const parsed = JSON.parse(cache.read() ?? '{}') as Record<string, Entry>
      for (const [key, entry] of Object.entries(parsed)) {
        if (entry && typeof entry.at === 'number' && entry.value !== undefined) entries.set(key, entry)
      }
    } catch {
      // A damaged cache is only a cache.
    }
    return entries
  }

  const save = () => {
    const all = load()
    // Oldest first out.
    const kept = [...all.entries()].sort((a, b) => b[1].at - a[1].at).slice(0, MAX_CACHE_ENTRIES)
    entries = new Map(kept)
    try {
      cache.write(JSON.stringify(Object.fromEntries(kept)))
    } catch (err) {
      console.warn('[Law] Could not write the cache:', (err as Error).message)
    }
  }

  const requestJson = async (url: string): Promise<unknown> => {
    let response
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
    } catch (err) {
      throw new LawApiError(`법령정보센터에 연결하지 못했습니다 (${(err as Error).name === 'TimeoutError' ? '시간 초과' : (err as Error).message}).`, 'network')
    }
    if (!response.ok) throw new LawApiError(`법령정보센터가 HTTP ${response.status}로 응답했습니다.`, 'network')
    const body = await response.text()
    try {
      return JSON.parse(body)
    } catch {
      // Unknown IDs and some errors come back as an HTML page.
      throw new LawApiError('법령정보센터 응답이 JSON이 아닙니다. 법령명이나 조문 번호를 확인하세요.', 'not-found')
    }
  }

  /** Serve from cache when fresh; otherwise fetch, falling back to cache only when the network failed. */
  const cached = async <T>(key: string, fetchValue: (oc: string) => Promise<T>): Promise<CachedAnswer<T>> => {
    const hit = load().get(key)
    const answer = (entry: Entry, stale: boolean): CachedAnswer<T> => ({ value: entry.value as T, fetchedAt: new Date(entry.at).toISOString(), stale })
    if (hit && now() - hit.at < CACHE_FRESH_MS) return answer(hit, false)
    const oc = getKey()
    if (!oc) {
      if (hit) return answer(hit, true)
      throw new LawApiError('국가법령정보센터 OC(인증값)가 설정되지 않았습니다. 법령 조회 화면에서 입력하세요.', 'no-key')
    }
    try {
      const value = await fetchValue(oc)
      const entry = { at: now(), value }
      load().set(key, entry)
      save()
      return answer(entry, false)
    } catch (err) {
      if (hit && err instanceof LawApiError && err.code === 'network') return answer(hit, true)
      throw err
    }
  }

  const search = (query: string) => cached(`search:${query}`, async (oc) => parseSearch(await requestJson(searchUrl(oc, query, base))))

  return {
    search: (query) => {
      const q = query.trim()
      if (!q || q.length > 100) return Promise.reject(new LawApiError('법령명을 1~100자로 입력하세요.'))
      return search(q)
    },
    article: async (law, article, branch = 0) => {
      const name = law.trim()
      if (!name || name.length > 100) throw new LawApiError('법령명을 1~100자로 입력하세요.')
      if (!Number.isInteger(article) || article < 1 || article > 9999 || !Number.isInteger(branch) || branch < 0 || branch > 99) {
        throw new LawApiError('조문 번호가 올바르지 않습니다.')
      }
      return cached(`article:${name.replace(/\s+/g, '')}:${article}:${branch}`, async (oc) => {
        // Exact-name search ("…"), then the version in force.
        const found = pickLaw(parseSearch(await requestJson(searchUrl(oc, `"${name}"`, base))), name)
          ?? pickLaw(parseSearch(await requestJson(searchUrl(oc, name, base))), name)
        if (!found) throw new LawApiError(`'${name}'이라는 법령을 찾지 못했습니다. 정확한 법령명인지 확인하세요.`, 'not-found')
        const parsed = parseArticle(await requestJson(articleUrl(oc, found.id, article, branch, base)), article, branch)
        if (!parsed.lawName) {
          parsed.lawName = found.name
          parsed.url = lawPageUrl(found.name)
        }
        if (!parsed.lawId) parsed.lawId = found.id
        return parsed
      }).catch((err) => {
        if (err instanceof LawApiError) throw err
        throw new LawApiError(`${name} ${articleLabel(article, branch)} 조회 실패: ${(err as Error).message}`)
      })
    },
  }
}
