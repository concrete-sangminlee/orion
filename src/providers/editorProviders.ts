/**
 * Monaco providers and commands the editor panel adds. They are global to the
 * Monaco instance, not tied to an editor, while the panel's <Editor> remounts
 * often (last tab closed, image tab, JSON/CSV/compare views). Registering on
 * every mount stacked duplicate providers, so they are registered once per
 * Monaco instance here.
 */
import type { Monaco } from '@monaco-editor/react'
import type { editor as MonacoEditor, languages } from 'monaco-editor'
import { useEditorStore } from '@/store/editor'
import { registerSnippetCompletionProvider } from '@/store/snippets'
import { BREADCRUMB_SYMBOL_MAX_CHARS, BREADCRUMB_SYMBOL_MAX_LINES } from '@/utils/breadcrumbSymbols'
import { registerCodeActionProviders } from './codeActions'
import { registerColorProviders } from './colors'

/** Monaco has no 'typescriptreact'/'javascriptreact' ids: .tsx/.jsx models are typescript/javascript. */
const JS_TS_LANGUAGES = ['typescript', 'javascript']
const JSX_FILE = /\.[jt]sx$/i

export const SHOW_REFERENCES_COMMAND = 'orion.codeLens.showReferences'
export const EXPLAIN_COMMAND = 'orion.codeLens.explain'

const registered = new WeakSet<object>()

export function registerEditorProviders(monaco: Monaco): void {
  if (registered.has(monaco)) return
  registered.add(monaco)
  registerReactSnippets(monaco)
  registerSnippetCompletionProvider(monaco)
  registerColorProviders(monaco)
  registerCodeLens(monaco)
  registerCodeActionProviders(monaco)
  registerJsxLinkedEditing(monaco)
  // No folding provider: once one exists for a language Monaco uses only its
  // ranges, so an import-block provider took away the indentation folding of
  // every function and block in TS/JS, Python, Go, Rust and Java.
}

/* ── React snippets ─────────────────────────────────────── */

// useState, useEffect and the other hooks come from the snippet store's
// built-ins (registerSnippetCompletionProvider); only `comp` is added here.

function registerReactSnippets(monaco: Monaco): void {
  for (const lang of JS_TS_LANGUAGES) {
    monaco.languages.registerCompletionItemProvider(lang, {
      provideCompletionItems: (model, position) => {
        const word = model.getWordUntilPosition(position)
        const range = {
          startLineNumber: position.lineNumber,
          endLineNumber: position.lineNumber,
          startColumn: word.startColumn,
          endColumn: word.endColumn,
        }
        const snippet = (label: string, insertText: string, documentation: string) => ({
          label,
          kind: monaco.languages.CompletionItemKind.Snippet,
          insertText,
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          documentation,
          range,
        })
        return {
          suggestions: [
            snippet('comp', 'export default function ${1:Component}() {\n\treturn (\n\t\t<div>\n\t\t\t${2}\n\t\t</div>\n\t)\n}', 'React functional component'),
          ],
        }
      },
    })
  }
}

/* ── CodeLens: references, implementations, Explain, recent edits ── */

const CL_FUNC_DEF = /^[ \t]*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\s+(\w+)|(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s+)?(?:\(|(?:\w+)\s*=>)|class\s+(\w+))/
const CL_IFACE = /^[ \t]*(?:export\s+)?(?:interface|type)\s+(\w+)/
const CL_EXPORT = /^[ \t]*export\s+(?:default\s+)?(?:function|const|let|var|class|interface|type|enum|abstract)\s+(\w+)/

/**
 * Past this many definitions, or the size limits of the breadcrumbs, a file
 * (a generated one) gets no lenses at all: Monaco lays them all out again on
 * every keystroke, and stopping halfway would look like a fault.
 */
export const CODE_LENS_MAX_DEFINITIONS = 1000

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** `${model uri}:${definition name}` -> when it was last edited. */
const recentEdits = new Map<string, number>()

/** Last line of the brace block that starts at startLine. */
function findBlockEnd(model: MonacoEditor.ITextModel, startLine: number): number {
  const lineCount = model.getLineCount()
  let depth = 0
  let opened = false
  for (let ln = startLine; ln <= lineCount; ln++) {
    for (const ch of model.getLineContent(ln)) {
      if (ch === '{') { depth++; opened = true } else if (ch === '}') { depth-- }
      if (opened && depth === 0) return ln
    }
  }
  return startLine
}

const defName = (match: RegExpExecArray | null) => (match ? match[1] || match[2] || match[3] : undefined)

/** The function or class whose definition line, or block, contains `line`. */
function enclosingDefinition(model: MonacoEditor.ITextModel, line: number): string | undefined {
  const own = defName(CL_FUNC_DEF.exec(model.getLineContent(line)))
  if (own) return own
  for (let ln = line - 1; ln >= Math.max(1, line - 30); ln--) {
    const name = defName(CL_FUNC_DEF.exec(model.getLineContent(ln)))
    if (name) return line <= findBlockEnd(model, ln) ? name : undefined
  }
  return undefined
}

function trackRecentEdits(monaco: Monaco): void {
  const watch = (model: MonacoEditor.ITextModel) => {
    model.onDidChangeContent((e) => {
      for (const change of e.changes) {
        // Ranges are in pre-edit lines: one past lines a multi-cursor edit
        // deleted would make getLineContent throw.
        const name = enclosingDefinition(model, Math.min(change.range.startLineNumber, model.getLineCount()))
        if (name) recentEdits.set(`${model.uri.toString()}:${name}`, Date.now())
      }
    })
    // Entries of a closed file would otherwise stay for the whole session.
    model.onWillDispose(() => {
      const prefix = `${model.uri.toString()}:`
      for (const key of recentEdits.keys()) if (key.startsWith(prefix)) recentEdits.delete(key)
    })
  }
  monaco.editor.getModels().forEach(watch)
  monaco.editor.onDidCreateModel(watch)
}

/** Each model's identifier counts, kept until the model changes. */
const wordCountCache = new WeakMap<MonacoEditor.ITextModel, { version: number; counts: Map<string, number> }>()

function wordCounts(model: MonacoEditor.ITextModel, text: string): Map<string, number> {
  const version = model.getVersionId()
  const cached = wordCountCache.get(model)
  if (cached?.version === version) return cached.counts
  const counts = new Map<string, number>()
  for (const [w] of text.matchAll(/\w+/g)) counts.set(w, (counts.get(w) ?? 0) + 1)
  wordCountCache.set(model, { version, counts })
  return counts
}

/** Each model's text, kept until the model changes. */
const textCache = new WeakMap<MonacoEditor.ITextModel, { version: number; text: string }>()

/**
 * The open models' text. A CodeLens pass runs after every typing pause; only
 * models that changed since the last pass are read again (getValue copies the
 * whole buffer), so other open files cost nothing.
 */
function openTexts(monaco: Monaco): { model: MonacoEditor.ITextModel; text: string }[] {
  return monaco.editor.getModels().map((model) => {
    const version = model.getVersionId()
    const cached = textCache.get(model)
    if (cached?.version === version) return { model, text: cached.text }
    const text = model.getValue()
    textCache.set(model, { version, text })
    return { model, text }
  })
}

/** Per model: how many `implements`/`extends` clauses name each identifier. */
const heritageCache = new WeakMap<MonacoEditor.ITextModel, { version: number; counts: Map<string, number> }>()

function heritageCounts(model: MonacoEditor.ITextModel, text: string): Map<string, number> {
  const version = model.getVersionId()
  const cached = heritageCache.get(model)
  if (cached?.version === version) return cached.counts
  const counts = new Map<string, number>()
  for (const [, clause] of text.matchAll(/\b(?:implements|extends)\s+([\w,\s]+)/g)) {
    for (const name of new Set(clause.match(/\w+/g) ?? [])) counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  heritageCache.set(model, { version, counts })
  return counts
}

/** Classes and interfaces in the open models that implement or extend `name`. */
function countImplementations(texts: ReturnType<typeof openTexts>, name: string): number {
  let n = 0
  for (const { model, text } of texts) n += heritageCounts(model, text).get(name) ?? 0
  return n
}

/** Occurrences of the word in every open model (a text count, not a semantic one). */
function countWord(texts: ReturnType<typeof openTexts>, word: string): number {
  let n = 0
  if (/^\w+$/.test(word)) {
    // A maximal run of word characters equal to `word` is exactly a \bword\b match.
    for (const { model, text } of texts) n += wordCounts(model, text).get(word) ?? 0
    return n
  }
  const pattern = new RegExp(`\\b${escapeRegExp(word)}\\b`, 'g')
  for (const { text } of texts) n += text.match(pattern)?.length ?? 0
  return n
}

function countMatches(texts: ReturnType<typeof openTexts>, pattern: RegExp): number {
  let n = 0
  for (const { text } of texts) n += text.match(pattern)?.length ?? 0
  return n
}

/** Run Monaco's reference search (the TypeScript service's) on the definition the lens belongs to. */
function showReferences(monaco: Monaco, uri: string, line: number, name: string): void {
  const editors = monaco.editor.getEditors().filter((e) => e.getModel()?.uri.toString() === uri)
  const editor = editors.find((e) => e.hasTextFocus()) ?? editors[0]
  const model = editor?.getModel()
  if (!editor || !model || line > model.getLineCount()) return
  const at = new RegExp(`\\b${escapeRegExp(name)}\\b`).exec(model.getLineContent(line))
  editor.setPosition({ lineNumber: line, column: at ? at.index + 1 : 1 })
  editor.focus()
  void editor.getAction('editor.action.referenceSearch.trigger')?.run()
}

/** Send the definition's code to the chat panel's Explain action. */
function explain(monaco: Monaco, uri: string, startLine: number, endLine: number): void {
  const model = monaco.editor.getModel(monaco.Uri.parse(uri))
  if (!model || endLine > model.getLineCount()) return
  const file = useEditorStore.getState().openFiles.find((f) => monaco.Uri.file(f.path).toString() === uri)
  const selectedText = model.getValueInRange(new monaco.Range(startLine, 1, endLine, model.getLineMaxColumn(endLine)))
  window.dispatchEvent(new CustomEvent('orion:ai-context-action', {
    detail: { action: 'explain', selectedText, filePath: file?.path ?? model.uri.path, language: model.getLanguageId() },
  }))
}

function registerCodeLens(monaco: Monaco): void {
  // Lens commands go through Monaco's command registry: editor.addAction ids
  // are prefixed with the editor id, so a lens naming one ran nothing.
  monaco.editor.registerCommand(SHOW_REFERENCES_COMMAND, (_accessor, uri: string, line: number, name: string) =>
    showReferences(monaco, uri, line, name))
  monaco.editor.registerCommand(EXPLAIN_COMMAND, (_accessor, uri: string, startLine: number, endLine: number) =>
    explain(monaco, uri, startLine, endLine))
  trackRecentEdits(monaco)

  for (const lang of JS_TS_LANGUAGES) {
    monaco.languages.registerCodeLensProvider(lang, {
      provideCodeLenses: (model) => {
        const none = { lenses: [], dispose: () => {} }
        if (model.getValueLength() > BREADCRUMB_SYMBOL_MAX_CHARS || model.getLineCount() > BREADCRUMB_SYMBOL_MAX_LINES) return none
        const lenses: languages.CodeLens[] = []
        const uri = model.uri.toString()
        const definitions: { name: string; line: number; kind: 'function' | 'class' | 'interface' | 'type' | 'export' }[] = []

        for (let lineNum = 1; lineNum <= model.getLineCount(); lineNum++) {
          const lineContent = model.getLineContent(lineNum)
          const ifaceMatch = CL_IFACE.exec(lineContent)
          if (ifaceMatch?.[1]) {
            definitions.push({ name: ifaceMatch[1], line: lineNum, kind: lineContent.includes('interface') ? 'interface' : 'type' })
            continue
          }
          const funcMatch = CL_FUNC_DEF.exec(lineContent)
          const name = defName(funcMatch)
          if (funcMatch && name) {
            definitions.push({ name, line: lineNum, kind: CL_EXPORT.test(lineContent) ? 'export' : funcMatch[3] ? 'class' : 'function' })
          }
        }

        if (definitions.length > CODE_LENS_MAX_DEFINITIONS) return none

        const texts = definitions.length > 0 ? openTexts(monaco) : []
        for (const def of definitions) {
          const range = new monaco.Range(def.line, 1, def.line, 1)
          const word = escapeRegExp(def.name)

          const refCount = Math.max(0, countWord(texts, def.name) - 1)
          lenses.push({
            range,
            id: `codelens-ref-${def.name}-${def.line}`,
            command: { id: SHOW_REFERENCES_COMMAND, title: `${refCount} reference${refCount !== 1 ? 's' : ''}`, arguments: [uri, def.line, def.name] },
          })

          if (def.kind === 'interface' || def.kind === 'type') {
            const implCount = /^\w+$/.test(def.name)
              ? countImplementations(texts, def.name)
              : countMatches(texts, new RegExp(`\\b(?:implements|extends)\\s+(?:[\\w,\\s]*\\b)?${word}\\b`, 'g'))
            lenses.push({
              range,
              id: `codelens-impl-${def.name}-${def.line}`,
              command: { id: SHOW_REFERENCES_COMMAND, title: `${implCount} implementation${implCount !== 1 ? 's' : ''}`, arguments: [uri, def.line, def.name] },
            })
          } else {
            // Explain is offered on longer functions and classes only.
            const endLine = findBlockEnd(model, def.line)
            if (endLine - def.line + 1 > 20) {
              lenses.push({
                range,
                id: `codelens-explain-${def.name}-${def.line}`,
                command: { id: EXPLAIN_COMMAND, title: 'Explain', arguments: [uri, def.line, endLine] },
              })
            }
          }

          const lastEdit = recentEdits.get(`${uri}:${def.name}`)
          const minsAgo = lastEdit === undefined ? Infinity : Math.round((Date.now() - lastEdit) / 60000)
          if (minsAgo < 60) {
            const label = minsAgo < 1 ? 'just now' : `${minsAgo} minute${minsAgo !== 1 ? 's' : ''} ago`
            // No command id: a label, not a link.
            lenses.push({ range, id: `codelens-recent-${def.name}-${def.line}`, command: { id: '', title: `Modified ${label}` } })
          }
        }

        return { lenses, dispose: () => {} }
      },
      resolveCodeLens: (_model, codeLens) => codeLens,
    })
  }
}

/* ── Linked editing of HTML / JSX tag pairs ────────────── */

/**
 * Whether the tag whose name ends at `from` closes itself (`<Foo a={() => b} />`).
 * A `>` or `/` in a quoted value or, in JSX, inside `{...}` is not the tag's end.
 */
function isSelfClosingTag(text: string, from: number, jsx: boolean): boolean {
  let depth = 0
  let quote = ''
  for (let i = from; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      // Inside {...} a '...' or "..." string cannot span lines: there it was an apostrophe in a comment.
      if (ch === quote || (depth > 0 && quote !== '`' && ch === '\n')) quote = ''
      else if (depth > 0 && ch === '\\') i++
    } else if (ch === '"' || ch === "'" || (depth > 0 && ch === '`')) quote = ch
    else if (jsx && ch === '{') depth++
    else if (jsx && ch === '}') depth--
    else if (ch === '>' && depth === 0) return text[i - 1] === '/'
  }
  return false
}

function registerJsxLinkedEditing(monaco: Monaco): void {
  for (const lang of ['html', ...JS_TS_LANGUAGES]) {
    monaco.languages.registerLinkedEditingRangeProvider(lang, {
      provideLinkedEditingRanges(model, position) {
        // Tags only exist in .tsx/.jsx among the JS/TS files.
        if (lang !== 'html' && !JSX_FILE.test(model.uri.path)) return null
        const line = model.getLineContent(position.lineNumber)
        const offset = position.column - 1

        // Match opening tag: <TagName or closing tag: </TagName
        const tagPattern = /<\/?([a-zA-Z][a-zA-Z0-9._-]*)/g
        let match: RegExpExecArray | null
        while ((match = tagPattern.exec(line)) !== null) {
          const tagStart = match.index + match[0].length - match[1].length
          const tagEnd = tagStart + match[1].length
          if (offset < tagStart || offset > tagEnd) continue

          const tagName = match[1]
          const fullText = model.getValue()
          const jsx = lang !== 'html'
          // `<div />` has no closer: pairing it with its parent's `</div>`
          // renamed that one along with it.
          if (!match[0].startsWith('</') && isSelfClosingTag(fullText, model.getOffsetAt({ lineNumber: position.lineNumber, column: tagEnd + 1 }), jsx)) return null
          const sameTag = () => new RegExp(`</?${escapeRegExp(tagName)}(?=[\\s>/])`, 'g')
          const cursorRange = {
            startLineNumber: position.lineNumber,
            startColumn: tagStart + 1,
            endLineNumber: position.lineNumber,
            endColumn: tagEnd + 1,
          }
          const rangeAt = (offsetInText: number) => {
            const pos = model.getPositionAt(offsetInText)
            return { startLineNumber: pos.lineNumber, startColumn: pos.column, endLineNumber: pos.lineNumber, endColumn: pos.column + tagName.length }
          }
          const wordPattern = /[a-zA-Z][a-zA-Z0-9._-]*/

          if (match[0].startsWith('</')) {
            // Closing tag: walk back over the tags before it to its opener.
            const closingTagPos = model.getPositionAt(fullText.lastIndexOf(match[0], model.getOffsetAt(position)))
            const beforeClosing = fullText.substring(0, model.getOffsetAt(closingTagPos))
            const tags: { index: number; isClose: boolean }[] = []
            const pattern = sameTag()
            let m2: RegExpExecArray | null
            while ((m2 = pattern.exec(beforeClosing)) !== null) {
              const isClose = m2[0].startsWith('</')
              if (isClose || !isSelfClosingTag(fullText, pattern.lastIndex, jsx)) tags.push({ index: m2.index, isClose })
            }
            let depth = 0
            for (let i = tags.length - 1; i >= 0; i--) {
              if (tags[i].isClose) depth++
              else if (depth === 0) return { ranges: [rangeAt(tags[i].index + 1), cursorRange], wordPattern }
              else depth--
            }
          } else {
            // Opening tag: walk forward to its closer.
            const openOffset = model.getOffsetAt(position)
            const afterOpen = fullText.substring(openOffset)
            const pattern = sameTag()
            let depth = 0
            let m2: RegExpExecArray | null
            while ((m2 = pattern.exec(afterOpen)) !== null) {
              if (!m2[0].startsWith('</')) {
                if (!isSelfClosingTag(afterOpen, pattern.lastIndex, jsx)) depth++
              }
              else if (depth === 0) return { ranges: [cursorRange, rangeAt(openOffset + m2.index + 2)], wordPattern }
              else depth--
            }
          }
          break
        }
        return null
      },
    })
  }
}
