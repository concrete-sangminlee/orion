#!/usr/bin/env node
/**
 * CI gate over `npm audit` for the whole tree (dev tooling included).
 *
 * Fails on any advisory at or above the given severity, except advisories
 * listed in scripts/audit-allowlist.json for a package that only dev tooling
 * uses, until the entry's expiry date. A new advisory for the same package,
 * the package reaching a shipped dependency, or the date passing makes the
 * gate fail again, so an exception can't quietly outlive its reason.
 *
 *   node scripts/audit-gate.mjs [high]
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const LEVELS = ['info', 'low', 'moderate', 'high', 'critical']
const atLeast = (severity, min) => LEVELS.indexOf(severity) >= LEVELS.indexOf(min)

/** Pure decision over an `npm audit --json` report and the lockfile. */
export function evaluateAudit({ report, lockfile, allowlist, min = 'high', today }) {
  const failures = []
  const waived = []
  for (const [name, vuln] of Object.entries(report.vulnerabilities ?? {})) {
    // Entries whose `via` holds only package names are dependents of the
    // package that has the advisory; that package is judged on its own.
    const advisories = vuln.via.filter((via) => typeof via === 'object' && atLeast(via.severity, min))
    if (advisories.length === 0) continue
    const ids = advisories.map((advisory) => String(advisory.url).split('/').pop())
    const installs = Object.entries(lockfile.packages ?? {}).filter(([key]) => key.endsWith(`node_modules/${name}`))
    const devOnly = installs.length > 0 && installs.every(([, pkg]) => pkg.dev === true)
    const entry = allowlist.find((item) => item.package === name)
    const unlisted = entry ? ids.filter((id) => !entry.advisories.includes(id)) : ids
    if (entry && devOnly && unlisted.length === 0 && today <= entry.expires) {
      waived.push({ name, ids, expires: entry.expires })
    } else {
      const why = !entry ? 'not in the allowlist'
        : !devOnly ? 'a shipped dependency now uses it'
          : unlisted.length ? `new advisories: ${unlisted.join(', ')}`
            : `the allowlist entry expired on ${entry.expires}`
      failures.push({ name, severity: vuln.severity, ids, why })
    }
  }
  return { failures, waived }
}

function main() {
  const min = process.argv[2] ?? 'high'
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  let output
  try {
    output = execFileSync('npm', ['audit', '--json'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, shell: process.platform === 'win32' })
  } catch (error) {
    output = error.stdout // npm audit exits non-zero when it finds anything
  }
  const { failures, waived } = evaluateAudit({
    report: JSON.parse(output),
    lockfile: JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8')),
    allowlist: JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'audit-allowlist.json'), 'utf8')),
    min,
    today: new Date().toISOString().slice(0, 10),
  })
  for (const item of waived) console.log(`allowed until ${item.expires}: ${item.name} (${item.ids.length} advisories, dev tooling only)`)
  for (const item of failures) console.error(`FAIL ${item.name} [${item.severity}] ${item.why}: ${item.ids.join(', ')}`)
  if (failures.length) process.exit(1)
  console.log(`npm audit: nothing at or above "${min}" outside the allowlist`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
