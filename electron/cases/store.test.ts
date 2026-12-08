import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createCaseStore, PRIVACY_CACHE_MS } from './store'

let root: string
let clock: number
const now = () => new Date(clock)
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'orion-cases-'))
  clock = Date.parse('2026-12-08T00:00:00Z')
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

const dir = () => path.join(root, '.orion', 'cases')

describe('case store', () => {
  it('saves a case in the workspace, ignored by git, and lists it', () => {
    const store = createCaseStore(() => root, now)
    const saved = store.save({ id: 'c1', title: '가나상사', client: '홍길동', events: [{ kind: 'notice', date: '2026-11-05' }] })
    expect(fs.readFileSync(path.join(dir(), '.gitignore'), 'utf8')).toContain('*')
    expect(saved.updatedAt).toBe('2026-12-08T00:00:00.000Z')
    clock += 60_000
    const listed = store.list()
    expect(listed.cases.map((c) => [c.id, c.title, c.updatedAt])).toEqual([['c1', '가나상사', '2026-12-08T00:00:00.000Z']])
    expect(listed.root).toBe(root)
    store.remove('c1')
    expect(store.list().cases).toEqual([])
  })

  it('reports unreadable or misnamed files instead of failing the list', () => {
    const store = createCaseStore(() => root, now)
    store.save({ id: 'good', title: 'ok' })
    fs.writeFileSync(path.join(dir(), 'broken.json'), '{nope')
    fs.writeFileSync(path.join(dir(), 'other.json'), JSON.stringify({ id: 'mismatch', title: 'x' }))
    const { cases, errors } = store.list()
    expect(cases.map((c) => c.id)).toEqual(['good'])
    expect(errors).toHaveLength(2)
  })

  it('refuses bad IDs and works without a workspace', () => {
    const store = createCaseStore(() => root, now)
    expect(() => store.remove('../../etc/passwd')).toThrow('사건 ID')
    expect(() => store.save({ id: '../x', title: 't' })).toThrow()
    const none = createCaseStore(() => null, now)
    expect(none.list()).toEqual({ root: null, cases: [], errors: [] })
    expect(() => none.save({ id: 'a', title: 't' })).toThrow('작업공간')
    expect(none.privacy()).toEqual({ policy: null, policyCase: null, terms: [] })
  })

  it('tells the privacy gate about open cases, picking up edits after a short cache', () => {
    const store = createCaseStore(() => root, now)
    store.save({ id: 'c1', title: '민감 사건', client: '홍길동', aiPolicy: 'block' })
    expect(store.privacy()).toEqual({ policy: 'block', policyCase: '민감 사건', terms: ['홍길동'] })
    // An edit made outside the app.
    fs.writeFileSync(path.join(dir(), 'c1.json'), JSON.stringify({ id: 'c1', title: '민감 사건', status: 'closed' }))
    expect(store.privacy().policy).toBe('block')
    clock += PRIVACY_CACHE_MS + 1
    expect(store.privacy().policy).toBeNull()
  })
})
