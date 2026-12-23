import { describe, expect, it } from 'vitest'
import { formatKeybinding } from './keybindings'

describe('formatKeybinding', () => {
  it.each([
    ['Ctrl+I', 'Cmd+I'],
    ['Ctrl+Shift+P', 'Cmd+Shift+P'],
    ['Ctrl+K Ctrl+S', 'Cmd+K Cmd+S'],
    ['Ctrl+K S', 'Cmd+K S'],
    ['Shift+Alt+Up', 'Shift+Option+Up'],
    ['Ctrl+Alt+Down', 'Cmd+Option+Down'],
    ['Ctrl+Shift+`', 'Cmd+Shift+`'],
    ['F12', 'F12'],
    // Cmd+Tab and Cmd+` belong to macOS.
    ['Ctrl+Tab', 'Ctrl+Tab'],
    ['Ctrl+Shift+Tab', 'Ctrl+Shift+Tab'],
    ['Ctrl+`', 'Ctrl+`'],
    // Other keys in the native macOS menu.
    ['Ctrl+H', 'Cmd+Option+F'],
    ['Ctrl+Y', 'Cmd+Shift+Z'],
    ['Alt+F4', 'Cmd+Q'],
  ])('%s is %s on macOS and unchanged elsewhere', (keys, onMac) => {
    expect(formatKeybinding(keys, true)).toBe(onMac)
    expect(formatKeybinding(keys, false)).toBe(keys)
  })
})
