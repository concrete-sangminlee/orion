/** @vitest-environment jsdom */
import { useEffect, useRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useEditorStore } from '@/store/editor'
import { useFileStore } from '@/store/files'
import { useWorkspaceStore } from '@/store/workspace'
import { useToastStore } from '@/store/toast'
import { consumeChatFocus } from '@/utils/chatFocus'
import App from './App'

const bottomPanel = vi.hoisted(() => ({ focusRequest: 0, covered: false }))

// The layout, its events and the focus are what is tested here, not the panels.
vi.mock('./panels/BottomPanel', () => ({
  default: (props: { focusRequest: number; covered: boolean }) => { Object.assign(bottomPanel, props); return null },
}))
vi.mock('./panels/EditorPanel', () => ({
  default: function Editor() {
    const find = useRef<HTMLInputElement>(null)
    useEffect(() => {
      const open = () => find.current?.focus()
      window.addEventListener('orion:editor-find', open)
      return () => {
        window.removeEventListener('orion:editor-find', open)
      }
    }, [])
    return <div className="monaco-editor"><textarea aria-label="code" /><input ref={find} aria-label="find" /></div>
  },
}))
vi.mock('./panels/ChatPanel', () => ({ default: () => <textarea aria-label="chat" /> }))
vi.mock('./panels/FileExplorer', () => ({ default: () => <div>explorer</div> }))
vi.mock('@/panels/SearchPanel', () => ({ default: () => null }))
vi.mock('@/panels/SourceControlPanel', () => ({ default: () => null }))
vi.mock('@/panels/OutlinePanel', () => ({ default: () => null }))
vi.mock('./components/TitleBar', () => ({ default: () => null }))
vi.mock('./components/StatusBar', () => ({ default: () => null }))
vi.mock('./components/SplashScreen', () => ({ default: () => null }))
vi.mock('./hooks/useIpc', () => ({ useFileWatcher: () => {}, useExternalFileWatcher: () => {} }))
vi.mock('./hooks/useOmo', () => ({ useOmo: () => {} }))

const openWorkspace = vi.fn()
let emitOpenFolder: (path: string) => void = () => {}

beforeEach(() => {
  localStorage.clear()
  consumeChatFocus()
  Element.prototype.scrollIntoView = () => {}
  bottomPanel.focusRequest = 0
  useFileStore.setState({ rootPath: null, fileTree: [] })
  useEditorStore.setState({ openFiles: [], activeFilePath: null })
  useWorkspaceStore.setState({ trustDecisions: {}, recentWorkspaces: [] })
  useToastStore.setState({ toasts: [] })
  openWorkspace.mockReset().mockResolvedValue([])
  const api: Record<string, unknown> = {
    openWorkspace,
    watchStart: vi.fn(),
    workspaceReadSettings: vi.fn(async () => ({ settings: null })),
    onAppOpenFolder: (cb: (path: string) => void) => { emitOpenFolder = cb; return () => {} },
  }
  // Subscriptions and calls the layout makes that do not matter here.
  ;(window as unknown as { api: unknown }).api = new Proxy(api, {
    get: (target, name: string) => target[name] ?? (name.startsWith('on') ? () => () => {} : async () => undefined),
  })
})
afterEach(cleanup)

async function renderApp() {
  render(<App />)
  await screen.findByLabelText('code')
}
const dispatch = (name: string, detail?: unknown) => act(async () => { window.dispatchEvent(new CustomEvent(name, { detail })) })
const nextFrames = () => act(async () => {
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
})

describe('App focus', () => {
  it('a palette command that moves the focus keeps it; closing the palette otherwise returns it', async () => {
    await renderApp()
    screen.getByLabelText('code').focus()
    await dispatch('orion:open-palette', { mode: 'commands' })
    const input = screen.getByPlaceholderText('Type a command...')
    input.focus()
    fireEvent.change(input, { target: { value: '>Edit: Find' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await nextFrames()
    expect(document.activeElement).toBe(screen.getByLabelText('find'))

    screen.getByLabelText('code').focus()
    await dispatch('orion:open-palette', { mode: 'commands' })
    screen.getByPlaceholderText('Type a command...').focus()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await nextFrames()
    expect(document.activeElement).toBe(screen.getByLabelText('code'))
  })

  it('Ctrl+L asks a chat panel it has to open for the focus, not one that is there', async () => {
    await renderApp()
    await screen.findByLabelText('chat')
    await dispatch('orion:show-chat')
    expect(consumeChatFocus()).toBe(false)

    await dispatch('orion:toggle-chat')
    expect(screen.queryByLabelText('chat')).toBeNull()
    await dispatch('orion:show-chat')
    expect(await screen.findByLabelText('chat')).toBeTruthy()
    expect(consumeChatFocus()).toBe(true)
  })

  it('Ctrl+L in the editor shows the chat before Monaco takes the key, but not as the end of Ctrl+K Ctrl+L', async () => {
    await renderApp()
    const shown = vi.fn()
    window.addEventListener('orion:show-chat', shown)
    const code = screen.getByLabelText('code')
    const monaco = (e: Event) => e.stopPropagation()
    code.addEventListener('keydown', monaco)
    fireEvent.keyDown(code, { key: 'k', ctrlKey: true })
    fireEvent.keyDown(code, { key: 'l', ctrlKey: true })
    expect(shown).not.toHaveBeenCalled()
    fireEvent.keyDown(code, { key: 'l', ctrlKey: true })
    window.removeEventListener('orion:show-chat', shown)
    expect(shown).toHaveBeenCalledTimes(1)
  })

  it('an earlier Ctrl+K elsewhere, or one Monaco no longer waits after, does not keep Ctrl+L from the chat', async () => {
    await renderApp()
    const shown = vi.fn()
    window.addEventListener('orion:show-chat', shown)
    const code = screen.getByLabelText('code')
    code.addEventListener('keydown', (e) => e.stopPropagation()) // As Monaco does.
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    try {
      fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true })
      fireEvent.keyDown(code, { key: 'l', ctrlKey: true })
      expect(shown).toHaveBeenCalledTimes(1)

      fireEvent.keyDown(code, { key: 'k', ctrlKey: true })
      now.mockReturnValue(1_004_000)
      fireEvent.keyDown(code, { key: 'l', ctrlKey: true })
      expect(shown).toHaveBeenCalledTimes(1)

      fireEvent.keyDown(code, { key: 'k', ctrlKey: true })
      now.mockReturnValue(1_010_000)
      fireEvent.keyDown(code, { key: 'l', ctrlKey: true })
      expect(shown).toHaveBeenCalledTimes(2)
    } finally {
      now.mockRestore()
      window.removeEventListener('orion:show-chat', shown)
    }
  })

  it('the terminal toggle asks for the focus only when it opens the panel', async () => {
    await renderApp()
    await dispatch('orion:toggle-terminal')
    expect(bottomPanel.focusRequest).toBe(0)
    await dispatch('orion:toggle-terminal')
    expect(bottomPanel.focusRequest).toBe(1)
  })

  it('tells the bottom panel while the palette lies over it', async () => {
    await renderApp()
    expect(bottomPanel.covered).toBe(false)
    fireEvent.keyDown(window, { key: 'P', ctrlKey: true, shiftKey: true })
    expect(bottomPanel.covered).toBe(true)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(bottomPanel.covered).toBe(false)
  })
})

describe('App title bar', () => {
  it('lets its menus drop down out of it, except in zen mode', async () => {
    await renderApp()
    const bar = document.querySelector<HTMLElement>('[role="banner"]')!
    expect(bar.style.overflow).toBe('visible')
    await dispatch('orion:toggle-zen-mode')
    expect(bar.style).toMatchObject({ overflow: 'hidden', maxHeight: '0px' })
    await dispatch('orion:toggle-zen-mode')
    expect(bar.style.overflow).toBe('visible')
  })
})

describe('App workspace trust', () => {
  it('says what is restricted, asks once, and stores the answer where it is enforced', async () => {
    await renderApp()
    act(() => useFileStore.setState({ rootPath: '/w' }))
    expect(screen.getByLabelText('Workspace trust prompt').textContent).toMatch(/asks before it runs the folder's package\.json scripts.*Nothing else is restricted/)
    fireEvent.click(screen.getByLabelText('Do not trust this workspace'))
    expect(screen.queryByLabelText('Workspace trust prompt')).toBeNull()
    expect(useWorkspaceStore.getState().isRestricted('/w')).toBe(true)
  })
})

describe('App folders', () => {
  const recent = () => useWorkspaceStore.getState().recentWorkspaces.map((r) => r.roots[0])

  it('remembers every folder that is opened and drops one that no longer opens', async () => {
    await renderApp()
    await act(async () => emitOpenFolder('/w/one'))
    // As the explorer's button does, which does not go through App.
    act(() => useFileStore.setState({ rootPath: '/w/two' }))
    expect(recent()).toEqual(['/w/two', '/w/one'])

    openWorkspace.mockRejectedValue(new Error('gone'))
    await dispatch('orion:open-folder', '/w/one')
    expect(recent()).toEqual(['/w/two'])
    expect(useToastStore.getState().toasts.map((t) => t.message)).toEqual(['Could not open folder: gone'])
  })

  it('reopens the last folder at startup, with the side bar as it was left', async () => {
    localStorage.setItem('orion-last-session', JSON.stringify({ root: '/w', files: [] }))
    localStorage.setItem('orion-layout', JSON.stringify({ sidebarVisible: true }))
    await renderApp()
    await dispatch('orion:toggle-sidebar')
    await waitFor(() => expect(useFileStore.getState().rootPath).toBe('/w'))
    expect(screen.queryByText('explorer')).toBeNull()
    expect(useToastStore.getState().toasts).toEqual([])
  })

  it('a folder named on the command line comes first, and a missing last folder is no error', async () => {
    localStorage.setItem('orion-last-session', JSON.stringify({ root: '/w', files: [] }))
    await renderApp()
    await act(async () => emitOpenFolder('/cli'))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 400)) })
    expect(openWorkspace.mock.calls).toEqual([['/cli']])
    cleanup()

    useFileStore.setState({ rootPath: null })
    openWorkspace.mockReset().mockRejectedValue(new Error('gone'))
    await renderApp()
    await waitFor(() => expect(openWorkspace).toHaveBeenCalled())
    expect(useToastStore.getState().toasts).toEqual([])
  })
})
