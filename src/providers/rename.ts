/**
 * Rename Symbol across the workspace.
 *
 * Monaco's own provider only knows the files that have a model, and its bulk
 * edit only changes models. So before a rename the workspace files that can be
 * concerned are read into temporary models, which the TypeScript service sees
 * like open files. Those the rename changes become tabs with unsaved edits
 * once it is applied; the others are dropped again before that.
 *
 * Temporary models are plain text to Monaco: as TypeScript they would each be
 * validated and scanned. The service goes by the file name.
 */
import type { Monaco } from '@monaco-editor/react'
import type { CancellationToken, editor as MonacoEditor, languages, Position, Uri } from 'monaco-editor'
import { useEditorStore } from '@/store/editor'
import { useFileStore } from '@/store/files'
import { useToastStore } from '@/store/toast'
import { isSameOrInside } from '@/utils/pathSegments'
import { ipcErrorMessage } from '@/utils/ipcResult'
import { recordBackgroundEdits, refreshBackgroundModels, setModelText } from './backgroundModels'
import { setImportAliases, typescriptOf, type TypeScriptLanguage } from './typescript'
import {
  EMBEDDED_CODE_EXTENSIONS, exportsName, exportsSeparately, FileIndex, importedModules, isCodeFile, mayExport, mentions, modulesNaming,
  modulesRequiredFor, parseImportAliases, reexportedModules, resolveImport, type ImportAliases,
} from './projectFiles'
import { isIdentifier, isParameterProperty, newNameProblem, quotedAt } from './renameName'
import { findRenameSpans, type RenameLocation } from './renameSpans'

type Model = MonacoEditor.ITextModel

/** Files read for one rename, in all and into models; past these it says it is incomplete. */
export const MAX_SCANNED_FILES = 3000
export const MAX_LOADED_FILES = 500
export const MAX_LOADED_CHARS = 12 * 1024 * 1024
export const MAX_FILE_CHARS = 1024 * 1024
const READ_CONCURRENCY = 16
/** Monaco applies the edits right after they are returned; past this it did not. */
export const APPLY_TIMEOUT_MS = 3000

interface HeldFile {
  path: string
  /** The text on disk, or in the tab. */
  content: string
  language: string
  model: Model
}

const OUTDATED = 'another folder was opened meanwhile. Try again.'

/** Files with a temporary model. */
const held = new Map<string, HeldFile>()

/** Their paths: the models must outlive the clean-up of models without a tab. */
export function heldFilePaths(): string[] {
  return [...held.keys()]
}

type Worker = Awaited<ReturnType<Awaited<ReturnType<TypeScriptLanguage['getTypeScriptWorker']>>>>
interface RenameInfo {
  canRename: boolean
  localizedErrorMessage?: string
  displayName?: string
  fileToRename?: string
  kind?: string
  triggerSpan?: { start: number; length: number }
}
interface Definition { kind: string; isLocal?: boolean }

/** Kinds that other files can reach through a value, without the declaration being exported. */
const MEMBER_KINDS = new Set(['property', 'method', 'getter', 'setter', 'accessor', 'constructor', 'enum member', 'index', 'call', 'construct', 'alias', 'JSX attribute'])

const nameOf = (path: string) => path.split(/[\\/]/).pop() || path
/** The first few file names, and how many more there are. */
const listNames = (paths: string[]) => paths.slice(0, 3).map(nameOf).join(', ') + (paths.length > 3 ? ` and ${paths.length - 3} more` : '')
const placeKey = (uri: string, start: number) => `${start}:${uri}`
/** Where each renamed place starts once all of them are written, by its place before. */
function placesAfter(spans: readonly RenameLocation[], newName: string): Map<string, number> {
  const places = new Map<string, number>()
  const shift = new Map<string, number>()
  for (const { fileName, textSpan, prefixText = '', suffixText = '' } of [...spans].sort((a, b) => a.textSpan.start - b.textSpan.start)) {
    const moved = shift.get(fileName) ?? 0
    places.set(placeKey(fileName, textSpan.start), textSpan.start + moved + prefixText.length)
    shift.set(fileName, moved + prefixText.length + newName.length + suffixText.length - textSpan.length)
  }
  return places
}
const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`

const registered = new WeakSet<object>()

/** Once per Monaco instance, in place of Monaco's provider (off in providers/typescript.ts). */
export function registerWorkspaceRename(monaco: Monaco): void {
  if (registered.has(monaco)) return
  registered.add(monaco)
  for (const lang of ['typescript', 'javascript']) {
    monaco.languages.registerRenameProvider(lang, {
      provideRenameEdits: (model, position, newName, token) => renameSymbol(monaco, model, position, newName, token),
    })
  }
}

async function renameSymbol(
  monaco: Monaco,
  model: Model,
  position: Position,
  typedName: string,
  token: CancellationToken,
): Promise<(languages.WorkspaceEdit & languages.Rejection) | undefined> {
  const { addToast } = useToastStore.getState()
  // Monaco only logs the reason.
  const reject = (reason: string) => {
    if (!token.isCancellationRequested) addToast({ type: 'warning', message: `Rename Symbol: ${reason}` })
    return { edits: [], rejectReason: reason }
  }
  const ts = typescriptOf(monaco)
  if (!ts) return reject('the TypeScript service is not available')

  const loader = new RenameFiles(monaco, token)
  let handedOver = false
  try {
    const uri = model.uri.toString()
    const offset = model.getOffsetAt(position)
    refreshBackgroundModels(monaco)
    let worker = await syncedWorker(ts, monaco, model)
    const askInfo = async () => await worker.getRenameInfo(uri, offset, { allowRenameOfImportPath: false }) as RenameInfo
    let info = await askInfo()
    if (token.isCancellationRequested) return undefined
    const word = model.getWordAtPosition(position)?.word
    if (!info.canRename && word && isIdentifier(word) && !(await worker.getDefinitionAtPosition(uri, offset))?.length) {
      // `new C().x` with C in a file that is not open: declared there, or in one that file imports.
      setImportAliases(ts, aliasUris(monaco, await loader.load(word)))
      if (token.isCancellationRequested) return undefined
      if (loader.isOutdated()) return reject(OUTDATED)
      worker = await syncedWorker(ts, monaco, model)
      info = await askInfo()
    }
    if (!info.canRename) return reject(info.localizedErrorMessage ?? 'this element cannot be renamed')
    if (info.fileToRename !== undefined) return reject('files are renamed in the explorer')
    const oldName = info.displayName || word || ''

    // The rename box leaves out the # of a private member.
    const written = typedName.trim()
    const newName = oldName.startsWith('#') && !written.startsWith('#') ? `#${written}` : written
    if (newName === oldName) return { edits: [] }
    const quoted = info.triggerSpan !== undefined && quotedAt(model.getValue(), info.triggerSpan)
    const problem = newNameProblem(oldName, newName, info.kind ?? '', quoted)
    if (problem) return reject(problem)

    const local = await isLocal(worker, uri, offset)
    // `export { name }` below the declaration is not counted as visible.
    if (oldName && (!local || exportsSeparately(model.getValue(), oldName))) {
      const aliases = await loader.load(oldName)
      if (token.isCancellationRequested) return undefined
      if (loader.isOutdated()) return reject(OUTDATED)
      // Restarts the service when they changed.
      setImportAliases(ts, aliasUris(monaco, aliases))
      worker = await syncedWorker(ts, monaco, model)
    }

    const versions = new Map(codeModels(monaco, model).map((m) => [m, m.getVersionId()]))
    const textOf = (name: string) => monaco.editor.getModel(monaco.Uri.parse(name))?.getValue() ?? ''
    const spans = await findRenameSpans(worker, uri, offset, textOf).catch((err: unknown) => {
      // TypeScript's own error for `export { x } from './gone'`.
      if (err instanceof Error && /undefined/.test(err.message)) throw new Error(`the module ${oldName} comes from could not be found`)
      throw err
    })
    if (token.isCancellationRequested) return undefined
    if (spans.length === 0) return reject('nothing to rename here')

    const edits: languages.IWorkspaceTextEdit[] = []
    const targets = new Set<Model>()
    const after = new Map<Model, string>()
    // From the end, so that the offsets still hold for the text made of them.
    for (const { fileName, textSpan, prefixText = '', suffixText = '' } of [...spans].sort((a, b) => b.textSpan.start - a.textSpan.start)) {
      const target = monaco.editor.getModel(monaco.Uri.parse(fileName))
      if (!target) return reject(`${oldName} is defined in a library`)
      if (target.getVersionId() !== versions.get(target)) return reject('the code changed meanwhile. Try again.')
      const text = target.getValue()
      const end = textSpan.start + textSpan.length
      // The name may be fine in quotes or after a dot, but not here.
      const kind = isParameterProperty(text, textSpan.start) ? 'parameter' : info.kind ?? ''
      const misfit = quotedAt(text, textSpan) ? null : newNameProblem(oldName, newName, kind, false)
      if (misfit) return reject(misfit)
      const written = prefixText + newName + suffixText
      const changed = after.get(target) ?? text
      after.set(target, changed.slice(0, textSpan.start) + written + changed.slice(end))
      targets.add(target)
      edits.push({
        resource: target.uri,
        versionId: target.getVersionId(),
        textEdit: {
          range: monaco.Range.fromPositions(target.getPositionAt(textSpan.start), target.getPositionAt(end)),
          text: written,
        },
      })
    }

    const notes = loader.gaps(oldName, model, after, !local)
    const usedBefore = [...targets].filter((target) => mentions(target.getValue(), newName))
    /** Whether the new name now also stands for something else, or not everywhere for the renamed symbol. */
    const clashes = async () => {
      const at = placesAfter(spans, newName)
      const start = at.get(placeKey(uri, info.triggerSpan?.start ?? offset))
      if (start === undefined) return false
      const versionsNow = [...targets].map((m) => m.getVersionId())
      const now = await findRenameSpans(await syncedWorker(ts, monaco, model), uri, start, textOf)
      // Typed on meanwhile: the places are no longer comparable.
      if ([...targets].some((m, i) => m.isDisposed() || m.getVersionId() !== versionsNow[i])) return false
      const expected = new Set([...at].map(([key, place]) => placeKey(key.slice(key.indexOf(':') + 1), place)))
      return now.length !== expected.size || now.some((l) => !expected.has(placeKey(l.fileName, l.textSpan.start)))
    }
    loader.release((file) => targets.has(file.model))
    handedOver = true
    whenApplied(targets, token, (applied) => {
      if (!applied) {
        loader.release()
        if (!token.isCancellationRequested) addToast({ type: 'warning', message: `Rename Symbol: ${oldName} was not renamed, because the code changed meanwhile. Try again.` })
        return
      }
      const opened = loader.adopt()
      const report = () => {
        if (targets.size === 1 && opened === 0 && notes.length === 0) return
        const inTabs = opened > 0 ? `; ${opened === 1 ? '1 file that was not open is now a tab' : `${opened} files that were not open are now tabs`}` : ''
        addToast({
          type: notes.length > 0 ? 'warning' : 'success',
          message: [`Renamed ${oldName} to ${newName} in ${plural(targets.size, 'file')}${inTabs}.`, ...notes].join(' '),
        })
      }
      if (usedBefore.length === 0) return report()
      void clashes().catch(() => false).then((clash) => {
        if (clash) notes.push(`${newName} was already used in ${listNames(usedBefore.map((m) => m.uri.path))}, so the code may mean something else now. Undo in each file to go back.`)
        report()
      })
    })
    return { edits }
  } catch (err) {
    return reject(ipcErrorMessage(err))
  } finally {
    if (!handedOver) loader.release()
  }
}

/** The models the TypeScript service has to know: code files with a file: URI, and the renamed one. */
function codeModels(monaco: Monaco, model: Model): Model[] {
  return monaco.editor.getModels().filter((m) =>
    m === model || (m.uri.scheme === 'file' && (isCodeFile(m.uri.path) || ['typescript', 'javascript'].includes(m.getLanguageId()))))
}

/**
 * The service of the model's language, knowing both TypeScript and JavaScript
 * files. (The other language's may not run: it starts when a file is shown.)
 */
async function syncedWorker(ts: TypeScriptLanguage, monaco: Monaco, model: Model): Promise<Worker> {
  const getWorker = await (model.getLanguageId() === 'javascript' ? ts.getJavaScriptWorker() : ts.getTypeScriptWorker())
  return getWorker(...codeModels(monaco, model).map((m) => m.uri as Uri))
}

/** Whether the symbol is not visible to other files, except by an export elsewhere in the file. */
async function isLocal(worker: Worker, uri: string, offset: number): Promise<boolean> {
  const definitions = await worker.getDefinitionAtPosition(uri, offset) as readonly Definition[] | undefined
  return Boolean(definitions?.length) && definitions!.every((d) => d.isLocal && !MEMBER_KINDS.has(d.kind))
}

function aliasUris(monaco: Monaco, aliases: ImportAliases | null): Record<string, string[]> {
  // The star must stay a star, not %2A.
  const toUri = (target: string) => {
    const [before, after] = target.split('*')
    return monaco.Uri.file(before).toString() + (after === undefined ? '' : `*${after}`)
  }
  return Object.fromEntries(Object.entries(aliases ?? {}).map(([pattern, targets]) => [pattern, targets.map(toUri)]))
}

/** Calls back once: when an edit has reached the models, or after the time that takes at most. */
function whenApplied(targets: Set<Model>, token: CancellationToken, done: (applied: boolean) => void): void {
  let settled = false
  const settle = (applied: boolean) => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    listeners.forEach((l) => l.dispose())
    done(applied)
  }
  const timer = setTimeout(() => settle(false), APPLY_TIMEOUT_MS)
  const listeners = [
    // Monaco edits all the models in one go: afterwards every one has its edits.
    ...[...targets].map((m) => m.onDidChangeContent(() => queueMicrotask(() => settle(true)))),
    // Not at once: Monaco also cancels when the edit itself changes the editor's text.
    token.onCancellationRequested(() => setTimeout(() => settle(false), 0)),
  ]
}

/** The temporary models of one rename. */
class RenameFiles {
  private readonly own = new Map<string, HeldFile>()
  private index = new FileIndex([])
  private aliases: ImportAliases | null = null
  private skipped = 0
  private embedded: string[] = []
  private readonly root = useFileStore.getState().rootPath

  constructor(private readonly monaco: Monaco, private readonly token: CancellationToken) {}

  async load(name: string): Promise<ImportAliases | null> {
    // Tabs that were never shown have no model yet.
    for (const tab of useEditorStore.getState().openFiles) {
      if (isCodeFile(tab.path)) this.hold(tab.path, tab.content, tab.language)
    }
    if (!this.root) return null
    this.index = new FileIndex(useFileStore.getState().fileTree)
    await this.readAliases()

    const mentioning = await this.filesMentioning(name)
    // First every file that names the symbol, then what they and the open files
    // import, nearest first.
    let queue = mentioning
    const seen = new Set<string>()
    const importsOf = (path: string, text: string) => importedModules(text)
      .map((spec) => resolveImport(this.index, spec, path, this.aliases))
      .filter((found): found is string => found !== undefined)
    let next = this.openCode().flatMap(({ path, text }) => importsOf(path, text))
    while (queue.length > 0 || next.length > 0) {
      const batch = [...new Set(queue.length > 0 ? queue : next)].filter((path) => !seen.has(path) && !this.isLoaded(path))
      if (queue.length > 0) queue = []
      else next = []
      for (const path of batch) seen.add(path)
      const read = await this.readAll(batch, (path, content, language) => this.hold(path, content, language))
      if (this.token.isCancellationRequested) return this.aliases
      next.push(...read.flatMap(({ path, content }) => importsOf(path, content)))
      if (this.isFull()) {
        this.skipped += next.filter((path) => !seen.has(path) && !this.isLoaded(path)).length
        break
      }
    }
    return this.aliases
  }

  /** Models of open code files, and their text. */
  private openCode(): { path: string; text: string }[] {
    return useEditorStore.getState().openFiles.filter((f) => isCodeFile(f.path)).map((f) => ({ path: f.path, text: f.content }))
  }

  private isLoaded(path: string): boolean {
    return this.own.has(path) || this.isOpen(path)
  }

  /** By URI: a tab's path may be spelled with other separators than the tree's. */
  private isOpen(path: string): boolean {
    const uri = this.monaco.Uri.file(path).toString()
    return useEditorStore.getState().openFiles.some((f) => f.path === path || this.monaco.Uri.file(f.path).toString() === uri)
  }

  private isFull(): boolean {
    let chars = 0
    for (const file of this.own.values()) chars += file.content.length
    return this.own.size >= MAX_LOADED_FILES || chars >= MAX_LOADED_CHARS
  }

  /** Give a file a model, unless it has one or there is no room. */
  private hold(path: string, content: string, language: string): boolean {
    const uri = this.monaco.Uri.file(path)
    if (content.length > MAX_FILE_CHARS || this.isFull()) {
      this.skipped++
      return false
    }
    let model = this.monaco.editor.getModel(uri)
    if (model) {
      // A tab's model is kept up to date elsewhere. One left over from a
      // closed tab (a peek view still shows it) may hold discarded edits.
      if (this.isLoaded(path)) return true
      if (model.getValue() !== content) setModelText(model, content)
    } else {
      model = this.monaco.editor.createModel(content, 'plaintext', uri)
    }
    const file: HeldFile = { path, content, language, model }
    this.own.set(path, file)
    held.set(path, file)
    return true
  }

  /** Read files a few at a time; `take` says whether to keep one. */
  private async readAll(
    paths: string[],
    take: (path: string, content: string, language: string) => boolean,
  ): Promise<{ path: string; content: string }[]> {
    const taken: { path: string; content: string }[] = []
    for (let i = 0; i < paths.length; i += READ_CONCURRENCY) {
      if (this.token.isCancellationRequested) break
      const batch = paths.slice(i, i + READ_CONCURRENCY)
      const results = await Promise.all(batch.map((path) => window.api.readFile(path).catch(() => null)))
      results.forEach((result, j) => {
        // Unreadable, or not text the editor could save back.
        if (!result || result.binary) this.skipped++
        // Opened as a tab meanwhile: that is its text now.
        else if (!this.isLoaded(batch[j]) && take(batch[j], result.content, result.language)) taken.push({ path: batch[j], content: result.content })
      })
    }
    return taken
  }

  private async readAliases(): Promise<void> {
    const root = this.root!.replace(/[\\/]+$/, '')
    for (const name of ['tsconfig.json', 'jsconfig.json', 'tsconfig.app.json', 'tsconfig.base.json']) {
      const path = this.index.get(`${root}/${name}`)
      const result = path ? await window.api.readFile(path).catch(() => null) : null
      this.aliases = result ? parseImportAliases(result.content, root) : null
      if (this.aliases) return
    }
  }

  /** The workspace's code files that hold the name, except open ones. */
  private async filesMentioning(name: string): Promise<string[]> {
    // \b does not work next to a $ or a non-ASCII letter.
    const options = { caseSensitive: true, wholeWord: /^\w+$/.test(name) }
    const code = this.index.paths().filter((path) => isCodeFile(path))
    const extensions = [...new Set(code.map((path) => /\.[^.]+$/.exec(path)![0]))].slice(0, 100)
    if (extensions.length === 0) return []
    const { matches, truncated } = await window.api.searchFiles(this.root!, name, { ...options, extensions })
    const found = new Set(matches.map((m) => this.index.get(m.file)).filter((path): path is string => path !== undefined))
    if (truncated && !this.token.isCancellationRequested) {
      // The search lists a limited number of lines: look into the other files here.
      const rest = code.filter((path) => !found.has(path) && !this.isLoaded(path))
      this.skipped += Math.max(0, rest.length - MAX_SCANNED_FILES)
      await this.readAll(rest.slice(0, MAX_SCANNED_FILES), (path, content) => {
        if (mentions(content, name)) found.add(path)
        return false
      })
    }
    if (this.index.paths().some((path) => EMBEDDED_CODE_EXTENSIONS.some((ext) => path.endsWith(ext)))) {
      const other = await window.api.searchFiles(this.root!, name, { ...options, extensions: EMBEDDED_CODE_EXTENSIONS })
      this.embedded = [...new Set(other.matches.map((m) => m.file))]
    }
    return [...found]
  }

  /** Whether the folder that was read is no longer the open one. */
  isOutdated(): boolean {
    return useFileStore.getState().rootPath !== this.root
  }

  /** What the rename may have missed, as sentences for the user. `after` holds the changed files' new text. */
  gaps(name: string, model: Model, after: Map<Model, string>, shared: boolean): string[] {
    const notes: string[] = []
    const changed = new Map([...after].map(([m, text]) => [m.uri.toString(), { before: m.getValue(), text }]))
    const uriOf = (path: string) => this.monaco.Uri.file(path).toString()
    const text = (path: string) => changed.get(uriOf(path))?.text ?? this.monaco.editor.getModel(this.monaco.Uri.file(path))?.getValue() ?? ''
    const files = [...new Set([...this.own.keys(), ...this.openCode().map((f) => f.path)])]
    // Only a name that is exported can be imported somewhere, and in
    // `module.exports = { name: newName }` it still is.
    const lost = new Set([...changed].filter(([, file]) => exportsName(file.before, name) && !exportsName(file.text, name)).map(([uri]) => uri))
    const maybeLost = [...changed.values()].some((file) => mayExport(file.before, name) && !exportsName(file.text, name))
    if (maybeLost) {
      const lacks = (path: string | undefined, seen = new Set<string>()): boolean => {
        if (!path || seen.has(path)) return false
        seen.add(path)
        return lost.has(uriOf(path)) || reexportedModules(text(path)).some((spec) => lacks(resolveImport(this.index, spec, path, this.aliases), seen))
      }
      const isMissed = (path: string) => {
        const resolve = (spec: string) => resolveImport(this.index, spec, path, this.aliases)
        // A require in a TypeScript file is not followed, though its path leads there.
        return modulesNaming(text(path), name).some((spec) => !spec.startsWith('node:') && (!resolve(spec) || lacks(resolve(spec))))
          || modulesRequiredFor(text(path), name).some((spec) => (resolve(spec) ? lacks(resolve(spec)) : /^[.#~]|^@\//.test(spec)))
      }
      const unclear = lost.size === 0 ? [] : files.filter((path) => !changed.has(uriOf(path)) && this.isInWorkspace(path) && isMissed(path))
      const unsure = [...unclear, ...this.embedded]
      if (unsure.length > 0) {
        notes.push(`Not changed, but may use ${name}: ${listNames(unsure)}.`)
      }
    }
    if (shared || lost.size > 0) {
      const uri = model.uri.toString()
      const path = useEditorStore.getState().openFiles.find((f) => uriOf(f.path) === uri)?.path
      if (path && !this.isInWorkspace(path)) {
        notes.push(`Only open files were changed, because ${this.root ? `${nameOf(path)} is outside the open folder` : 'no folder is open'}.`)
      }
    }
    if (this.skipped > 0) notes.push(`${plural(this.skipped, 'file')} could not be checked (too many, too large or unreadable).`)
    return notes
  }

  private isInWorkspace(path: string): boolean {
    return this.root !== null && isSameOrInside(path, this.root)
  }

  /** Drop the temporary models, except those `keep` still needs. */
  release(keep: (file: HeldFile) => boolean = () => false): void {
    for (const file of [...this.own.values()]) {
      if (keep(file)) continue
      this.forget(file)
      // Shown meanwhile: it is that tab's model now.
      if (file.model.isDisposed()) continue
      if (file.model.isAttachedToEditor()) this.monaco.editor.setModelLanguage(file.model, file.language)
      else file.model.dispose()
    }
  }

  private forget(file: HeldFile): void {
    this.own.delete(file.path)
    if (held.get(file.path) === file) held.delete(file.path)
  }

  /** The edits are in: turn the changed files into tabs with unsaved edits. Returns how many were not open. */
  adopt(): number {
    const files = [...this.own.values()].filter((file) => !file.model.isDisposed())
    const opening = files.filter((file) => !this.isOpen(file.path))
    // First with the text on disk, then the edit: crash recovery notes what an edit began from.
    useEditorStore.getState().openFilesInBackground(opening.map(({ path, content, language }) => ({
      path, name: nameOf(path), content, language, isModified: false, aiModified: false,
    })))
    recordBackgroundEdits(opening.map((file) => ({ path: file.path, content: file.model.getValue() })))
    for (const file of files) {
      this.forget(file)
      this.monaco.editor.setModelLanguage(file.model, file.language)
    }
    return opening.length
  }
}
