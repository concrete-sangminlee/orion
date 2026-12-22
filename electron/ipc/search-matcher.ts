import { Worker } from 'node:worker_threads'

/** A matching line: its number, and its text as the search panel lists it. */
export interface LineMatch {
  line: number
  content: string
}

/** The first `limit` lines of `text` that `pattern` (without the `g` flag) matches. */
export function matchLines(pattern: RegExp, text: string, limit: number): LineMatch[] {
  const found: LineMatch[] = []
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length && found.length < limit; i++) {
    if (pattern.test(lines[i])) found.push({ line: i + 1, content: lines[i].trim().substring(0, 200) })
  }
  return found
}

// matchLines for the worker. Kept as source text (an eval worker): the main
// process is bundled into one file, so there is no second file to load in the
// packaged app. Must stay the same as matchLines above.
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads')
const pattern = new RegExp(workerData.source, workerData.flags)
parentPort.on('message', ({ text, limit }) => {
  const found = []
  const lines = text.split(/\\r?\\n/)
  for (let i = 0; i < lines.length && found.length < limit; i++) {
    if (pattern.test(lines[i])) found.push({ line: i + 1, content: lines[i].trim().substring(0, 200) })
  }
  parentPort.postMessage(found)
})
`

/** How long one file may take before its pattern is given up on. */
export const REGEX_FILE_TIMEOUT_MS = 5_000

export interface RegexMatcher {
  /** `matchLines` for this pattern; null once the search is aborted. One call at a time. */
  match(text: string, limit: number): Promise<LineMatch[] | null>
  dispose(): void
}

/**
 * Runs a user's regular expression in a worker thread. Some patterns, such as
 * `(a+)+$`, take practically forever on an ordinary line, and a running match
 * cannot be interrupted: in the main process that froze every window, saves
 * included. The worker is terminated when `signal` aborts or a file times out.
 */
export function createRegexMatcher(pattern: RegExp, signal: AbortSignal, timeoutMs = REGEX_FILE_TIMEOUT_MS): RegexMatcher {
  const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { source: pattern.source, flags: pattern.flags } })
  let failure: Error | null = null
  let settle: ((outcome: LineMatch[] | null | Error) => void) | null = null
  const finish = (outcome: LineMatch[] | null | Error) => {
    settle?.(outcome)
    settle = null
  }
  const onAbort = () => {
    void worker.terminate()
    finish(null)
  }
  signal.addEventListener('abort', onAbort, { once: true })
  worker.on('message', (found: LineMatch[]) => finish(found))
  worker.on('error', (err) => {
    failure = err instanceof Error ? err : new Error(String(err))
    finish(failure)
  })

  return {
    match: (text, limit) => new Promise((resolve, reject) => {
      if (signal.aborted) return resolve(null)
      if (failure) return reject(failure)
      const timer = setTimeout(() => {
        void worker.terminate()
        finish(new Error('The search was stopped: this regular expression takes too long to match. Try a simpler one.'))
      }, timeoutMs)
      settle = (outcome) => {
        clearTimeout(timer)
        if (outcome instanceof Error) reject(outcome)
        else resolve(outcome)
      }
      worker.postMessage({ text, limit })
    }),
    dispose() {
      signal.removeEventListener('abort', onAbort)
      void worker.terminate()
    },
  }
}
