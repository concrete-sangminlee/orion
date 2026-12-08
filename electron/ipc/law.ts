import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import { LawApiError } from '../../shared/law/api'
import type { LawLookupResult } from '../../shared/ipc-contract'
import { createLawService, type CachedAnswer, type LawService } from '../law/service'
import { getLawKeyStore } from '../secrets'
import { handle } from './typed-ipc'

/** The OC is the user's ID on open.law.go.kr: letters, digits and a few marks. */
export function normalizeOc(raw: unknown): string | null {
  if (raw === null) return null
  if (typeof raw !== 'string') throw new LawApiError('OC는 문자열이어야 합니다.')
  const oc = raw.trim()
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(oc)) throw new LawApiError('OC는 영문·숫자·._- 로 된 64자 이하 값입니다 (open.law.go.kr 가입 ID).')
  return oc
}

export async function toResult<T>(run: () => Promise<CachedAnswer<T>>): Promise<LawLookupResult<T>> {
  try {
    const { value, fetchedAt, stale } = await run()
    return { ok: true, value, fetchedAt, stale }
  } catch (err) {
    if (err instanceof LawApiError) return { ok: false, error: err.message, code: err.code }
    return { ok: false, error: (err as Error).message || String(err), code: 'format' }
  }
}

/**
 * ORION_LAW_API_BASE points lookups at a local stand-in (the e2e test). Only
 * a loopback http URL is accepted, so the variable cannot send the OC elsewhere.
 */
export function lawApiBaseFromEnv(value: string | undefined): string | undefined {
  if (!value) return undefined
  try {
    const url = new URL(value)
    return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ? value.replace(/\/+$/, '') : undefined
  } catch {
    return undefined
  }
}

/** Register the statute lookup handlers. Call after app 'ready'. */
export function registerLawHandlers(): void {
  const keys = getLawKeyStore()
  const cacheFile = path.join(app.getPath('userData'), 'law-cache.json')
  const service: LawService = createLawService({
    fetch: (url, init) => fetch(url, init),
    getKey: () => keys.keys().oc,
    base: lawApiBaseFromEnv(process.env.ORION_LAW_API_BASE),
    cache: {
      read: () => {
        try {
          return fs.readFileSync(cacheFile, 'utf8')
        } catch {
          return null
        }
      },
      write: (contents) => {
        const temp = `${cacheFile}.${process.pid}.tmp`
        fs.writeFileSync(temp, contents)
        fs.renameSync(temp, cacheFile)
      },
    },
  })

  handle('law:get-key-status', async () => {
    await keys.ready()
    return { configured: keys.configured().oc, encryptionAvailable: keys.encryptionAvailable() }
  })
  handle('law:set-key', async (_event, raw: unknown) => {
    try {
      const value = normalizeOc(raw)
      const { persisted } = await keys.update({ oc: value })
      return { success: true, configured: keys.configured().oc, persisted }
    } catch (err) {
      return { success: false, error: (err as Error).message }
    }
  })
  handle('law:search', async (_event, query: unknown) => {
    await keys.ready()
    return toResult(() => service.search(typeof query === 'string' ? query : ''))
  })
  handle('law:article', async (_event, request: unknown) => {
    await keys.ready()
    const r = (request ?? {}) as { law?: unknown; article?: unknown; branch?: unknown }
    return toResult(() => service.article(typeof r.law === 'string' ? r.law : '', Number(r.article), r.branch === undefined ? 0 : Number(r.branch)))
  })
}
