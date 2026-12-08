import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, ipcMain: { handle: () => {}, on: () => {} }, safeStorage: {} }))

const { lawApiBaseFromEnv, normalizeOc, toResult } = await import('./law')
const { LawApiError } = await import('../../shared/law/api')

describe('law IPC helpers', () => {
  it('accepts an OC that looks like an ID, and null to remove it', () => {
    expect(normalizeOc('  my.id_01-x ')).toBe('my.id_01-x')
    expect(normalizeOc(null)).toBeNull()
    for (const bad of ['', 'has space', 'a@b.com', 'x'.repeat(65), 42]) expect(() => normalizeOc(bad)).toThrow(LawApiError)
  })

  it('lets the API base be overridden only to a loopback http URL', () => {
    expect(lawApiBaseFromEnv('http://127.0.0.1:5555/DRF/')).toBe('http://127.0.0.1:5555/DRF')
    expect(lawApiBaseFromEnv('http://localhost:1/DRF')).toBe('http://localhost:1/DRF')
    for (const bad of ['https://evil.example/DRF', 'http://10.0.0.1/DRF', 'http://127.0.0.1.evil.example/', 'nonsense', undefined]) {
      expect(lawApiBaseFromEnv(bad)).toBeUndefined()
    }
  })

  it('turns errors into results the renderer can show', async () => {
    expect(await toResult(async () => ({ value: 1, fetchedAt: 't', stale: false }))).toEqual({ ok: true, value: 1, fetchedAt: 't', stale: false })
    expect(await toResult(async () => { throw new LawApiError('없음', 'not-found') })).toEqual({ ok: false, error: '없음', code: 'not-found' })
    expect(await toResult(async () => { throw new Error('boom') })).toEqual({ ok: false, error: 'boom', code: 'format' })
  })
})
