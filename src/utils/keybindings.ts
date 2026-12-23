/** Commands whose key on macOS is another one altogether (see the native menu in electron/main.ts). */
const MAC_KEYS: Record<string, string> = {
  // macOS takes Cmd+H to hide the app.
  'Ctrl+H': 'Cmd+Option+F',
  'Ctrl+Y': 'Cmd+Shift+Z',
  'Alt+F4': 'Cmd+Q',
  // macOS takes Cmd+Tab and Cmd+` for itself, so these stay on Ctrl.
  'Ctrl+Tab': 'Ctrl+Tab',
  'Ctrl+Shift+Tab': 'Ctrl+Shift+Tab',
  'Ctrl+`': 'Ctrl+`',
}

/** As ChordTracker decides which key starts a chord. */
const detectMac = () => typeof navigator !== 'undefined' && /Mac/.test(navigator.platform)

/**
 * A shortcut as the user has to press it. Shortcuts are written once, with
 * Ctrl and Alt; on macOS the same commands are on Cmd and Option.
 */
export function formatKeybinding(keys: string, isMac: boolean = detectMac()): string {
  if (!isMac) return keys
  return keys
    .split(' ')
    .map((chord) => MAC_KEYS[chord] ?? chord.replace(/\bCtrl\+/g, 'Cmd+').replace(/\bAlt\+/g, 'Option+'))
    .join(' ')
}
