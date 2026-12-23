/**
 * Runs the built CLI (npm test builds it first) to check how words that are
 * not built-in commands are dispatched. A root-level .action() used to make
 * commander reject every such word with "too many arguments", so aliases
 * created with `orion alias set` and plugin commands never ran.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const CLI = path.resolve(__dirname, '../../dist-cli/index.mjs')
let home: string

function orion(...args: string[]) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    cwd: home,
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1', CI: '1', ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '' },
  })
  return { code: result.status, output: `${result.stdout}${result.stderr}` }
}

beforeAll(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'orion-cli-dispatch-'))
})

afterAll(() => {
  fs.rmSync(home, { recursive: true, force: true })
})

describe.runIf(fs.existsSync(CLI))('CLI command dispatch', () => {
  it('runs a user alias', () => {
    expect(orion('alias', 'set', 'ex', 'examples').code).toBe(0)
    const { code, output } = orion('ex')
    expect(output).not.toContain('too many arguments')
    expect(output).toContain('Alias: ex => examples')
    expect(code).toBe(0)
  })

  it('follows an alias that names another alias', () => {
    expect(orion('alias', 'set', 'ex3', 'examples').code).toBe(0)
    expect(orion('alias', 'set', 'ex4', 'ex3').code).toBe(0)
    const { code, output } = orion('ex4')
    expect(output).toContain('Alias: ex4 => ex3')
    expect(output).toContain('Alias: ex3 => examples')
    expect(output).not.toContain('too many arguments')
    expect(code).toBe(0)
  })

  it('stops an alias that refers back to itself instead of looping', () => {
    expect(orion('alias', 'set', 'loop', 'loop').code).toBe(0)
    const { code, output } = orion('loop')
    expect(output).toContain('refers back to itself')
    expect(code).toBe(1)
  })

  it('names the entry file as the CLI path, not the chunk that prints it', () => {
    const { output } = orion('info', '--json')
    expect(JSON.parse(output).cliPath).toBe(fs.realpathSync(CLI))
  })

  it('prints only JSON on stdout under --json, with the rest on stderr', () => {
    fs.writeFileSync(path.join(home, 'todo-sample.ts'), '// TODO: check the json output\n')
    const result = spawnSync(process.execPath, [CLI, '--json', 'todo'], {
      cwd: home,
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1', CI: '1' },
    })
    const lines = result.stdout.split('\n').filter((l) => l.trim())
    expect(lines.length).toBeGreaterThan(0)
    const docs = lines.map((l) => JSON.parse(l))
    expect(docs.some((d) => JSON.stringify(d).includes('check the json output'))).toBe(true)
    expect(result.stderr).toContain('TODO')
  })

  it('suggests the intended command for a typo and exits non-zero', () => {
    const { code, output } = orion('exampels')
    expect(output).not.toContain('too many arguments')
    expect(output).toContain('Unknown command: exampels')
    expect(output).toMatch(/Did you mean orion examples/)
    expect(code).toBe(1)
  })

  it('keeps global flags given before an alias', () => {
    expect(orion('alias', 'set', 'ex2', 'examples').code).toBe(0)
    const { code, output } = orion('--quiet', 'ex2')
    expect(output).not.toContain('too many arguments')
    expect(code).toBe(0)
  })

  it('records commands for orion history and orion metrics, with the exit code', () => {
    const { code } = orion('review', 'missing.ts')
    expect(code).toBe(1)
    const history = JSON.parse(fs.readFileSync(path.join(home, '.orion', 'command-history.json'), 'utf8'))
    const entries = Array.isArray(history) ? history : history.entries
    expect(entries.at(-1)).toMatchObject({ command: 'review', args: ['review', 'missing.ts'], exitCode: 1 })
    const metrics = JSON.parse(fs.readFileSync(path.join(home, '.orion', 'metrics.json'), 'utf8'))
    expect(metrics.commandsRun.review).toBe(1)
  })

  it('prints JSON for `orion info --json`', () => {
    const { code, output } = orion('info', '--json')
    expect(code).toBe(0)
    expect(JSON.parse(output)).toHaveProperty('orion')
  })

  it('still shows the quick reference for a bare `orion`', () => {
    const { code, output } = orion()
    expect(code).toBe(0)
    expect(output).toContain('Commands')
  })

  const home2 = (...parts: string[]) => path.join(home, '.orion', ...parts)
  const read = (...parts: string[]) => fs.readFileSync(home2(...parts), 'utf8')
  /** Like orion(), with stdout and stderr apart. */
  const split = (...args: string[]) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, ...args], {
      cwd: home, encoding: 'utf8', timeout: 30_000, input: '',
      env: { ...process.env, HOME: home, USERPROFILE: home, NO_COLOR: '1', CI: '1', ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '' },
    })
    return { code: status, stdout, stderr }
  }
  const json = (stdout: string) => stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line))

  it('keeps quoted words of an alias together, and its notice and child output off --json stdout', () => {
    expect(orion('alias', 'set', 'say', 'run "echo A B"').code).toBe(0)
    const { code, stdout, stderr } = split('--json', 'say')
    expect(code).toBe(0)
    expect(json(stdout)).toMatchObject([{ type: 'run_result', data: { command: 'echo A B', success: true } }])
    expect(stderr).toContain('Alias: say =>')
    expect(stderr).toContain('A B')
  })

  it('passes a plugin only the arguments after its name, and refuses it under --dry-run', () => {
    fs.writeFileSync(path.join(home, 'pl.cjs'),
      "module.exports = { name: 'pl', description: 'd', commands: [{ name: 'hi', description: 'd', action: (...a) => console.log('ARGS ' + JSON.stringify(a)) }] }")
    expect(orion('plugin', 'install', 'pl.cjs').code).toBe(0)
    expect(orion('--quiet', 'pl:hi', 'a', 'b').output).toContain('ARGS ["a","b"]')
    expect(orion('alias', 'set', 'plug', 'pl:hi x').code).toBe(0)
    expect(orion('--quiet', 'plug', 'y').output).toContain('ARGS ["x","y"]')
    const refused = orion('--dry-run', 'pl:hi')
    expect(refused.code).toBe(1)
    expect(refused.output).not.toContain('ARGS')
    expect(orion('pl:nope').code).toBe(1)
  })

  it('changes nothing under --dry-run', () => {
    const profile = (name: string) => JSON.stringify({ name, createdAt: '', updatedAt: '', config: { provider: 'ollama' } })
    fs.mkdirSync(home2('profiles'), { recursive: true })
    fs.writeFileSync(home2('profiles', 'dry.json'), profile('dry'))
    fs.mkdirSync(home2('sessions'), { recursive: true })
    fs.writeFileSync(home2('sessions', 'talk.json'), JSON.stringify({ name: 'talk', messages: [], createdAt: '', updatedAt: '' }))
    fs.writeFileSync(home2('costs.json'), JSON.stringify({ version: 1, budget: 5, entries: [{ estimatedCost: 1, timestamp: '2026-01-01T00:00:00Z', provider: 'openai', model: 'gpt-4o', command: 'ask', inputTokens: 1, outputTokens: 1 }] }))
    fs.writeFileSync(path.join(home, 'in-profile.json'), profile('imported'))
    fs.writeFileSync(path.join(home, 'in-config.json'), JSON.stringify({ version: '1.0', config: { provider: 'openai' }, aliases: { zz: 'todo' } }))
    fs.writeFileSync(path.join(home, 'keep.ts'), 'export {}\n')
    spawnSync('git', ['init', '-q'], { cwd: home })
    for (const setup of [
      ['alias', 'set', 'keep', 'examples'], ['snippet', 'save', 'keep', '--file', 'keep.ts'], ['context', 'add', 'keep.ts'],
      ['context', 'rules', 'add', '*.ts', '--rule', 'r'], ['hooks', 'install'],
    ]) expect(orion(...setup), setup.join(' ')).toMatchObject({ code: 0 })
    const rule = fs.readdirSync(path.join(home, '.orion', 'rules'))[0]

    // Everything but the records each command run adds to.
    const snapshot = () => {
      const files: Record<string, string> = {}
      const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const file = path.join(dir, entry.name)
          if (entry.isDirectory()) walk(file)
          else if (!['command-history.json', 'metrics.json'].includes(entry.name)) files[path.relative(home, file)] = fs.readFileSync(file, 'utf8')
        }
      }
      walk(home)
      return files
    }
    const before = snapshot()
    for (const args of [
      ['alias', 'set', 'new', 'todo'], ['alias', 'remove', 'keep'],
      ['snippet', 'save', 'other', '--file', 'keep.ts'], ['snippet', 'delete', 'keep'],
      ['context', 'add', 'pl.cjs'], ['context', 'remove', 'keep.ts'],
      ['context', 'rules', 'add', '*.js', '--rule', 'r'], ['context', 'rules', 'remove', rule],
      ['hooks', 'uninstall'], ['plugin', 'create', 'fresh'], ['plugin', 'remove', 'pl'], ['plugin', 'install', 'pl.cjs'],
      ['profile', 'use', 'dry'], ['profile', 'delete', 'dry'], ['profile', 'export', 'dry'], ['profile', 'import', 'in-profile.json'],
      ['session', 'delete', 'talk'], ['session', 'export', 'talk'],
      ['cost', '--reset'], ['cost', '--budget', '9'], ['config-export'], ['config-export', '--import', 'in-config.json'],
    ]) {
      const { code, output } = orion('--yes', '--dry-run', ...args)
      expect(output, args.join(' ')).toContain('Dry run: would')
      expect(code, args.join(' ')).toBe(0)
      expect(snapshot(), args.join(' ')).toEqual(before)
    }

    const entries = () => JSON.parse(read('command-history.json')).length
    const runs = () => Object.keys(JSON.parse(read('metrics.json')).commandsRun).length
    const [entriesBefore, runsBefore] = [entries(), runs()]
    orion('--dry-run', 'history', '--clear')
    orion('--yes', '--dry-run', 'metrics', '--reset')
    expect(entries()).toBeGreaterThan(entriesBefore)
    expect(runs()).toBeGreaterThanOrEqual(runsBefore)
  }, 120_000)

  it('refuses --dry-run where it cannot be honoured, and accepts it for read-only commands', () => {
    for (const args of [['config'], ['init'], ['session', 'new', 'x'], ['profile', 'create', 'x']]) {
      const { code, output } = orion('--dry-run', ...args)
      expect(output, args.join(' ')).toContain('does not support --dry-run')
      expect(code, args.join(' ')).toBe(1)
    }
    for (const args of [['examples'], ['session', 'list'], ['profile', 'list'], ['cost'], ['stats', '--loc']]) {
      expect(orion('--dry-run', ...args), args.join(' ')).toMatchObject({ code: 0 })
    }
  }, 60_000)

  it('exits 1 when a command could not do what was asked', () => {
    fs.writeFileSync(path.join(home, 'lines.ts'), 'a\n')
    for (const args of [
      ['optimize', 'missing-dir'], ['snippet', 'save', 'x', '--file', 'missing.ts'],
      ['snippet', 'save', 'x', '--file', 'lines.ts', '--lines', 'abc'],
      ['alias', 'set', 'ask', 'todo'], ['hooks', 'install', '--hook', 'nope'], ['hooks', 'uninstall', '--hook', 'nope'],
      ['plugin', 'remove', 'nope'],
    ]) expect(orion(...args), args.join(' ')).toMatchObject({ code: 1 })
  }, 60_000)

  it('keeps the settings and keys a profile switch replaces', () => {
    const mine = { provider: 'anthropic', model: 'claude-opus-5-5', anthropicApiKey: 'sk-ant-MINE', openaiApiKey: 'sk-MINE' }
    fs.writeFileSync(home2('config.json'), JSON.stringify(mine))
    fs.writeFileSync(home2('profiles', 'work.json'), JSON.stringify({ name: 'work', createdAt: '', updatedAt: '', config: { provider: 'openai', openaiApiKey: 'sk-WORK' } }))

    const first = orion('profile', 'use', 'work')
    expect(first.code).toBe(0)
    expect(first.output).toContain('saved as profile "default"')
    expect(first.output).toContain('has no Anthropic API key')
    expect(first.output).not.toMatch(/sk-/)
    const work = JSON.parse(read('config.json'))
    expect(work.openaiApiKey).toBe('sk-WORK')
    expect(work.anthropicApiKey).toBeUndefined()

    // A key added while a profile is active belongs to that profile.
    fs.writeFileSync(home2('config.json'), JSON.stringify({ ...work, anthropicApiKey: 'sk-ant-WORK' }))
    const back = orion('profile', 'use', 'default')
    expect(back.output).not.toMatch(/sk-/)
    expect(JSON.parse(read('config.json'))).toMatchObject(mine)
    expect(orion('profile', 'use', 'work').code).toBe(0)
    expect(JSON.parse(read('config.json')).anthropicApiKey).toBe('sk-ant-WORK')

    // Deleting the active profile goes back to the default settings.
    expect(orion('--yes', 'profile', 'delete', 'work').code).toBe(0)
    expect(JSON.parse(read('config.json'))).toMatchObject(mine)
  }, 60_000)

  it('stops on a malformed config file instead of ignoring or erasing it', () => {
    const broken = '{"provider":"ollama","openaiApiKey":"sk-MINE",}'
    fs.writeFileSync(home2('config.json'), broken)
    const { code, stdout, stderr } = split('profile', 'use', 'default')
    expect(code).toBe(1)
    expect(stdout + stderr).toContain('is not valid JSON')
    expect(stdout + stderr).not.toContain('sk-MINE')
    expect(read('config.json')).toBe(broken)
    // The rest of the health check still runs.
    expect(orion('doctor').output).toMatch(/Config file:.*invalid JSON/)
    fs.rmSync(home2('config.json'))
  }, 60_000)
})
