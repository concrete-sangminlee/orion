/**
 * Git commands in the states a repository gets into (a stopped cherry-pick,
 * conflicts, a tag named like a branch, a shifted stash list), each against a
 * repository of its own.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitDiffHunk, GitRemote, GitStashEntry } from '../../shared/ipc-contract'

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
let count = 0
const savedEnv = { ...process.env }

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: work, encoding: 'utf8', stdio: 'pipe' }).trim()
}
const call = <T>(channel: string, ...args: unknown[]) => handlers.get(channel)!({}, work, ...args) as Promise<T>
const at = (rel: string) => path.join(work, rel)
const write = (rel: string, content: string) => {
  fs.mkdirSync(path.dirname(at(rel)), { recursive: true })
  fs.writeFileSync(at(rel), content)
}
const read = (rel: string) => fs.readFileSync(at(rel), 'utf8')
function commit(rel: string, content: string, message: string, ...args: string[]): string {
  write(rel, content)
  git('add', rel)
  git('commit', '-q', '-m', message, ...args)
  return git('rev-parse', 'HEAD')
}

describe.runIf(hasGit())('git handlers in unusual repository states', () => {
  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orion-git-state-')))
    const config = path.join(root, 'gitconfig')
    fs.writeFileSync(config, '[user]\n\tname = Me\n\temail = me@example.com\n[core]\n\tautocrlf = false\n')
    for (const key of Object.keys(process.env)) if (/^GIT_(AUTHOR|COMMITTER)_/.test(key)) delete process.env[key]
    Object.assign(process.env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: config, GIT_TERMINAL_PROMPT: '0' })
    registerGitHandlers()
  })

  afterAll(() => {
    process.env = savedEnv
    fs.rmSync(root, { recursive: true, force: true })
  })

  beforeEach(() => {
    work = path.join(root, `repo${++count}`)
    fs.mkdirSync(work)
    git('init', '-q', '-b', 'main')
    commit('f.txt', 'one\n', 'init')
    setProjectPath(work)
  })

  /** A commit by Alice on another branch that sets f.txt to "two"; main is checked out again. */
  function aliceCommit(): string {
    git('checkout', '-q', '-b', 'alice')
    const hash = commit('f.txt', 'two\n', 'by alice', '--author=Alice <alice@example.com>', '--date=2020-01-01T00:00:00Z')
    git('checkout', '-q', 'main')
    return hash
  }

  describe('git:cherry-pick', () => {
    const lastAuthor = () => git('log', '-1', '--format=%an')
    const picking = async () => (await call<{ picking: string | null }>('git:merge-status')).picking

    it('ends a pick the branch already has, so the next commit is the user\'s own', async () => {
      const hash = aliceCommit()
      commit('g.txt', 'g\n', 'g')
      commit('f.txt', 'two\n', 'same change')
      write('g.txt', 'unstaged work\n')
      write('new.txt', 'untracked work\n')
      const before = git('status', '--porcelain')

      expect(await call('git:cherry-pick', hash)).toEqual({ applied: false })
      expect(await picking()).toBeNull()
      expect(git('status', '--porcelain')).toBe(before)
      expect(read('g.txt')).toBe('unstaged work\n')

      git('add', '-A')
      await call('git:commit', 'my own work')
      expect(lastAuthor()).toBe('Me')
    })

    it('leaves a conflicting pick in progress, and Continue commits it as its author\'s', async () => {
      const hash = aliceCommit()
      commit('f.txt', 'three\n', 'mine')
      await expect(call('git:cherry-pick', hash)).rejects.toThrow()
      expect(await picking()).toBe('cherry-pick')
      await expect(call('git:pick-continue', 'cherry-pick')).rejects.toThrow()

      write('f.txt', 'both\n')
      await call('git:stage-all')
      expect(await call('git:pick-continue', 'cherry-pick')).toEqual({ committed: true })
      expect(await picking()).toBeNull()
      expect(git('log', '-1', '--format=%an %s')).toBe('Alice by alice')
    })

    it('ends a pick resolved back to the current version, keeping unstaged work', async () => {
      const hash = aliceCommit()
      commit('g.txt', 'g\n', 'g')
      const head = commit('f.txt', 'three\n', 'mine')
      await expect(call('git:cherry-pick', hash)).rejects.toThrow()
      write('f.txt', 'three\n')
      git('add', 'f.txt')
      write('g.txt', 'unstaged work\n')

      expect(await call('git:pick-continue', 'cherry-pick')).toEqual({ committed: false })
      expect(await picking()).toBeNull()
      expect(git('rev-parse', 'HEAD')).toBe(head)
      expect(read('g.txt')).toBe('unstaged work\n')
    })

    it('does not end a pick the user already has in progress', async () => {
      const hash = aliceCommit()
      commit('f.txt', 'three\n', 'mine')
      await expect(call('git:cherry-pick', hash)).rejects.toThrow()
      write('f.txt', 'three\n')
      git('add', 'f.txt')
      await call('git:cherry-pick', hash).catch(() => {})
      expect(await picking()).toBe('cherry-pick')
    })

    it('aborts a stopped revert', async () => {
      const hash = commit('f.txt', 'two\n', 'two')
      const head = commit('f.txt', 'three\n', 'three')
      expect(await call('git:revert', hash)).toMatchObject({ success: false })
      expect(await picking()).toBe('revert')
      await call('git:pick-abort', 'revert')
      expect(await picking()).toBeNull()
      expect(git('rev-parse', 'HEAD')).toBe(head)
      expect(read('f.txt')).toBe('three\n')
    })

    it('accepts no other operation name', async () => {
      await expect(call('git:pick-abort', 'rebase')).rejects.toThrow('Invalid operation')
    })
  })

  it('Stage All refuses while a conflicted file has markers, and stages it once resolved', async () => {
    aliceCommit()
    commit('f.txt', 'three\n', 'mine')
    expect(() => git('merge', '-q', 'alice')).toThrow()
    write('other.txt', 'x\n')
    await expect(call('git:stage-all')).rejects.toThrow(/f\.txt/)
    expect(git('diff', '--name-only', '--diff-filter=U')).toBe('f.txt')
    expect(git('status', '--porcelain', 'other.txt')).toBe('?? other.txt')

    write('f.txt', 'both\n')
    await call('git:stage-all')
    expect(git('ls-files', '-u')).toBe('')
  })

  it('Stage All accepts a conflict resolved by deleting the file', async () => {
    aliceCommit()
    commit('f.txt', 'three\n', 'mine')
    expect(() => git('merge', '-q', 'alice')).toThrow()
    fs.rmSync(at('f.txt'))
    await call('git:stage-all')
    expect(git('ls-files')).toBe('')
  })

  it('merges the branch, not the tag of the same name, with git\'s usual message', async () => {
    git('checkout', '-q', '-b', 'v1')
    commit('a.txt', 'a\n', 'first on v1')
    git('tag', 'v1')
    const tip = commit('b.txt', 'b\n', 'second on v1')
    git('update-ref', 'refs/remotes/origin/v2', tip)
    git('checkout', '-q', '-b', 'dev', 'main')
    commit('c.txt', 'c\n', 'on dev')
    const dev = git('rev-parse', 'HEAD')

    await call('git:merge', 'refs/heads/v1')
    expect(git('rev-parse', 'HEAD^2')).toBe(tip)
    expect(git('log', '-1', '--format=%s')).toBe("Merge branch 'v1' into dev")

    git('reset', '-q', '--hard', dev)
    await call('git:merge', 'refs/remotes/origin/v2')
    expect(git('log', '-1', '--format=%s')).toBe("Merge remote-tracking branch 'origin/v2' into dev")
    await expect(call('git:merge', 'refs/heads/none')).rejects.toThrow('Branch not found: none')
  })

  describe('git:discard', () => {
    it('reports success for an untracked folder of which only ignored files remain', async () => {
      commit('.gitignore', '*.log\n', 'ignore')
      write('new/a/x.txt', 'x\n')
      write('new/keep.log', 'ignored\n')
      await expect(call('git:discard', 'new/')).resolves.toBe(true)
      expect(fs.existsSync(at('new/a/x.txt'))).toBe(false)
      expect(fs.existsSync(at('new/keep.log'))).toBe(true)
    })

    it('names a repository nested deeper in the folder', async () => {
      write('new/x.txt', 'x\n')
      git('init', '-q', at('new/inner'))
      await expect(call('git:discard', 'new/')).rejects.toThrow('new/inner/ is a separate git repository')
    })

    it('says that it cannot discard changes inside a submodule', async () => {
      git('init', '-q', at('sub'))
      git('-C', at('sub'), 'commit', '-q', '--allow-empty', '-m', 'sub')
      git('update-index', '--add', '--cacheinfo', `160000,${git('-C', at('sub'), 'rev-parse', 'HEAD')},sub`)
      git('commit', '-q', '-m', 'add sub')
      git('-C', at('sub'), 'commit', '-q', '--allow-empty', '-m', 'moved')
      expect(git('status', '--porcelain')).toBe('M sub')
      await expect(call('git:discard', 'sub')).rejects.toThrow('sub is a submodule')
    })
  })

  it('reads its own diffs whatever diff tool and colours the user configured', async () => {
    write('f.txt', 'one\nadded\n')
    write('u.txt', 'untracked\n')
    git('config', 'diff.external', 'echo')
    git('config', 'color.ui', 'always')
    git('config', 'diff.noprefix', 'true')
    expect(await call<GitDiffHunk[]>('git:diff-file', 'f.txt')).toEqual([{ type: 'added', startLine: 2, count: 1 }])
    expect(await call<GitDiffHunk[]>('git:file-diff', 'f.txt')).toHaveLength(1)
    expect(await call<string>('git:diff', 'f.txt')).toMatch(/^\+\+\+ b\/f\.txt\n@@ .*\n one\n\+added$/m)
    expect(await call<string>('git:diff', 'u.txt')).toContain('\n+untracked')
  })

  it('refuses a stash action when its index names another stash by now', async () => {
    write('f.txt', 'first\n')
    git('stash', 'push', '-q', '-m', 'first')
    const [listed] = await call<GitStashEntry[]>('git:stash-list')
    write('f.txt', 'second\n')
    git('stash', 'push', '-q', '-m', 'second')

    await expect(call('git:stash-drop', 0, listed.hash)).rejects.toThrow('stash list has changed')
    await expect(call('git:stash-pop', 0, listed.hash)).rejects.toThrow('stash list has changed')
    await expect(call('git:stash-apply', 0, { drop: true, hash: listed.hash })).rejects.toThrow('stash list has changed')
    expect(await call<GitStashEntry[]>('git:stash-list')).toHaveLength(2)

    await call('git:stash-apply', 1, { drop: true, hash: listed.hash })
    expect(read('f.txt')).toBe('first\n')
    expect((await call<GitStashEntry[]>('git:stash-list')).map((s) => s.message)).toEqual(['On main: second'])
  })

  it('lists remotes with spaces in their path, and partial-clone ones', async () => {
    git('remote', 'add', 'local', '/tmp/my repos/x')
    git('remote', 'add', 'partial', 'https://example.com/p.git')
    git('config', 'remote.partial.promisor', 'true')
    git('config', 'remote.partial.partialclonefilter', 'blob:none')
    expect(await call<GitRemote[]>('git:remotes')).toEqual([
      { name: 'local', fetchUrl: '/tmp/my repos/x', pushUrl: '/tmp/my repos/x' },
      { name: 'partial', fetchUrl: 'https://example.com/p.git', pushUrl: 'https://example.com/p.git' },
    ])
  })
})
