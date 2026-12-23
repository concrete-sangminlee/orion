/**
 * Keeps the Monaco models of files no pane shows in step with their tabs.
 *
 * The buffer in the editor store is what gets saved, and what an editor puts
 * into the model when its tab is shown, so the store is the truth:
 *  - a change made to a background model (a rename, a quick fix that edits
 *    another file) is written to the store at once, as an unsaved edit;
 *  - a change made to the buffer (reloaded from disk, Replace All) is written
 *    to the model, so that nothing is computed on, or put back from, old text.
 * Models a pane shows are left to its <Editor>. Models of files without a tab,
 * and those of diffs and previews (never file: URIs), are ignored.
 */
import type { Monaco } from '@monaco-editor/react'
import type { editor as MonacoEditor, IDisposable } from 'monaco-editor'
import { useEditorStore } from '@/store/editor'
import { sameText } from '@/utils/sameText'

type Model = MonacoEditor.ITextModel

export interface BackgroundModelHooks {
  /** Whether one of the editor panes shows the model. */
  isShown: (model: Model) => boolean
  /** Record an edit of the tab `path` (update the buffer, schedule auto-save). */
  onEdit: (path: string, value: string, isEolChange: boolean) => void
  /** The same for several tabs at once (a rename changes hundreds). */
  onEdits?: (edits: BackgroundEdit[]) => void
}

export interface BackgroundEdit {
  path: string
  content: string
}

/** Replace a model's text as one undoable edit. */
export function setModelText(model: Model, text: string): void {
  model.pushStackElement()
  model.pushEditOperations([], [{ range: model.getFullModelRange(), text, forceMoveMarkers: true }], () => null)
  model.pushStackElement()
}

let activeHooks: BackgroundModelHooks | null = null

/** Record edits of files that no pane shows, as those made to their background models are. */
export function recordBackgroundEdits(edits: BackgroundEdit[]): void {
  if (!activeHooks) useEditorStore.getState().updateFileContents(edits)
  else if (activeHooks.onEdits) activeHooks.onEdits(edits)
  else for (const { path, content } of edits) activeHooks.onEdit(path, content, false)
}

/** Bring the background models of open tabs (or just `onlyUri`'s) up to date with their buffers. */
export function refreshBackgroundModels(monaco: Monaco, onlyUri?: string): void {
  for (const file of useEditorStore.getState().openFiles) {
    const uri = monaco.Uri.file(file.path)
    if (onlyUri !== undefined && uri.toString() !== onlyUri) continue
    const model = monaco.editor.getModel(uri)
    if (model && !activeHooks?.isShown(model) && !sameText(model.getValue(), file.content)) setModelText(model, file.content)
  }
}

export function syncBackgroundModels(monaco: Monaco, hooks: BackgroundModelHooks): () => void {
  activeHooks = hooks
  const watched = new Map<Model, IDisposable[]>()

  const watch = (model: Model) => {
    if (model.uri.scheme !== 'file' || watched.has(model)) return
    watched.set(model, [
      model.onDidChangeContent((event) => {
        if (hooks.isShown(model)) return
        const uri = model.uri.toString()
        const file = useEditorStore.getState().openFiles.find((f) => monaco.Uri.file(f.path).toString() === uri)
        if (!file) return
        const value = model.getValue()
        // The buffer's own change coming back is not an edit.
        if (value === file.content || (!event.isEolChange && sameText(value, file.content))) return
        hooks.onEdit(file.path, value, event.isEolChange)
      }),
      model.onWillDispose(() => {
        watched.get(model)?.forEach((d) => d.dispose())
        watched.delete(model)
      }),
    ])
  }
  monaco.editor.getModels().forEach(watch)
  const created = monaco.editor.onDidCreateModel(watch)

  const unsubscribe = useEditorStore.subscribe((state, prev) => {
    if (state.openFiles === prev.openFiles) return
    const before = new Map(prev.openFiles.map((f) => [f.path, f.content]))
    for (const file of state.openFiles) {
      // A tab that was just opened has no model yet, or one made from its text.
      const old = before.get(file.path)
      if (old === undefined || old === file.content) continue
      const model = monaco.editor.getModel(monaco.Uri.file(file.path))
      if (model && !hooks.isShown(model) && !sameText(model.getValue(), file.content)) setModelText(model, file.content)
    }
  })

  return () => {
    if (activeHooks === hooks) activeHooks = null
    unsubscribe()
    created.dispose()
    for (const disposables of watched.values()) disposables.forEach((d) => d.dispose())
    watched.clear()
  }
}
