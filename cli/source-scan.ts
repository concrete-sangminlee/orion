/**
 * Orion CLI - Finds the comments and strings of a source file, without a parser.
 *
 * It only has to be good enough for two questions: does a rewritten file still
 * hold all code of the original (docs), and does a file import or export a name
 * (refactor). Whatever it is not sure about counts as code.
 */

type RangeKind = 'comment' | 'string' | 'doc';

interface Range {
  kind: RangeKind;
  start: number;
  end: number;
}

interface Syntax {
  /** Line comment markers. `#` counts only at the start of a line or after a space. */
  line: string[];
  block: [string, string][];
  /** `"""` strings, which may span lines. */
  triple?: boolean;
  /** A string that is a statement of its own is documentation, as in Python. */
  docstrings?: boolean;
  /** Backtick strings, which may span lines. */
  backtick?: boolean;
  /** `<<EOF` texts, up to the line that repeats the word. */
  heredoc?: boolean;
  /** Regular expression literals and `${}` in backtick strings. */
  script?: boolean;
}

const C_BLOCK: [string, string] = ['/*', '*/'];
const HTML_BLOCK: [string, string] = ['<!--', '-->'];
const SCRIPT: Syntax = { line: ['//'], block: [C_BLOCK], backtick: true, script: true };
const C_LIKE: Syntax = { line: ['//'], block: [C_BLOCK], triple: true };
const HASH: Syntax = { line: ['#'], block: [] };
const SHELL: Syntax = { ...HASH, heredoc: true };
const PYTHON: Syntax = { line: ['#'], block: [], triple: true, docstrings: true };

const SYNTAX: Record<string, Syntax> = {
  typescript: SCRIPT, javascript: SCRIPT,
  html: { ...SCRIPT, block: [C_BLOCK, HTML_BLOCK] },
  vue: { ...SCRIPT, block: [C_BLOCK, HTML_BLOCK] },
  svelte: { ...SCRIPT, block: [C_BLOCK, HTML_BLOCK] },
  go: { ...C_LIKE, triple: false, backtick: true },
  rust: C_LIKE, java: C_LIKE, c: C_LIKE, cpp: C_LIKE, csharp: C_LIKE, swift: C_LIKE, kotlin: C_LIKE, scala: C_LIKE,
  dart: C_LIKE, scss: C_LIKE, less: C_LIKE, json: C_LIKE,
  css: { line: [], block: [C_BLOCK] },
  php: { line: ['//', '#'], block: [C_BLOCK], heredoc: true },
  python: PYTHON, elixir: PYTHON,
  ruby: SHELL, bash: SHELL, zsh: SHELL, r: HASH, powershell: HASH, yaml: HASH, toml: HASH, env: HASH,
  dockerfile: HASH, makefile: HASH, gitignore: HASH,
  sql: { line: ['--'], block: [C_BLOCK] },
  lua: { line: ['--'], block: [] }, haskell: { line: ['--'], block: [] },
  markdown: { line: [], block: [HTML_BLOCK] }, xml: { line: [], block: [HTML_BLOCK] },
};
/** Languages known by name, but not their comments: everything is code. */
const NO_COMMENTS: Syntax = { line: [], block: [] };
/** Files without a known language (.mjs, for one). */
const UNKNOWN: Syntax = { ...SCRIPT, line: ['//', '# '], triple: true, docstrings: true };

function syntaxOf(language: string, text: string): Syntax {
  if (language && language !== 'text') return SYNTAX[language] ?? NO_COMMENTS;
  return /^[ \t]*(?:async\s+)?(?:def|class)\s[^\n{;]*:[ \t]*(?:#.*)?\r?$/m.test(text) ? PYTHON : UNKNOWN;
}

/** The end of a quoted string that starts at `start`, or -1 when it does not end (on the same line, unless `quote` is a triple one). */
function quoteEnd(text: string, start: number, quote: string): number {
  for (let i = start + quote.length; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text.startsWith(quote, i)) return i + quote.length;
    else if (text[i] === '\n' && quote.length === 1) return -1;
  }
  return -1;
}

/** The end of a regular expression literal that starts at `start`, or -1 when that slash is something else. */
function regexEnd(text: string, start: number): number {
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  // After a value a slash divides; after `<` it closes a tag.
  if (!/(?:^|=>|[(,=:[!&|?{;+*%~^-]|\b(?:return|typeof|case|of|in))\s*$/.test(text.slice(Math.max(lineStart, start - 200), start))) return -1;
  let inClass = false;
  for (let i = start + 1; i < text.length && text[i] !== '\n'; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === '[') inClass = true;
    else if (text[i] === ']') inClass = false;
    else if (text[i] === '/' && !inClass) return i + 1;
  }
  return -1;
}

function findRanges(text: string, syntax: Syntax): Range[] {
  const ranges: Range[] = [];
  const add = (kind: RangeKind, start: number, end: number) => {
    ranges.push({ kind, start, end });
    return end;
  };
  let depth = 0; // of brackets, where a string alone on a line is an argument
  // The brace depth outside each `${` that is still open.
  const templates: number[] = [];
  let braces = 0;

  /** The rest of a backtick string from `from` on, up to its end or the next `${`. */
  const template = (start: number, from: number): number => {
    for (let i = from; i < text.length; i++) {
      if (text[i] === '\\' && syntax.script) i++;
      else if (text[i] === '`') return add('string', start, i + 1);
      else if (syntax.script && text.startsWith('${', i)) {
        templates.push(braces);
        braces++;
        return add('string', start, i + 2);
      }
    }
    return add('string', start, text.length);
  };

  let heredoc: { start: number; end: number } | undefined;
  let i = 0;
  while (i < text.length) {
    // The text starts on the line after its `<<EOF`.
    if (heredoc && i >= heredoc.start) {
      const { end } = heredoc;
      heredoc = undefined;
      if (i < end) {
        i = add('string', i, end);
        continue;
      }
    }
    const ch = text[i];
    if (ch === '<' && syntax.heredoc && !heredoc && text[i - 1] !== '<') {
      const word = text.slice(i, i + 100).match(/^<<<?[-~]?[ \t]*(["']?)([A-Za-z_]\w*)\1/);
      const start = text.indexOf('\n', i) + 1;
      const length = word && start > 0 ? text.slice(start).search(new RegExp(`^[ \\t]*${word[2]}\\b`, 'm')) : -1;
      if (length > 0) heredoc = { start, end: start + length };
      if (word) {
        i += word[0].length;
        continue;
      }
    }
    const block = syntax.block.find(([open]) => text.startsWith(open, i));
    const blockEnd = block ? text.indexOf(block[1], i + block[0].length) : -1;
    if (block && blockEnd !== -1) {
      i = add('comment', i, blockEnd + block[1].length);
      continue;
    }
    const marker = syntax.line.find(m => text.startsWith(m, i));
    // `://` is an address, `$#` a variable, `#!` a program and `#[` an attribute in PHP.
    if (marker && (marker[0] === '#'
      ? /(?:^|\s)$/.test(text.slice(Math.max(0, i - 1), i)) && text[i + 1] !== '!' && !(text[i + 1] === '[' && syntax.line.includes('//'))
      : text[i - 1] !== ':')) {
      const end = text.indexOf('\n', i);
      i = add('comment', i, end === -1 ? text.length : end);
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = syntax.triple && text.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
      const end = quoteEnd(text, i, quote);
      if (end !== -1) {
        const lineStart = text.lastIndexOf('\n', i - 1) + 1;
        const alone = syntax.docstrings && (quote.length === 3 || syntax === PYTHON) && depth === 0
          && /^\s*(?:@\w*doc\s+)?[rRuU]?$/.test(text.slice(lineStart, i))
          && !/\\\r?\n$/.test(text.slice(Math.max(0, lineStart - 3), lineStart))
          && /^[ \t]*(?:#[^\n]*)?\r?(?:\n|$)/.test(text.slice(end, end + 500));
        i = alone ? add('doc', lineStart, end) : add('string', i, end);
        continue;
      }
    }
    if (ch === '`' && syntax.backtick) {
      i = template(i, i + 1);
      continue;
    }
    if (ch === '/' && syntax.script) {
      const end = regexEnd(text, i);
      if (end !== -1) {
        i = add('string', i, end);
        continue;
      }
    }
    if (ch === '{') braces++;
    if (ch === '}') {
      braces--;
      if (templates.length > 0 && templates[templates.length - 1] === braces) {
        templates.pop();
        i = template(i, i + 1);
        continue;
      }
    }
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth = Math.max(0, depth - 1);
    i++;
  }
  return ranges;
}

export interface SourceLine {
  /** The line without the spaces at its end. */
  raw: string;
  /** The line without its comments; empty when it holds nothing else. */
  code: string;
  /** Part of a Python docstring. */
  doc: boolean;
  /** Its position among all lines, from 0. */
  at: number;
}

/** The lines of `text` that are not blank, with and without their comments. */
export function sourceLines(text: string, language = ''): SourceLine[] {
  const keep: string[] = [];
  const docs: Range[] = [];
  let at = 0;
  for (const range of findRanges(text, syntaxOf(language, text))) {
    if (range.kind === 'string') continue;
    keep.push(text.slice(at, range.start), text.slice(range.start, range.end).replace(/[^\n]+/g, ''));
    at = range.end;
    if (range.kind === 'doc') docs.push(range);
  }
  const code = (keep.join('') + text.slice(at)).split('\n');

  const lines: SourceLine[] = [];
  let start = 0;
  let nextDoc = 0;
  text.split('\n').forEach((line, i) => {
    while (nextDoc < docs.length && docs[nextDoc].end <= start) nextDoc++;
    const doc = nextDoc < docs.length && docs[nextDoc].start <= start;
    if (line.trim()) lines.push({ raw: line.trimEnd(), code: code[i].trimEnd(), doc, at: i });
    start += line.length + 1;
  });
  return lines;
}

/**
 * JavaScript or TypeScript with its comments and the contents of its strings
 * blanked, so that brackets can be counted. Positions stay the same. A string
 * that is an object key keeps its text.
 */
export function maskScript(text: string): string {
  const parts: string[] = [];
  let at = 0;
  const blank = (part: string) => part.replace(/[^\n]/g, ' ');
  for (const { kind, start, end } of findRanges(text, SCRIPT)) {
    const part = text.slice(start, end);
    parts.push(text.slice(at, start));
    if (kind === 'comment') parts.push(blank(part));
    else if (/^(['"])[\w$]+\1$/.test(part) && /^\s*\]?\s*[:(]/.test(text.slice(end, end + 50))) parts.push(part);
    else if (part.length < 2) parts.push(blank(part));
    // The braces of `${` and `}` go too: the strings around them keep them balanced.
    else parts.push(`"${blank(part.slice(1, -1))}"`);
    at = end;
  }
  return parts.join('') + text.slice(at);
}
