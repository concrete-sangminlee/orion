/** @vitest-environment jsdom */
/**
 * Runs on the real Monaco: a fake whose addAction always works hid that the
 * action was never registered, in any editor.
 */
import * as monaco from 'monaco-editor'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { EMMET_WRAP_ACTION_ID, registerEmmetWrapAction } from './emmetWrap'

beforeAll(() => {
  window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
})

/** An editor on `path` with the whole of `text` selected. */
function editorWith(text: string, path = '/w/index.txt') {
  const container = document.body.appendChild(document.createElement('div'))
  const model = monaco.editor.createModel(text, 'plaintext', monaco.Uri.file(path))
  // A new model takes the platform's line ending, which is CRLF on Windows.
  model.setEOL(monaco.editor.EndOfLineSequence.LF)
  const editor = monaco.editor.create(container, { model })
  registerEmmetWrapAction(editor, monaco)
  editor.setSelection(model.getFullModelRange())
  return editor
}

const box = () => document.querySelector<HTMLInputElement>('input[placeholder^="e.g. div.wrapper"]')

function answer(abbreviation: string) {
  box()!.value = abbreviation
  box()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
}

async function wrap(text: string, abbreviation: string, path?: string) {
  const editor = editorWith(text, path)
  await editor.getAction(EMMET_WRAP_ACTION_ID)!.run()
  answer(abbreviation)
  return editor.getValue()
}

afterEach(() => {
  monaco.editor.getEditors().forEach((editor) => editor.dispose())
  monaco.editor.getModels().forEach((model) => model.dispose())
  document.body.innerHTML = ''
})

describe('Emmet: Wrap with Abbreviation', () => {
  it('opens from its shortcut, wraps, and is one undo step', () => {
    const editor = editorWith('Hello', '/w/src/App.tsx')
    editor.focus()
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 87, shiftKey: true, altKey: true, bubbles: true }))
    answer('div.box')

    expect(editor.getValue()).toBe('<div className="box">Hello</div>')
    expect(box()).toBeNull()
    editor.trigger('test', 'undo', null)
    expect(editor.getValue()).toBe('Hello')
  })

  it('leaves Shift+Alt+A to Toggle Block Comment', () => {
    const editor = editorWith('Hello')
    editor.focus()
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 65, shiftKey: true, altKey: true, bubbles: true }))
    expect(box()).toBeNull()
  })

  it('does not open without a selection', async () => {
    const editor = editorWith('Hello')
    editor.setPosition({ lineNumber: 1, column: 1 })
    await editor.getAction(EMMET_WRAP_ACTION_ID)!.run()
    expect(box()).toBeNull()
  })

  it('keeps the selected text as it is, `$` included', async () => {
    expect(await wrap('cost: $5 ${name}', 'div')).toBe('<div>cost: $5 ${name}</div>')
  })

  it('writes no tab stops, and every element of a group', async () => {
    expect(await wrap('x', 'div+p')).toBe('<div></div>\n<p>x</p>')
    expect(await wrap('x', '(h1+p)', '/w/b.txt')).toBe('<h1></h1>\n<p>x</p>')
  })

  it('refuses an element that cannot hold the text, instead of deleting it', async () => {
    expect(await wrap('Hello', 'img')).toBe('Hello')
    expect(box()!.parentElement!.textContent).toContain('Cannot wrap the selection with "img"')
    // The box stays open for another try.
    answer('p')
    expect(monaco.editor.getEditors()[0].getValue()).toBe('<p>Hello</p>')
  })
})
