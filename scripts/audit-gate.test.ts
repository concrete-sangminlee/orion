import { describe, expect, it } from 'vitest'
// @ts-expect-error -- plain ESM script without type declarations
import { evaluateAudit, importedPackages, packageOf, shippedKeys } from './audit-gate.mjs'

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
  evaluateAudit({ report, lockfile: devLock, allowlist, shipped: new Set<string>(), today: '2026-12-02', ...overrides })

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

  it('fails a shipped package at moderate, allowlist or not', () => {
    const shippedReport = { vulnerabilities: { dompurify: { severity: 'moderate', via: [advisory('GHSA-ffff', 'moderate')], nodes: ['node_modules/dompurify'] } } }
    const result = run({ report: shippedReport, shipped: new Set(['node_modules/dompurify']), allowlist: [{ package: 'dompurify', advisories: ['GHSA-ffff'], expires: '2027-03-01' }] })
    expect(result.failures).toEqual([{ name: 'dompurify', severity: 'moderate', ids: ['GHSA-ffff'], why: 'the app or the CLI ships it' }])
  })

  it('judges a package by the installs the advisory names, not by its name', () => {
    const nested = { vulnerabilities: { minimatch: { severity: 'moderate', via: [advisory('GHSA-gggg', 'moderate')], nodes: ['node_modules/minimatch'] } } }
    expect(run({ report: nested, shipped: new Set(['node_modules/eslint/node_modules/minimatch']) }).failures).toEqual([])
  })
})

describe('shipped package detection', () => {
  it('maps specifiers to package names', () => {
    expect(packageOf('react-dom/client')).toBe('react-dom')
    expect(packageOf('@xterm/addon-fit')).toBe('@xterm/addon-fit')
    expect(packageOf('monaco-editor/editor/editor.worker?worker')).toBe('monaco-editor')
    for (const local of ['./a', '../b', '@/store', '@shared/ipc', 'node:fs', 'path', 'fs/promises']) expect(packageOf(local)).toBeNull()
  })

  it('reads real imports only, not import-like text in strings', () => {
    const files = [
      "import React from 'react'\nimport type { X } from 'typed-only'\nexport { y } from 'zustand'\nconst m = await import('chalk')\nconst o = require('ora')",
      "const template = `import express from 'express'`\nconst s = \"require('fastify')\"",
    ]
    expect([...importedPackages(files)].sort()).toEqual(['chalk', 'ora', 'react', 'zustand'])
  })

  it('follows dependencies through nested installs as Node resolves them', () => {
    const lockfile = {
      packages: {
        'node_modules/app-lib': { dependencies: { helper: '^2', shared: '^1' } },
        'node_modules/app-lib/node_modules/helper': { dependencies: { shared: '^1' } },
        'node_modules/helper': { dev: true },
        'node_modules/shared': {},
        'node_modules/unused': {},
      },
    }
    expect([...shippedKeys(lockfile, new Set(['app-lib']))].sort()).toEqual([
      'node_modules/app-lib', 'node_modules/app-lib/node_modules/helper', 'node_modules/shared',
    ])
  })
})
