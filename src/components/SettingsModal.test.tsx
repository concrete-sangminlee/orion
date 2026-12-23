/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SettingsModal from './SettingsModal'
import { shortcutEntries } from './KeyboardShortcuts'
import { useFileStore } from '@/store/files'
import { DEFAULT_WORKSPACE_SETTINGS, useWorkspaceStore } from '@/store/workspace'
import { DEFAULT_USER_SETTINGS, SETTINGS_STORAGE_KEYS } from '@/store/settingsPersistence'
import { useCompletionStore } from '@/store/completion'
import { PROJECT_LINKS } from '@/utils/projectLinks'

const api = {
  appGetInfo: vi.fn(),
  omoGetApiKeyStatus: vi.fn(),
  omoSetApiKeys: vi.fn(),
  omoSetPrompts: vi.fn(),
  workspaceReadSettings: vi.fn(),
  workspaceWriteSettings: vi.fn(),
}

const stored = (key: string) => JSON.parse(localStorage.getItem(key) ?? 'null')

async function openSettings() {
  await act(async () => {
    render(<SettingsModal open onClose={() => {}} />)
  })
}

async function click(element: HTMLElement) {
  await act(async () => {
    fireEvent.click(element)
  })
}

const tab = (name: string) => click(screen.getByRole('button', { name }))

beforeEach(() => {
  localStorage.clear()
  Object.values(api).forEach((fn) => fn.mockReset())
  api.appGetInfo.mockResolvedValue({ version: '9.8.7', electron: '41.0.1', chrome: '', node: '', v8: '', platform: 'linux', arch: 'x64' })
  api.omoGetApiKeyStatus.mockResolvedValue({
    configured: { anthropic: false, openai: false, kimi: false, gemini: false, nvidia: false, custom: false },
    encryptionAvailable: true,
  })
  api.omoSetApiKeys.mockResolvedValue({ success: true })
  api.omoSetPrompts.mockResolvedValue({ success: true })
  api.workspaceReadSettings.mockResolvedValue({ settings: null })
  api.workspaceWriteSettings.mockResolvedValue({ success: true })
  ;(window as unknown as { api: unknown }).api = api
  useFileStore.setState({ rootPath: '/proj' })
  useWorkspaceStore.setState({ settings: { ...DEFAULT_WORKSPACE_SETTINGS }, workspaceOverrides: {}, isWorkspaceLevel: false, loadError: null })
})

afterEach(() => cleanup())

describe('Settings controls', () => {
  it('takes the focus on opening, so typing does not reach the editor behind it', async () => {
    const behind = document.body.appendChild(document.createElement('textarea'))
    behind.focus()
    await openSettings()
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true)
    behind.remove()
  })

  it('offers no control that nothing applies', async () => {
    await openSettings()
    const dead: Record<string, string[]> = {
      General: ['Startup Behavior', 'Window Title Format', 'Confirm Before Close', 'Telemetry', 'Insert Spaces', 'Tab Size', 'Format on Save', 'File Associations'],
      'AI / Models': ['API Provider', 'Model', 'Custom Model Name', 'Endpoint URL', 'Temperature', 'Max Tokens', 'Custom Provider'],
      Appearance: ['UI Font Size Scaling', 'Zoom Level'],
      Files: ['Hot Exit', 'Default Encoding', 'Auto Guess Encoding', 'File Exclusion Patterns'],
    }
    for (const [category, labels] of Object.entries(dead)) {
      await tab(category)
      for (const label of labels) expect(screen.queryByText(label), `${category} > ${label}`).toBeNull()
    }
    // The workspace control the explorer does read stays.
    await tab('General')
    expect(screen.getByText('Exclude Patterns')).toBeTruthy()
  })
})

describe('Workspace settings', () => {
  it('cannot be saved over a .orion/settings.json that could not be read', async () => {
    api.workspaceReadSettings.mockResolvedValue({ settings: null, error: 'Unexpected token / in JSON at position 4' })
    await openSettings()
    expect(screen.getByRole('alert').textContent).toContain('Unexpected token / in JSON at position 4')
    expect((screen.getByRole('button', { name: 'Save to .orion/settings.json' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('say why a write failed instead of showing Saved', async () => {
    api.workspaceWriteSettings.mockResolvedValue({ success: false, error: 'EACCES: permission denied' })
    await openSettings()
    await click(screen.getByRole('button', { name: 'Save to .orion/settings.json' }))
    expect(screen.getByText('Not saved: EACCES: permission denied')).toBeTruthy()
    expect(screen.queryByText(/Workspace Settings Saved/)).toBeNull()
  })
})

describe('Profiles', () => {
  it('a switch is not undone by the Save button', async () => {
    const work = { ...DEFAULT_USER_SETTINGS.editor, fontSize: 20 }
    localStorage.setItem('orion-profiles', JSON.stringify([
      { id: 'default', name: 'Default', icon: '', settings: {}, theme: 'github-dark', createdAt: '', isDefault: true },
      { id: 'work', name: 'Work', icon: '', settings: { [SETTINGS_STORAGE_KEYS.editor]: work }, theme: 'github-dark', createdAt: '', isDefault: false },
    ]))
    localStorage.setItem('orion-active-profile', 'default')
    await openSettings()

    await tab('Profiles')
    await click(screen.getByRole('button', { name: 'Switch' }))
    await click(screen.getByRole('button', { name: 'Save' }))

    expect(stored(SETTINGS_STORAGE_KEYS.editor).fontSize).toBe(20)
  })
})

describe('Ghost text', () => {
  it('turned off in the status bar while Settings is open is not turned on again by Save', async () => {
    useCompletionStore.setState({ enabled: true })
    await openSettings()
    act(() => useCompletionStore.getState().setEnabled(false))
    await click(screen.getByRole('button', { name: 'Save' }))
    expect(stored(SETTINGS_STORAGE_KEYS.ai)).toMatchObject({ ghostTextEnabled: false })
    expect(useCompletionStore.getState().enabled).toBe(false)
  })
})

describe('Reset to Defaults', () => {
  it('applies the defaults now, prompts included', async () => {
    localStorage.setItem(SETTINGS_STORAGE_KEYS.editor, JSON.stringify({ ...DEFAULT_USER_SETTINGS.editor, fontSize: 20 }))
    localStorage.setItem(SETTINGS_STORAGE_KEYS.prompts, JSON.stringify({ systemPrompt: 'Pirate voice.', userPromptTemplate: '' }))
    const editorConfig = vi.fn()
    window.addEventListener('orion:editor-config', (e) => editorConfig((e as CustomEvent).detail))
    await openSettings()

    await click(screen.getByRole('button', { name: /Reset to Defaults/ }))
    await click(screen.getByRole('button', { name: 'Confirm' }))

    expect(stored(SETTINGS_STORAGE_KEYS.editor)).toEqual(DEFAULT_USER_SETTINGS.editor)
    expect(editorConfig).toHaveBeenCalledWith(DEFAULT_USER_SETTINGS.editor)
    expect(api.omoSetPrompts).toHaveBeenCalledWith({ systemPrompt: '', userPromptTemplate: '' })
  })
})

describe('API keys', () => {
  it('a rejected key is reported and kept, and the other keys are still saved', async () => {
    api.omoSetApiKeys.mockImplementation(async (patch: Record<string, string>) =>
      Object.values(patch).some((key) => /\s/.test(key))
        ? { success: false, error: 'API key for anthropic contains invalid characters' }
        : { success: true })
    await openSettings()
    await tab('AI / Models')
    const anthropic = screen.getByPlaceholderText('sk-ant-...') as HTMLInputElement
    const gemini = screen.getByPlaceholderText('AIza...') as HTMLInputElement
    fireEvent.change(anthropic, { target: { value: 'sk-ant EXAMPLE' } })
    fireEvent.change(gemini, { target: { value: '​AIza-EXAMPLE ' } })

    await click(screen.getByRole('button', { name: 'Save' }))

    expect(api.omoSetApiKeys).toHaveBeenCalledWith({ gemini: 'AIza-EXAMPLE' })
    expect(screen.getByText('Not saved: API key for anthropic contains invalid characters')).toBeTruthy()
    expect(screen.getByText(/API key not saved for Anthropic \(Claude\)/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Saved/ })).toBeNull()
    expect(anthropic.value).toBe('sk-ant EXAMPLE')
    expect(gemini.value).toBe('')
  })

  it('drops the error of an earlier save once the rejected key is cleared', async () => {
    api.omoSetApiKeys.mockResolvedValue({ success: false, error: 'API key for anthropic contains invalid characters' })
    await openSettings()
    await tab('AI / Models')
    const anthropic = screen.getByPlaceholderText('sk-ant-...') as HTMLInputElement
    fireEvent.change(anthropic, { target: { value: 'sk-ant EXAMPLE' } })
    await click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.queryByText(/^Not saved:/)).toBeTruthy()

    fireEvent.change(anthropic, { target: { value: '' } })
    await click(screen.getByRole('button', { name: 'Save' }))

    expect(screen.queryByText(/^Not saved:/)).toBeNull()
    expect(screen.getByRole('button', { name: /Saved/ })).toBeTruthy()
  })

  it('a Custom Provider key saved by an earlier version can still be removed', async () => {
    api.omoGetApiKeyStatus.mockResolvedValue({
      configured: { anthropic: false, openai: false, kimi: false, gemini: false, nvidia: false, custom: true },
      encryptionAvailable: true,
    })
    await openSettings()
    await tab('AI / Models')

    await click(screen.getByRole('button', { name: 'Remove saved Custom Provider key' }))

    expect(api.omoSetApiKeys).toHaveBeenCalledWith({ custom: null })
  })
})

describe('Removing an API key', () => {
  const removeButton = { name: 'Remove saved Anthropic (Claude) key' }

  beforeEach(async () => {
    api.omoGetApiKeyStatus.mockResolvedValue({
      configured: { anthropic: true, openai: false, kimi: false, gemini: false, nvidia: false, custom: false },
      encryptionAvailable: true,
    })
    await openSettings()
    await tab('AI / Models')
  })

  it.each([
    ['the main process reports a failure', () => api.omoSetApiKeys.mockResolvedValue({ success: false, error: 'ENOSPC: no space left on device' })],
    ['the call rejects', () => api.omoSetApiKeys.mockRejectedValue(new Error("Error invoking remote method 'omo:set-api-keys': Error: ENOSPC: no space left on device"))],
  ])('says it was not removed when %s, and shows the real status', async (_when, fail) => {
    fail()
    const statusReads = api.omoGetApiKeyStatus.mock.calls.length
    await click(screen.getByRole('button', removeButton))
    expect(screen.getByRole('alert').textContent).toBe('Not removed: ENOSPC: no space left on device')
    expect(api.omoGetApiKeyStatus.mock.calls.length).toBe(statusReads + 1)
    expect(screen.getByRole('button', removeButton)).toBeTruthy()
  })

  it('says so when a stored copy may remain, and nothing when the key is gone', async () => {
    api.omoSetApiKeys.mockResolvedValue({ success: true, persisted: false })
    await click(screen.getByRole('button', removeButton))
    expect(screen.getByRole('alert').textContent).toMatch(/may still be on disk/)

    api.omoSetApiKeys.mockResolvedValue({ success: true, persisted: true })
    await click(screen.getByRole('button', removeButton))
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('Accessible controls', () => {
  it('every control in every tab has a name', async () => {
    await openSettings()
    for (const category of ['General', 'Editor', 'AI / Models', 'Appearance', 'Terminal', 'Files', 'Keyboard Shortcuts', 'Profiles', 'About']) {
      await tab(category)
      for (const role of ['button', 'switch', 'textbox', 'combobox', 'spinbutton', 'group']) {
        const unnamed = screen.queryAllByRole(role, { name: '' }).map((el) => el.outerHTML.slice(0, 120))
        expect(unnamed, `${category} > ${role}`).toEqual([])
      }
    }
  }, 30_000)

  it('a switch is named by its row, reports its state and keeps its own height', async () => {
    await openSettings()
    await tab('Editor')
    const toggle = screen.getByRole('switch', { name: 'Format on Save' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    // globals.css gives every button a 32px minimum height.
    expect(toggle.style.minHeight).toBe('20px')
    await click(toggle)
    expect(toggle.getAttribute('aria-checked')).toBe('true')
  })

  it('selects and API key fields are named', async () => {
    await openSettings()
    await tab('Editor')
    expect(screen.getByRole('combobox', { name: 'Cursor Style' })).toBeTruthy()
    await tab('AI / Models')
    expect(screen.getByLabelText('OpenAI (GPT) API key').getAttribute('type')).toBe('password')
    await click(screen.getByRole('button', { name: 'Show OpenAI (GPT) API key' }))
    expect(screen.getByLabelText('OpenAI (GPT) API key').getAttribute('type')).toBe('text')
    expect(screen.getByRole('button', { name: 'Hide OpenAI (GPT) API key' })).toBeTruthy()
  })
})

describe('Reopen the last folder on startup', () => {
  const toggle = () => screen.getByRole('switch', { name: 'Reopen the last folder on startup' })

  it('is on by default, and turning it off is stored by Save', async () => {
    await openSettings()
    expect(toggle().getAttribute('aria-checked')).toBe('true')
    await click(toggle())
    expect(localStorage.getItem('orion-restore-session')).toBeNull()
    await click(screen.getByRole('button', { name: 'Save' }))
    expect(localStorage.getItem('orion-restore-session')).toBe('false')
  })

  it('shows the stored choice', async () => {
    localStorage.setItem('orion-restore-session', 'false')
    await openSettings()
    expect(toggle().getAttribute('aria-checked')).toBe('false')
  })
})

describe('Keyboard Shortcuts tab', () => {
  const rows = () => screen.getAllByTestId('settings-shortcut').map((row) => row.textContent)

  it('lists what the commands really have', async () => {
    await openSettings()
    await tab('Keyboard Shortcuts')
    expect(rows()).toEqual(shortcutEntries().map((e) => `${e.category}: ${e.title}${e.keybinding}`))
  })

  it('shows the macOS keys on macOS', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    await openSettings()
    await tab('Keyboard Shortcuts')
    expect(rows()).toContain('File: SaveCmd+S')
    vi.restoreAllMocks()
  })
})

describe('About', () => {
  it('shows the versions the main process reports', async () => {
    await openSettings()
    await tab('About')
    expect(screen.getByText('Version 9.8.7')).toBeTruthy()
    expect(screen.getByText('41.0.1')).toBeTruthy()
  })
})

describe('About links', () => {
  it("point to this project's repository", async () => {
    await openSettings()
    await tab('About')
    const href = (name: string) => screen.getByRole('link', { name }).getAttribute('href')
    expect(href('Documentation')).toBe(PROJECT_LINKS.readme)
    expect(href('Report Issue')).toBe(PROJECT_LINKS.issues)
    expect(href('Release Notes')).toBe(PROJECT_LINKS.releases)
    expect(href('License')).toBe(PROJECT_LINKS.license)
  })
})

describe('typed number settings', () => {
  /** Type `text` one key at a time, each key acting on what the field shows by then. */
  const type = (input: HTMLInputElement, text: string) => {
    fireEvent.change(input, { target: { value: '' } })
    for (const key of text) fireEvent.change(input, { target: { value: input.value + key } })
  }
  const field = (name: string) => screen.getByRole('spinbutton', { name }) as HTMLInputElement

  it.each([
    ['AI / Models', 'Completion Delay', '500', SETTINGS_STORAGE_KEYS.ai, 'completionDelay'],
    ['Terminal', 'Scrollback', '25000', SETTINGS_STORAGE_KEYS.terminal, 'scrollback'],
  ])('%s > %s can be typed through values below its minimum', async (category, name, text, key, setting) => {
    await openSettings()
    await tab(category)
    type(field(name), text)
    expect(field(name).value).toBe(text)
    await click(screen.getByRole('button', { name: 'Save' }))
    expect(stored(key)[setting]).toBe(Number(text))
  })

  it('are clamped to their range on leaving the field, and restored when emptied', async () => {
    await openSettings()
    await tab('AI / Models')
    type(field('Completion Delay'), '9999')
    fireEvent.blur(field('Completion Delay'))
    expect(field('Completion Delay').value).toBe('3000')
    type(field('Completion Delay'), '7')
    fireEvent.keyDown(field('Completion Delay'), { key: 'Enter' })
    expect(field('Completion Delay').value).toBe('50')
    type(field('Completion Delay'), '')
    fireEvent.blur(field('Completion Delay'))
    expect(field('Completion Delay').value).toBe('50')
  })
})

describe('theme code preview', () => {
  it('shows the sample code, coloured, without any markup in it', async () => {
    await openSettings()
    await tab('Appearance')
    const line = (n: number) => screen.getByText('preview.tsx').parentElement!.nextElementSibling!.children[n - 1].children[1]
    expect(line(1).textContent).toBe("import { useState } from 'react'")
    expect(line(9).textContent).toBe('// Fetch user data from API')
    expect(line(18).textContent).toBe('  return <div onClick={() => setCount(c => c + 1)}>{msg}</div>')
    expect([...line(1).children].map((span) => span.textContent)).toEqual(['import', 'useState', 'from', "'react'"])
  })
})

describe('theme hover preview', () => {
  it('is undone when Settings closes while a theme card is hovered', async () => {
    const { useThemeStore } = await import('@/store/theme')
    const before = useThemeStore.getState().activeThemeId
    const other = useThemeStore.getState().themes.find((t) => t.id !== before)!
    let view: ReturnType<typeof render> | undefined
    await act(async () => {
      view = render(<SettingsModal open onClose={() => {}} />)
    })
    await tab('Appearance')
    const card = screen.getAllByRole('button').find((b) => b.textContent?.includes(other.name))!
    await act(async () => {
      fireEvent.mouseEnter(card)
    })
    expect(useThemeStore.getState().previewThemeId).toBe(other.id)

    await act(async () => {
      view!.unmount()
    })
    expect(useThemeStore.getState().previewThemeId).toBeNull()
    expect(useThemeStore.getState().activeThemeId).toBe(before)
  })
})

describe('Settings dialog semantics', () => {
  it('is a modal dialog named by its heading with a named close button', async () => {
    const onClose = vi.fn()
    await act(async () => {
      render(<SettingsModal open onClose={onClose} />)
    })
    const dialog = screen.getByRole('dialog', { name: 'Settings' })
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    await click(screen.getByRole('button', { name: 'Close settings' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
