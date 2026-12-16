/**
 * Every main-process module that sends a request to an AI provider must route
 * it through the privacy gate. A new provider call that skips the gate would
 * send client identifiers unmasked, so this scan fails until it is wired in.
 * The CLI is held to the same rule through its own gate (cli/privacy.ts).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ELECTRON_DIR = path.resolve(__dirname, '..')
const CLI_DIR = path.resolve(__dirname, '../../cli')
const PROVIDER_CALL = /\.messages\.(create|stream)\(|\.chat\.completions\.create\(|\/api\/(generate|chat)['`]/

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === '__tests__' ? [] : sources(full)
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [full] : []
  })
}

describe('privacy gate coverage', () => {
  const callers = sources(ELECTRON_DIR).filter((file) => PROVIDER_CALL.test(fs.readFileSync(file, 'utf8')))

  it('finds the provider calls it guards', () => {
    expect(callers.map((file) => path.relative(ELECTRON_DIR, file)).sort()).toEqual([
      path.join('ai', 'inline-completion.ts'),
      path.join('omo-bridge', 'ai-client.ts'),
    ])
  })

  it.each(callers.map((file) => [path.relative(ELECTRON_DIR, file), file]))('%s prepares its requests through the gate', (_name, file) => {
    expect(fs.readFileSync(file, 'utf8')).toMatch(/getPrivacyGate\)?\(\)\s*\.prepare\(|\(deps\.privacyGate \?\? getPrivacyGate\)\(\)\.prepare\(/)
  })

  describe('in the CLI', () => {
    const cliCallers = sources(CLI_DIR).filter((file) => PROVIDER_CALL.test(fs.readFileSync(file, 'utf8')))

    it('finds the provider calls it guards', () => {
      expect(cliCallers.map((file) => path.relative(CLI_DIR, file)).sort()).toEqual(['ai-client.ts'])
    })

    it.each(cliCallers.map((file) => [path.relative(CLI_DIR, file), file]))('%s prepares its requests through the gate', (_name, file) => {
      const source = fs.readFileSync(file, 'utf8')
      expect(source).toMatch(/getCliPrivacyGate\(\)\.prepare\(/)
      // Every provider stream is fed the masked messages, never the caller's.
      const streams = [...source.matchAll(/await stream(Anthropic|OpenAI|Ollama)\((\w+),/g)]
      expect(streams.map((call) => `${call[1]}:${call[2]}`)).toEqual(['Anthropic:sent', 'OpenAI:sent', 'Ollama:sent'])
    })
  })
})
