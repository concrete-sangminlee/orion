/**
 * Which files of the workspace a rename has to look at: those that mention the
 * symbol, and those they import (a barrel re-exporting it, a factory returning
 * it), without which the TypeScript service cannot connect the two.
 */
import type { FileNode } from '@shared/types'
import { parseJsonc } from '@/utils/jsonc'

const CODE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/i
/** Files with script inside another language; the TypeScript service cannot read them. */
export const EMBEDDED_CODE_EXTENSIONS = ['.vue', '.svelte', '.astro', '.mdx']
/** Generated or installed code: also what the workspace search skips. */
const SKIPPED_DIRS = new Set(['node_modules', 'dist', 'dist-electron', '__pycache__'])

export const isCodeFile = (path: string) => CODE_FILE.test(path)

const norm = (path: string) => path.replace(/\\/g, '/')
/** Paths compare without case on Windows. */
const keyOf = (path: string) => (/^[A-Za-z]:/.test(path) ? norm(path).toLowerCase() : norm(path))

/** The workspace's files by path, whatever separator the platform uses. */
export class FileIndex {
  private readonly files = new Map<string, string>()

  constructor(tree: FileNode[]) {
    const add = (nodes: FileNode[]) => {
      for (const node of nodes) {
        if (node.type === 'file') this.files.set(keyOf(node.path), node.path)
        else if (node.children && !SKIPPED_DIRS.has(node.name) && !node.name.startsWith('.')) add(node.children)
      }
    }
    add(tree)
  }

  /** The path as the tree spells it, or undefined. */
  get(path: string): string | undefined {
    return this.files.get(keyOf(path))
  }

  paths(): string[] {
    return [...this.files.values()]
  }
}

/** `relative` (with . and .. segments) from the folder `dir`, with forward slashes. */
export function joinPath(dir: string, relative: string): string {
  const segments = norm(dir).split('/')
  for (const segment of norm(relative).split('/')) {
    if (segment === '..') segments.pop()
    else if (segment && segment !== '.') segments.push(segment)
  }
  return segments.join('/')
}

const dirOf = (path: string) => norm(path).split('/').slice(0, -1).join('/')

/** tsconfig `paths` (and `baseUrl`): pattern with one `*` at most -> absolute targets, forward slashes. */
export type ImportAliases = Record<string, string[]>

/** The aliases a tsconfig.json / jsconfig.json in `dir` declares; null without any. */
export function parseImportAliases(text: string, dir: string): ImportAliases | null {
  let options: { baseUrl?: unknown; paths?: unknown } | undefined
  try {
    options = (parseJsonc(text) as { compilerOptions?: typeof options } | null)?.compilerOptions
  } catch {
    return null
  }
  const baseUrl = typeof options?.baseUrl === 'string' ? joinPath(dir, options.baseUrl) : null
  const aliases: ImportAliases = {}
  if (options?.paths && typeof options.paths === 'object') {
    for (const [pattern, targets] of Object.entries(options.paths)) {
      if (!Array.isArray(targets)) continue
      const absolute = targets.filter((t): t is string => typeof t === 'string').map((t) => joinPath(baseUrl ?? dir, t))
      if (absolute.length > 0) aliases[pattern] = absolute
    }
  }
  // Every other import may name a file from baseUrl.
  if (baseUrl) aliases['*'] ??= [`${baseUrl}/*`]
  return Object.keys(aliases).length > 0 ? aliases : null
}

const EXTENSIONS = ['.ts', '.tsx', '.d.ts', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs']

/** The workspace file an import in `fromPath` names, or undefined. */
export function resolveImport(index: FileIndex, spec: string, fromPath: string, aliases: ImportAliases | null): string | undefined {
  const bases: string[] = []
  if (/^\.\.?(?:\/|$)/.test(spec)) {
    bases.push(joinPath(dirOf(fromPath), spec))
  } else {
    for (const [pattern, targets] of Object.entries(aliases ?? {})) {
      const [before, after] = pattern.split('*')
      if (after === undefined ? spec !== pattern : !(spec.length >= before.length + after.length && spec.startsWith(before) && spec.endsWith(after))) continue
      const rest = after === undefined ? '' : spec.slice(before.length, spec.length - after.length)
      bases.push(...targets.map((target) => target.replace('*', () => rest)))
    }
  }
  for (const base of bases) {
    // `./a.js` in TypeScript names a.ts.
    const bare = base.replace(/\.([cm]?)jsx?$/i, '')
    const candidates = [
      ...(bare === base ? [] : EXTENSIONS.map((ext) => bare + ext)),
      ...(isCodeFile(base) ? [base] : []),
      ...EXTENSIONS.map((ext) => base + ext),
      ...EXTENSIONS.map((ext) => `${base}/index${ext}`),
    ]
    for (const candidate of candidates) {
      const found = index.get(candidate)
      if (found) return found
    }
  }
  return undefined
}

/** The module names a file imports or re-exports from. */
export function importedModules(text: string): string[] {
  return [...new Set([...text.matchAll(/\b(?:from|import|require)\s*\(?\s*(['"])([^'"\n]+)\1/g)].map((m) => m[2]))]
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Whether `text` holds `name` as a whole identifier. */
export function mentions(text: string, name: string): boolean {
  return text.includes(name) && new RegExp(`(?<![\\w$])${escapeRegExp(name)}(?![\\w$])`).test(text)
}

/** The modules `text` imports (or re-exports) `name` from by that name. */
export function modulesNaming(text: string, name: string): string[] {
  return [...text.matchAll(/\b(?:import|export)\b[^;'"{}]*\{([^{}]*)\}\s*from\s*(['"])([^'"\n]+)\2/g)]
    .filter((m) => mentions(m[1], name))
    .map((m) => m[3])
}

/** The modules `text` takes `name` from with require: destructured, or as a member. */
export function modulesRequiredFor(text: string, name: string): string[] {
  const required = String.raw`require\s*\(\s*(['"])([^'"\n]+)\N\s*\)`
  const call = (group: number) => required.replace('\\N', `\\${group}`)
  const member = `\\s*\\??\\.\\s*${escapeRegExp(name)}(?![\\w$])`
  return [...new Set([
    // Only the property's name counts in `{ name: other }`.
    ...[...text.matchAll(new RegExp(`\\{([^{}]*)\\}\\s*=\\s*${call(2)}`, 'g'))]
      .filter((m) => m[1].split(',').some((part) => part.split(/[:=]/)[0].trim() === name))
      .map((m) => m[3]),
    ...[...text.matchAll(new RegExp(call(1) + member, 'g'))].map((m) => m[2]),
    // From the start of the word: a long string of data took minutes.
    ...[...text.matchAll(new RegExp(`(?<![\\w$])([\\w$]+)\\s*=\\s*${call(2)}`, 'g'))]
      .filter((m) => new RegExp(`(?<![\\w$.])${escapeRegExp(m[1])}${member}`).test(text))
      .map((m) => m[3]),
  ])]
}

/** The modules a file passes on whole: `export * from`. */
export function reexportedModules(text: string): string[] {
  return [...text.matchAll(/\bexport\s*\*\s*from\s*(['"])([^'"\n]+)\1/g)].map((m) => m[2])
}

/** Whether a file exports `name` away from its declaration: `export { name }`, `export default name`, module.exports. */
export function exportsSeparately(text: string, name: string): boolean {
  return /\bexport\s*=|\bexports\b/.test(text)
    || new RegExp(`\\bexport\\s+default\\s+[^;\\n]*(?<![\\w$])${escapeRegExp(name)}(?![\\w$])`).test(text)
    || [...text.matchAll(/\bexport\s*(?:type\s*)?\{([^}]*)\}/g)].some((m) => mentions(m[1], name))
}

/** Whether a file may offer `name` to others. A guess from its text, on the generous side. */
export function mayExport(text: string, name: string): boolean {
  return exportsSeparately(text, name)
    || new RegExp(`\\bexport\\b[^;\\n]*(?<![\\w$])${escapeRegExp(name)}(?![\\w$])`).test(text)
}

/** Whether a file exports something as `name`: `export const name`, `export { x as name }`, `exports.name =`, `module.exports = { name: x }`. */
export function exportsName(text: string, name: string): boolean {
  const n = `(?<![\\w$])${escapeRegExp(name)}(?![\\w$])`
  return new RegExp(`\\bexport\\s+(?:(?:default|declare|abstract|async|const)\\s+)*(?:const|let|var|function\\s*\\*?|class|interface|type|enum|namespace)?\\s*${n}`).test(text)
    || [...text.matchAll(/\bexport\s+(?:const|let|var)\s*[{[]([^=]*)[}\]]\s*[:=]/g)].some((m) => m[1].split(',').some((part) => part.split(':').pop()!.trim() === name))
    || new RegExp(`\\bexports\\s*\\.\\s*${n}`).test(text)
    || [...text.matchAll(/\bexport\s*(?:type\s*)?\{([^}]*)\}/g)].some((m) => m[1].split(',').some((part) => part.trim().split(/\s+/).pop() === name))
    || [...text.matchAll(/\bexports\s*=\s*\{([\s\S]*)/g)].some((m) => new RegExp(`(?:^|[{,])\\s*${n}\\s*[:,}(]`).test(m[1]))
}
