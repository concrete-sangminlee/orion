import { GIT_DIFF_TOO_LARGE } from '@shared/git-diff'

/** A diff can be many megabytes, and every rendered line costs DOM nodes. */
export const MAX_DIFF_LINES = 2000
/** A minified file is one line: the line cap alone would let megabytes through. */
export const MAX_DIFF_LINE_LENGTH = 2000

export interface DiffHunk {
  header: string
  lines: string[]
  startLine: number
  endLine: number
}

/** What an expanded row shows: hunks, or a message when there are none. */
export interface InlineDiffContent {
  hunks: DiffHunk[]
  message: string
  /** Lines of the diff left out. */
  hiddenLines: number
}

export const inlineDiffMessage = (message: string): InlineDiffContent => ({ hunks: [], message, hiddenLines: 0 })

const parseDiffIntoHunks = (diff: string, multiFile: boolean): DiffHunk[] => {
  const hunks: DiffHunk[] = []
  const lines = diff.split('\n')
  // An untracked folder's diff covers several files (multiFile): name the file
  // in each hunk header, and keep the next file's headers out of the previous hunk.
  let file = ''
  let currentHunk: DiffHunk | null = null

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      if (currentHunk) hunks.push(currentHunk)
      currentHunk = null
      file = ''
    } else if (!currentHunk && (line.startsWith('--- ') || line.startsWith('+++ '))) {
      // "+++ b/<path>", or "--- a/<path>" when the file was deleted.
      const name = line.slice(4)
      if (name !== '/dev/null') file = name.replace(/^[ab]\//, '')
    } else if (line.startsWith('@@')) {
      if (currentHunk) hunks.push(currentHunk)
      const match = line.match(/@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/)
      const header = multiFile && file ? `${file} ${line}` : line
      currentHunk = {
        header,
        lines: [header],
        startLine: match ? parseInt(match[1]) : 0,
        endLine: match ? parseInt(match[1]) + parseInt(match[2] || '1') : 0,
      }
    } else if (currentHunk && /^([ +\-\\]|$)/.test(line)) {
      currentHunk.lines.push(line)
    } else if (currentHunk) {
      // Not a diff line (e.g. main's "N more untracked files not shown"):
      // show it as a heading, not as a line of the file above.
      hunks.push(currentHunk, { header: line, lines: [line], startLine: 0, endLine: 0 })
      currentHunk = null
    }
  }
  if (currentHunk) hunks.push(currentHunk)
  return hunks
}

/** The first lines of a diff, without splitting the rest of it. */
function clipDiff(diff: string): { text: string; hiddenLines: number } {
  let end = -1
  for (let count = 0; count < MAX_DIFF_LINES; count++) {
    end = diff.indexOf('\n', end + 1)
    if (end === -1) break
  }
  let hiddenLines = 0
  if (end !== -1 && end < diff.length - 1) {
    hiddenLines = diff.endsWith('\n') ? 0 : 1
    for (let i = diff.indexOf('\n', end + 1); i !== -1; i = diff.indexOf('\n', i + 1)) hiddenLines++
  }
  // Joining copies the text: a slice would keep the whole diff in memory.
  const text = (hiddenLines > 0 ? diff.slice(0, end) : diff)
    .split('\n')
    .map((line) => (line.length > MAX_DIFF_LINE_LENGTH ? `${line.slice(0, MAX_DIFF_LINE_LENGTH)} ... (line cut)` : line))
    .join('\n')
  return { text, hiddenLines }
}

/** Prepare the answer of git:diff for display. */
export function parseInlineDiff(diff: string): InlineDiffContent {
  if (diff === GIT_DIFF_TOO_LARGE) return inlineDiffMessage('Diff too large to show')
  if (!diff) return inlineDiffMessage('No changes detected')
  const { text, hiddenLines } = clipDiff(diff)
  // Looked up in the whole diff: the second file may be past the cut.
  return { hunks: parseDiffIntoHunks(text, diff.includes('\ndiff --git ')), message: text, hiddenLines }
}
