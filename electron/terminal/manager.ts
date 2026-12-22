import fs from 'fs'
import os from 'os'
import { createRequire } from 'module'
import path from 'path'
import type { TerminalSize } from '../../shared/ipc-contract'
import { getProjectPath } from '../workspace/project-path'

interface PtyProcess {
  onData: (callback: (data: string) => void) => void
  onExit: (callback: (event: { exitCode: number; signal?: number }) => void) => void
  write: (data: string) => void
  resize: (cols: number, rows: number) => void
  kill: () => void
  pause?: () => void
  resume?: () => void
}

export interface ShellOptions {
  shellPath?: string
  shellArgs?: string[]
}

export interface TerminalCallbacks {
  onData: (data: string) => void
  /** The shell exited by itself. Not called for killTerminal/killAllTerminals. */
  onExit: (exitCode: number) => void
}

interface TerminalEntry {
  pty: PtyProcess
  /** webContents id of the window that created the terminal. */
  ownerId?: number
  /** Output not yet sent to the renderer (sent in batches, not per chunk). */
  pending: string
  flushTimer?: ReturnType<typeof setTimeout>
  /** Characters sent to the renderer that it has not yet written to xterm. */
  unacked: number
  paused: boolean
  flush: () => void
}

/** Collect a shell's output this long before sending it as one message. */
export const OUTPUT_BATCH_MS = 5
/** Send at once when this much output is waiting. */
const OUTPUT_BATCH_MAX = 64 * 1024
/**
 * Flow control: stop reading from a shell that is this many characters ahead of
 * the view, and read again once the view has caught up to the low mark. Without
 * it a command like `yes` floods the IPC queue and xterm's write buffer until
 * the window freezes and xterm starts discarding output.
 */
export const FLOW_HIGH_WATERMARK = 100_000
export const FLOW_LOW_WATERMARK = 5_000

const terminals = new Map<string, TerminalEntry>()

function detectShell(): string {
  if (process.platform === 'win32') {
    return 'powershell.exe'
  }
  return process.env.SHELL || '/bin/bash'
}

/**
 * macOS starts an app from the Dock or Finder without the user's shell
 * environment. PATH then lacks Homebrew, nvm and the like unless the shell
 * reads the login profile (what Terminal.app does, too), and without a locale
 * the shell mangles non-ASCII text. Other systems start the app from a login
 * session that has set up both.
 */
export function defaultShellArgs(platform: NodeJS.Platform = process.platform): string[] {
  return platform === 'darwin' ? ['-l'] : []
}

export function shellEnv(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  locale: string = Intl.DateTimeFormat().resolvedOptions().locale,
  isInstalled: (name: string) => boolean = (name) => fs.existsSync(`/usr/share/locale/${name}`),
): NodeJS.ProcessEnv {
  if (platform !== 'darwin' || env.LC_ALL || env.LC_CTYPE || env.LANG) return env
  // A language and region can pair up to a locale macOS does not have (en_KR);
  // shells complain about one and fall back to ASCII.
  const name = `${locale.replace('-', '_')}.UTF-8`
  return { ...env, LANG: isInstalled(name) ? name : 'en_US.UTF-8' }
}

// node-pty is a native CommonJS addon kept external to the ES-module main
// bundle, where a bare `require` is not defined.
const require = createRequire(import.meta.url)

function loadNodePty() {
  try {
    return require('node-pty')
  } catch {
    const modulePath = path.join(process.cwd(), 'node_modules', 'node-pty')
    return require(modulePath)
  }
}

export async function createTerminal(
  id: string,
  callbacks: TerminalCallbacks,
  shellOptions?: ShellOptions,
  size?: TerminalSize,
  ownerId?: number,
): Promise<{ success: boolean; error?: string }> {
  try {
    const pty = loadNodePty()

    const shell = shellOptions?.shellPath || detectShell()
    const args = shellOptions?.shellArgs ?? (shellOptions?.shellPath ? [] : defaultShellArgs())
    const cwd = getProjectPath() || os.homedir()
    const term: PtyProcess = pty.spawn(shell, args, {
      name: 'xterm-256color',
      // Start at the size of the view so the shell does not lay out its
      // first prompt for 80x24 while xterm shows something else.
      cols: size?.cols ?? 80,
      rows: size?.rows ?? 24,
      cwd,
      env: shellEnv() as Record<string, string>,
      useConpty: false,
    })

    // Re-creating an id (a remounted view) must not orphan the old shell.
    killTerminal(id)

    const entry: TerminalEntry = {
      pty: term,
      ownerId,
      pending: '',
      unacked: 0,
      paused: false,
      flush: () => {
        if (entry.flushTimer) clearTimeout(entry.flushTimer)
        entry.flushTimer = undefined
        if (!entry.pending) return
        const data = entry.pending
        entry.pending = ''
        entry.unacked += data.length
        callbacks.onData(data)
        if (!entry.paused && entry.unacked > FLOW_HIGH_WATERMARK && term.pause) {
          entry.paused = true
          term.pause()
        }
      },
    }
    term.onData((data) => {
      // A killed or replaced pty's last output must not reach the view that
      // now uses this id.
      if (terminals.get(id) !== entry) return
      entry.pending += data
      if (entry.pending.length >= OUTPUT_BATCH_MAX) entry.flush()
      else entry.flushTimer ??= setTimeout(entry.flush, OUTPUT_BATCH_MS)
    })
    term.onExit(({ exitCode }) => {
      // A killed or replaced pty is no longer in the map: stay silent so the
      // view now using this id is not told its shell died.
      if (terminals.get(id) !== entry) return
      entry.flush()
      terminals.delete(id)
      callbacks.onExit(exitCode)
    })
    terminals.set(id, entry)
    return { success: true }
  } catch (err: any) {
    console.error('Failed to create terminal:', err.message)
    return { success: false, error: err.message }
  }
}

export function writeToTerminal(id: string, data: string) {
  terminals.get(id)?.pty.write(data)
}

/** The view has written `charCount` characters of this shell's output. */
export function acknowledgeTerminalData(id: string, charCount: number) {
  const entry = terminals.get(id)
  if (!entry) return
  entry.unacked = Math.max(0, entry.unacked - charCount)
  if (entry.paused && entry.unacked < FLOW_LOW_WATERMARK) {
    entry.paused = false
    entry.pty.resume?.()
  }
}

export function resizeTerminal(id: string, cols: number, rows: number) {
  try {
    terminals.get(id)?.pty.resize(cols, rows)
  } catch (err: any) {
    // The shell can exit between the renderer's resize and this call.
    console.warn(`Failed to resize terminal ${id}:`, err.message)
  }
}

export function killTerminal(id: string) {
  const entry = terminals.get(id)
  if (!entry) return
  // Remove first so the pty's exit callback sees it was killed on purpose.
  terminals.delete(id)
  if (entry.flushTimer) clearTimeout(entry.flushTimer)
  entry.pty.kill()
}

/** Kill the terminals a window created, when that window goes away. */
export function killTerminalsOwnedBy(ownerId: number) {
  for (const [id, entry] of terminals) {
    if (entry.ownerId === ownerId) killTerminal(id)
  }
}

/** Kill every shell; call before the app quits so none outlive it. */
export function killAllTerminals() {
  for (const id of [...terminals.keys()]) killTerminal(id)
}
