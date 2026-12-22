/**
 * Detection and reversible masking of Korean personal and client identifiers.
 *
 * Used before text leaves the machine for a cloud AI provider. Each distinct
 * value becomes a numbered placeholder such as `[주민등록번호-1]`; the same
 * value, spelled the same way, always gets the same placeholder, so the model
 * can still tell two people apart. The mapping stays in memory on this machine, and
 * `restorePii` puts the original values back into the reply.
 *
 * The detectors lean toward masking: a missed identifier is a disclosure,
 * while an extra mask only costs the model a little context. Checksums are
 * used where the number has one and as the only signal where a bare run of
 * digits would otherwise be ambiguous.
 */

export type PiiKind =
  | 'rrn'
  | 'foreignerRn'
  | 'corporateRn'
  | 'businessRn'
  | 'card'
  | 'account'
  | 'passport'
  | 'phone'
  | 'email'
  | 'custom'

export const PII_KINDS: readonly PiiKind[] = ['rrn', 'foreignerRn', 'corporateRn', 'businessRn', 'card', 'account', 'passport', 'phone', 'email', 'custom']

/** Korean labels, used in placeholders and in the settings and log views. */
export const PII_LABELS: Readonly<Record<PiiKind, string>> = {
  rrn: '주민등록번호',
  foreignerRn: '외국인등록번호',
  corporateRn: '법인등록번호',
  businessRn: '사업자등록번호',
  card: '카드번호',
  account: '계좌번호',
  passport: '여권번호',
  phone: '전화번호',
  email: '이메일',
  custom: '지정어',
}

export interface PiiMatch {
  kind: PiiKind
  start: number
  end: number
  value: string
}

const digitsOf = (text: string) => text.replace(/\D/g, '')

// ─── Checks ──────────────────────────────────────────────────────────────────

/**
 * Birth date and century digit of a resident or foreigner registration
 * number. The 7th digit encodes century and sex: 1–4 Korean (1900s/2000s),
 * 5–8 foreigner, 9/0 Korean born in the 1800s.
 */
function registrationDateValid(digits: string): boolean {
  const yy = Number(digits.slice(0, 2))
  const mm = Number(digits.slice(2, 4))
  const dd = Number(digits.slice(4, 6))
  const g = Number(digits[6])
  const century = g === 9 || g === 0 ? 1800 : g === 1 || g === 2 || g === 5 || g === 6 ? 1900 : 2000
  const year = century + yy
  if (mm < 1 || mm > 12 || dd < 1) return false
  const days = new Date(Date.UTC(year, mm, 0)).getUTCDate()
  return dd <= days
}

/**
 * Resident (or foreigner) registration number, by its date and century
 * digit. Numbers issued since October 2020 no longer carry a check digit
 * (the last six digits after the first are random), so the old checksum
 * cannot be required.
 */
export function classifyRegistrationNumber(digits: string): 'rrn' | 'foreignerRn' | null {
  if (!/^\d{13}$/.test(digits) || !registrationDateValid(digits)) return null
  const g = Number(digits[6])
  return g >= 5 && g <= 8 ? 'foreignerRn' : 'rrn'
}

/**
 * The check digit registration numbers carried until September 2020
 * (weights 2–9, 2–5; foreigners' numbers use 13 instead of 11).
 */
export function hasRegistrationCheckDigit(digits: string): boolean {
  if (!/^\d{13}$/.test(digits)) return false
  const weights = [2, 3, 4, 5, 6, 7, 8, 9, 2, 3, 4, 5]
  let sum = 0
  for (let i = 0; i < 12; i++) sum += Number(digits[i]) * weights[i]
  const g = Number(digits[6])
  const base = g >= 5 && g <= 8 ? 13 : 11
  return (base - (sum % 11)) % 10 === Number(digits[12])
}

/**
 * A 6-7 digit number: registration numbers and 법인등록번호 share the format.
 * A valid old-style registration check digit decides it; otherwise a valid
 * corporate check digit; otherwise a real birth date.
 */
export function classifyThirteenDigits(digits: string): 'rrn' | 'foreignerRn' | 'corporateRn' | null {
  const registration = classifyRegistrationNumber(digits)
  if (registration && hasRegistrationCheckDigit(digits)) return registration
  if (isCorporateRegistrationNumber(digits)) return 'corporateRn'
  return registration
}

/** 법인등록번호 check digit: weights 1,2 alternating over the first 12 digits. */
export function isCorporateRegistrationNumber(digits: string): boolean {
  if (!/^\d{13}$/.test(digits)) return false
  let sum = 0
  for (let i = 0; i < 12; i++) sum += Number(digits[i]) * (i % 2 === 0 ? 1 : 2)
  return (10 - (sum % 10)) % 10 === Number(digits[12])
}

/** 사업자등록번호 check digit (국세청 algorithm). */
export function isBusinessRegistrationNumber(digits: string): boolean {
  if (!/^\d{10}$/.test(digits)) return false
  const weights = [1, 3, 7, 1, 3, 7, 1, 3, 5]
  let sum = 0
  for (let i = 0; i < 9; i++) sum += Number(digits[i]) * weights[i]
  sum += Math.floor((Number(digits[8]) * 5) / 10)
  return (10 - (sum % 10)) % 10 === Number(digits[9])
}

export function luhnValid(digits: string): boolean {
  if (!/^\d{12,19}$/.test(digits)) return false
  let sum = 0
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i])
    if (i % 2 === 1) {
      d *= 2
      if (d > 9) d -= 9
    }
    sum += d
  }
  return sum % 10 === 0
}

// ─── Detectors ───────────────────────────────────────────────────────────────

/**
 * Not preceded or followed by another digit, letter or hyphen-digit, so parts
 * of longer numbers are not matched. An underscore does not count: client
 * files are named `홍길동_900101-1234567.pdf`.
 */
const B = '(?<![A-Za-z0-9-])'
const E = '(?![A-Za-z0-9]|-\\d)'

/** Hyphens and the dashes Word, HWP and PDFs put in their place. */
const D = '\\-\u2010-\u2013\u2212\uFF0D'
/** A separator between digit groups: a dash that may have a space on either side, a dot or a space. */
const SEP = `(?: ?[${D}] ?|[.\u00B7\\s])`

/**
 * Bare digits joined by an underscore to letters or digits (`order_1234567891`,
 * `1_1234567891`) are part of a code identifier, where a one-digit checksum or
 * a nearby word is too weak a sign of a personal number.
 */
function inCodeIdentifier(value: string, before: string, after: string): boolean {
  return /^\d+$/.test(value) && (/[A-Za-z0-9]_$/.test(before) || /^_[A-Za-z0-9]/.test(after))
}

const REGISTRATION_CONTEXT = /(주민|외국인|rrn|jumin|resident)/i
const ACCOUNT_CONTEXT = /(계좌|통장|예금|입금|출금|송금|이체|예금주|은행|뱅크|국민|신한|우리|하나|기업|농협|수협|신협|새마을|우체국|카카오|토스|케이|산업|증권|account|acct|bank)/i
/**
 * A bank right after the number: `110-123-456789 (신한은행)`. Stricter than the
 * words before it: names that are everyday words (우리, 하나) need 은행 or to
 * stand alone in parentheses.
 */
const ACCOUNT_CONTEXT_AFTER = /^[ \t,/:]{0,3}(?:[(［[] ?[A-Za-z]{0,3}(?:국민|신한|우리|하나|기업|산업|카카오|토스|케이|SC제일|씨티) ?[)\]］]|[(［[]? ?(?:[A-Za-z]{0,3}[가-힣]{0,4}(?:은행|뱅크)|(?:KB국민|신한|NH농협|농협|수협|신협|새마을금고|우체국)(?![가-힣])|예금주|계좌))/
const PASSPORT_CONTEXT = /(여권|passport)/i
const PASSPORT_CONTEXT_AFTER = /^[ \t]{0,2}[(,/]? ?(?:여권|passport)/i

interface Detector {
  kind: PiiKind | ((value: string) => PiiKind | null)
  pattern: RegExp
  /** Accept or reject a candidate; `before` and `after` are the text on either side of it. */
  accept?: (value: string, before: string, after: string) => boolean
}

const DETECTORS: readonly Detector[] = [
  // Starts only at the beginning of a run of address characters: without the
  // lookbehind a long run with no '@' is rescanned from every position (quadratic).
  { kind: 'email', pattern: /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})*\.[A-Za-z]{2,24}(?![A-Za-z0-9-])/g },
  // 13 digits as 6-7: a registration number when the date is real, else a
  // corporate number when its checksum holds.
  {
    kind: (value) => classifyThirteenDigits(digitsOf(value)),
    pattern: new RegExp(`${B}\\d{6}\\s?[${D}]?\\s?\\d{7}${E}`, 'g'),
    // `ts_1704067200000` also starts with a real date.
    accept: (value, before, after) =>
      !inCodeIdentifier(value, before, after) ||
      (classifyRegistrationNumber(value) !== null && (hasRegistrationCheckDigit(value) || REGISTRATION_CONTEXT.test(before))),
  },
  // 사업자등록번호: 3-2-5 with separators is always masked; ten bare digits, or
  // groups that could be a subtraction (`123 - 45 - 67890`), only with a valid checksum.
  {
    kind: 'businessRn',
    pattern: new RegExp(`${B}(?:\\d{3}${SEP}\\d{2}${SEP}\\d{5}|\\d{10})${E}`, 'g'),
    accept: (value, before, after) =>
      /^\d{3}\D\d{2}\D\d{5}$/.test(value) || (isBusinessRegistrationNumber(digitsOf(value)) && !inCodeIdentifier(value, before, after)),
  },
  // 4-4-4-x (Visa, Mastercard, local cards), or 4-6-5 / 4-6-4 (Amex, Diners).
  {
    kind: 'card',
    pattern: new RegExp(`${B}(?:\\d{4}(?:[${D}\\s]?\\d{4}){2}[${D}\\s]?\\d{1,7}|\\d{4}[${D}\\s]?\\d{6}[${D}\\s]?\\d{4,5})${E}`, 'g'),
    accept: (value, before, after) => luhnValid(digitsOf(value)) && !inCodeIdentifier(value, before, after),
  },
  // Mobile: 010-1234-5678, (010) 1234-5678, +82 (0)10-1234-5678, 82-10-1234-5678.
  { kind: 'phone', pattern: new RegExp(`${B}(?:(?:\\+82[${D}\\s]?(?:\\(0\\) ?)?1|01)[016789]\\)?${SEP}?\\d{3,4}${SEP}?|82[${D} ]10[${D} ]\\d{4}[${D} ])\\d{4}${E}`, 'g') },
  { kind: 'phone', pattern: new RegExp(`${B}(?:\\+82[${D}\\s]?(?:\\(0\\) ?)?|0)(?:2|[3-6][1-5]|70|50\\d)(?:\\)|\\)?${SEP})\\s?\\d{3,4}${SEP}\\d{4}${E}`, 'g') },
  // Bank accounts have no common format: 10–16 digits in hyphenated groups,
  // or 10–14 bare digits, next to a word about banking.
  {
    kind: 'account',
    pattern: new RegExp(`${B}(?:\\d{2,6}(?:[${D}]\\d{2,8}){1,3}|\\d{10,14})${E}`, 'g'),
    accept: (value, before, after) => {
      const n = digitsOf(value).length
      return n >= 10 && n <= 16 && (ACCOUNT_CONTEXT.test(before) || ACCOUNT_CONTEXT_AFTER.test(after)) && !inCodeIdentifier(value, before, after)
    },
  },
  {
    kind: 'passport',
    pattern: /(?<![A-Za-z0-9])(?:[MSRODG]\d{8}|M\d{3}[A-Z]\d{4})(?![A-Za-z0-9])/gi,
    accept: (_value, before, after) => PASSPORT_CONTEXT.test(before) || PASSPORT_CONTEXT_AFTER.test(after),
  },
]

const CONTEXT_WINDOW = 30

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Where the user's own terms occur. Hangul is also matched decomposed (NFD),
 * as macOS stores file and folder names. Other letter case matches only as a
 * whole word: a term `Han` must not mask part of `change`.
 */
function findCustomTerms(text: string, customTerms: readonly string[]): PiiMatch[] {
  const terms = [...new Set(customTerms.map((term) => term.trim().normalize('NFC')).filter((term) => term.length >= 2))].sort((a, b) => b.length - a.length)
  if (!terms.length) return []
  // Not when a final consonant follows: that syllable is another one (오리 in 오린).
  const spellings = (term: string) => {
    const decomposed = term.normalize('NFD')
    return decomposed === term ? [escapeRegExp(term)] : [escapeRegExp(term), `${escapeRegExp(decomposed)}(?![\u11A8-\u11FF\u0300-\u036F])`]
  }
  const patterns = [new RegExp(terms.flatMap(spellings).join('|'), 'g')]
  const cased = terms.filter((term) => term.toLowerCase() !== term.toUpperCase())
  if (cased.length) {
    const wholeWord = (term: string) => spellings(term).map((s) => `${/^\p{L}/u.test(term) ? '(?<![\\p{Lu}\\p{Ll}])' : ''}${s}${/\p{L}$/u.test(term) ? '(?![\\p{Lu}\\p{Ll}])' : ''}`)
    patterns.push(new RegExp(cased.flatMap(wholeWord).join('|'), 'giu'))
  }
  const spans = patterns
    .flatMap((pattern) => [...text.matchAll(pattern)].map((m) => ({ start: m.index, end: m.index + m[0].length })))
    .sort((a, b) => a.start - b.start || b.end - a.end)
  const merged: typeof spans = []
  for (const span of spans) {
    const last = merged[merged.length - 1]
    if (last && span.start < last.end) last.end = Math.max(last.end, span.end)
    else merged.push(span)
  }
  return merged.map(({ start, end }) => ({ kind: 'custom', start, end, value: text.slice(start, end) }))
}

/**
 * Every identifier in `text`, in order, with overlaps resolved: the earlier
 * detector wins, and an identifier that holds or overlaps a custom term takes
 * in the whole term. With `kinds`, only those kinds are looked for, so a kind
 * that is off cannot claim the text of one that is on.
 */
export function findPii(text: string, customTerms: readonly string[] = [], kinds?: ReadonlySet<PiiKind>): PiiMatch[] {
  let found: PiiMatch[] = []
  const wanted = (kind: PiiKind) => !kinds || kinds.has(kind)
  if (wanted('custom')) found = findCustomTerms(text, customTerms)
  for (const detector of DETECTORS) {
    for (const match of text.matchAll(detector.pattern)) {
      const value = match[0]
      const start = match.index
      const end = start + value.length
      const overlapping = found.filter((m) => start < m.end && end > m.start)
      // Taken by another identifier, or wholly inside a custom term.
      if (overlapping.some((m) => m.kind !== 'custom' || (m.start <= start && m.end >= end))) continue
      // Composed, so the words around a number are recognized in decomposed Hangul too.
      const before = text.slice(Math.max(0, start - CONTEXT_WINDOW), start).normalize('NFC')
      const after = text.slice(end, end + CONTEXT_WINDOW).normalize('NFC')
      if (detector.accept && !detector.accept(value, before, after)) continue
      const kind = typeof detector.kind === 'function' ? detector.kind(value) : detector.kind
      if (!kind || !wanted(kind)) continue
      // Masking only the client's name in `hong@acme.co.kr` would send the rest
      // of the address, so the identifier replaces the terms it overlaps.
      const from = Math.min(start, ...overlapping.map((m) => m.start))
      const to = Math.max(end, ...overlapping.map((m) => m.end))
      found = found.filter((m) => !overlapping.includes(m))
      found.push({ kind, start: from, end: to, value: text.slice(from, to) })
    }
  }
  return found.sort((a, b) => a.start - b.start)
}

// ─── Masking ─────────────────────────────────────────────────────────────────

const PLACEHOLDER = new RegExp(`\\[(?:${Object.values(PII_LABELS).join('|')})-\\d+\\]`, 'g')
const LONGEST_PLACEHOLDER = Math.max(...Object.values(PII_LABELS).map((label) => label.length)) + 8

/**
 * Placeholder ↔ original value for one request (or one conversation). Kept
 * in memory only; never logged or sent.
 *
 * Keyed by the exact text matched: two values that share their digits
 * (`kim2024@naver.com`, `lee2024@daum.net`) or two spellings of one number
 * (`010-1234-5678`, `01012345678`) each get their own placeholder, so the
 * reply is restored to exactly what was written.
 */
export class PiiVault {
  private readonly byValue = new Map<string, string>()
  private readonly byPlaceholder = new Map<string, string>()
  private readonly counters = new Map<PiiKind, number>()
  /** Placeholder-shaped text already in the input; never issued, so never restored. */
  private readonly reserved = new Set<string>()

  /** Skip every placeholder already written in `text` (call before masking it). */
  reserve(text: string): void {
    for (const match of text.matchAll(PLACEHOLDER)) this.reserved.add(match[0])
  }

  placeholderFor(kind: PiiKind, value: string): string {
    const key = `${kind}\u0000${value}`
    const existing = this.byValue.get(key)
    if (existing) return existing
    let n = this.counters.get(kind) ?? 0
    let placeholder: string
    do {
      n += 1
      placeholder = `[${PII_LABELS[kind]}-${n}]`
    } while (this.reserved.has(placeholder))
    this.counters.set(kind, n)
    this.byValue.set(key, placeholder)
    this.byPlaceholder.set(placeholder, value)
    return placeholder
  }

  original(placeholder: string): string | undefined {
    return this.byPlaceholder.get(placeholder)
  }

  get size(): number {
    return this.byPlaceholder.size
  }
}

export type PiiCounts = Partial<Record<PiiKind, number>>

export interface MaskResult {
  text: string
  /** Occurrences masked, by kind. */
  counts: PiiCounts
}

export interface MaskOptions {
  kinds?: ReadonlySet<PiiKind>
  customTerms?: readonly string[]
}

/**
 * Mask one text. When several texts share a vault, use `maskTexts` (or call
 * `vault.reserve` on each first) so a placeholder written in a later text is
 * not also issued for an earlier one.
 */
export function maskPii(text: string, vault: PiiVault, options: MaskOptions = {}): MaskResult {
  vault.reserve(text)
  const counts: PiiCounts = {}
  let out = ''
  let last = 0
  for (const match of findPii(text, options.customTerms, options.kinds)) {
    out += text.slice(last, match.start) + vault.placeholderFor(match.kind, match.value)
    last = match.end
    counts[match.kind] = (counts[match.kind] ?? 0) + 1
  }
  return { text: out + text.slice(last), counts }
}

export function addCounts(into: PiiCounts, more: PiiCounts): PiiCounts {
  for (const [kind, n] of Object.entries(more) as Array<[PiiKind, number]>) into[kind] = (into[kind] ?? 0) + n
  return into
}

/** Mask several texts with one vault; placeholders already in any of them are never issued. */
export function maskTexts(texts: readonly string[], vault: PiiVault, options: MaskOptions = {}): { texts: string[]; counts: PiiCounts } {
  for (const text of texts) vault.reserve(text)
  const counts: PiiCounts = {}
  const out = texts.map((text) => {
    const result = maskPii(text, vault, options)
    addCounts(counts, result.counts)
    return result.text
  })
  return { texts: out, counts }
}

/**
 * Mask the text on both sides of a caret as one text, so an identifier the
 * caret splits (`900101-12|34567`) is still found. A match that spans the
 * caret is replaced whole and the caret is put after its placeholder.
 */
export function maskAroundCaret(prefix: string, suffix: string, vault: PiiVault, options: MaskOptions = {}): { prefix: string; suffix: string; counts: PiiCounts } {
  const text = prefix + suffix
  const caret = prefix.length
  vault.reserve(text)
  const counts: PiiCounts = {}
  let before = ''
  let after = ''
  let last = 0
  const plain = (start: number, end: number) => {
    before += text.slice(start, Math.max(start, Math.min(end, caret)))
    after += text.slice(Math.max(start, caret), end)
  }
  for (const match of findPii(text, options.customTerms, options.kinds)) {
    plain(last, match.start)
    // A match that starts before the caret (spanning it or not) goes before it whole.
    const placeholder = vault.placeholderFor(match.kind, match.value)
    if (match.start < caret) before += placeholder
    else after += placeholder
    last = match.end
    counts[match.kind] = (counts[match.kind] ?? 0) + 1
  }
  plain(last, text.length)
  return { prefix: before, suffix: after, counts }
}

/**
 * The last `max` characters of `text`, starting at a line break (or, on one
 * long line, a whitespace) so the cut never leaves the tail end of an
 * identifier, which no detector would recognize, at the start of the window.
 * Identifiers can contain spaces (`3782 822463 10005`), so a line break is
 * preferred.
 */
export function tailAtBoundary(text: string, max: number): string {
  if (text.length <= max) return text
  const window = text.slice(-max)
  if (text[text.length - max - 1] === '\n') return window
  const line = window.indexOf('\n')
  if (line !== -1) return window.slice(line)
  if (/\s/.test(text[text.length - max - 1])) return window
  const space = window.search(/\s/)
  return space === -1 ? '' : window.slice(space)
}

/** The first `max` characters of `text`, ending at a line break or whitespace (see `tailAtBoundary`). */
export function headAtBoundary(text: string, max: number): string {
  if (text.length <= max) return text
  const window = text.slice(0, max)
  if (text[max] === '\n') return window
  const line = window.lastIndexOf('\n')
  if (line !== -1) return window.slice(0, line + 1)
  if (/\s/.test(text[max])) return window
  const space = window.search(/\s\S*$/)
  return space === -1 ? '' : window.slice(0, space + 1)
}

/** How far back `headWithoutCutIdentifier` looks for a line break. */
const LINE_BREAK_WINDOW = 2_000
/** Longer than any identifier with its context words. */
const IDENTIFIER_WINDOW = 200

/**
 * The first `max` characters of `text`, for a prompt that sends part of a
 * file, less an identifier the cut would split. Unlike `headAtBoundary` it
 * keeps nearly all of a file that is one long line (minified code, JSON).
 */
export function headWithoutCutIdentifier(text: string, max: number): string {
  if (text.length <= max) return text
  const window = text.slice(0, max)
  if (text[max] === '\n') return window
  const from = Math.max(0, max - LINE_BREAK_WINDOW)
  const near = window.slice(from)
  const line = near.lastIndexOf('\n')
  if (line !== -1) return window.slice(0, from + line + 1)
  // No identifier holds one of these, so the last one is a safe place to cut.
  const delimiter = near.search(/[,;"'{}<>=|][^,;"'{}<>=|]*$/)
  if (delimiter !== -1) return window.slice(0, from + delimiter + 1)
  const start = Math.max(0, max - IDENTIFIER_WINDOW)
  const cut = findPii(text.slice(start, max + IDENTIFIER_WINDOW)).find((m) => start + m.start < max && start + m.end > max)
  return cut ? window.slice(0, start + cut.start) : window
}

/** Put the original values back; placeholders the vault does not know stay as they are. */
export function restorePii(text: string, vault: PiiVault): string {
  if (vault.size === 0) return text
  return text.replace(PLACEHOLDER, (placeholder) => vault.original(placeholder) ?? placeholder)
}

/**
 * Restores a streamed reply chunk by chunk. A placeholder can be split across
 * chunks, so text from an unclosed `[` near the end is held back until the
 * next chunk (or `flush`).
 */
export class PiiStreamRestorer {
  private pending = ''

  constructor(private readonly vault: PiiVault) {}

  push(chunk: string): string {
    const text = this.pending + chunk
    const open = text.lastIndexOf('[')
    if (open !== -1 && !text.includes(']', open) && text.length - open <= LONGEST_PLACEHOLDER) {
      this.pending = text.slice(open)
      return restorePii(text.slice(0, open), this.vault)
    }
    this.pending = ''
    return restorePii(text, this.vault)
  }

  flush(): string {
    const rest = this.pending
    this.pending = ''
    return restorePii(rest, this.vault)
  }
}
