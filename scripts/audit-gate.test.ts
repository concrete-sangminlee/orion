import { describe, expect, it } from 'vitest'
// @ts-expect-error -- plain ESM script without type declarations
import { evaluateAudit } from './audit-gate.mjs'

const advisory = (id: string, severity = 'high') => ({ url: `https://github.com/advisories/${id}`, severity })
const report = {
  vulnerabilities: {
    tar: { severity: 'high', via: [advisory('GHSA-aaaa'), advisory('GHSA-bbbb', 'moderate')] },
    'node-gyp': { severity: 'high', via: ['tar'] },
  },
}
const devLock = { packages: { 'node_modules/tar': { dev: true }, 'node_modules/node-gyp': { dev: true } } }
const allowlist = [{ package: 'tar', advisories: ['GHSA-aaaa'], expires: '2027-03-01' }]
const run = (overrides: Record<string, unknown> = {}) =>
  evaluateAudit({ report, lockfile: devLock, allowlist, min: 'high', today: '2026-12-02', ...overrides })

describe('audit gate', () => {
  it('waives listed advisories of a dev-only package before the expiry date', () => {
    expect(run()).toEqual({ failures: [], waived: [{ name: 'tar', ids: ['GHSA-aaaa'], expires: '2027-03-01' }] })
  })

  it('fails on an advisory that is not listed', () => {
    const fresh = { vulnerabilities: { tar: { severity: 'high', via: [advisory('GHSA-aaaa'), advisory('GHSA-cccc')] } } }
    expect(run({ report: fresh }).failures[0].why).toBe('new advisories: GHSA-cccc')
  })

  it('fails once a shipped dependency uses the package', () => {
    const lockfile = { packages: { 'node_modules/tar': { dev: true }, 'node_modules/electron-store/node_modules/tar': {} } }
    expect(run({ lockfile }).failures[0].why).toBe('a shipped dependency now uses it')
  })

  it('fails after the entry expires', () => {
    expect(run({ today: '2027-03-02' }).failures[0].why).toBe('the allowlist entry expired on 2027-03-01')
  })

  it('fails on a package that is not in the allowlist, and ignores what is below the level', () => {
    const other = {
      vulnerabilities: {
        lodash: { severity: 'critical', via: [advisory('GHSA-dddd', 'critical')] },
        minimatch: { severity: 'moderate', via: [advisory('GHSA-eeee', 'moderate')] },
      },
    }
    const result = run({ report: other })
    expect(result.failures.map((f: { name: string }) => f.name)).toEqual(['lodash'])
    expect(result.waived).toEqual([])
  })
})
