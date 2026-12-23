/**
 * Text models and a bulk edit that behave like Monaco's, with the real
 * TypeScript worker code behind them, run in-process. For what depends on what
 * the TypeScript service answers and on which models exist.
 */
// @ts-expect-error Monaco publishes no types for its internal modules.
import { URI } from 'monaco-editor/base/common/uri.js'
// @ts-expect-error as above
import { TypeScriptWorker } from 'monaco-editor/languages/features/typescript/tsWorker.js'
import type { editor as MonacoEditor, IRange, languages } from 'monaco-editor'

type Listener<T> = (event: T) => void
type ContentEvent = { isEolChange: boolean }

class Emitter<T> {
  private readonly listeners = new Set<Listener<T>>()
  readonly on = (listener: Listener<T>) => {
    this.listeners.add(listener)
    return { dispose: () => { this.listeners.delete(listener) } }
  }
  fire(event: T) {
    for (const listener of [...this.listeners]) listener(event)
  }
}

export class LiveModel {
  version = 1
  attached = false
  readonly undo: string[] = []
  private disposed = false
  private readonly changed = new Emitter<ContentEvent>()
  private readonly disposing = new Emitter<void>()
  onDidChangeContent = this.changed.on
  onWillDispose = this.disposing.on

  constructor(private value: string, public language: string, readonly uri: { scheme: string; path: string }, private readonly removed: () => void) {}

  getValue = () => this.value
  getVersionId = () => this.version
  getLanguageId = () => this.language
  isAttachedToEditor = () => this.attached
  isDisposed = () => this.disposed
  getFullModelRange = (): IRange => ({ startLineNumber: 1, startColumn: 1, endLineNumber: 1e9, endColumn: 1 })
  getOffsetAt = ({ lineNumber, column }: { lineNumber: number; column: number }) => {
    const lines = this.value.split('\n')
    if (lineNumber > lines.length) return this.value.length
    return lines.slice(0, lineNumber - 1).reduce((n, l) => n + l.length + 1, 0) + column - 1
  }
  getPositionAt = (offset: number) => {
    const before = this.value.slice(0, offset).split('\n')
    return { lineNumber: before.length, column: before.at(-1)!.length + 1 }
  }
  getWordAtPosition = (at: { lineNumber: number; column: number }) => {
    const offset = this.getOffsetAt(at)
    const found = [...this.value.matchAll(/[\w$]+/g)].find((m) => m.index <= offset && offset <= m.index + m[0].length)
    return found ? { word: found[0] } : null
  }
  pushStackElement = () => {}
  pushEditOperations = (_before: unknown, edits: Array<{ range: IRange; text: string }>) => {
    this.undo.push(this.value)
    const spans = edits.map(({ range, text }) => ({
      start: this.getOffsetAt({ lineNumber: range.startLineNumber, column: range.startColumn }),
      end: this.getOffsetAt({ lineNumber: range.endLineNumber, column: range.endColumn }),
      text,
    })).sort((a, b) => b.start - a.start)
    this.setText(spans.reduce((all, s) => all.slice(0, s.start) + s.text + all.slice(s.end), this.value))
    return null
  }
  /** As typing or Ctrl+Z would. */
  setText(text: string) {
    this.value = text
    this.version++
    this.changed.fire({ isEolChange: false })
  }
  dispose = () => {
    if (this.disposed) return
    this.disposing.fire()
    this.disposed = true
    this.removed()
  }
}

export function createLiveMonaco() {
  const models: LiveModel[] = []
  const created = new Emitter<LiveModel>()
  const renameProviders = new Map<string, languages.RenameProvider>()

  const defaults = () => {
    const state = { options: {} as Record<string, unknown>, diagnostics: {} as { diagnosticCodesToIgnore?: number[] }, libs: {} as Record<string, { content: string; version: number }>, modes: { rename: true, hovers: true } as Record<string, boolean>, restarts: 0 }
    return {
      state,
      setCompilerOptions: (options: Record<string, unknown>) => { state.options = options; state.restarts++ },
      getCompilerOptions: () => state.options,
      setDiagnosticsOptions: (options: typeof state.diagnostics) => { state.diagnostics = options },
      addExtraLib: (content: string, path: string) => { state.libs[path] = { content, version: 1 } },
      setModeConfiguration: (modes: Record<string, boolean>) => { state.modes = modes },
      get modeConfiguration() { return state.modes },
    }
  }
  const typescriptDefaults = defaults()
  const javascriptDefaults = defaults()
  const service = (from: ReturnType<typeof defaults>) => async () => async (...uris: unknown[]) => new TypeScriptWorker({
    // Only what was synced: the worker does not see other models.
    getMirrorModels: () => models.filter((m) => uris.some((u) => String(u) === String(m.uri))),
  }, { compilerOptions: from.state.options, extraLibs: from.state.libs })

  const monaco = {
    Uri: { file: (path: string) => URI.file(path), parse: (text: string) => URI.parse(text) },
    Range: {
      fromPositions: (a: { lineNumber: number; column: number }, b: typeof a) =>
        ({ startLineNumber: a.lineNumber, startColumn: a.column, endLineNumber: b.lineNumber, endColumn: b.column }),
    },
    typescript: {
      ScriptTarget: { ESNext: 99 }, ModuleKind: { ESNext: 99 }, ModuleResolutionKind: { NodeJs: 2 }, JsxEmit: { ReactJSX: 4 },
      typescriptDefaults, javascriptDefaults,
      getTypeScriptWorker: service(typescriptDefaults),
      getJavaScriptWorker: service(javascriptDefaults),
    },
    languages: {
      registerRenameProvider: (language: string, provider: languages.RenameProvider) => {
        renameProviders.set(language, provider)
        return { dispose() {} }
      },
    },
    editor: {
      getModels: () => [...models],
      getModel: (uri: unknown) => models.find((m) => String(m.uri) === String(uri)) ?? null,
      createModel: (text: string, language: string, uri: { scheme: string; path: string }) => {
        if (models.some((m) => String(m.uri) === String(uri))) throw new Error(`Cannot add model because it already exists: ${String(uri)}`)
        const model: LiveModel = new LiveModel(text, language, uri, () => { models.splice(models.indexOf(model), 1) })
        models.push(model)
        created.fire(model)
        return model
      },
      setModelLanguage: (model: LiveModel, language: string) => { model.language = language },
      onDidCreateModel: created.on,
    },
  }

  /** StandaloneBulkEditService.apply: only models, all or nothing. */
  const applyEdits = (edits: languages.IWorkspaceTextEdit[]) => {
    const byModel = new Map<LiveModel, Array<{ range: IRange; text: string }>>()
    for (const { resource, versionId, textEdit } of edits) {
      const model = monaco.editor.getModel(resource)
      if (!model) throw new Error('bad edit - model not found')
      if (versionId !== undefined && versionId !== model.version) throw new Error('bad state - model changed in the meantime')
      byModel.set(model, [...(byModel.get(model) ?? []), textEdit])
    }
    for (const [model, list] of byModel) model.pushEditOperations([], list)
  }

  return {
    monaco,
    renameProviders,
    applyEdits,
    model: (path: string) => monaco.editor.getModel(URI.file(path)),
    addModel: (path: string, text: string, language = 'typescript') => monaco.editor.createModel(text, language, URI.file(path)),
    asEditorModel: (model: LiveModel) => model as unknown as MonacoEditor.ITextModel,
  }
}
