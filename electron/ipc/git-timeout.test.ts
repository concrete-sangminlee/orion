import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GIT_DIFF_TOO_LARGE } from '../../shared/git-diff'
import type { GitStatusResult } from '../../shared/ipc-contract'

const handlers = new Map<string, (...args: unknown[]) => unknown>()

interface ExecCall {
  args: string[]
  options: { timeout?: number; maxBuffer?: number; env?: NodeJS.ProcessEnv }
}

const exec = vi.hoisted(() => ({
  calls: [] as ExecCall[],
  /** What the next git invocation does; resolves with stdout or rejects. */
  next: (_call: ExecCall): Promise<{ stdout: string; stderr: string }> => Promise.resolve({ stdout: '', stderr: '' }),
}))

vi.mock('child_process', async () => {
  const { promisify: p } = await import('node:util')
  const execFile = (() => {
    throw new Error('callback form is not used')
  }) as unknown as typeof import('child_process').execFile
  Object.assign(execFile, {
    [p.custom]: (_file: string, args: string[], options: { timeout?: number }) => {
      const call = { args, options }
      exec.calls.push(call)
      return Object.assign(exec.next(call), { child: { stdin: null } })
    },
  })
  return { execFile }
})
vi.mock('./typed-ipc', () => ({
  handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler),
}))
vi.mock('./git-cwd-guard', () => ({
  resolveGitCwd: async (cwd: string) => cwd,
  resolveGitInternalPath: async () => '/nonexistent',
}))

const { registerGitHandlers, MUTATION_TIMEOUT_MS } = await import('./git')
registerGitHandlers()

const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, '/repo', ...args)

/** The error execFile produces when it kills git at the timeout. */
function killedByTimeout(): Error {
  return Object.assign(new Error('Command failed: git commit -m msg\nhusky > lint-staged running...'), {
    killed: true,
    signal: 'SIGTERM',
    code: null,
    stdout: '',
    stderr: 'husky > lint-staged running...',
  })
}

beforeEach(() => {
  exec.calls.length = 0
  exec.next = () => Promise.resolve({ stdout: '', stderr: '' })
})

describe('git timeouts', () => {
  it.each([
    ['git:commit', ['msg']],
    ['git:checkout', ['feature']],
    ['git:merge', ['feature']],
    ['git:stash', []],
    ['git:stage-all', []],
    ['git:cherry-pick', ['abc1234']],
  ])('gives the local mutation %s the long timeout, not the query one', async (channel, args) => {
    // git:merge looks its branch up first.
    if (channel === 'git:merge') exec.next = () => Promise.resolve({ stdout: 'abc1234', stderr: '' })
    await invoke(channel, ...args)
    expect(exec.calls.at(-1)!.options.timeout).toBe(MUTATION_TIMEOUT_MS)
    expect(MUTATION_TIMEOUT_MS).toBeGreaterThanOrEqual(5 * 60_000)
  })

  it.each([
    ['git:commit-amend', []],
    ['git:revert', ['abc1234']],
    ['git:reset', ['hard', 'HEAD']],
  ])('gives %s the mutation timeout too', async (channel, args) => {
    await invoke(channel, ...args)
    expect(exec.calls.at(-1)!.options.timeout).toBe(MUTATION_TIMEOUT_MS)
  })

  it('keeps the short timeout for read-only queries', async () => {
    await invoke('git:log', 5)
    expect(exec.calls.at(-1)!.options.timeout).toBe(10_000)
  })

  it('says the command timed out instead of showing the partial hook output', async () => {
    exec.next = () => Promise.reject(killedByTimeout())
    await expect(invoke('git:commit', 'msg')).rejects.toThrow(`git commit timed out after ${MUTATION_TIMEOUT_MS / 1000} s`)
  })

  it('still reports git\'s own message for ordinary failures', async () => {
    exec.next = () =>
      Promise.reject(Object.assign(new Error('Command failed'), { code: 1, stdout: '', stderr: 'error: pathspec did not match' }))
    await expect(invoke('git:checkout', 'nope')).rejects.toThrow('error: pathspec did not match')
  })
})

describe('git without a terminal', () => {
  it('never lets git prompt on a terminal', async () => {
    await invoke('git:status')
    expect(exec.calls.at(-1)!.options.env?.GIT_TERMINAL_PROMPT).toBe('0')
  })

  it.each([['git:push'], ['git:pull'], ['git:fetch']])('%s runs ssh in batch mode with the long timeout', async (channel) => {
    const saved = { ssh: process.env.GIT_SSH_COMMAND, legacy: process.env.GIT_SSH }
    delete process.env.GIT_SSH_COMMAND
    delete process.env.GIT_SSH
    try {
      await invoke(channel)
      const last = exec.calls.at(-1)!
      expect(last.options.env?.GIT_SSH_COMMAND).toBe('ssh -o BatchMode=yes')
      expect(last.options.timeout).toBe(MUTATION_TIMEOUT_MS)
    } finally {
      if (saved.ssh !== undefined) process.env.GIT_SSH_COMMAND = saved.ssh
      if (saved.legacy !== undefined) process.env.GIT_SSH = saved.legacy
    }
  })

  it('keeps an ssh command the user configured', async () => {
    exec.next = (call) => Promise.resolve({ stdout: call.args.includes('core.sshCommand') ? 'ssh -i ~/.ssh/work' : '', stderr: '' })
    await invoke('git:fetch')
    expect(exec.calls.at(-1)!.options.env?.GIT_SSH_COMMAND).toBeUndefined()
  })
})

describe('large output', () => {
  const MB = 1024 * 1024

  /** git answers `subcommand` with `size` bytes of output (`text` when they fit), and `other` to the rest. */
  function answerWith(subcommand: string, size: number, text: string, other: (args: string[]) => string = () => '') {
    exec.next = ({ args, options }) => {
      if (!args.includes(subcommand)) return Promise.resolve({ stdout: other(args), stderr: '' })
      if (size <= options.maxBuffer!) return Promise.resolve({ stdout: text, stderr: '' })
      return Promise.reject(Object.assign(new RangeError('stdout maxBuffer length exceeded'), {
        code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', stdout: text, stderr: '',
      }))
    }
  }
  const onMain = (args: string[]) => (args.includes('--show-current') ? 'main' : args.includes('--is-inside-work-tree') ? 'true' : '')

  it('lists the changes of a status over 5 MB', async () => {
    answerWith('status', 30 * MB, ' M a.ts\0', onMain)
    const status = (await invoke('git:status')) as GitStatusResult
    expect(status.unstaged.map((f) => f.path)).toEqual(['a.ts'])
  })

  it('rejects when the status fails, instead of reporting a clean repository', async () => {
    answerWith('status', Infinity, '', onMain)
    await expect(invoke('git:status')).rejects.toThrow('maxBuffer')
    // On a detached HEAD there is no branch to tell the repository by.
    answerWith('status', Infinity, '', (args) => (args.includes('--is-inside-work-tree') ? 'true' : ''))
    await expect(invoke('git:status')).rejects.toThrow('maxBuffer')
  })

  it('stages all with a status over 5 MB', async () => {
    answerWith('status', 30 * MB, ' M a.ts\0', onMain)
    expect(await invoke('git:stage-all')).toBe(true)
  })

  it('returns a diff of 12 MB, and says so when one is too large to show', async () => {
    answerWith('diff', 12 * MB, 'the diff')
    expect(await invoke('git:diff', 'data.json')).toBe('the diff')
    answerWith('diff', 1000 * MB, 'cut')
    expect(await invoke('git:diff', 'data.json')).toBe(GIT_DIFF_TOO_LARGE)
    expect(await invoke('git:diff')).toBe(GIT_DIFF_TOO_LARGE)
  })

  it('says so for an untracked file whose diff is too large', async () => {
    answerWith('--no-index', 1000 * MB, 'cut', (args) => (args.includes('ls-files') ? 'new.json\0' : ''))
    expect(await invoke('git:diff', 'new.json')).toBe(GIT_DIFF_TOO_LARGE)
  })

  it('still returns an empty diff for other failures', async () => {
    exec.next = () => Promise.reject(Object.assign(new Error('Command failed'), { code: 128, stdout: '', stderr: 'fatal' }))
    expect(await invoke('git:diff', 'a.ts')).toBe('')
  })
})
