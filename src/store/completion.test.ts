/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it } from 'vitest'
import { completionSettingsFrom, DEFAULT_COMPLETION_SETTINGS, useCompletionStore } from './completion'

describe('completionSettingsFrom', () => {
  it('defaults to the free local provider', () => {
    expect(completionSettingsFrom(null)).toEqual({ enabled: true, provider: 'ollama', debounceMs: 300 })
    expect(completionSettingsFrom('nonsense')).toEqual(DEFAULT_COMPLETION_SETTINGS)
  })

  it('maps the Settings modal fields', () => {
    expect(completionSettingsFrom({ ghostTextEnabled: false, completionDelay: 800, completionProvider: 'anthropic' })).toEqual({
      enabled: false,
      provider: 'anthropic',
      debounceMs: 800,
    })
  })

  it('never selects a billed provider from an unknown or malformed value', () => {
    expect(completionSettingsFrom({ completionProvider: 'openai' }).provider).toBe('ollama')
    expect(completionSettingsFrom({ completionProvider: true }).provider).toBe('ollama')
    expect(completionSettingsFrom({ completionDelay: 5 }).debounceMs).toBe(300)
  })
})

describe('useCompletionStore', () => {
  beforeEach(() => {
    useCompletionStore.getState().applySettings({ ...DEFAULT_COMPLETION_SETTINGS })
  })

  it('remembers the status bar toggle across a restart, and keeps the other AI settings', () => {
    localStorage.setItem('orion-ai-settings', JSON.stringify({ ghostTextEnabled: true, completionDelay: 800, completionProvider: 'anthropic' }))
    useCompletionStore.getState().setEnabled(false)
    expect(useCompletionStore.getState().enabled).toBe(false)
    const stored = JSON.parse(localStorage.getItem('orion-ai-settings')!)
    expect(stored).toEqual({ ghostTextEnabled: false, completionDelay: 800, completionProvider: 'anthropic' })
    // What the store starts with at the next launch.
    expect(completionSettingsFrom(stored).enabled).toBe(false)
  })

  it('stores the toggle over missing or unreadable settings', () => {
    for (const broken of [null, '{broken', '[]']) {
      localStorage.clear()
      if (broken) localStorage.setItem('orion-ai-settings', broken)
      useCompletionStore.getState().setEnabled(false)
      expect(JSON.parse(localStorage.getItem('orion-ai-settings')!)).toEqual({ ghostTextEnabled: false })
    }
  })

  it('applies settings announced by the Settings modal', () => {
    window.dispatchEvent(
      new CustomEvent('orion:ai-config', { detail: { ghostTextEnabled: false, completionDelay: 1200, completionProvider: 'off' } }),
    )
    expect(useCompletionStore.getState()).toMatchObject({ enabled: false, provider: 'off', debounceMs: 1200 })
  })
})
