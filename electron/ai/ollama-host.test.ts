import { describe, expect, it } from 'vitest'
import { ollamaHostFromEnv, ollamaRoot } from './ollama-host'

describe('ollamaHostFromEnv', () => {
  it('adds Ollama\'s default port when OLLAMA_HOST has no scheme and no port', () => {
    expect(ollamaHostFromEnv('0.0.0.0')).toBe('http://0.0.0.0:11434')
    expect(ollamaHostFromEnv('gpu-box')).toBe('http://gpu-box:11434')
    expect(ollamaHostFromEnv('::1')).toBe('http://[::1]:11434')
    expect(ollamaHostFromEnv('[::1]')).toBe('http://[::1]:11434')
  })

  it('keeps a given port or scheme', () => {
    expect(ollamaHostFromEnv('127.0.0.1:11500')).toBe('http://127.0.0.1:11500')
    expect(ollamaHostFromEnv('[::1]:8080')).toBe('http://[::1]:8080')
    expect(ollamaHostFromEnv('https://ollama.example.com')).toBe('https://ollama.example.com')
    expect(ollamaHostFromEnv('  ')).toBeUndefined()
  })

  it('falls back to localhost:11434', () => {
    expect(ollamaRoot({})).toBe('http://localhost:11434')
    expect(ollamaRoot({ OLLAMA_HOST: '0.0.0.0/' })).toBe('http://0.0.0.0:11434')
  })
})
