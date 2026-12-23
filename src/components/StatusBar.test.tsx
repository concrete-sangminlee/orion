/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import StatusBar from './StatusBar'
import { useFileStore } from '@/store/files'
import { useToastStore } from '@/store/toast'
import { useAgentStore } from '@/store/agents'
import { useProblemsStore } from '@/store/problems'
import { useEditorStore } from '@/store/editor'
import { useWorkspaceStore } from '@/store/workspace'

const api = {
  gitStatus: vi.fn(),
  gitBranches: vi.fn(),
  gitCheckout: vi.fn(),
  shellOpenExternal: vi.fn(),
}

beforeEach(() => {
  vi.clearAllMocks()
  ;(window as unknown as { api: typeof api }).api = api
  api.gitStatus.mockResolvedValue({ isRepo: true, branch: 'main', files: [], ahead: 0, behind: 0 })
  api.gitCheckout.mockResolvedValue(undefined)
  useFileStore.setState({ rootPath: '/repo' })
  useToastStore.setState({ toasts: [], queuedToasts: [], notifications: [], doNotDisturb: false })
  useAgentStore.setState({ agents: [], logs: [] })
  useProblemsStore.setState({ problems: [] })
  useEditorStore.setState({ openFiles: [], activeFilePath: null })
})

afterEach(cleanup)

async function openBranchPicker() {
  render(<StatusBar />)
  const branch = await screen.findByText('main')
  fireEvent.click(branch)
}

describe('StatusBar branch picker', () => {
  it('checks out a remote-tracking ref as a local branch that tracks it, not a detached HEAD', async () => {
    api.gitBranches.mockResolvedValue([
      { name: 'main', current: true },
      { name: 'upstream/feature', current: false, remote: 'upstream' },
    ])
    await openBranchPicker()
    fireEvent.click(await screen.findByText('upstream/feature'))

    await waitFor(() => expect(api.gitCheckout).toHaveBeenCalledWith('/repo', 'feature', 'upstream/feature'))
    expect(useToastStore.getState().notifications[0]?.message).toBe('Created branch feature tracking upstream/feature')
  })

  it('switches to the existing local branch for a remote ref that has one', async () => {
    api.gitBranches.mockResolvedValue([
      { name: 'main', current: true },
      { name: 'dev', current: false },
      { name: 'origin/dev', current: false, remote: 'origin' },
    ])
    await openBranchPicker()
    fireEvent.click(await screen.findByText('origin/dev'))
    await waitFor(() => expect(api.gitCheckout).toHaveBeenCalledWith('/repo', 'dev', undefined))
  })

  it('says why a checkout failed instead of doing nothing', async () => {
    api.gitBranches.mockResolvedValue([{ name: 'main', current: true }, { name: 'dev', current: false }])
    api.gitCheckout.mockRejectedValue(new Error("Error invoking remote method 'git:checkout': Error: local changes would be overwritten"))
    await openBranchPicker()
    fireEvent.click(await screen.findByText('dev'))
    await waitFor(() =>
      expect(useToastStore.getState().notifications[0]?.message).toBe('Could not switch to dev: local changes would be overwritten'),
    )
  })
})

describe('StatusBar branch picker on a detached HEAD', () => {
  afterEach(() => vi.restoreAllMocks())

  it('asks before leaving commits on a detached HEAD behind, and stays put on Cancel', async () => {
    api.gitBranches.mockResolvedValue([{ name: 'main', current: false }, { name: 'dev', current: false }])
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await openBranchPicker()
    api.gitStatus.mockResolvedValue({ isRepo: true, branch: 'HEAD', detached: true, head: 'abc1234', files: [], ahead: 0, behind: 0 })
    fireEvent.click(await screen.findByText('dev'))

    await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.stringContaining('HEAD is detached at abc1234')))
    expect(api.gitCheckout).not.toHaveBeenCalled()
  })
})

describe('StatusBar notification bell', () => {
  const badge = () => screen.queryByTitle(/notification/)?.textContent ?? ''

  it('counts unread notifications as they arrive and clears when they are read', async () => {
    render(<StatusBar />)
    expect(screen.getByTitle('No notifications')).toBeTruthy()

    act(() => {
      useToastStore.getState().addToast({ type: 'info', message: 'one' })
      useToastStore.getState().addToast({ type: 'info', message: 'two' })
    })
    expect(screen.getByTitle('2 notification(s)')).toBeTruthy()
    expect(badge()).toContain('2')

    act(() => useToastStore.getState().markAllRead())
    expect(screen.getByTitle('No notifications')).toBeTruthy()
  })

  it('does not count agents or errors that are not notifications', () => {
    useAgentStore.setState({
      agents: [{ id: 'a', name: 'Agent', status: 'working' }] as never,
      logs: [{ id: 'l', type: 'error', message: 'x', timestamp: 0 }] as never,
    })
    render(<StatusBar />)
    expect(screen.getByTitle('No notifications')).toBeTruthy()
  })
})

describe('StatusBar language picker', () => {
  it("opens for the palette's Change Language Mode", async () => {
    useEditorStore.setState({
      openFiles: [{ path: '/repo/a.ts', name: 'a.ts', content: '', language: 'typescript', isModified: false, aiModified: false }],
      activeFilePath: '/repo/a.ts',
    })
    render(<StatusBar />)
    act(() => { window.dispatchEvent(new Event('orion:change-language-mode')) })
    expect(await screen.findByPlaceholderText('Search...')).toBeTruthy()
    expect(screen.getByText('Python')).toBeTruthy()
  })
})

describe('StatusBar keyboard access', () => {
  const withFile = () => useEditorStore.setState({
    openFiles: [{ path: '/repo/a.ts', name: 'a.ts', content: '', language: 'typescript', isModified: false, aiModified: false }],
    activeFilePath: '/repo/a.ts',
  })

  it('renders actionable items as buttons named by their title', () => {
    const onToggleTerminal = vi.fn()
    render(<StatusBar onToggleTerminal={onToggleTerminal} />)
    const terminal = screen.getByRole('button', { name: 'Toggle Terminal (Ctrl+`)' })
    expect(terminal.tagName).toBe('BUTTON')
    expect(terminal.getAttribute('type')).toBe('button')
    fireEvent.click(terminal)
    expect(onToggleTerminal).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Send feedback' })).toBeTruthy()
    const bell = screen.getByRole('button', { name: 'No notifications' })
    expect(bell.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(bell)
    expect(bell.getAttribute('aria-expanded')).toBe('true')
  })

  it('announces the pickers as listbox popups and their open state', () => {
    withFile()
    render(<StatusBar />)
    const eol = screen.getByRole('button', { name: 'End of line sequence (click to change)' })
    expect(eol.getAttribute('aria-haspopup')).toBe('listbox')
    expect(eol.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(eol)
    expect(eol.getAttribute('aria-expanded')).toBe('true')
    const listbox = screen.getByRole('listbox')
    const options = within(listbox).getAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual(['LF (Unix)', 'CRLF (Windows)'])
    expect(options.map((o) => o.getAttribute('aria-selected'))).toEqual(['true', 'false'])
  })

  it('keeps display-only items out of the tab order', () => {
    render(<StatusBar />)
    expect(screen.queryByRole('button', { name: /error\(s\)/ })).toBeNull()
  })

  it('shows the cursor of the pane its commands act on, not always the first pane', () => {
    withFile()
    render(<StatusBar />)
    const send = (name: string, line: number) => act(() => {
      window.dispatchEvent(new CustomEvent(name, { detail: { line, column: 2, selectedChars: 0, selectedLines: 0, totalLines: 9 } }))
    })
    send('orion:target-cursor', 7)
    send('orion:cursor-position', 3)
    expect(screen.getByRole('button', { name: /^Line 7, Column 2/ })).toBeTruthy()
  })
})

describe('StatusBar git state', () => {
  it('keeps the last state when git status fails, but not that of another folder', async () => {
    render(<StatusBar />)
    await screen.findByText('main')
    api.gitStatus.mockRejectedValue(new Error('git timed out'))
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(api.gitStatus).toHaveBeenCalledTimes(2)
    expect(screen.getByText('main')).toBeTruthy()

    await act(async () => useFileStore.setState({ rootPath: '/other' }))
    expect(api.gitStatus).toHaveBeenLastCalledWith('/other')
    expect(screen.queryByText('main')).toBeNull()
  })
})

describe('StatusBar without a git state', () => {
  it('says that git status failed, and why, not that there is no repository', async () => {
    let fail: (error: Error) => void = () => {}
    api.gitStatus.mockReturnValue(new Promise((_, reject) => { fail = reject }))
    render(<StatusBar />)
    expect(screen.getByTitle('Reading the git status')).toBeTruthy()
    await act(async () => fail(new Error("Error invoking remote method 'git:status': Error: index file smaller than expected")))
    expect(screen.getByTitle('Git status unavailable: index file smaller than expected')).toBeTruthy()
    expect(screen.queryByText('No repo')).toBeNull()

    api.gitStatus.mockResolvedValue({ isRepo: true, branch: 'main', files: [], ahead: 0, behind: 0 })
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(screen.getByText('main')).toBeTruthy()
  })

  it('says No repo for a folder without one and with no folder open', async () => {
    api.gitStatus.mockResolvedValue({ isRepo: false, branch: '', files: [], ahead: 0, behind: 0 })
    render(<StatusBar />)
    expect(await screen.findByText('No repo')).toBeTruthy()
    act(() => useFileStore.setState({ rootPath: null }))
    expect(screen.getByText('No repo')).toBeTruthy()
  })
})

describe('StatusBar in a narrow window', () => {
  it('drops the least needed items, never the bell and the panel toggles', () => {
    const { container } = render(<StatusBar />)
    expect(container.querySelector('style')?.textContent).toMatch(/max-width: 1110px\) \{ \.status-from-1110/)
    const goes = (title: RegExp | string) => screen.getByTitle(title).closest('[class*="status-from-"]') !== null
    expect(goes('Send feedback')).toBe(true)
    expect(goes(/file\(s\) open/)).toBe(true)
    for (const title of ['No notifications', /^Toggle Terminal/, /^Toggle Chat/, /^AI Autocomplete/]) {
      expect(goes(title)).toBe(false)
    }
    // Shares its group with nothing that may be cut off.
    expect((screen.getByTitle(/^Toggle Chat/).parentElement as HTMLElement).style.flexShrink).toBe('0')
  })
})

describe('StatusBar restricted folder', () => {
  beforeEach(() => useWorkspaceStore.setState({ trustDecisions: {} }))

  it('shows Restricted only after Don\'t Trust, and lets the user trust the folder', () => {
    render(<StatusBar />)
    expect(screen.queryByText('Restricted')).toBeNull()
    act(() => useWorkspaceStore.getState().setTrust('/repo', 'restricted'))
    fireEvent.click(screen.getByText('Restricted'))
    fireEvent.click(screen.getByText('Trust This Folder'))
    expect(useWorkspaceStore.getState().trustDecision('/repo')).toBe('trusted')
    expect(screen.queryByText('Restricted')).toBeNull()
  })
})

describe('StatusBar shortcuts on macOS', () => {
  afterEach(() => vi.restoreAllMocks())

  it('are shown with Cmd', () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    render(<StatusBar />)
    expect(screen.getByTitle('Toggle Chat (Cmd+L)')).toBeTruthy()
  })
})
