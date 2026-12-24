/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { openFileInEditor } = vi.hoisted(() => ({ openFileInEditor: vi.fn(async (_path: string) => true) }))
vi.mock('@/utils/openFileInEditor', () => ({ openFileInEditor, pickAndOpenFiles: vi.fn() }))

import TitleBar, { buildMenus } from './TitleBar'
import { useRecentFilesStore } from '@/store/recentFiles'
import { getCommand } from '@/commands/registry'

type Item = ReturnType<typeof buildMenus>[number]['items'][number]
const flatten = (items: Item[]): Item[] => items.flatMap((item) => (item.type === 'submenu' ? [item, ...flatten(item.children)] : [item]))

beforeEach(() => {
  vi.clearAllMocks()
  useRecentFilesStore.setState({ recentFiles: [] })
})
afterEach(cleanup)

describe('TitleBar menus', () => {
  it('offers only commands from the registry, each once per menu, and no debugger', () => {
    const menus = buildMenus([])
    expect(menus.map((m) => m.label)).toEqual(['File', 'Edit', 'Selection', 'View', 'Go', 'Terminal', 'Help'])
    for (const menu of menus) {
      const labels = flatten(menu.items).filter((i) => i.type !== 'separator').map((i) => (i as { label: string }).label)
      expect(new Set(labels).size, `${menu.label} has a duplicate item`).toBe(labels.length)
      expect(labels.filter((label) => /debug|breakpoint|extension|new window|remote/i.test(label))).toEqual([])
    }
  })

  it('shows the shortcut each command really has', () => {
    const save = flatten(buildMenus([])[0].items).find((i) => i.type === 'action' && i.label === 'Save')
    expect(save).toMatchObject({ shortcut: getCommand('file.save')!.keybinding })
  })

  it('shows the macOS keys on macOS', () => {
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    expect(flatten(buildMenus([])[0].items).find((i) => i.type === 'action' && i.label === 'Save')).toMatchObject({ shortcut: 'Cmd+S' })
    render(<TitleBar />)
    expect(screen.getByTitle('Go to File (Cmd+P)')).toBeTruthy()
    platform.mockRestore()
  })

  it('Open Folder asks App to open the folder (it used to discard the chosen path)', () => {
    const openFolder = vi.fn()
    window.addEventListener('orion:open-folder', openFolder)
    const item = flatten(buildMenus([])[0].items).find((i) => i.type === 'action' && i.label === 'Open Folder...')
    ;(item as { action: () => void }).action()
    window.removeEventListener('orion:open-folder', openFolder)
    expect(openFolder).toHaveBeenCalledTimes(1)
  })

  it('opens a recent file in the editor', () => {
    useRecentFilesStore.setState({ recentFiles: [{ path: '/ws/notes.md', name: 'notes.md' }] as never })
    render(<TitleBar />)
    fireEvent.mouseDown(screen.getByText('File'))
    fireEvent.mouseEnter(screen.getByText('Open Recent'))
    fireEvent.click(screen.getByText('notes.md'))
    expect(openFileInEditor).toHaveBeenCalledWith('/ws/notes.md')
  })
})

describe('TitleBar menu bar keyboard and roles', () => {
  it('is a menubar of menu buttons that declare their popups', () => {
    render(<TitleBar />)
    expect(screen.getByRole('menubar')).toBeTruthy()
    const file = screen.getByRole('menuitem', { name: 'File' })
    expect(file.getAttribute('aria-haspopup')).toBe('menu')
    expect(file.getAttribute('aria-expanded')).toBe('false')
  })

  it('Enter on a focused File button opens the menu and focuses its first item', () => {
    render(<TitleBar />)
    const file = screen.getByRole('menuitem', { name: 'File' })
    file.focus()
    fireEvent.keyDown(file, { key: 'Enter' })
    const menu = screen.getByRole('menu')
    expect(menu.getAttribute('aria-labelledby')).toBe(file.id)
    expect(file.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: /New File/ }))
    expect(screen.getAllByRole('separator').length).toBeGreaterThan(0)

    // Arrow keys move real focus; Escape closes and gives focus back.
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: /Open File/ }))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(file)
  })

  it('Space opens and mouse still toggles once per press', () => {
    render(<TitleBar />)
    const edit = screen.getByRole('menuitem', { name: 'Edit' })
    fireEvent.keyDown(edit, { key: ' ' })
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()

    fireEvent.mouseDown(edit)
    fireEvent.mouseUp(edit)
    fireEvent.click(edit)
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.mouseDown(edit)
    fireEvent.click(edit)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('ArrowRight enters a submenu, Enter runs its item, ArrowLeft leaves it', () => {
    useRecentFilesStore.setState({ recentFiles: [{ path: '/ws/notes.md', name: 'notes.md' }] as never })
    render(<TitleBar />)
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'File' }), { key: 'Enter' })
    const recent = screen.getByRole('menuitem', { name: /Open Recent/ })
    // Walk to it with the arrows so the menu knows where the keyboard is.
    while (document.activeElement !== recent) fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(recent.getAttribute('aria-haspopup')).toBe('menu')

    fireEvent.keyDown(recent, { key: 'ArrowRight' })
    expect(recent.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'notes.md' }))
    // Still in the File menu: ArrowRight in the submenu did not switch menus.
    expect(screen.getByRole('menuitem', { name: 'File' }).getAttribute('aria-expanded')).toBe('true')

    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(recent)
    expect(screen.getByRole('menuitem', { name: 'File' }).getAttribute('aria-expanded')).toBe('true')

    fireEvent.keyDown(recent, { key: 'Enter' })
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' })
    expect(openFileInEditor).toHaveBeenCalledWith('/ws/notes.md')
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('a shortcut closes the open menu and still reaches the app', () => {
    const reached = vi.fn()
    window.addEventListener('keydown', reached)
    render(<TitleBar />)
    for (const key of [{ key: 'p', ctrlKey: true }, { key: ',', metaKey: true }, { key: 'F12' }]) {
      fireEvent.mouseDown(screen.getByRole('menuitem', { name: 'File' }))
      expect(screen.getByRole('menu')).toBeTruthy()
      // Holding the modifier alone is not a shortcut yet.
      fireEvent.keyDown(document.body, { key: 'Control', ctrlKey: true })
      expect(screen.getByRole('menu')).toBeTruthy()
      reached.mockClear()
      expect(fireEvent.keyDown(document.body, key)).toBe(true)
      expect(screen.queryByRole('menu')).toBeNull()
      expect(reached).toHaveBeenCalledTimes(1)
    }
    window.removeEventListener('keydown', reached)
  })

  it('keeps keys from the editor, which has the focus while a menu opened with the mouse is open', () => {
    render(<><textarea aria-label="editor" /><TitleBar /></>)
    const editor = screen.getByLabelText('editor')
    const typed = vi.fn()
    editor.addEventListener('keydown', typed)
    editor.focus()
    fireEvent.mouseDown(screen.getByRole('menuitem', { name: 'File' }))
    for (const key of ['x', 'Backspace', 'Enter', 'Home']) expect(fireEvent.keyDown(editor, { key })).toBe(false)
    expect(fireEvent.keyDown(editor, { key: 'ArrowRight' })).toBe(false)
    expect(screen.getByRole('menuitem', { name: 'Edit' }).getAttribute('aria-expanded')).toBe('true')
    expect(typed).not.toHaveBeenCalled()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(document.activeElement).toBe(editor)
    expect(fireEvent.keyDown(editor, { key: 'x' })).toBe(true)
  })

  it('moves a menu up when its last items would be below the window', () => {
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ bottom: 88 } as DOMRect)
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(window.innerHeight - 60)
    render(<TitleBar />)
    fireEvent.mouseDown(screen.getByRole('menuitem', { name: 'File' }))
    expect(screen.getByRole('menu').style.marginTop).toBe('-32px')
    rect.mockRestore()
    height.mockRestore()
  })

  it('ArrowRight on a focused top button moves along the bar', () => {
    render(<TitleBar />)
    const file = screen.getByRole('menuitem', { name: 'File' })
    file.focus()
    fireEvent.keyDown(file, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Edit' }))
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

describe('TitleBar title', () => {
  it('gives way to the menus in a narrow window instead of covering them', () => {
    render(<TitleBar />)
    const pill = screen.getByTitle('Go to File (Ctrl+P)')
    for (let el: HTMLElement | null = pill; el && el.tagName !== 'HEADER'; el = el.parentElement) {
      expect(el.style.position).not.toBe('absolute')
      expect(el.style.minWidth).toBe('0px')
    }
  })
})
