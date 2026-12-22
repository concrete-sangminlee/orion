import type { editor as MonacoEditor } from 'monaco-editor'

/**
 * The editor that commands act on while focus is elsewhere (the palette, a
 * menu, the status bar): the one in the pane used last. The editor panel knows
 * which that is; it registers the lookup here for code outside of it.
 */
let lookup: (() => MonacoEditor.ICodeEditor | null) | null = null

/** Registers the lookup and returns a function that removes it. */
export function provideTargetEditor(next: () => MonacoEditor.ICodeEditor | null): () => void {
  lookup = next
  return () => { if (lookup === next) lookup = null }
}

/** Null while no pane shows a text editor (an image, a diff, the welcome page). */
export function targetEditor(): MonacoEditor.ICodeEditor | null {
  return lookup?.() ?? null
}
