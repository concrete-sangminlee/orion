/** The editor's "Emmet: Wrap with Abbreviation" action. */
import type { Monaco } from '@monaco-editor/react'
import type { editor as MonacoEditor, IDisposable } from 'monaco-editor'
import { isJsxModel, wrapWithAbbreviation } from '@/components/EmmetProvider'

export const EMMET_WRAP_ACTION_ID = 'emmet.wrapWithAbbreviation'

/**
 * Add the action to a mounted editor. Not from monaco.editor.onDidCreateEditor:
 * that fires inside the editor's base constructor, before the standalone editor
 * has its keybinding service, and addAction then only logs a warning.
 */
export function registerEmmetWrapAction(
  editor: Pick<MonacoEditor.IStandaloneCodeEditor, 'addAction'>,
  monaco: Pick<Monaco, 'KeyMod' | 'KeyCode'>,
): IDisposable {
  return editor.addAction({
    id: EMMET_WRAP_ACTION_ID,
    label: 'Emmet: Wrap with Abbreviation',
    // Shift+Alt+A is Toggle Block Comment.
    keybindings: [monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyW],
    precondition: 'editorHasSelection && !editorReadonly',
    contextMenuGroupId: '1_modification',
    contextMenuOrder: 10,
    run: askAndWrap,
  })
}

function askAndWrap(ed: MonacoEditor.ICodeEditor): void {
  const selection = ed.getSelection()
  const model = ed.getModel()
  if (!selection || !model) return
  const selectedText = model.getValueInRange(selection)
  if (!selectedText) return

  // Use a quick input to ask for the abbreviation
  const inputEl = document.createElement('div')
  inputEl.style.cssText = 'position:fixed;top:30%;left:50%;transform:translate(-50%,-50%);z-index:100000;background:#1e1e1e;border:1px solid #454545;border-radius:6px;padding:12px;box-shadow:0 4px 16px rgba(0,0,0,0.4);'
  const labelEl = document.createElement('div')
  labelEl.textContent = 'Enter Emmet abbreviation to wrap with:'
  labelEl.style.cssText = 'color:#cccccc;font-size:13px;margin-bottom:8px;font-family:system-ui,sans-serif;'
  const input = document.createElement('input')
  input.type = 'text'
  input.placeholder = 'e.g. div.wrapper, ul>li'
  input.style.cssText = 'width:300px;padding:6px 10px;background:#2d2d2d;border:1px solid #555;border-radius:4px;color:#fff;font-size:14px;font-family:monospace;outline:none;'
  inputEl.appendChild(labelEl)
  inputEl.appendChild(input)
  document.body.appendChild(inputEl)
  input.focus()

  // Removing the focused input fires its blur, which must not remove it again.
  let removed = false
  const remove = () => {
    if (removed) return
    removed = true
    inputEl.remove()
  }
  const close = () => {
    remove()
    ed.focus()
  }

  input.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      close()
      return
    }
    if (e.key !== 'Enter') return
    // Monaco takes focus back in close(); this Enter must not reach it.
    e.preventDefault()
    const abbr = input.value.trim()
    if (!abbr) {
      close()
      return
    }
    const wrapped = wrapWithAbbreviation(abbr, selectedText, isJsxModel(model))
    if (wrapped === null) {
      labelEl.textContent = `Cannot wrap the selection with "${abbr}"`
      return
    }
    close()
    // The range is only valid in the text it was selected in.
    if (ed.getModel() !== model || model.getValueInRange(selection) !== selectedText) return
    ed.pushUndoStop()
    ed.executeEdits('emmet-wrap', [{ range: selection, text: wrapped, forceMoveMarkers: true }])
    ed.pushUndoStop()
  })

  input.addEventListener('blur', remove)
}
