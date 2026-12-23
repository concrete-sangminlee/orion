import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitBranch, GitStatusResult } from '../../shared/ipc-contract'

const handlers = new Map<string, (...args: unknown[]) => unknown>()

vi.mock('./typed-ipc', () => ({
  handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler),
}))

const { registerGitHandlers } = await import('./git')
const { setProjectPath } = await import('../workspace/project-path')

function hasGit(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

let root: string
let work: string
let remote: string

const savedEnv = { ...process.env }

function git(args: string[], cwd = work): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()
}

function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  return handlers.get(channel)!({}, work, ...args) as Promise<T>
}

describe.runIf(hasGit())('git IPC handlers against a real repository', () => {
  beforeAll(() => {
    // The handlers spawn git with process.env: give commits an identity and
    // keep the developer's own config out of the way.
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orion-git-handlers-')))
    // An empty file, not os.devNull: git on Windows cannot open '\\.\nul' as
    // a config file and fails every command.
    const emptyConfig = path.join(root, 'gitconfig')
    fs.writeFileSync(emptyConfig, '')
    Object.assign(process.env, {
      GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com',
      GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com',
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: emptyConfig, GIT_TERMINAL_PROMPT: '0',
    })
    remote = path.join(root, 'remote.git')
    work = path.join(root, 'work')
    git(['init', '-q', '--bare', remote], root)
    git(['init', '-q', '-b', 'main', work], root)
    fs.writeFileSync(path.join(work, 'a.txt'), 'one\n')
    git(['add', 'a.txt'])
    git(['commit', '-q', '-m', 'init'])
    // Deliberately not called "origin": nothing may assume that name.
    git(['remote', 'add', 'upstream', remote])
    git(['push', '-q', '-u', 'upstream', 'main'])
    git(['remote', 'set-head', 'upstream', 'main'])
    git(['push', '-q', 'upstream', 'main:feature'])
    git(['fetch', '-q', 'upstream'])
    setProjectPath(work)
    registerGitHandlers()
  })

  afterAll(() => {
    process.env = savedEnv
    fs.rmSync(root, { recursive: true, force: true })
  })

  beforeEach(() => {
    git(['checkout', '-q', 'main'])
    git(['reset', '-q', '--hard'])
    git(['clean', '-qfd'])
  })

  describe('a change with a diff over 5 MB', () => {
    it('is shown and marked in the gutter, tracked or not', async () => {
      const text = (word: string) => `${`${word} ${'x'.repeat(98)}\n`.repeat(40_000)}`
      fs.writeFileSync(path.join(work, 'data.json'), text('old'))
      git(['add', 'data.json'])
      git(['commit', '-q', '-m', 'data'])
      try {
        fs.writeFileSync(path.join(work, 'data.json'), text('new'))
        fs.writeFileSync(path.join(work, 'fresh.json'), text('one') + text('two'))
        expect((await call<string>('git:diff', 'data.json')).length).toBeGreaterThan(8_000_000)
        expect((await call<string>('git:diff', 'fresh.json')).length).toBeGreaterThan(8_000_000)
        const hunk = { type: 'modified', startLine: 1, count: 40_000 }
        expect(await call('git:diff-file', 'data.json')).toEqual([hunk])
        expect(await call('git:file-diff', 'data.json')).toEqual([hunk])
      } finally {
        git(['reset', '-q', '--hard', 'HEAD~1'])
      }
    }, 30_000)
  })

  describe('git:status', () => {
    it('rejects when git cannot read the repository, instead of reporting no changes', async () => {
      const index = path.join(work, '.git', 'index')
      const intact = fs.readFileSync(index)
      fs.writeFileSync(index, 'not an index')
      try {
        await expect(call('git:status')).rejects.toThrow('index')
      } finally {
        fs.writeFileSync(index, intact)
      }
    })

    it('says a plain folder is no repository, and keeps the branch of a bare one', async () => {
      const plain = path.join(root, 'plain')
      fs.mkdirSync(plain)
      const statusIn = async (dir: string) => {
        setProjectPath(dir)
        return (await handlers.get('git:status')!({}, dir)) as GitStatusResult
      }
      try {
        expect(await statusIn(plain)).toMatchObject({ isRepo: false, branch: '', files: [] })
        const bare = await statusIn(remote)
        expect(bare).toMatchObject({ isRepo: true, files: [] })
        expect(bare.branch).not.toBe('')
      } finally {
        setProjectPath(work)
      }
    })

    it('reports the branch and its upstream', async () => {
      const status = await call<GitStatusResult>('git:status')
      expect(status).toMatchObject({ isRepo: true, branch: 'main', detached: false, head: '', upstream: 'upstream/main' })
    })

    it('reports a detached HEAD instead of calling it main', async () => {
      git(['checkout', '-q', '--detach'])
      const status = await call<GitStatusResult>('git:status')
      expect(status).toMatchObject({ isRepo: true, branch: 'HEAD', detached: true, upstream: '' })
      expect(status.head).toBe(git(['rev-parse', '--short', 'HEAD']))
    })

    it('reports no upstream for a branch that was never pushed', async () => {
      git(['checkout', '-q', '-b', 'local-only'])
      try {
        expect(await call<GitStatusResult>('git:status')).toMatchObject({ branch: 'local-only', upstream: '', ahead: 0, behind: 0 })
      } finally {
        git(['checkout', '-q', 'main'])
        git(['branch', '-q', '-D', 'local-only'])
      }
    })
  })

  describe('git:branches', () => {
    it('marks remote-tracking refs and leaves out symbolic refs and the detached entry', async () => {
      git(['checkout', '-q', '--detach'])
      const branches = await call<GitBranch[]>('git:branches')
      expect(branches).toEqual([
        { name: 'main', current: false },
        { name: 'upstream/feature', current: false, remote: 'upstream' },
        { name: 'upstream/main', current: false, remote: 'upstream' },
      ])
    })

    it('marks the current local branch', async () => {
      const branches = await call<GitBranch[]>('git:branches')
      expect(branches.find((b) => b.name === 'main')).toEqual({ name: 'main', current: true })
    })

    it('creates a local branch tracking the remote ref the picker names, even when several remotes have it', async () => {
      const fork = path.join(root, 'fork.git')
      git(['init', '-q', '--bare', fork], root)
      git(['remote', 'add', 'fork', fork])
      try {
        git(['push', '-q', 'fork', 'main:feature'])
        git(['fetch', '-q', 'fork'])
        // Git's by-name guess cannot choose between upstream/feature and fork/feature.
        await expect(call('git:checkout', 'feature')).rejects.toThrow(/matched multiple/)

        await call('git:checkout', 'feature', 'fork/feature')
        const status = await call<GitStatusResult>('git:status')
        expect(status).toMatchObject({ branch: 'feature', detached: false, upstream: 'fork/feature' })
      } finally {
        git(['checkout', '-q', 'main'])
        try {
          git(['branch', '-q', '-D', 'feature'])
        } catch {
          // never created
        }
        git(['remote', 'remove', 'fork'])
        fs.rmSync(fork, { recursive: true, force: true })
      }
    })

    it('rejects an option-like remote ref to track', async () => {
      await expect(call('git:checkout', 'feature', '--upload-pack=touch x')).rejects.toThrow(/Invalid remote branch/)
    })
  })

  describe('git:diff', () => {
    it('returns the staged diff with staged=true and the unstaged one without', async () => {
      fs.writeFileSync(path.join(work, 'a.txt'), 'two\n')
      git(['add', 'a.txt'])
      fs.writeFileSync(path.join(work, 'a.txt'), 'three\n')
      const staged = await call<string>('git:diff', 'a.txt', true)
      const unstaged = await call<string>('git:diff', 'a.txt')
      expect(staged).toContain('-one')
      expect(staged).toContain('+two')
      expect(unstaged).toContain('-two')
      expect(unstaged).toContain('+three')
    })

    it('shows a fully staged new file only in the staged diff', async () => {
      fs.writeFileSync(path.join(work, 'new.txt'), 'hello\n')
      git(['add', 'new.txt'])
      expect(await call<string>('git:diff', 'new.txt', true)).toContain('+hello')
      expect(await call<string>('git:diff', 'new.txt')).toBe('')
    })

    it('shows an untracked file as added', async () => {
      fs.writeFileSync(path.join(work, 'u.txt'), 'brand new\n')
      const diff = await call<string>('git:diff', 'u.txt')
      expect(diff).toContain('new file mode')
      expect(diff).toContain('+brand new')
    })

    it('shows every file of an untracked folder', async () => {
      fs.mkdirSync(path.join(work, 'dir', 'sub'), { recursive: true })
      fs.writeFileSync(path.join(work, 'dir', 'x.txt'), 'x\n')
      fs.writeFileSync(path.join(work, 'dir', 'sub', 'y.txt'), 'y\n')
      const diff = await call<string>('git:diff', 'dir/')
      expect(diff).toContain('+++ b/dir/x.txt')
      expect(diff).toContain('+++ b/dir/sub/y.txt')
    })

    it('rejects a non-string path', async () => {
      await expect(call('git:diff', ['a.txt'])).rejects.toThrow(/Invalid path/)
    })
  })

  describe('ext:: transport', () => {
    it("refuses to store an ext:: command or an option as a branch's remote", async () => {
      for (const value of ['ext::sh -c touch% /tmp/orion-pwned', '--upload-pack=touch /tmp/orion-pwned']) {
        await expect(call('git:config-set', 'branch.main.remote', value, 'local')).resolves.toMatchObject({ success: false })
      }
      expect(git(['config', '--local', 'branch.main.remote'])).toBe('upstream')
      await expect(call('git:config-set', 'branch.main.remote', 'upstream', 'local')).resolves.toEqual({ success: true })
    })

    it('never runs an ext:: remote, even where git config allows the ext transport', async () => {
      // Configured outside the app. Git refuses ext:: by default, but a config
      // file can turn it on; the app's command-line override wins.
      const marker = path.join(root, 'ext-ran')
      git(['config', 'protocol.ext.allow', 'always'])
      git(['config', 'remote.evil.url', `ext::sh -c touch% ${marker.split(path.sep).join('/')}`])
      git(['config', 'branch.main.remote', 'evil'])
      try {
        await expect(call('git:pull')).rejects.toThrow(/transport 'ext' not allowed/)
        await expect(call('git:fetch')).rejects.toThrow()
        expect(fs.existsSync(marker)).toBe(false)
      } finally {
        git(['config', 'branch.main.remote', 'upstream'])
        git(['remote', 'remove', 'evil'])
        git(['config', '--unset', 'protocol.ext.allow'])
      }
    })
  })

  describe('git:push / git:pull', () => {
    it('publishes a new branch with setUpstream so later pushes and pulls work without arguments', async () => {
      git(['checkout', '-q', '-b', 'topic'])
      try {
        fs.writeFileSync(path.join(work, 'a.txt'), 'topic\n')
        git(['commit', '-q', '-am', 'topic'])

        // Without an upstream, a plain push fails the way the panel used to.
        await expect(call('git:push')).rejects.toThrow(/no upstream branch/)

        await call('git:push', 'upstream', 'topic', false, true)
        expect(git(['rev-parse', '--abbrev-ref', 'topic@{upstream}'])).toBe('upstream/topic')
        expect(git(['rev-parse', 'refs/heads/topic'], remote)).toBe(git(['rev-parse', 'HEAD']))

        fs.writeFileSync(path.join(work, 'a.txt'), 'topic 2\n')
        git(['commit', '-q', '-am', 'topic 2'])
        await call('git:push')
        expect(git(['rev-parse', 'refs/heads/topic'], remote)).toBe(git(['rev-parse', 'HEAD']))

        await expect(call('git:pull')).resolves.toBeDefined()
      } finally {
        git(['checkout', '-q', '-f', 'main'])
        git(['branch', '-q', '-D', 'topic'])
        try {
          git(['push', '-q', 'upstream', '--delete', 'topic'])
        } catch {
          // never published
        }
        git(['fetch', '-q', '--prune', 'upstream'])
      }
    })
  })

  it('marks changed lines in the numbering of the file on screen, staged or not', async () => {
    fs.writeFileSync(path.join(work, 'g.txt'), 'l1\nl2\nl3\nl4\n')
    git(['add', 'g.txt'])
    git(['commit', '-q', '-m', 'g'])
    fs.writeFileSync(path.join(work, 'g.txt'), 'l1\nl2\nL3\nl4\n')
    git(['add', 'g.txt'])
    // Two unstaged lines on top push the staged change on line 3 to line 5.
    fs.writeFileSync(path.join(work, 'g.txt'), 'new1\nnew2\nl1\nl2\nL3\nl4\n')
    const hunks = await call<{ type: string; startLine: number; count: number }[]>('git:diff-file', 'g.txt')
    expect(hunks).toEqual([
      { type: 'added', startLine: 1, count: 2 },
      { type: 'modified', startLine: 5, count: 1 },
    ])
  })

  it('unstages everything and marks new files in a repository with no commits yet', async () => {
    const fresh = path.join(root, 'fresh')
    git(['init', '-q', '-b', 'main', fresh], root)
    fs.writeFileSync(path.join(fresh, 'n.txt'), 'a\nb\n')
    git(['add', '-A'], fresh)
    setProjectPath(fresh)
    try {
      const inFresh = <T>(channel: string, ...args: unknown[]) => handlers.get(channel)!({}, fresh, ...args) as Promise<T>
      await expect(inFresh('git:diff-file', 'n.txt')).resolves.toEqual([{ type: 'added', startLine: 1, count: 2 }])
      await expect(inFresh('git:unstage-all')).resolves.toBe(true)
      expect(git(['status', '--porcelain'], fresh)).toBe('?? n.txt')
    } finally {
      setProjectPath(work)
    }
  })

  describe('file paths', () => {
    const write = (rel: string, content: string) => fs.writeFileSync(path.join(work, rel), content)
    const read = (rel: string) => fs.readFileSync(path.join(work, rel), 'utf8')

    it('discards and stages only the named file when its name looks like a glob', async () => {
      write('i.tsx', 'i\n')
      git(['add', 'i.tsx'])
      git(['commit', '-q', '-m', 'i'])
      write('i.tsx', 'edited\n')
      write('[id].tsx', 'page\n')
      write('d.tsx', 'untracked\n')
      await call('git:stage', '[id].tsx')
      expect(git(['diff', '--cached', '--name-only'])).toBe('[id].tsx')
      await call('git:unstage', '[id].tsx')
      await call('git:discard', '[id].tsx')
      expect(fs.existsSync(path.join(work, '[id].tsx'))).toBe(false)
      expect(read('i.tsx')).toBe('edited\n')
      expect(read('d.tsx')).toBe('untracked\n')
    })

    it('works from a workspace folder inside the repository', async () => {
      fs.mkdirSync(path.join(work, 'pkg'), { recursive: true })
      write('pkg/p.txt', 'p\n')
      git(['add', 'pkg/p.txt'])
      git(['commit', '-q', '-m', 'pkg'])
      write('pkg/p.txt', 'changed\n')
      write('a.txt', 'outside\n')
      const sub = path.join(work, 'pkg')
      const inSub = <T>(channel: string, ...args: unknown[]) => handlers.get(channel)!({}, sub, ...args) as Promise<T>
      const status = await inSub<GitStatusResult>('git:status')
      expect(status.unstaged.map((f) => f.path).sort()).toEqual(['../a.txt', 'p.txt'])
      await expect(inSub<string>('git:diff', 'p.txt')).resolves.toContain('+changed')
      await inSub('git:stage', 'p.txt')
      expect(git(['diff', '--cached', '--name-only'])).toBe('pkg/p.txt')
      await inSub('git:unstage', 'p.txt')
      await inSub('git:discard', '../a.txt')
      expect(read('a.txt')).toBe('one\n')
      expect(git(['status', '--porcelain'])).toBe('M pkg/p.txt')
    })

    it('says so instead of reporting success when an untracked folder is a separate repository', async () => {
      const nested = path.join(work, 'nested')
      git(['init', '-q', nested], root)
      fs.writeFileSync(path.join(nested, 'n.txt'), 'n\n')
      try {
        await expect(call('git:discard', 'nested/')).rejects.toThrow(/separate git repository/)
        expect(fs.existsSync(path.join(nested, 'n.txt'))).toBe(true)
      } finally {
        fs.rmSync(nested, { recursive: true, force: true })
      }
    })

    it('unstages both sides of a staged rename', async () => {
      git(['mv', 'a.txt', 'b.txt'])
      const status = await call<GitStatusResult>('git:status')
      const renamed = status.staged.find((f) => f.state === 'renamed')!
      expect(renamed).toEqual({ path: 'b.txt', state: 'renamed', origPath: 'a.txt' })
      await call('git:unstage', renamed.path, renamed.origPath)
      expect(git(['diff', '--cached', '--name-only'])).toBe('')
    })

    it('lists conflicts by their real names', async () => {
      git(['checkout', '-q', '-b', 'side'])
      write('é.txt', 'side\n')
      git(['add', 'é.txt'])
      git(['commit', '-q', '-m', 'side'])
      git(['checkout', '-q', 'main'])
      write('é.txt', 'main\n')
      git(['add', 'é.txt'])
      git(['commit', '-q', '-m', 'main'])
      try {
        expect(() => git(['merge', '-q', 'side'])).toThrow()
        await expect(call<string[]>('git:conflict-files')).resolves.toEqual(['é.txt'])
        const status = await call<GitStatusResult>('git:status')
        expect(status.conflicted.map((f) => f.path)).toEqual(['é.txt'])
        expect(status.staged).toEqual([])
      } finally {
        git(['merge', '--abort'])
        git(['reset', '-q', '--hard', 'HEAD~1'])
        git(['branch', '-q', '-D', 'side'])
      }
    })

    it('counts every changed line of a commit, however long the path', async () => {
      const deep = 'pkg/' + 'very-long-directory-name/'.repeat(4) + 'file.txt'
      fs.mkdirSync(path.dirname(path.join(work, deep)), { recursive: true })
      write(deep, Array.from({ length: 500 }, (_, i) => `line ${i}`).join('\n') + '\n')
      git(['add', '-A'])
      git(['commit', '-q', '-m', 'big'])
      try {
        const show = await call<{ filesChanged: { file: string; insertions: number | null; deletions: number | null }[]; summary: string }>('git:show', git(['rev-parse', 'HEAD']))
        expect(show.filesChanged).toEqual([expect.objectContaining({ file: deep, insertions: 500, deletions: 0 })])
        expect(show.summary).toContain('1 file changed, 500 insertions(+)')
      } finally {
        git(['reset', '-q', '--hard', 'HEAD~1'])
      }
    })
  })
})
