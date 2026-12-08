#!/usr/bin/env node
/**
 * CI gate over `npm audit` for the whole dependency tree.
 *
 * Two rules:
 * - Shipped packages fail at `moderate` or above, with no exceptions. A
 *   package ships when the app or the CLI imports it, directly or through
 *   another package: the renderer and the CLI are bundled, so their libraries
 *   sit in devDependencies and `npm audit --omit=dev` never sees them.
 * - Everything else (dev tooling) fails at `high` or above, except advisories
 *   listed in scripts/audit-allowlist.json, until the entry's expiry date. A
 *   new advisory, the package becoming shipped, or the date passing makes the
 *   gate fail again, so an exception can't quietly outlive its reason.
 *
 *   node scripts/audit-gate.mjs
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { builtinModules } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const LEVELS = ['info', 'low', 'moderate', 'high', 'critical']
const atLeast = (severity, min) => LEVELS.indexOf(severity) >= LEVELS.indexOf(min)

/** Package name of a bare import specifier, or null for relative, aliased and built-in ones. */
export function packageOf(specifier) {
  if (!specifier || specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('@/') || specifier.startsWith('@shared/')) return null
  if (specifier.startsWith('node:') || builtinModules.includes(specifier.split('/')[0])) return null
  const parts = specifier.split('/')
  return specifier.startsWith('@') ? (parts.length > 1 ? `${parts[0]}/${parts[1]}` : null) : parts[0].split('?')[0]
}

/**
 * Bare packages imported by the shipped source (tests excluded). Parsed with
 * the TypeScript compiler so that import-looking text inside strings and
 * templates (the CLI generates code) is not mistaken for a real import.
 */
export function importedPackages(files) {
  const found = new Set()
  const add = (node) => {
    if (node && ts.isStringLiteralLike(node)) {
      const name = packageOf(node.text)
      if (name) found.add(name)
    }
  }
  for (const text of files) {
    const source = ts.createSourceFile('file.tsx', text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX)
    const visit = (node) => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && !node.importClause?.isTypeOnly && !node.isTypeOnly) add(node.moduleSpecifier)
      else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) add(node.moduleReference.expression)
      else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) add(node.arguments[0])
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  return found
}

/** Lockfile key that `from` (a lockfile key, '' for the root) resolves `name` to, as Node would. */
function resolveInLock(lockfile, from, name) {
  let base = from
  for (;;) {
    const key = base ? `${base}/node_modules/${name}` : `node_modules/${name}`
    if (lockfile.packages[key]) return key
    if (!base) return null
    const cut = base.lastIndexOf('/node_modules/')
    base = cut === -1 ? '' : base.slice(0, cut)
  }
}

/** Every lockfile entry reachable from the imported packages (the shipped set). */
export function shippedKeys(lockfile, roots) {
  const shipped = new Set()
  const queue = []
  for (const name of roots) {
    const key = resolveInLock(lockfile, '', name)
    if (key) queue.push(key)
  }
  while (queue.length) {
    const key = queue.pop()
    if (shipped.has(key)) continue
    shipped.add(key)
    const pkg = lockfile.packages[key] ?? {}
    for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies })) {
      const next = resolveInLock(lockfile, key, dep)
      if (next && !shipped.has(next)) queue.push(next)
    }
  }
  return shipped
}

/** Pure decision over an `npm audit --json` report. */
export function evaluateAudit({ report, lockfile, allowlist, shipped, today }) {
  const failures = []
  const waived = []
  for (const [name, vuln] of Object.entries(report.vulnerabilities ?? {})) {
    const isShipped = (vuln.nodes ?? [`node_modules/${name}`]).some((node) => shipped.has(node))
    const min = isShipped ? 'moderate' : 'high'
    // Entries whose `via` holds only package names are dependents of the
    // package that has the advisory; that package is judged on its own.
    const advisories = vuln.via.filter((via) => typeof via === 'object' && atLeast(via.severity, min))
    if (advisories.length === 0) continue
    const ids = advisories.map((advisory) => String(advisory.url).split('/').pop())
    const installs = Object.entries(lockfile.packages ?? {}).filter(([key]) => key === `node_modules/${name}` || key.endsWith(`/node_modules/${name}`))
    const devOnly = installs.length > 0 && installs.every(([, pkg]) => pkg.dev === true)
    const entry = allowlist.find((item) => item.package === name)
    const unlisted = entry ? ids.filter((id) => !entry.advisories.includes(id)) : ids
    if (!isShipped && entry && devOnly && unlisted.length === 0 && today <= entry.expires) {
      waived.push({ name, ids, expires: entry.expires })
    } else {
      const why = isShipped ? 'the app or the CLI ships it'
        : !entry ? 'not in the allowlist'
          : !devOnly ? 'a shipped dependency now uses it'
            : unlisted.length ? `new advisories: ${unlisted.join(', ')}`
              : `the allowlist entry expired on ${entry.expires}`
      failures.push({ name, severity: vuln.severity, ids, why })
    }
  }
  return { failures, waived }
}

function sourceFiles(dir) {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === '__tests__' || entry.name === 'node_modules' ? [] : sourceFiles(full)
    return /\.(ts|tsx|mjs|js)$/.test(entry.name) && !/\.test\.|\.d\.ts$/.test(entry.name) ? [full] : []
  })
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  let output
  try {
    output = execFileSync('npm', ['audit', '--json'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, shell: process.platform === 'win32' })
  } catch (error) {
    output = error.stdout // npm audit exits non-zero when it finds anything
  }
  const lockfile = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'))
  const files = ['src', 'electron', 'cli', 'shared'].flatMap((dir) => sourceFiles(path.join(root, dir)))
  const shipped = shippedKeys(lockfile, importedPackages(files.map((file) => fs.readFileSync(file, 'utf8'))))
  const { failures, waived } = evaluateAudit({
    report: JSON.parse(output),
    lockfile,
    allowlist: JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'audit-allowlist.json'), 'utf8')),
    shipped,
    today: new Date().toISOString().slice(0, 10),
  })
  for (const item of waived) console.log(`allowed until ${item.expires}: ${item.name} (${item.ids.length} advisories, dev tooling only)`)
  for (const item of failures) console.error(`FAIL ${item.name} [${item.severity}] ${item.why}: ${item.ids.join(', ')}`)
  if (failures.length) process.exit(1)
  console.log(`npm audit: ${shipped.size} shipped packages clean at moderate; dev tooling clean at high outside the allowlist`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
