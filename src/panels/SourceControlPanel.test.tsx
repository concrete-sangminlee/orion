/** @vitest-environment jsdom */
import { Profiler } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitBranch, GitLogEntry, GitPickKind, GitShowResult, GitStashEntry, GitStatusResult } from '@shared/ipc-contract'
import { GIT_DIFF_TOO_LARGE } from '@shared/git-diff'
import { useEditorStore } from '@/store/editor'
import { useFileStore } from '@/store/files'
import { useScmStore } from '@/store/scm'
import { useToastStore } from '@/store/toast'
import SourceControlPanel from './SourceControlPanel'
import { fileName } from './sourceControl/files'

// Each row calls fileName once per render: counts the rows that re-render.
// Pages of 20, because rendering hundreds of rows here takes seconds on CI.
vi.mock('./sourceControl/files', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sourceControl/files')>()
  return { ...actual, ROWS_PER_PAGE: 20, fileName: vi.fn(actual.fileName) }
})

let status: GitStatusResult
let stashes: GitStashEntry[]
let branches: GitBranch[]
let merging: boolean
let picking: GitPickKind | null
let conflicts: string[]
let disk: Record<string, string>

const api = {
  gitStatus: vi.fn(async () => status),
  gitStashList: vi.fn(async () => stashes),
  gitMergeStatus: vi.fn(async () => ({ merging, picking })),
  gitConflictFiles: vi.fn(async () => conflicts),
  gitRebaseStatus: vi.fn(async () => ({ rebasing: false })),
  gitTags: vi.fn(async () => []),
  gitLog: vi.fn(async (): Promise<GitLogEntry[]> => []),
  gitDiff: vi.fn(async (_root: string, _file?: string, _staged?: boolean) => ''),
  gitDiscard: vi.fn(async () => true),
  gitStage: vi.fn(async () => true),
  gitStageAll: vi.fn(async () => true),
  gitStashDrop: vi.fn(async () => ''),
  gitStash: vi.fn(async () => ''),
  gitStashSave: vi.fn(async () => ''),
  gitStashApply: vi.fn(async () => ''),
  gitBranches: vi.fn(async () => branches),
  gitCheckout: vi.fn(async () => ''),
  gitPush: vi.fn(async () => ''),
  gitPull: vi.fn(async () => ''),
  gitRemotes: vi.fn(async () => [{ name: 'origin', fetchUrl: 'u', pushUrl: 'u' }]),
  gitCommit: vi.fn(async () => true),
  gitShow: vi.fn(async (_root: string, _hash: string): Promise<GitShowResult | null> => null),
  gitMerge: vi.fn(async () => ''),
  gitCherryPick: vi.fn(async () => ({ applied: true })),
  gitPickContinue: vi.fn(async () => ({ committed: true })),
  gitPickAbort: vi.fn(async () => ''),
  readFile: vi.fn(async (filePath: string) => {
    if (!(filePath in disk)) throw new Error('ENOENT')
    return { content: disk[filePath], language: 'typescript' }
  }),
}
const addToast = vi.fn()
let confirmAnswer: boolean
const confirm = vi.fn(() => confirmAnswer)

function statusWith(overrides: Partial<GitStatusResult> = {}): GitStatusResult {
  return {
    isRepo: true, branch: 'main', detached: false, head: '', upstream: 'origin/main',
    files: [], staged: [], unstaged: [], conflicted: [], ahead: 0, behind: 0, ...overrides,
  }
}

async function renderPanel() {
  render(<SourceControlPanel />)
  await waitFor(() => expect(api.gitStatus).toHaveBeenCalled())
  await act(async () => {})
}

const diffFor = (lines: string) => `diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n${lines}`

beforeEach(() => {
  status = statusWith()
  stashes = []
  branches = []
  merging = false
  picking = null
  conflicts = []
  disk = {}
  confirmAnswer = true
  Object.values(api).forEach((fn) => fn.mockClear())
  confirm.mockClear()
  addToast.mockReset()
  Object.assign(window, { api, confirm })
  useToastStore.setState({ addToast })
  useFileStore.setState({ rootPath: '/w' })
  useEditorStore.setState({ openFiles: [], activeFilePath: null, previewPath: null, pinnedTabs: [] })
  useScmStore.setState({ pendingRequest: null, revision: 0 })
})

afterEach(() => cleanup())

describe('discarding changes', () => {
  it('asks before discarding, and does nothing when cancelled', async () => {
    status = statusWith({ unstaged: [{ path: 'src/a.ts', state: 'modified' }] })
    await renderPanel()
    confirmAnswer = false
    fireEvent.click(await screen.findByTitle('Discard Changes'))
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Discard your changes to src/a.ts'))
    expect(api.gitDiscard).not.toHaveBeenCalled()

    confirmAnswer = true
    await act(async () => { fireEvent.click(screen.getByTitle('Discard Changes')) })
    expect(api.gitDiscard).toHaveBeenCalledWith('/w', 'src/a.ts')
  })

  it('says an untracked folder will be permanently deleted', async () => {
    status = statusWith({ unstaged: [{ path: 'newdir/', state: 'untracked' }] })
    await renderPanel()
    confirmAnswer = false
    fireEvent.click(await screen.findByTitle('Delete Untracked'))
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Permanently delete the untracked folder newdir/'))
    expect(api.gitDiscard).not.toHaveBeenCalled()
  })
})

describe('stashes', () => {
  beforeEach(() => {
    stashes = [
      { index: 0, hash: 'aaaa', message: 'WIP on main: first' },
      { index: 1, hash: 'bbbb', message: 'WIP on main: second' },
    ]
  })

  async function openStashes() {
    await renderPanel()
    await act(async () => { fireEvent.click(screen.getByText('Stashes')) })
    await screen.findByText('WIP on main: first')
  }

  it('asks before dropping a stash', async () => {
    await openStashes()
    confirmAnswer = false
    await act(async () => { fireEvent.click(screen.getAllByTitle('Drop (delete stash)')[0]) })
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('stash@{0} "WIP on main: first"'))
    expect(api.gitStashDrop).not.toHaveBeenCalled()
  })

  it('takes no second stash action while one is running (indices shift after a drop)', async () => {
    await openStashes()
    let finishDrop!: () => void
    api.gitStashDrop.mockImplementationOnce(() => new Promise<string>((resolve) => { finishDrop = () => resolve('') }))
    await act(async () => { fireEvent.click(screen.getAllByTitle('Drop (delete stash)')[0]) })
    const [drop] = screen.getAllByTitle('Drop (delete stash)')
    expect(drop).toHaveProperty('disabled', true)
    fireEvent.click(drop)
    fireEvent.click(screen.getAllByTitle('Pop (apply & remove)')[0])
    expect(api.gitStashDrop).toHaveBeenCalledTimes(1)
    expect(api.gitStashApply).not.toHaveBeenCalled()

    await act(async () => finishDrop())
    await waitFor(() => expect(screen.getAllByTitle('Drop (delete stash)')[0]).toHaveProperty('disabled', false))
  })

  it('sends the listed stash\'s hash with its index', async () => {
    await openStashes()
    await act(async () => { fireEvent.click(screen.getAllByTitle('Drop (delete stash)')[1]) })
    expect(api.gitStashDrop).toHaveBeenCalledWith('/w', 1, 'bbbb')
    await act(async () => { fireEvent.click(screen.getAllByTitle('Pop (apply & remove)')[0]) })
    expect(api.gitStashApply).toHaveBeenCalledWith('/w', 0, { drop: true, hash: 'aaaa' })
  })

  it('ignores a stash list that arrives for the folder open before', async () => {
    let answerOld!: (list: GitStashEntry[]) => void
    const old = stashes
    api.gitStashList.mockImplementationOnce(() => new Promise((resolve) => { answerOld = resolve }))
    await renderPanel()
    await act(async () => { fireEvent.click(screen.getByText('Stashes')) })
    stashes = [{ index: 0, hash: 'dddd', message: 'stash of /other' }]
    await act(async () => { useFileStore.setState({ rootPath: '/other' }) })
    await act(async () => answerOld(old))
    expect(screen.queryByText('WIP on main: first')).toBeNull()
    expect(screen.getByText('stash of /other')).toBeTruthy()
  })

  async function stashFromPanel(message: string) {
    await renderPanel()
    await act(async () => { fireEvent.click(screen.getByTitle('Stash All Changes')) })
    fireEvent.change(screen.getByPlaceholderText('Stash message (optional)...'), { target: { value: message } })
    await act(async () => { fireEvent.click(screen.getByTitle('Stash')) })
  }

  it('does not claim a stash was made when git had nothing to stash', async () => {
    await stashFromPanel('')
    expect(api.gitStash).toHaveBeenCalledWith('/w')
    expect(addToast).toHaveBeenLastCalledWith({ type: 'info', message: 'No local changes to stash' })
  })

  it('reports a stash that was made', async () => {
    api.gitStashSave.mockImplementationOnce(async () => {
      stashes = [{ index: 0, hash: 'cccc', message: 'On main: wip' }, ...stashes]
      return ''
    })
    await stashFromPanel('wip')
    expect(api.gitStashSave).toHaveBeenCalledWith('/w', 'wip')
    expect(addToast).toHaveBeenLastCalledWith({ type: 'success', message: 'Changes stashed' })
  })
})

describe('merge conflicts', () => {
  beforeEach(() => {
    merging = true
    conflicts = ['src/a.ts']
    status = statusWith({ conflicted: [{ path: 'src/a.ts', state: 'modified' }] })
    disk = { '/w/src/a.ts': '<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> feature\n' }
  })

  it('opens a conflicted file with its content from disk', async () => {
    await renderPanel()
    await act(async () => { fireEvent.click(await screen.findByTitle('src/a.ts')) })
    expect(api.readFile).toHaveBeenCalledWith('/w/src/a.ts')
    expect(useEditorStore.getState().openFiles).toEqual([
      expect.objectContaining({ path: '/w/src/a.ts', content: disk['/w/src/a.ts'], isModified: false }),
    ])
  })

  it('offers no resolve buttons that have nothing behind them', async () => {
    await renderPanel()
    await screen.findByTitle('src/a.ts')
    expect(screen.queryByTitle('Accept Current')).toBeNull()
    expect(screen.queryByTitle('Accept Incoming')).toBeNull()
    expect(screen.queryByTitle('Accept Both')).toBeNull()
  })
})

describe('cherry-pick and revert in progress', () => {
  it('offers Continue and Abort, and waits for conflicts to be resolved', async () => {
    picking = 'cherry-pick'
    status = statusWith({ conflicted: [{ path: 'a.ts', state: 'modified' }] })
    await renderPanel()
    expect(screen.getByText(/Cherry-pick in progress/)).toBeTruthy()
    expect(screen.getByText('Continue')).toHaveProperty('disabled', true)

    status = statusWith()
    await act(async () => useScmStore.getState().notifyChanged())
    await act(async () => { fireEvent.click(screen.getByText('Continue')) })
    expect(api.gitPickContinue).toHaveBeenCalledWith('/w', 'cherry-pick')
  })

  it('asks before aborting', async () => {
    picking = 'revert'
    await renderPanel()
    confirmAnswer = false
    fireEvent.click(screen.getByText('Abort'))
    expect(api.gitPickAbort).not.toHaveBeenCalled()
    confirmAnswer = true
    await act(async () => { fireEvent.click(screen.getByText('Abort')) })
    expect(api.gitPickAbort).toHaveBeenCalledWith('/w', 'revert')
  })
})

describe('history', () => {
  const entry = (hash: string): GitLogEntry => ({ fullHash: hash.repeat(40), hash: hash.repeat(7), message: `commit ${hash}`, author: 'Ada', email: 'a@example.com', date: '2024-01-02 03:04:05 +0000' })
  const detail = (hash: string): GitShowResult => ({ ...entry(hash), message: `details of ${hash}`, filesChanged: [], summary: '' })

  it('shows the details of the commit clicked last, whichever answer comes last', async () => {
    api.gitLog.mockResolvedValueOnce([entry('a'), entry('b')])
    const answers: Record<string, (d: GitShowResult) => void> = {}
    api.gitShow.mockImplementation((_root, hash) => new Promise((resolve) => { answers[hash[0]] = resolve }))
    await renderPanel()
    await act(async () => { fireEvent.click(screen.getByText('History')) })
    fireEvent.click(screen.getByText('commit a'))
    fireEvent.click(screen.getByText('commit b'))
    await act(async () => answers.b(detail('b')))
    await act(async () => answers.a(detail('a')))
    expect(screen.getAllByText('details of b').length).toBeGreaterThan(0)
    expect(screen.queryByText('details of a')).toBeNull()
    api.gitShow.mockImplementation(async () => null)
  })
})

describe('merging', () => {
  it('names the branch by its full ref', async () => {
    branches = [{ name: 'main', current: true }, { name: 'v1', current: false }, { name: 'origin/v1', current: false, remote: 'origin' }]
    await renderPanel()
    for (const [name, ref] of [['v1', 'refs/heads/v1'], ['origin/v1', 'refs/remotes/origin/v1']]) {
      await act(async () => { fireEvent.click(screen.getByTitle('Merge Branch')) })
      await act(async () => { fireEvent.click(screen.getByText(name)) })
      expect(api.gitMerge).toHaveBeenLastCalledWith('/w', ref)
    }
  })
})

describe('switching folders', () => {
  it('shows that a folder is not a repository instead of the previous one\'s changes', async () => {
    status = statusWith({ unstaged: [{ path: 'a.ts', state: 'modified' }] })
    await renderPanel()
    await screen.findByTitle('a.ts')
    status = { ...statusWith(), isRepo: false, branch: '', upstream: '' }
    await act(async () => { useFileStore.setState({ rootPath: '/other' }) })
    await screen.findByText('This folder is not a git repository.')
    expect(screen.queryByTitle('a.ts')).toBeNull()
  })

  it('ignores a status answer for the folder that was open before', async () => {
    let answerOld!: (s: GitStatusResult) => void
    api.gitStatus.mockImplementationOnce(() => new Promise<GitStatusResult>((resolve) => { answerOld = resolve }))
    render(<SourceControlPanel />)
    await waitFor(() => expect(api.gitStatus).toHaveBeenCalledTimes(1))
    status = statusWith({ unstaged: [{ path: 'new.ts', state: 'modified' }] })
    await act(async () => { useFileStore.setState({ rootPath: '/other' }) })
    await screen.findByTitle('new.ts')
    await act(async () => { answerOld(statusWith({ unstaged: [{ path: 'old.ts', state: 'modified' }] })) })
    expect(screen.queryByTitle('old.ts')).toBeNull()
    expect(screen.getByTitle('new.ts')).toBeTruthy()
  })
})

describe('inline diffs', () => {
  it('shows hunks without a Stage Hunk button that would stage the whole file', async () => {
    status = statusWith({ unstaged: [{ path: 'a.ts', state: 'modified' }] })
    api.gitDiff.mockResolvedValue(diffFor('-old\n+new'))
    await renderPanel()
    await act(async () => { fireEvent.click(screen.getByTitle('a.ts')) })
    await screen.findByText('+new')
    expect(screen.queryByText('Stage Hunk')).toBeNull()
  })

  it('asks for the staged diff under Staged Changes and the worktree diff under Changes', async () => {
    status = statusWith({
      staged: [{ path: 'a.ts', state: 'modified' }],
      unstaged: [{ path: 'a.ts', state: 'modified' }],
    })
    api.gitDiff.mockImplementation(async (_root, _file, staged) => diffFor(staged ? '+staged line' : '+worktree line'))
    await renderPanel()
    const [stagedRow, unstagedRow] = screen.getAllByTitle('a.ts')
    await act(async () => { fireEvent.click(stagedRow) })
    expect(api.gitDiff).toHaveBeenLastCalledWith('/w', 'a.ts', true)
    await screen.findByText('+staged line')
    await act(async () => { fireEvent.click(unstagedRow) })
    expect(api.gitDiff).toHaveBeenLastCalledWith('/w', 'a.ts', false)
    await screen.findByText('+worktree line')
  })

  it('fetches the diff again on every expand instead of showing a stale one', async () => {
    status = statusWith({ unstaged: [{ path: 'a.ts', state: 'modified' }] })
    api.gitDiff.mockResolvedValueOnce(diffFor('+first'))
    await renderPanel()
    const row = screen.getByTitle('a.ts')
    await act(async () => { fireEvent.click(row) })
    await screen.findByText('+first')
    await act(async () => { fireEvent.click(row) })
    api.gitDiff.mockResolvedValueOnce(diffFor('+second'))
    await act(async () => { fireEvent.click(row) })
    await screen.findByText('+second')
    expect(api.gitDiff).toHaveBeenCalledTimes(2)
  })

  it('labels each file of an untracked folder and keeps file headers out of the previous file', async () => {
    status = statusWith({ unstaged: [{ path: 'dir/', state: 'untracked' }] })
    const newFile = (name: string, line: string) =>
      `diff --git a/${name} b/${name}\nnew file mode 100644\nindex 0000000..1111111\n--- /dev/null\n+++ b/${name}\n@@ -0,0 +1 @@\n${line}`
    api.gitDiff.mockResolvedValueOnce([newFile('dir/x.txt', '+x'), newFile('dir/sub/y.txt', '+y'), '3 more untracked files not shown'].join('\n'))
    await renderPanel()
    await act(async () => { fireEvent.click(screen.getByTitle('dir/')) })

    expect(await screen.findByText('dir/x.txt @@ -0,0 +1 @@')).toBeTruthy()
    expect(screen.getByText('dir/sub/y.txt @@ -0,0 +1 @@')).toBeTruthy()
    expect(screen.getByText('+y')).toBeTruthy()
    // Shown as file content, these looked like a removed and an added line.
    expect(screen.queryByText('--- /dev/null')).toBeNull()
    expect(screen.queryByText('+++ b/dir/sub/y.txt')).toBeNull()
    expect(screen.queryByText('diff --git a/dir/sub/y.txt b/dir/sub/y.txt')).toBeNull()
    expect(screen.queryByText('new file mode 100644')).toBeNull()
    // The note is a heading of its own, not a line of y.txt.
    expect(screen.getByText('3 more untracked files not shown').tagName).not.toBe('PRE')
  })

  it('does not bring a row back expanded with the diff it had before it left the list', async () => {
    status = statusWith({ unstaged: [{ path: 'a.ts', state: 'modified' }] })
    api.gitDiff.mockResolvedValueOnce(diffFor('+before staging'))
    await renderPanel()
    await act(async () => { fireEvent.click(screen.getByTitle('a.ts')) })
    await screen.findByText('+before staging')

    // Staged, then edited again: the file is back under Changes with a new diff.
    status = statusWith({ staged: [{ path: 'a.ts', state: 'modified' }] })
    await act(async () => useScmStore.getState().notifyChanged())
    status = statusWith({ staged: [{ path: 'a.ts', state: 'modified' }], unstaged: [{ path: 'a.ts', state: 'modified' }] })
    await act(async () => useScmStore.getState().notifyChanged())

    expect(screen.getAllByTitle('a.ts')).toHaveLength(2)
    expect(screen.queryByText('+before staging')).toBeNull()
  })
})

describe('large diffs', () => {
  async function expand(diff: string) {
    status = statusWith({ unstaged: [{ path: 'a.ts', state: 'modified' }] })
    api.gitDiff.mockResolvedValueOnce(diff)
    await renderPanel()
    await act(async () => { fireEvent.click(screen.getByTitle('a.ts')) })
  }

  it('says a diff is too large instead of "No changes detected"', async () => {
    await expand(GIT_DIFF_TOO_LARGE)
    expect(screen.getByText('Diff too large to show')).toBeTruthy()
    expect(screen.queryByText('No changes detected')).toBeNull()
  })

  it('renders about 2,000 lines of a long diff and says how many it left out', async () => {
    await expand(diffFor(Array.from({ length: 5000 }, (_, i) => `+line ${i}`).join('\n')))
    expect(document.querySelectorAll('pre')).toHaveLength(1996)
    expect(screen.getByText('+line 1995')).toBeTruthy()
    expect(screen.getByText('Diff truncated: 3,004 more lines not shown')).toBeTruthy()
  })
})

describe('many changed files', () => {
  const files = (count: number): GitStatusResult['unstaged'] =>
    Array.from({ length: count }, (_, i) => ({ path: `src/f${i}.ts`, state: 'modified' }))
  const rows = () => screen.queryAllByRole('checkbox').length
  const poll = () => act(async () => { window.dispatchEvent(new Event('focus')) })
  const rowRenders = vi.mocked(fileName)

  it('shows one page of rows at a time, while counts and Stage All cover them all', async () => {
    status = statusWith({ unstaged: files(50) })
    await renderPanel()
    expect(rows()).toBe(20)
    expect(screen.getAllByText('50').length).toBeGreaterThan(0)
    await act(async () => { fireEvent.click(screen.getByTitle('Stage All')) })
    expect(api.gitStageAll).toHaveBeenCalledWith('/w')

    fireEvent.click(screen.getByText('Show more (30 not shown)'))
    expect(rows()).toBe(40)
    fireEvent.click(screen.getByText('Show more (10 not shown)'))
    expect(rows()).toBe(50)
    expect(screen.queryByText(/Show more/)).toBeNull()
  })

  it('caps the staged list too', async () => {
    status = statusWith({ staged: files(21) })
    await renderPanel()
    expect(screen.getAllByTitle('Unstage')).toHaveLength(20)
    expect(screen.getByText('Show more (1 not shown)')).toBeTruthy()
  })

  it('stages a selected file that has moved past the shown rows', async () => {
    status = statusWith({ unstaged: [{ path: 'z.ts', state: 'modified' }] })
    await renderPanel()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select z.ts' }))
    status = statusWith({ unstaged: [...files(30)!, { path: 'z.ts', state: 'modified' }] })
    await poll()
    expect(screen.queryByTitle('z.ts')).toBeNull()
    await act(async () => { fireEvent.click(screen.getByTitle('Stage 1 selected')) })
    expect(api.gitStage).toHaveBeenCalledWith('/w', 'z.ts')
  })

  it('renders nothing on a poll that found nothing new', async () => {
    const onRender = vi.fn()
    status = statusWith({ unstaged: files(3) })
    stashes = [{ index: 0, hash: 'aaaa', message: 'WIP' }]
    api.gitStatus.mockImplementation(async () => structuredClone(status))
    api.gitStashList.mockImplementation(async () => structuredClone(stashes))
    render(<Profiler id="scm" onRender={onRender}><SourceControlPanel /></Profiler>)
    await act(async () => {})
    await screen.findByTitle('src/f0.ts')
    // React may render once more before it skips an unchanged state.
    await poll()
    onRender.mockClear()
    const calls = api.gitStatus.mock.calls.length
    await poll()
    expect(api.gitStatus.mock.calls.length).toBe(calls + 1)
    expect(onRender).not.toHaveBeenCalled()
  })

  it('re-renders only the row that changed, and none while a commit message is typed', async () => {
    status = statusWith({ unstaged: files(20) })
    await renderPanel()
    rowRenders.mockClear()
    fireEvent.change(screen.getByPlaceholderText('Message (Ctrl+Enter to commit)'), { target: { value: 'msg' } })
    expect(rowRenders).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select src/f3.ts' }))
    expect(rowRenders.mock.calls).toEqual([['src/f3.ts']])
  })

  it('spins the refresh button only for a refresh the user asked for', async () => {
    await renderPanel()
    const icon = screen.getByTitle('Refresh').querySelector('svg')!
    let answer!: () => void
    const pending = () => new Promise<GitStatusResult>((resolve) => { answer = () => resolve(status) })
    api.gitStatus.mockImplementationOnce(pending)
    await poll()
    expect(icon.style.animation).toBe('none')
    await act(async () => { answer() })

    api.gitStatus.mockImplementationOnce(pending)
    await act(async () => { fireEvent.click(screen.getByTitle('Refresh')) })
    expect(icon.style.animation).toContain('spin')
    await act(async () => { answer() })
    expect(icon.style.animation).toBe('none')
  })
})

describe('a git status that fails', () => {
  const poll = () => act(async () => { window.dispatchEvent(new Event('focus')) })

  it('is reported instead of an empty list that reads as a clean repository', async () => {
    api.gitStatus.mockRejectedValueOnce(new Error("Error invoking remote method 'git:status': Error: timed out"))
    await renderPanel()
    expect(screen.getByRole('alert').textContent).toBe('Could not read the git status: timed out')
    expect(screen.queryByText('No changes detected')).toBeNull()
    await poll()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('No changes detected')).toBeTruthy()
  })

  it('keeps the last list, marked as possibly out of date, and logs the failure once', async () => {
    status = statusWith({ unstaged: [{ path: 'a.ts', state: 'modified' }] })
    await renderPanel()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    api.gitStatus.mockRejectedValueOnce(new Error('timed out')).mockRejectedValueOnce(new Error('timed out'))
    await poll()
    await poll()
    expect(screen.getByTitle('a.ts')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('may be out of date')
    expect(console.error).toHaveBeenCalledTimes(1)
    vi.mocked(console.error).mockRestore()
  })

  it('does not leave the previous folder\'s files under the new folder', async () => {
    status = statusWith({ unstaged: [{ path: 'old.ts', state: 'modified' }] })
    await renderPanel()
    api.gitStatus.mockRejectedValueOnce(new Error('timed out'))
    await act(async () => useFileStore.setState({ rootPath: '/other' }))
    expect(screen.queryByTitle('old.ts')).toBeNull()
    expect(screen.getByRole('alert')).toBeTruthy()
  })
})

describe('branches', () => {
  async function openPicker() {
    await act(async () => { fireEvent.click(screen.getByText(status.detached ? `detached @${status.head}` : status.branch)) })
  }

  it('creates a local branch tracking a remote-tracking ref instead of detaching HEAD', async () => {
    branches = [
      { name: 'main', current: true },
      { name: 'origin/feature', current: false, remote: 'origin' },
    ]
    await renderPanel()
    await openPicker()
    await act(async () => { fireEvent.click(await screen.findByText('origin/feature')) })
    expect(api.gitCheckout).toHaveBeenCalledWith('/w', 'feature', 'origin/feature')
    expect(addToast).toHaveBeenLastCalledWith({ type: 'success', message: 'Created branch feature tracking origin/feature' })
  })

  it('switches to the existing local branch for a remote-tracking ref', async () => {
    branches = [
      { name: 'main', current: true },
      { name: 'feature', current: false },
      { name: 'origin/feature', current: false, remote: 'origin' },
    ]
    await renderPanel()
    await openPicker()
    await act(async () => { fireEvent.click(await screen.findByText('origin/feature')) })
    expect(api.gitCheckout).toHaveBeenCalledWith('/w', 'feature', undefined)
  })

  it('offers no delete button for remote-tracking refs', async () => {
    branches = [
      { name: 'main', current: true },
      { name: 'topic', current: false },
      { name: 'origin/feature', current: false, remote: 'origin' },
    ]
    await renderPanel()
    await openPicker()
    await screen.findByText('origin/feature')
    expect(screen.getAllByTitle('Delete branch')).toHaveLength(1)
  })

  it('shows a detached HEAD as such, and warns before committing there', async () => {
    status = statusWith({ branch: 'HEAD', detached: true, head: 'abc1234', upstream: '', staged: [{ path: 'a.ts', state: 'modified' }] })
    await renderPanel()
    expect(screen.getByText('detached @abc1234')).toBeTruthy()
    expect(screen.queryByText('main')).toBeNull()

    confirmAnswer = false
    fireEvent.change(screen.getByPlaceholderText('Message (Ctrl+Enter to commit)'), { target: { value: 'msg' } })
    await act(async () => { fireEvent.click(screen.getByText('Commit')) })
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('HEAD is detached at abc1234'))
    expect(api.gitCommit).not.toHaveBeenCalled()
  })

  it('warns before switching away from a detached HEAD', async () => {
    status = statusWith({ branch: 'HEAD', detached: true, head: 'abc1234', upstream: '' })
    branches = [{ name: 'main', current: false }]
    await renderPanel()
    await openPicker()
    confirmAnswer = false
    await act(async () => { fireEvent.click(await screen.findByText('main')) })
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('HEAD is detached at abc1234'))
    expect(api.gitCheckout).not.toHaveBeenCalled()
  })
})

describe('push and pull', () => {
  it('publishes a branch without an upstream and sets it', async () => {
    status = statusWith({ branch: 'topic', upstream: '' })
    await renderPanel()
    await act(async () => { fireEvent.click(screen.getByTitle('Push')) })
    expect(api.gitPush).toHaveBeenCalledWith('/w', 'origin', 'refs/heads/topic', false, true)
    expect(addToast).toHaveBeenLastCalledWith({ type: 'success', message: 'Published topic to origin' })
  })

  it('pushes and pulls a tracking branch through its upstream', async () => {
    await renderPanel()
    await act(async () => { fireEvent.click(screen.getByTitle('Push')) })
    expect(api.gitPush).toHaveBeenCalledWith('/w')
    await act(async () => { fireEvent.click(screen.getByTitle('Pull')) })
    expect(api.gitPull).toHaveBeenCalledWith('/w')
  })
})

describe('requests from the command palette', () => {
  it('opens on the History tab when Git: Show Log was asked for before it mounted', async () => {
    useScmStore.getState().request('history')
    await renderPanel()
    await waitFor(() => expect(api.gitLog).toHaveBeenCalled())
    expect(useScmStore.getState().pendingRequest).toBeNull()
  })

  it('focuses the commit message for Git: Commit', async () => {
    useScmStore.getState().request('commit')
    await renderPanel()
    expect(document.activeElement).toBe(screen.getByPlaceholderText('Message (Ctrl+Enter to commit)'))
  })

  it('refreshes right away when a palette command changed the repository', async () => {
    await renderPanel()
    const calls = api.gitStatus.mock.calls.length
    await act(async () => useScmStore.getState().notifyChanged())
    expect(api.gitStatus.mock.calls.length).toBe(calls + 1)
  })
})

describe('committing and staging', () => {
  it('runs one commit at a time: a second click while the first is running does nothing', async () => {
    status = statusWith({ staged: [{ path: 'a.ts', state: 'modified' }] })
    let finish!: () => void
    api.gitCommit.mockImplementationOnce(() => new Promise<boolean>((resolve) => { finish = () => resolve(true) }))
    await renderPanel()
    fireEvent.change(screen.getByPlaceholderText('Message (Ctrl+Enter to commit)'), { target: { value: 'msg' } })
    await act(async () => { fireEvent.click(screen.getByText('Commit')) })
    await act(async () => { fireEvent.click(screen.getByText('Commit')) })
    expect(api.gitCommit).toHaveBeenCalledTimes(1)
    await act(async () => { finish() })
    expect((screen.getByPlaceholderText('Message (Ctrl+Enter to commit)') as HTMLTextAreaElement).value).toBe('')
  })

  it('keeps the commit message while the History tab is shown, and clears it when the commit ends there', async () => {
    const box = () => screen.getByPlaceholderText('Message (Ctrl+Enter to commit)') as HTMLTextAreaElement
    let finish!: () => void
    api.gitCommit.mockImplementationOnce(() => new Promise<boolean>((resolve) => { finish = () => resolve(true) }))
    await renderPanel()
    fireEvent.change(box(), { target: { value: 'msg' } })
    await act(async () => { fireEvent.click(screen.getByText('History')) })
    await act(async () => { fireEvent.click(screen.getByText('Changes', { selector: '.source-control-tab-btn' })) })
    expect(box().value).toBe('msg')

    await act(async () => { fireEvent.keyDown(box(), { key: 'Enter', ctrlKey: true }) })
    expect(api.gitCommit).toHaveBeenCalledWith('/w', 'msg')
    await act(async () => { fireEvent.click(screen.getByText('History')) })
    await act(async () => { finish() })
    await act(async () => { fireEvent.click(screen.getByText('Changes', { selector: '.source-control-tab-btn' })) })
    expect(box().value).toBe('')
  })

  it('says which selected files did not stage and keeps them selected', async () => {
    status = statusWith({ unstaged: [{ path: 'a.ts', state: 'modified' }, { path: 'b.ts', state: 'modified' }] })
    api.gitStage.mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('index.lock exists'))
    await renderPanel()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select a.ts' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select b.ts' }))
    await act(async () => { fireEvent.click(screen.getByTitle('Stage 2 selected')) })

    expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error', message: 'Could not stage b.ts: index.lock exists' }))
    expect(screen.getByRole('checkbox', { name: 'Select b.ts' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('checkbox', { name: 'Select a.ts' }).getAttribute('aria-checked')).toBe('false')
  })
})
