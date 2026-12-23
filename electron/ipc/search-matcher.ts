import { Worker } from 'node:worker_threads'

export interface SearchMatch {
  file: string
  line: number
  /** The line as the search panel lists it. */
  content: string
}

/** A path filter of the search: tested on the path below the root, or on each of its segments. */
export interface SearchPathPattern {
  pattern: RegExp
  perSegment: boolean
}

export interface WorkspaceSearch {
  root: string
  /** The line pattern, without the `g` flag (`.test()` then keeps no state between lines). */
  pattern: RegExp
  /** The pattern is the user's own regular expression, which may take forever to match. */
  regex: boolean
  include: SearchPathPattern[]
  exclude: SearchPathPattern[]
  /** File name endings such as `.ts`. */
  extensions: string[]
  /** Names of files and folders to skip, next to all dotfiles. */
  ignore: string[]
  maxResults: number
  maxFileBytes: number
  /** A NUL byte within this many first bytes marks a binary file. */
  binarySniffBytes: number
}

// The whole walk, in a worker thread with synchronous calls: opening, reading
// and closing each file through promises took about 20 times as long as that,
// and in the main process synchronous calls would freeze every window.
//
// Kept as source text (an eval worker): the main process is bundled into one
// file, so there is no second file to load in the packaged app.
//
// `progress` is odd while a file is being matched, and changes with each file.
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads')
const fs = require('node:fs')
const path = require('node:path')
const { root, pattern, regex, include, exclude, extensions, maxResults, maxFileBytes, binarySniffBytes } = workerData.search
const progress = new Int32Array(workerData.progress)
const ignore = new Set(workerData.search.ignore)
let count = 0
let truncated = false

const covers = (filters, relPath) => filters.some(({ pattern, perSegment }) =>
  perSegment ? relPath.split('/').some((name) => pattern.test(name)) : pattern.test(relPath))

/** A file's text, or null when it is too large, binary or unreadable. */
function readText(file) {
  try {
    const stat = fs.statSync(file)
    // Opening a pipe would block this thread for good.
    if (!stat.isFile() || stat.size > maxFileBytes) return null
    const bytes = fs.readFileSync(file)
    if (bytes.subarray(0, binarySniffBytes).includes(0)) return null
    return bytes.toString('utf-8')
  } catch {
    return null
  }
}

function matchFile(file, text) {
  // Most files hold no match at all. Not for a regular expression: ^, $ and
  // lookarounds can match a line and still not match the whole text.
  if (!regex && !pattern.test(text)) return
  const found = []
  const lines = text.split(/\\r?\\n/)
  for (let i = 0; i < lines.length; i++) {
    if (!pattern.test(lines[i])) continue
    // One more than fits tells a cut-off list from a full one.
    if (count === maxResults) {
      truncated = true
      break
    }
    count++
    found.push({ file, line: i + 1, content: lines[i].trim().substring(0, 200) })
  }
  if (found.length > 0) parentPort.postMessage({ found })
}

function searchDir(dir, relDir) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (truncated) return
    if (ignore.has(entry.name) || entry.name.startsWith('.')) continue
    const fullPath = path.join(dir, entry.name)
    const relPath = relDir + entry.name
    // Filters apply before the limit: filtering the first 200 hits
    // afterwards found nothing when they all came from other files.
    if (covers(exclude, relPath)) continue
    if (entry.isDirectory()) {
      searchDir(fullPath, relPath + '/')
      continue
    }
    if (include.length > 0 && !covers(include, relPath)) continue
    if (extensions.length > 0 && !extensions.some((ext) => entry.name.endsWith(ext))) continue
    const text = readText(fullPath)
    if (text === null) continue
    Atomics.add(progress, 0, 1)
    matchFile(fullPath, text)
    Atomics.add(progress, 0, 1)
  }
}

searchDir(root, '')
parentPort.postMessage({ done: true, truncated })
`

/** How long one file may take before the regular expression is given up on. */
export const REGEX_FILE_TIMEOUT_MS = 5_000
/** The limit is noticed by looking at the progress this many times within it. */
const TIMEOUT_CHECKS = 20

type WorkerMessage = { found: SearchMatch[]; done?: undefined } | { done: true; truncated: boolean }

/**
 * Lists the matching lines of a folder's files from a worker thread. Some
 * patterns, such as `(a+)+$`, take practically forever on an ordinary line,
 * and a running match cannot be interrupted, so the worker is terminated when
 * a file times out (which rejects) or when `signal` aborts (which resolves
 * with what was found so far, marked truncated).
 */
export function searchWorkspace(
  search: WorkspaceSearch,
  signal: AbortSignal,
  timeoutMs = REGEX_FILE_TIMEOUT_MS,
): Promise<{ matches: SearchMatch[]; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const matches: SearchMatch[] = []
    if (signal.aborted) return resolve({ matches, truncated: true })

    const progress = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
    const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { search, progress: progress.buffer } })

    let settled = false
    const finish = (settle: () => void) => {
      if (settled) return
      settled = true
      clearInterval(watchdog)
      signal.removeEventListener('abort', onAbort)
      void worker.terminate()
      settle()
    }
    const onAbort = () => finish(() => resolve({ matches, truncated: true }))
    signal.addEventListener('abort', onAbort, { once: true })

    let last = 0
    let unchanged = 0
    const watchdog = search.regex ? setInterval(() => {
      const now = Atomics.load(progress, 0)
      // Even: not matching, but reading, maybe from a slow disk.
      unchanged = now === last && now % 2 !== 0 ? unchanged + 1 : 0
      last = now
      if (unchanged < TIMEOUT_CHECKS) return
      finish(() => reject(new Error('The search was stopped: this regular expression takes too long to match. Try a simpler one.')))
    }, timeoutMs / TIMEOUT_CHECKS) : undefined

    worker.on('message', (message: WorkerMessage) => {
      if (settled) return
      if (message.done) finish(() => resolve({ matches, truncated: message.truncated }))
      else matches.push(...message.found)
    })
    worker.on('error', (err) => finish(() => reject(err instanceof Error ? err : new Error(String(err)))))
    worker.on('exit', (code) => finish(() => reject(new Error(`The search stopped unexpectedly (exit code ${code})`))))
  })
}
