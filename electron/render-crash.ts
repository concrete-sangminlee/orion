import type { RenderProcessGoneDetails } from 'electron'

export interface CrashedWindow {
  isDestroyed(): boolean
  /** Write the crash to the log. */
  log(message: string): void
  /** End the window's shells: the page that showed them is gone. */
  killTerminals(): void
  /** Ask the user; the app window has no title bar or menu of its own left to close or reload it with. */
  ask(message: string, detail: string): Promise<'reload' | 'close'>
  reload(): void
  /** Close without asking the page, which can no longer answer. */
  destroy(): void
}

/**
 * Handler for a window's `render-process-gone`. Without one a crashed page
 * leaves a blank frameless window that cannot be closed or reloaded, while its
 * shells keep running. Only the user's answer reloads the page, so one that
 * crashes again on every start asks again instead of looping.
 */
export function createRenderCrashHandler(win: CrashedWindow) {
  let asking = false
  return async (details: Pick<RenderProcessGoneDetails, 'reason' | 'exitCode'>): Promise<void> => {
    if (details.reason === 'clean-exit' || win.isDestroyed()) return
    win.log(`${details.reason} (exit code ${details.exitCode})`)
    win.killTerminals()
    if (asking) return
    asking = true
    let answer: 'reload' | 'close'
    try {
      answer = await win.ask(
        details.reason === 'oom' ? 'This window ran out of memory.' : 'This window has stopped working.',
        'Its terminals were closed. After a reload, Orion offers to restore edits that were not saved.',
      )
    } finally {
      asking = false
    }
    if (win.isDestroyed()) return
    if (answer === 'reload') win.reload()
    else win.destroy()
  }
}
