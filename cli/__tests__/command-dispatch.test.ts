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
})
