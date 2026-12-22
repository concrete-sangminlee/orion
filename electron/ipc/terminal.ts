import type { WebContents } from 'electron'
import { IPC } from '../../shared/ipc-channels'
import {
  createTerminal,
  writeToTerminal,
  resizeTerminal,
  killTerminal,
  killTerminalsOwnedBy,
  acknowledgeTerminalData,
} from '../terminal/manager'
import { isTerminalId, parseTerminalSize, validateShellOptions, validateTerminalSize } from './terminal-options-guard'
import { handle, listen, emit } from './typed-ipc'

// Windows whose hooks are already installed (one set each).
const watchedSenders = new Set<number>()

/**
 * Kill a window's shells when its page goes away: when the window closes, and
 * when the page reloads or navigates (Reload Window, the error screen's
 * reload). A reload does not destroy the window and the page gets no chance
 * to clean up, so its shells used to keep running unseen, holding ports, while
 * the new page started its own.
 */
function killTerminalsWhenDestroyed(sender: WebContents) {
  if (watchedSenders.has(sender.id)) return
  watchedSenders.add(sender.id)
  const ownerId = sender.id
  // 'did-navigate': the new page has replaced the old one and has not run yet,
  // so its own shells are safe. 'did-start-navigation' also fires for a
  // navigation that is then cancelled (a link opened in the browser, a reload
  // the user declines), which ended the shells of a page that stayed. Neither
  // in-page navigation nor frames fire 'did-navigate'.
  const onNavigation = () => killTerminalsOwnedBy(ownerId)
  sender.on('did-navigate', onNavigation)
  sender.once('destroyed', () => {
    watchedSenders.delete(ownerId)
    sender.off('did-navigate', onNavigation)
    killTerminalsOwnedBy(ownerId)
  })
}

export function registerTerminalHandlers() {
  handle(IPC.TERM_CREATE, async (event, id: unknown, shellOptions?: unknown, size?: unknown) => {
    if (!isTerminalId(id)) return { success: false, error: 'Invalid terminal id' }
    let safeOptions
    let safeSize
    try {
      safeOptions = validateShellOptions(shellOptions)
      safeSize = validateTerminalSize(size)
    } catch (err: any) {
      return { success: false, error: err.message }
    }
    killTerminalsWhenDestroyed(event.sender)
    // Output goes to the window that created the shell.
    const owner = event.sender
    return await createTerminal(id, {
      onData: (data) => emit(owner, IPC.TERM_DATA, id, data),
      onExit: (exitCode) => emit(owner, IPC.TERM_EXIT, id, exitCode),
    }, safeOptions, safeSize, owner.id)
  })

  listen(IPC.TERM_WRITE, (_event, id: unknown, data: unknown) => {
    if (isTerminalId(id) && typeof data === 'string') writeToTerminal(id, data)
  })

  listen(IPC.TERM_RESIZE, (_event, id: unknown, cols: unknown, rows: unknown) => {
    const size = parseTerminalSize(cols, rows)
    if (isTerminalId(id) && size) resizeTerminal(id, size.cols, size.rows)
  })

  listen(IPC.TERM_ACK, (_event, id: unknown, charCount: unknown) => {
    if (isTerminalId(id) && typeof charCount === 'number' && Number.isFinite(charCount) && charCount > 0) {
      acknowledgeTerminalData(id, charCount)
    }
  })

  listen(IPC.TERM_KILL, (_event, id: unknown) => {
    if (isTerminalId(id)) killTerminal(id)
  })
}
