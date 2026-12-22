/**
 * Fenced code blocks in AI replies, read one way everywhere: the chat's
 * rendering, its Apply and "insert code" actions, and the prompts that quote files.
 */

/** Appended by the bridge to a reply that hit the model's output cap. */
export const TRUNCATED_NOTICE = '\n\n_(응답이 모델의 출력 한도에 도달해 여기서 잘렸습니다.)_'

/** Appended to a reply that broke off for another reason: a lost connection, or the provider's content filter. */
export const INTERRUPTED_NOTICE = '\n\n_(응답이 끝나기 전에 중단되어 뒷부분이 없습니다. 다시 요청해 보세요.)_'

/** Every notice the bridge may append to an incomplete reply. */
export const REPLY_NOTICES: readonly string[] = [TRUNCATED_NOTICE, INTERRUPTED_NOTICE]

export interface FencedBlock {
  /** First word of the info string, as written ("ts", "c++"), or ''. */
  language: string
  code: string
  /** False when the text ended before the closing fence: the code is cut off or still streaming. */
  closed: boolean
  /** Index of the first line after the block. */
  next: number
}

/** Up to its indentation, 3+ backticks or tildes, then an info string (which cannot hold a backtick after backticks). */
const OPENING_FENCE = /^(\s*)(?:(`{3,})([^`]*)|(~{3,})(.*))$/

export function isFenceOpening(line: string): boolean {
  return OPENING_FENCE.test(line)
}

/** The fenced block that opens on `lines[start]`, or null when that line opens none. */
export function readFencedBlock(lines: readonly string[], start: number): FencedBlock | null {
  const opening = OPENING_FENCE.exec(lines[start])
  if (!opening) return null
  const indent = opening[1].length
  const fence = opening[2] ?? opening[4]
  const language = (opening[3] ?? opening[5]).trim().split(/\s+/)[0]
  // Closed only by the same character, at least as many times, alone on its
  // line: a ```` block can hold a ``` block.
  const closing = new RegExp(`^\\s*${fence[0]}{${fence.length},}\\s*$`)
  const code: string[] = []
  let i = start + 1
  for (; i < lines.length; i++) {
    if (closing.test(lines[i])) return { language, code: code.join('\n'), closed: true, next: i + 1 }
    // A block nested in a list is indented as a whole; that is not part of the code.
    const own = /^\s*/.exec(lines[i])![0].length
    code.push(lines[i].slice(Math.min(indent, own)))
  }
  return { language, code: code.join('\n'), closed: false, next: i }
}

export function fencedBlocks(text: string): FencedBlock[] {
  const lines = text.split(/\r?\n/)
  const blocks: FencedBlock[] = []
  for (let i = 0; i < lines.length;) {
    const block = readFencedBlock(lines, i)
    if (block) blocks.push(block)
    i = block ? block.next : i + 1
  }
  return blocks
}

/** `text` as a fenced block whose fence is longer than any inside it. */
export function fenced(text: string, language = ''): string {
  const longest = Math.max(2, ...(text.match(/`{3,}/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(longest + 1)
  return `${fence}${language}\n${text}\n${fence}`
}
