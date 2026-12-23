/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileNode } from '@shared/types'
import { useEditorStore } from '@/store/editor'
import { useFileStore } from '@/store/files'
import { useToastStore } from '@/store/toast'
import { useWorkspaceStore } from '@/store/workspace'
import { useRevealStore } from '@/utils/revealInExplorer'
import FileExplorer, { DeleteDialog } from './FileExplorer'

// "src" holds only "components", so the tree shows one compact row "src/components".
const tree: FileNode[] = [
  {
    name: 'src',
    path: '/w/src',
    type: 'directory',
    children: [
      {
        name: 'components',
        path: '/w/src/components',
        type: 'directory',
        children: [{ name: 'Button.tsx', path: '/w/src/components/Button.tsx', type: 'file' }],
      },
    ],
  },
  { name: 'notes.txt', path: '/w/notes.txt', type: 'file' },
]

let api: Record<string, ReturnType<typeof vi.fn>>

beforeAll(() => {
  ;(globalThis as { CSS?: unknown }).CSS ??= { escape: (s: string) => s.replace(/["\\]/g, '\\$&') }
})

beforeEach(() => {
  api = {
    renameFile: vi.fn().mockResolvedValue({ success: true }),
    readFile: vi.fn().mockResolvedValue({ content: 'text', language: 'plaintext' }),
    readDir: vi.fn().mockResolvedValue(tree),
    trashItem: vi.fn().mockResolvedValue({ success: true }),
  }
  ;(globalThis as unknown as { api: unknown }).api = api
  useFileStore.setState({ rootPath: '/w', fileTree: tree, expandedDirs: new Set() })
  useEditorStore.setState({ openFiles: [], activeFilePath: null, previewPath: null, pinnedTabs: [], closeRequest: null })
  useToastStore.setState({ toasts: [] })
  useRevealStore.setState({ target: null })
})

afterEach(cleanup)

function openMenu(label: string, item: string) {
  fireEvent.contextMenu(screen.getByText(label))
  fireEvent.click(screen.getByText(item))
}

describe('FileExplorer rename and delete of a compact folder row', () => {
  it('renames only the last folder of the row', async () => {
    render(<FileExplorer />)
    openMenu('src/components', 'Rename')
    const input = screen.getByDisplayValue('components')
    fireEvent.change(input, { target: { value: 'ui' } })
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    expect(api.renameFile).toHaveBeenCalledWith('/w/src/components', '/w/src/ui')
  })

  it('does not submit the name on the Enter that ends an IME composition', async () => {
    render(<FileExplorer />)
    openMenu('src/components', 'Rename')
    const input = screen.getByDisplayValue('components')
    fireEvent.change(input, { target: { value: '화면' } })
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    })
    expect(api.renameFile).not.toHaveBeenCalled()
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    expect(api.renameFile).toHaveBeenCalledWith('/w/src/components', '/w/src/화면')
  })

  it('refuses a name with a path separator instead of moving the folder', async () => {
    render(<FileExplorer />)
    openMenu('src/components', 'Rename')
    const input = screen.getByDisplayValue('components')
    fireEvent.change(input, { target: { value: 'src/ui' } })
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    expect(api.renameFile).not.toHaveBeenCalled()
    expect(useToastStore.getState().toasts.map((t) => t.message)).toEqual([
      'Operation failed: a name cannot contain / or \\',
    ])
  })

  it('refuses to rename onto the path of an open tab, so two tabs never share a path', async () => {
    useEditorStore.setState({
      openFiles: [{ path: '/w/todo.txt', name: 'todo.txt', content: 'stale', language: 'plaintext', isModified: true, aiModified: false, isDeletedOnDisk: true }],
    })
    render(<FileExplorer />)
    openMenu('notes.txt', 'Rename')
    const input = screen.getByDisplayValue('notes.txt')
    fireEvent.change(input, { target: { value: 'todo.txt' } })
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    expect(api.renameFile).not.toHaveBeenCalled()
    expect(useToastStore.getState().toasts.map((t) => t.message)).toEqual([
      'Operation failed: todo.txt is open in a tab. Close it, then rename again.',
    ])
  })

  it('moves open tabs as soon as the rename succeeds, without awaiting a read first', async () => {
    useEditorStore.setState({
      openFiles: [{ path: '/w/notes.txt', name: 'notes.txt', content: 'edit', language: 'plaintext', isModified: true, aiModified: false }],
    })
    api.renameFile.mockResolvedValue({ success: true, language: 'markdown' })
    // A read that never answers: the tab must not wait for it.
    api.readFile.mockReturnValue(new Promise(() => {}))
    render(<FileExplorer />)
    fireEvent.contextMenu(screen.getAllByText('notes.txt').at(-1)!)
    fireEvent.click(screen.getByText('Rename'))
    const input = screen.getByDisplayValue('notes.txt')
    fireEvent.change(input, { target: { value: 'notes.md' } })
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    expect(useEditorStore.getState().openFiles.map((f) => [f.path, f.language])).toEqual([['/w/notes.md', 'markdown']])
  })

  it('names the folder that Delete removes', () => {
    render(<FileExplorer />)
    openMenu('src/components', 'Delete')
    expect(screen.getByText('"components"')).toBeTruthy()
  })
})

describe('FileExplorer actions', () => {
  it('Open to the Side opens the chosen file in the split', async () => {
    const splitRight = vi.fn()
    const toggle = vi.fn()
    window.addEventListener('orion:split-editor-right', splitRight)
    window.addEventListener('orion:split-editor', toggle)
    useEditorStore.setState({
      openFiles: [{ path: '/w/other.ts', name: 'other.ts', content: '', language: 'typescript', isModified: false, aiModified: false }],
      activeFilePath: '/w/other.ts',
    })
    render(<FileExplorer />)
    fireEvent.contextMenu(screen.getAllByText('notes.txt').at(-1)!)
    await act(async () => {
      fireEvent.click(screen.getByText('Open to the Side'))
    })
    expect((splitRight.mock.calls[0][0] as CustomEvent).detail).toEqual({ path: '/w/notes.txt' })
    expect(toggle).not.toHaveBeenCalled()
    // The main pane keeps its file; the chosen one is open for the side pane.
    expect(useEditorStore.getState().activeFilePath).toBe('/w/other.ts')
    expect(useEditorStore.getState().openFiles.map((f) => f.path)).toContain('/w/notes.txt')
    window.removeEventListener('orion:split-editor-right', splitRight)
    window.removeEventListener('orion:split-editor', toggle)
  })

  it('the Open Editors X asks before closing a tab with unsaved edits', () => {
    useEditorStore.setState({
      openFiles: [{ path: '/w/notes.txt', name: 'notes.txt', content: 'edited', language: 'plaintext', isModified: true, aiModified: false }],
      activeFilePath: '/w/notes.txt',
    })
    const { container } = render(<FileExplorer />)
    fireEvent.click(container.querySelector('.open-editor-close-btn')!)
    expect(useEditorStore.getState().openFiles.map((f) => f.path)).toEqual(['/w/notes.txt'])
    expect(useEditorStore.getState().closeRequest).toMatchObject({ unsaved: ['/w/notes.txt'] })
  })

  it('scrolls to a revealed file', () => {
    const scrolled = vi.fn()
    Element.prototype.scrollIntoView = scrolled
    useFileStore.setState({ expandedDirs: new Set(['/w/src', '/w/src/components']) })
    useRevealStore.setState({ target: '/w/src/components/Button.tsx' })
    render(<FileExplorer />)
    expect(scrolled).toHaveBeenCalledTimes(1)
    expect(scrolled.mock.contexts[0]).toBe(document.querySelector('[data-node-path="/w/src/components/Button.tsx"]'))
    expect(useRevealStore.getState().target).toBeNull()
  })

  it('offers no Clone Repository button, which had nothing behind it', () => {
    useFileStore.setState({ rootPath: null, fileTree: [] })
    render(<FileExplorer />)
    expect(screen.getByText('Open Folder')).toBeTruthy()
    expect(screen.queryByText('Clone Repository')).toBeNull()
  })
})

describe('DeleteDialog', () => {
  it('cancels, not deletes, when Enter is pressed on a focused Cancel', () => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    render(<DeleteDialog name="a.ts" isDirectory={false} onConfirm={onConfirm} onCancel={onCancel} />)

    const cancel = screen.getByRole('button', { name: 'Cancel' })
    cancel.focus()
    fireEvent.keyDown(cancel, { key: 'Enter' })
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('starts on Delete and keeps Tab inside the dialog', () => {
    render(<DeleteDialog name="a.ts" isDirectory={false} onConfirm={() => {}} onCancel={() => {}} />)
    const del = screen.getByRole('button', { name: 'Delete' })
    expect(document.activeElement).toBe(del)
    fireEvent.keyDown(del, { key: 'Tab' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
    expect(document.activeElement).toBe(del)
  })
})

describe('FileExplorer keyboard and tree semantics', () => {
  const row = (path: string) => document.querySelector(`[data-node-path="${path}"]`) as HTMLElement

  it('exposes the files as a tree of items with levels and expansion', () => {
    useFileStore.setState({ expandedDirs: new Set(['/w/src/components']) })
    render(<FileExplorer />)
    expect(screen.getByRole('tree', { name: 'Files' })).toBeTruthy()
    const folder = row('/w/src/components')
    expect(folder.getAttribute('role')).toBe('treeitem')
    expect(folder.getAttribute('aria-level')).toBe('1')
    expect(folder.getAttribute('aria-expanded')).toBe('true')
    const child = row('/w/src/components/Button.tsx')
    expect(child.getAttribute('aria-level')).toBe('2')
    expect(child.hasAttribute('aria-expanded')).toBe(false)
    expect(child.getAttribute('aria-selected')).toBe('false')
  })

  it('Enter on a focused file opens it', async () => {
    render(<FileExplorer />)
    const file = row('/w/notes.txt')
    file.focus()
    await act(async () => {
      fireEvent.keyDown(file, { key: 'Enter' })
    })
    expect(api.readFile).toHaveBeenCalledWith('/w/notes.txt')
    expect(useEditorStore.getState().activeFilePath).toBe('/w/notes.txt')
    expect(row('/w/notes.txt').getAttribute('aria-selected')).toBe('true')
  })

  it('Space toggles a folder; ArrowRight expands and ArrowLeft collapses it', () => {
    render(<FileExplorer />)
    const folder = row('/w/src/components')
    fireEvent.keyDown(folder, { key: ' ' })
    expect(useFileStore.getState().expandedDirs.has('/w/src/components')).toBe(true)
    fireEvent.keyDown(row('/w/src/components'), { key: 'ArrowLeft' })
    expect(useFileStore.getState().expandedDirs.has('/w/src/components')).toBe(false)
    fireEvent.keyDown(row('/w/src/components'), { key: 'ArrowRight' })
    expect(useFileStore.getState().expandedDirs.has('/w/src/components')).toBe(true)
    // ArrowRight on an open folder leaves it open.
    fireEvent.keyDown(row('/w/src/components'), { key: 'ArrowRight' })
    expect(useFileStore.getState().expandedDirs.has('/w/src/components')).toBe(true)
  })

  it('ArrowDown and ArrowUp move focus between visible rows', () => {
    useFileStore.setState({ expandedDirs: new Set(['/w/src/components']) })
    render(<FileExplorer />)
    row('/w/src/components').focus()
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(row('/w/src/components/Button.tsx'))
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(row('/w/notes.txt'))
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(row('/w/src/components/Button.tsx'))
  })

  it('Shift+F10 opens a keyboard-operable context menu for the row', () => {
    render(<FileExplorer />)
    const file = row('/w/notes.txt')
    file.focus()
    fireEvent.keyDown(file, { key: 'F10', shiftKey: true })
    const menu = screen.getByRole('menu')
    const items = screen.getAllByRole('menuitem')
    expect(menu.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).toBe(items[0])
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(items[1])
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(items[items.length - 1])

    const rename = screen.getByRole('menuitem', { name: 'Rename' })
    rename.focus()
    fireEvent.keyDown(rename, { key: 'Enter' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.getByDisplayValue('notes.txt')).toBeTruthy()
  })

  it('Escape closes the context menu and returns focus to the row', () => {
    render(<FileExplorer />)
    const file = row('/w/notes.txt')
    file.focus()
    fireEvent.keyDown(file, { key: 'ContextMenu' })
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(row('/w/notes.txt'))
  })

  it('Open Editors is a disclosure button and its rows work from the keyboard', () => {
    useEditorStore.setState({
      openFiles: [
        { path: '/w/a.ts', name: 'a.ts', content: '', language: 'typescript', isModified: false, aiModified: false },
        { path: '/w/b.ts', name: 'b.ts', content: '', language: 'typescript', isModified: false, aiModified: false },
      ],
      activeFilePath: '/w/a.ts',
    })
    render(<FileExplorer />)
    const header = screen.getByRole('button', { name: /Open Editors/ })
    expect(header.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: 'Close b.ts' })).toBeTruthy()

    const rowB = screen.getByText('b.ts').closest('[role="button"]') as HTMLElement
    fireEvent.keyDown(rowB, { key: 'Enter' })
    expect(useEditorStore.getState().activeFilePath).toBe('/w/b.ts')

    fireEvent.click(header)
    expect(header.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('b.ts')).toBeNull()
  })
})

describe('FileExplorer delete when the trash is not available', () => {
  afterEach(() => vi.restoreAllMocks())

  const deleteNotes = async () => {
    api.trashItem.mockResolvedValue({ success: false, trashFailed: true, error: 'no trash' })
    api.deleteFile = vi.fn().mockResolvedValue({ success: true })
    render(<FileExplorer />)
    openMenu('notes.txt', 'Delete')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Delete' })) })
  }

  it('deletes permanently only after asking', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    await deleteNotes()
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('permanently'))
    expect(api.deleteFile).toHaveBeenCalledWith('/w/notes.txt')
  })

  it('keeps the item when declined', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    await deleteNotes()
    expect(api.deleteFile).not.toHaveBeenCalled()
    expect(useToastStore.getState().toasts).toEqual([])
  })
})

describe('FileExplorer filter and exclude patterns', () => {
  const initial = useWorkspaceStore.getState().settings
  const exclude = (...excludePatterns: string[]) => useWorkspaceStore.setState({ settings: { ...initial, excludePatterns } })
  afterEach(() => useWorkspaceStore.setState({ settings: initial }))

  it('shows the matches of a filter inside their folders', () => {
    render(<FileExplorer />)
    fireEvent.change(screen.getByPlaceholderText(/filter|search/i), { target: { value: 'button' } })
    expect(screen.getByText('Button.tsx')).toBeTruthy()

    // Closing a folder there leaves the tree outside the filter as it was.
    fireEvent.click(screen.getByText('components'))
    expect(screen.queryByText('Button.tsx')).toBeNull()
    fireEvent.change(screen.getByPlaceholderText(/filter|search/i), { target: { value: '' } })
    expect(useFileStore.getState().expandedDirs.size).toBe(0)
    expect(screen.queryByText('Button.tsx')).toBeNull()
  })

  it('renders with a pattern that is not a valid expression', () => {
    exclude('*(', 'tmp[*', 'notes.txt')
    render(<FileExplorer />)
    expect(screen.getByText('src/components')).toBeTruthy()
    expect(screen.queryByText('notes.txt')).toBeNull()
  })

  it('hides a folder named by its path', () => {
    exclude('src/components')
    render(<FileExplorer />)
    expect(screen.queryByText('src/components')).toBeNull()
    expect(screen.getByText('src')).toBeTruthy()
  })
})

describe('FileExplorer folders opened and closed while filtering', () => {
  const filterBox = () => screen.getByPlaceholderText('Filter files...')
  const filterBy = (value: string) => fireEvent.change(filterBox(), { target: { value } })
  /** The same files as new objects, as a refresh delivers them, plus `extra`. */
  const relist = (...extra: FileNode[]) =>
    act(() => useFileStore.getState().setFileTree([...structuredClone(useFileStore.getState().fileTree), ...extra]))
  const manyFiles = (count: number): FileNode => ({
    name: 'many',
    path: '/w/many',
    type: 'directory',
    children: Array.from({ length: count }, (_, i) => ({ name: `item${i}.txt`, path: `/w/many/item${i}.txt`, type: 'file' as const })),
  })

  it('Collapse All closes the filtered tree and keeps the folders open outside the filter', () => {
    useFileStore.setState({ expandedDirs: new Set(['/w/src/components']) })
    render(<FileExplorer />)
    filterBy('button')
    fireEvent.click(screen.getByTitle('Collapse All'))
    expect(screen.getByText('src')).toBeTruthy()
    expect(screen.queryByText('Button.tsx')).toBeNull()

    // A folder can be opened again, and what is below it is still closed.
    fireEvent.click(screen.getByText('src'))
    expect(screen.getByText('components')).toBeTruthy()
    expect(screen.queryByText('Button.tsx')).toBeNull()

    filterBy('')
    expect(screen.getByText('Button.tsx')).toBeTruthy()
  })

  it('Collapse All still closes everything without a filter', () => {
    useFileStore.setState({ expandedDirs: new Set(['/w/src/components']) })
    render(<FileExplorer />)
    fireEvent.click(screen.getByTitle('Collapse All'))
    expect(screen.queryByText('Button.tsx')).toBeNull()
    expect(useFileStore.getState().expandedDirs.size).toBe(0)
  })

  it.each(['New File...', 'New Folder...'])('%s on a closed folder shows the name box', (item) => {
    render(<FileExplorer />)
    filterBy('button')
    fireEvent.click(screen.getByText('components'))
    openMenu('components', item)
    expect(screen.getAllByRole('textbox')).toHaveLength(2)
    expect(useFileStore.getState().expandedDirs.size).toBe(0)
  })

  it('New File on an open folder leaves it open', () => {
    render(<FileExplorer />)
    filterBy('button')
    openMenu('components', 'New File...')
    expect(screen.getAllByRole('textbox')).toHaveLength(2)
    expect(screen.getByText('Button.tsx')).toBeTruthy()
  })

  it('the toolbar New File shows the name box when nothing matches the filter', () => {
    render(<FileExplorer />)
    filterBy('nothing-like-this')
    fireEvent.click(screen.getByTitle('New File'))
    expect(screen.getAllByRole('textbox')).toHaveLength(2)
  })

  it('a folder closed by hand stays closed when files come and go, until the query changes', () => {
    render(<FileExplorer />)
    filterBy('button')
    fireEvent.click(screen.getByText('components'))
    relist({ name: 'button.log', path: '/w/button.log', type: 'file' })
    expect(screen.getByText('button.log')).toBeTruthy()
    expect(screen.queryByText('Button.tsx')).toBeNull()

    filterBy('butto')
    expect(screen.getByText('Button.tsx')).toBeTruthy()
  })

  it('does not close the tree when a refresh takes it over the limit of matches', () => {
    useFileStore.setState({ fileTree: [manyFiles(3)] })
    render(<FileExplorer />)
    filterBy('item')
    expect(screen.getByText('item0.txt')).toBeTruthy()
    relist(...Array.from({ length: 1000 }, (_, i): FileNode => ({ name: `item-b${i}`, path: `/w/item-b${i}`, type: 'file' })))
    expect(screen.getByText('item0.txt')).toBeTruthy()
  })

  it('starts closed for too many matches, also when they arrive with another workspace folder', () => {
    render(<FileExplorer />)
    filterBy('t')
    expect(screen.getByText('Button.tsx')).toBeTruthy()
    const other = JSON.parse(JSON.stringify([manyFiles(1001)]).replaceAll('/w/', '/other/')) as FileNode[]
    // The folder changes first; its files follow.
    act(() => useFileStore.getState().setRootPath('/other'))
    act(() => useFileStore.getState().setFileTree(other))
    expect(screen.getByText('many')).toBeTruthy()
    expect(screen.queryByText('item0.txt')).toBeNull()
  })
})

describe('FileExplorer in a large folder', () => {
  it('does not render the rows of unchanged files again on a refresh', () => {
    const button = { name: 'Button.tsx', path: '/w/src/components/Button.tsx', type: 'file' as const }
    useFileStore.setState({ expandedDirs: new Set(['/w/src/components']) })
    render(<FileExplorer />)
    // A row reads its node's git status to render.
    const reads = vi.fn()
    const refreshed = structuredClone(tree)
    refreshed[0].children![0].children = [Object.defineProperty({ ...button }, 'gitStatus', { enumerable: true, get: reads })]
    act(() => useFileStore.getState().setFileTree([...refreshed, { name: 'new.txt', path: '/w/new.txt', type: 'file' }]))
    expect(screen.getByText('new.txt')).toBeTruthy()
    // Once, to compare it with the node it had.
    expect(reads).toHaveBeenCalledTimes(1)
  })

  it('shows a changed git status after a refresh', () => {
    useFileStore.setState({ expandedDirs: new Set(['/w/src/components']) })
    render(<FileExplorer />)
    const refreshed = structuredClone(tree)
    refreshed[0].children![0].children![0].gitStatus = 'modified'
    act(() => useFileStore.getState().setFileTree(refreshed))
    expect(screen.getByTitle('modified')).toBeTruthy()
  })

  it('nests test files under their source without comparing every pair of files', () => {
    let nameReads = 0
    const file = (name: string): FileNode => ({ get name() { nameReads++; return name }, path: `/w/${name}`, type: 'file' })
    const count = 300
    useFileStore.setState({ fileTree: [
      file('app.d.ts'), file('app.test.ts'), file('app.ts'),
      ...Array.from({ length: count }, (_, i) => file(`f${i}.ts`)),
    ] })
    render(<FileExplorer />)
    expect(nameReads).toBeLessThan(count * count)
    expect(screen.queryByText('app.test.ts')).toBeNull()
    fireEvent.click(screen.getByTitle('2 nested files'))
    const names = screen.getAllByRole('treeitem').slice(0, 3).map((row) => row.getAttribute('data-node-path'))
    expect(names).toEqual(['/w/app.ts', '/w/app.d.ts', '/w/app.test.ts'])
  })
})

describe('FileExplorer Open Folder', () => {
  const initial = useWorkspaceStore.getState()
  afterEach(() => useWorkspaceStore.setState(initial, true))

  function openFolderFrom(result: FileNode[] | null) {
    const rememberWorkspace = vi.fn()
    useWorkspaceStore.setState({ rememberWorkspace, loadWorkspaceSettings: vi.fn().mockResolvedValue(undefined) })
    useFileStore.setState({ rootPath: null, fileTree: [] })
    api.openFolder = vi.fn().mockResolvedValue('/w')
    api.openWorkspace = vi.fn().mockResolvedValue(result)
    api.watchStart = vi.fn()
    render(<FileExplorer />)
    return rememberWorkspace
  }

  it('records the folder as recently opened', async () => {
    const rememberWorkspace = openFolderFrom(tree)
    await act(async () => { fireEvent.click(screen.getByText('Open Folder')) })
    expect(rememberWorkspace.mock.calls).toEqual([['/w']])
    expect(screen.getByText('src/components')).toBeTruthy()
  })

  it('does not record a folder that another one replaced while it was opening', async () => {
    const rememberWorkspace = openFolderFrom(null)
    await act(async () => { fireEvent.click(screen.getByText('Open Folder')) })
    expect(api.openWorkspace).toHaveBeenCalled()
    expect(rememberWorkspace).not.toHaveBeenCalled()
  })
})
