/** @vitest-environment jsdom */
import { renderToStaticMarkup } from 'react-dom/server'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import { loader } from '@monaco-editor/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OmoBridgeMessage } from '@shared/ipc-contract'
import { TRUNCATED_NOTICE } from '@shared/markdown-fences'
import ChatPanel, { ATTACHED_FILE_MAX_CHARS, openCodeInNewTab, renderMarkdown } from './ChatPanel'
import { useChatStore } from '@/store/chat'
import { consumeChatFocus, requestChatFocus } from '@/utils/chatFocus'
import { useChatHistoryStore } from '@/store/chatHistory'
import { useEditorStore } from '@/store/editor'
import { useToastStore } from '@/store/toast'
import * as editorCommands from '@/commands/editor'
import { provideTargetEditor } from '@/utils/targetEditor'

const markup = (text: string) => renderToStaticMarkup(<>{renderMarkdown(text)}</>)

describe('renderMarkdown', () => {
  it.each(['#### Notes', '#include <stdio.h>', '##', '#', '####### seven', 'text\n##\nmore'])(
    'finishes on %j (a "#" line that is not a 1-3 level heading)', (text) => {
      expect(markup(text)).not.toBe('')
    },
  )

  it('renders 1-6 "#" plus a space as headings and anything else starting with "#" as text', () => {
    expect(markup('#### Notes')).toMatch(/<h5[^>]*>Notes<\/h5>/)
    expect(markup('# Title')).toMatch(/<h2[^>]*>Title<\/h2>/)
    expect(markup('#include &lt;x&gt;')).toContain('<p')
    expect(markup('#include <stdio.h>\nint main()')).toContain('#include &lt;stdio.h&gt; int main()')
  })

  it('renders a reply cut mid-stream right after "##"', () => {
    expect(markup('Intro\n\n##')).toMatch(/>Intro<\/p><p[^>]*>##<\/p>$/)
  })
})

describe('openCodeInNewTab', () => {
  beforeEach(() => {
    useEditorStore.setState({ openFiles: [], activeFilePath: null })
  })

  it('opens the code in a new unsaved untitled tab', () => {
    openCodeInNewTab('print("hi")\n', 'py')

    const { openFiles, activeFilePath } = useEditorStore.getState()
    expect(openFiles).toHaveLength(1)
    expect(openFiles[0]).toMatchObject({ content: 'print("hi")\n', language: 'python', isModified: true })
    expect(openFiles[0].path).toMatch(/^untitled-\d+$/)
    expect(openFiles[0].name).toMatch(/^Untitled-\d+\.py$/)
    expect(activeFilePath).toBe(openFiles[0].path)
  })
})

describe('ChatPanel', () => {
  const omoSend = vi.fn<(message: OmoBridgeMessage) => void>()
  const openFileDialog = vi.fn<() => Promise<string[]>>()
  const readFile = vi.fn<(path: string) => Promise<{ content: string; language: string }>>()
  const sentChats = () => omoSend.mock.calls.map(([m]) => m).filter((m) => m.type === 'chat')
  const toastMessages = () => useToastStore.getState().notifications.map((n) => n.message).reverse()

  beforeEach(() => {
    localStorage.clear()
    omoSend.mockReset()
    openFileDialog.mockReset()
    readFile.mockReset()
    window.api = { omoSend, openFileDialog, readFile } as unknown as typeof window.api
    Element.prototype.scrollTo = vi.fn()
    useChatHistoryStore.setState({ conversations: [], activeConversationId: null })
    useChatStore.setState({ messages: [], pendingTurn: null, selectedModel: 'Claude Opus 5.5' })
    useToastStore.setState({ toasts: [], notifications: [] })
    useEditorStore.setState({
      openFiles: [{ path: '/w/src/app.ts', name: 'app.ts', content: 'export const answer = 42\n', language: 'typescript', isModified: false, aiModified: false }],
      activeFilePath: '/w/src/app.ts',
    })
  })

  afterEach(cleanup)

  const input = () => screen.getByPlaceholderText(/Ask Orion anything/) as HTMLTextAreaElement
  const type = (text: string) => fireEvent.change(input(), { target: { value: text } })
  const pressEnter = () => fireEvent.keyDown(input(), { key: 'Enter' })

  it('sends the attached active-file context and the visible history with the question', () => {
    render(<ChatPanel />)
    act(() => useChatStore.setState({
      messages: [
        { id: '1', role: 'user', content: 'what is this?', timestamp: 1 },
        { id: '2', role: 'assistant', content: 'a module', timestamp: 2 },
      ],
    }))

    type('rename answer')
    pressEnter()

    const [chat] = sentChats()
    expect(chat.payload).toMatchObject({
      message: 'rename answer',
      model: 'Claude Opus 5.5',
      requestId: expect.any(String),
      history: [{ role: 'user', content: 'what is this?' }, { role: 'assistant', content: 'a module' }],
    })
    expect(chat.payload.systemPrompt).toContain('/w/src/app.ts')
    expect(chat.payload.systemPrompt).toContain('export const answer = 42')
    expect(chat.payload).not.toHaveProperty('mode')
  })

  it('keeps the draft and sends nothing when Enter is pressed while a reply is pending', () => {
    render(<ChatPanel />)
    type('first')
    pressEnter()
    type('second')
    pressEnter()

    expect(sentChats()).toHaveLength(1)
    expect(input().value).toBe('second')
  })

  it('has no simulated Agent mode and no Custom API Endpoint entry', () => {
    render(<ChatPanel />)
    expect(screen.queryByRole('button', { name: /^Agent$/ })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /Claude/ }))
    expect(screen.queryByText('Custom API Endpoint')).toBeNull()
    expect(screen.getByText('NVIDIA NIM')).toBeTruthy()
  })

  it('attaches files picked with the paperclip and sends their contents', async () => {
    openFileDialog.mockResolvedValue(['/elsewhere/notes.md', '/elsewhere/image.png', '/elsewhere/latin1.txt'])
    readFile.mockImplementation(async (path) => {
      // What fs:read-file does: an image resolves as a preview with no text; non-UTF-8 text rejects.
      if (path.endsWith('.png')) return { content: '', language: 'plaintext', binary: true }
      if (path.endsWith('latin1.txt')) throw new Error("Error invoking remote method 'fs:read-file': Error: not UTF-8 text")
      return { content: '# design notes', language: 'markdown' }
    })
    render(<ChatPanel />)

    fireEvent.click(screen.getByTitle('Attach file'))
    await waitFor(() => expect(screen.getByText('notes.md')).toBeTruthy())
    await waitFor(() => expect(toastMessages()).toEqual([
      'Cannot attach image.png: it is not a text file',
      'Cannot attach latin1.txt: not UTF-8 text',
    ]))
    expect(screen.queryByText('image.png')).toBeNull()
    expect(screen.queryByText('latin1.txt')).toBeNull()

    type('summarize')
    pressEnter()
    expect(sentChats()[0].payload.message).toBe('[File: notes.md]\n```\n# design notes\n```\n\nUser question: summarize')
  })

  it('sends a long attachment nearly whole, says when it is cut, and sends it again on Regenerate', async () => {
    openFileDialog.mockResolvedValue(['/x/long.txt'])
    const content = 'a'.repeat(ATTACHED_FILE_MAX_CHARS) + 'TAIL'
    readFile.mockResolvedValue({ content, language: 'plaintext' })
    render(<ChatPanel />)
    fireEvent.click(screen.getByTitle('Attach file'))
    await waitFor(() => expect(screen.getByText('long.txt')).toBeTruthy())
    type('summarize')
    pressEnter()

    const { message, requestId } = sentChats()[0].payload
    expect(message).toContain('a'.repeat(ATTACHED_FILE_MAX_CHARS))
    expect(message).toContain(`first ${ATTACHED_FILE_MAX_CHARS} of ${content.length} characters`)
    expect(message).not.toContain('TAIL')
    expect(toastMessages().join()).toContain('long.txt is long')

    act(() => useChatStore.getState().finishReply(requestId as string, { content: 'ok' }))
    fireEvent.click(screen.getByTitle(/Regenerate/))
    expect(sentChats()[1].payload.message).toBe(message)
  })

  it('does not end a long attachment inside an identifier, and says how much was sent', async () => {
    openFileDialog.mockResolvedValue(['/x/clients.csv'])
    const before = 'x'.repeat(ATTACHED_FILE_MAX_CHARS - 11) + ','
    const content = `${before}900101-1234567,끝`
    readFile.mockResolvedValue({ content, language: 'plaintext' })
    render(<ChatPanel />)
    fireEvent.click(screen.getByTitle('Attach file'))
    await waitFor(() => expect(screen.getByText('clients.csv')).toBeTruthy())
    type('summarize')
    pressEnter()

    const { message } = sentChats()[0].payload
    expect(message).not.toContain('900101')
    expect(message).toContain(`first ${before.length} of ${content.length} characters`)
    expect(toastMessages().join()).toContain(`first ${before.length.toLocaleString()} characters`)
  })

  it('sends what is selected in the editor with the question', () => {
    const selection = { isEmpty: () => false, positionLineNumber: 1 }
    const spy = vi.spyOn(editorCommands, 'activeFileEditor').mockReturnValue({
      getSelection: () => selection,
      getModel: () => ({ getValueInRange: () => 'answer = 42' }),
    } as unknown as ReturnType<typeof editorCommands.activeFileEditor>)
    render(<ChatPanel />)
    type('/fix this')
    pressEnter()
    expect(sentChats()[0].payload.systemPrompt).toContain('Current selection:\n```typescript\nanswer = 42\n```')
    spy.mockRestore()
  })

  it('sends the selection of the active file, not of the file in the pane used last', () => {
    const paneShowing = (path: string, text: string) => ({
      getModel: () => ({ uri: { toString: () => `file://${path}` }, getValueInRange: () => text }),
      getSelection: () => ({ isEmpty: () => false, positionLineNumber: 7 }),
      getDomNode: () => ({ isConnected: true }),
      hasTextFocus: () => false,
      hasWidgetFocus: () => false,
      getEditorType: () => 'vs.editor.ICodeEditor',
    })
    const other = paneShowing('/w/src/b.ts', 'const SECRET_B = 2')
    const monaco = {
      editor: { getEditors: () => [other, paneShowing('/w/src/app.ts', 'answer = 42')] },
      Uri: { file: (path: string) => ({ toString: () => `file://${path}` }) },
    }
    const spy = vi.spyOn(loader, '__getMonacoInstance').mockReturnValue(monaco as unknown as ReturnType<typeof loader.__getMonacoInstance>)
    const release = provideTargetEditor(() => other as unknown as ReturnType<typeof editorCommands.activeCodeEditor>)
    render(<ChatPanel />)
    type('explain this')
    pressEnter()
    release()
    spy.mockRestore()

    const prompt = sentChats()[0].payload.systemPrompt
    expect(prompt).toContain('/w/src/app.ts')
    expect(prompt).toContain('answer = 42')
    expect(prompt).not.toContain('SECRET_B')
  })

  describe('focus (Ctrl+L)', () => {
    const showChat = () => act(() => { window.dispatchEvent(new Event('orion:show-chat')) })

    it('goes to the chat box when the panel is already shown', () => {
      render(<><button>code</button><ChatPanel /></>)
      screen.getByText('code').focus()
      showChat()
      expect(document.activeElement).toBe(input())
    })

    it('goes to the chat box on mount only when the shortcut opened the panel', () => {
      consumeChatFocus()
      render(<StrictMode><ChatPanel /></StrictMode>)
      expect(document.activeElement).not.toBe(input())
      cleanup()

      requestChatFocus()
      render(<StrictMode><ChatPanel /></StrictMode>)
      expect(document.activeElement).toBe(input())
      expect(consumeChatFocus()).toBe(false)
    })

    it('leaves no request behind for a later mount', async () => {
      render(<ChatPanel />)
      window.addEventListener('orion:show-chat', requestChatFocus)
      showChat()
      window.removeEventListener('orion:show-chat', requestChatFocus)
      await act(async () => {})
      expect(consumeChatFocus()).toBe(false)
    })
  })

  describe('History', () => {
    const setPanelWidth = (width: number) => vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width)
    afterEach(() => vi.restoreAllMocks())

    it('starts collapsed, and stays as the user left it beside a wide chat', () => {
      setPanelWidth(700)
      render(<ChatPanel />)
      expect(screen.queryByText('History')).toBeNull()
      fireEvent.click(screen.getByTitle('Show conversations'))
      cleanup()

      render(<ChatPanel />)
      expect(screen.getByText('History')).toBeTruthy()
      expect(screen.queryByTestId('chat-history-backdrop')).toBeNull()
      fireEvent.click(screen.getByTitle('Hide conversations'))
      cleanup()

      render(<ChatPanel />)
      expect(screen.queryByText('History')).toBeNull()
    })

    it('opens over a narrow chat, closes after a pick, and is not reopened with the panel', () => {
      localStorage.setItem('orion-chat-sidebar-open', 'true')
      const history = useChatHistoryStore.getState()
      const first = history.createConversation()
      history.renameConversation(first, 'First chat')
      history.createConversation()
      setPanelWidth(320)
      render(<ChatPanel />)
      expect(screen.queryByText('History')).toBeNull()

      fireEvent.click(screen.getByTitle('Show conversations'))
      expect(screen.getByTestId('chat-history-backdrop')).toBeTruthy()
      fireEvent.click(screen.getByText('First chat'))
      expect(useChatHistoryStore.getState().activeConversationId).toBe(first)
      expect(screen.queryByText('History')).toBeNull()

      fireEvent.click(screen.getByTitle('Show conversations'))
      fireEvent.keyDown(screen.getByTitle('Hide conversations'), { key: 'Escape' })
      expect(screen.queryByText('History')).toBeNull()
    })
  })

  describe('layout', () => {
    afterEach(() => vi.restoreAllMocks())

    it.each([[800, true], [450, false], [200, false]])('fits the hint to the chat column, not the panel (%i px)', (column, long) => {
      // The panel is wide; only the column beside the History list differs.
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
        return this.matches('.flex-1.min-w-0') ? column : 1000
      })
      render(<ChatPanel />)
      expect(input().placeholder.includes('for commands')).toBe(long)
    })

    it('gives a code block colours of its own: it is dark in every theme', () => {
      render(<ChatPanel />)
      act(() => useChatStore.setState({ messages: [{ id: '1', role: 'assistant', content: '```zig\nx\n```', timestamp: 1 }] }))
      const colorOf = (name: string) => {
        for (let el: HTMLElement | null = screen.getByTitle('Copy code to clipboard'); el; el = el.parentElement) {
          const value = el.style.getPropertyValue(name)
          if (value) return value
        }
        return null
      }
      const luminance = (hex: string) => {
        const [r, g, b] = [1, 3, 5].map((i) => {
          const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255
          return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
        })
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
      }
      for (const name of ['--text-muted', '--text-secondary', '--accent', '--accent-green', '--accent-purple']) {
        const color = colorOf(name)
        expect(color, name).toMatch(/^#[0-9a-f]{6}$/)
        expect((luminance(color!) + 0.05) / (luminance('#282c34') + 0.05), name).toBeGreaterThan(4.5)
      }
    })
  })

  describe('rendering a long conversation', () => {
    let reads: number
    /** Counts its renders: a bubble reads the name of the agent it shows. */
    const counted = (id: string) => ({
      id, role: 'assistant' as const, content: `reply ${id}`, timestamp: Date.now(),
      get agentName() { reads++; return 'Agent' },
    })

    beforeEach(() => {
      reads = 0
      useChatStore.setState({ messages: [{ id: 'q', role: 'user', content: 'q', timestamp: 1 }, counted('a'), counted('b')] })
    })

    it('leaves finished messages alone while typing and while a reply streams', () => {
      render(<ChatPanel />)
      reads = 0
      type('a')
      type('ab')
      expect(reads).toBe(0)

      act(() => useChatStore.setState((s) => ({
        pendingTurn: { requestId: 'r', replyId: 'n' },
        messages: [...s.messages, { id: 'n', role: 'assistant', content: 'some long enough start', timestamp: 3 }],
      })))
      reads = 0
      act(() => useChatStore.setState((s) => ({ messages: s.messages.map((m) => (m.id === 'n' ? { ...m, content: `${m.content} more` } : m)) })))
      expect(screen.getByText('some long enough start more')).toBeTruthy()
      expect(reads).toBe(0)
    })

    it('still edits and regenerates with the state of the panel at that moment', () => {
      render(<ChatPanel />)
      fireEvent.click(screen.getByText('Attached'))
      fireEvent.click(screen.getAllByTitle('Regenerate response')[0])
      expect(sentChats()[0].payload.message).toBe('q')
      expect(sentChats()[0].payload).not.toHaveProperty('systemPrompt')
    })

    it('keeps the message times moving', () => {
      vi.useFakeTimers()
      try {
        useChatStore.setState({ messages: [{ id: 'q', role: 'user', content: 'q', timestamp: Date.now() }] })
        render(<ChatPanel />)
        const bubble = document.querySelector('.chat-message')!
        expect(bubble.textContent).toContain('just now')
        act(() => { vi.advanceTimersByTime(5 * 60_000) })
        expect(bubble.textContent).toContain('5m ago')
      } finally {
        vi.useRealTimers()
      }
    })
  })

  it('leaves Enter to the input method while a syllable is being composed', () => {
    render(<ChatPanel />)
    type('고쳐줘')
    fireEvent.keyDown(input(), { key: 'Enter', isComposing: true })
    expect(sentChats()).toHaveLength(0)
    pressEnter()
    expect(sentChats()).toHaveLength(1)
  })

  it('reports a file picker that fails instead of leaving an unhandled rejection', async () => {
    openFileDialog.mockRejectedValue(new Error("Error invoking remote method 'fs:open-file-dialog': Error: no window"))
    render(<ChatPanel />)

    fireEvent.click(screen.getByTitle('Attach file'))
    await waitFor(() => expect(toastMessages()).toEqual(['Cannot open the file picker: no window']))
  })

  it('keeps an edit that is submitted while a reply is pending', () => {
    useChatStore.setState({
      messages: [
        { id: '1', role: 'user', content: 'q1', timestamp: 1 },
        { id: '2', role: 'assistant', content: 'a1', timestamp: 2 },
      ],
    })
    render(<ChatPanel />)
    fireEvent.click(screen.getByTitle('Edit and resend'))
    const editor = screen.getByDisplayValue('q1')
    fireEvent.change(editor, { target: { value: 'q1, but better' } })

    // Another turn starts (e.g. Send in the main input) before the edit is submitted.
    act(() => { useChatStore.getState().sendTurn({ text: 'other question' }) })
    fireEvent.click(screen.getByText('Save & Resend'))

    expect(screen.getByDisplayValue('q1, but better')).toBeTruthy()
    expect(sentChats()).toHaveLength(1)
    expect(toastMessages()).toContain('Wait for the current reply to finish, or stop it')
  })

  describe('saving the conversation', () => {
    const saved = () => useChatHistoryStore.getState().getActiveConversation()?.messages.map((m) => m.content)
    const startWith = (contents: string[]) => {
      const id = useChatHistoryStore.getState().createConversation()
      useChatHistoryStore.getState().syncMessages(
        contents.map((content, i) => ({ id: `m${i}`, role: i % 2 ? 'assistant' : 'user', content, timestamp: i })),
      )
      return id
    }

    it('creates one conversation on mount under StrictMode', () => {
      render(<StrictMode><ChatPanel /></StrictMode>)
      expect(useChatHistoryStore.getState().conversations).toHaveLength(1)
    })

    it('saves a message deletion', () => {
      startWith(['q1', 'a1'])
      render(<ChatPanel />)
      fireEvent.click(screen.getAllByTitle('Delete message')[1])
      expect(saved()).toEqual(['q1'])
    })

    it('saves a forked conversation', () => {
      const original = startWith(['q1', 'a1', 'q2', 'a2'])
      render(<ChatPanel />)
      fireEvent.click(screen.getAllByTitle('Fork conversation from here')[1])
      const { activeConversationId } = useChatHistoryStore.getState()
      expect(activeConversationId).not.toBe(original)
      expect(saved()).toEqual(['q1', 'a1'])
    })

    it('keeps an active conversation after the last one is deleted', () => {
      const only = startWith(['q1', 'a1'])
      const { container } = render(<ChatPanel />)
      fireEvent.click(screen.getByTitle('Show conversations'))
      fireEvent.click(container.querySelector('.lucide-ellipsis, .lucide-more-horizontal')!.closest('button')!)
      fireEvent.click(screen.getByText('Delete'))

      const { activeConversationId, conversations } = useChatHistoryStore.getState()
      expect(conversations.map((c) => c.id)).toEqual([activeConversationId])
      expect(activeConversationId).not.toBe(only)
      act(() => useChatStore.getState().addMessage({ id: 'n', role: 'user', content: 'next', timestamp: 9 }))
      expect(saved()).toEqual(['next'])
    })
  })

  describe('Apply on a code block', () => {
    const writeFile = vi.fn()
    const reply = '```ts\nexport const answer = 43\n```'
    const applyButton = () => screen.getByText('Apply').closest('button')!

    it('keeps the line endings of the file', async () => {
      useEditorStore.setState({ openFiles: [{ ...useEditorStore.getState().openFiles[0], content: 'a\r\nb\r\n' }] })
      useChatStore.setState({ messages: [] })
      await applyReply('```ts\nc\nd\n```')
      expect(writeFile).toHaveBeenCalledWith('/w/src/app.ts', 'c\r\nd\r\n')
    })

    it('is off for a block the reply was cut off in, and shows the notice outside the code', () => {
      useChatStore.setState({ messages: [{ id: 'm1', role: 'assistant', content: `\`\`\`ts\nconst half =${TRUNCATED_NOTICE}`, timestamp: 1 }] })
      const { container } = render(<ChatPanel />)
      expect(applyButton().disabled).toBe(true)
      expect(container.querySelector('pre')!.textContent).not.toContain('잘렸습니다')
      expect(container.textContent).toContain('잘렸습니다')
    })

    async function applyReply(content = reply) {
      useChatStore.setState({ messages: [{ id: 'm1', role: 'assistant', content, timestamp: 1 }] })
      window.api = { ...window.api, writeFile } as unknown as typeof window.api
      render(<ChatPanel />)
      fireEvent.click(screen.getByTitle('Apply code to active file (shows diff preview)'))
      await act(async () => { fireEvent.click(screen.getByText('Confirm Apply')) })
    }

    beforeEach(() => {
      writeFile.mockReset()
      writeFile.mockResolvedValue({ success: true })
    })

    it('writes the code and leaves the tab saved', async () => {
      await applyReply()
      expect(writeFile).toHaveBeenCalledWith('/w/src/app.ts', 'export const answer = 43\n')
      expect(useEditorStore.getState().openFiles[0]).toMatchObject({ content: 'export const answer = 43\n', isModified: false })
    })

    it('asks before writing over a version that changed on disk, and does nothing if declined', async () => {
      useEditorStore.setState({ openFiles: [{ ...useEditorStore.getState().openFiles[0], hasExternalChange: true }] })
      const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
      await applyReply()
      expect(confirm).toHaveBeenCalled()
      expect(writeFile).not.toHaveBeenCalled()
      expect(useEditorStore.getState().openFiles[0].content).toBe('export const answer = 42\n')
      confirm.mockRestore()
    })

    it('keeps the code in the buffer, unsaved, when the write fails', async () => {
      writeFile.mockResolvedValue({ success: false, error: 'disk full' })
      await applyReply()
      expect(useEditorStore.getState().openFiles[0]).toMatchObject({ content: 'export const answer = 43\n', isModified: true })
    })
  })
})

