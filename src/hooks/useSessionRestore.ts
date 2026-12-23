import { useCallback, useEffect, useRef } from 'react'
import type { OpenFile } from '@shared/types'
import { useEditorStore } from '@/store/editor'
import { useFileStore } from '@/store/files'
import { useToastStore } from '@/store/toast'
import { ipcErrorMessage } from '@/utils/ipcResult'
import { getLastSessionEntries } from './useAutoSave'

/** 'false' starts the app empty; anything else reopens the last folder and its tabs. */
export const RESTORE_SESSION_KEY = 'orion-restore-session'
const SESSION_KEY = 'orion-last-session'

/**
 * How long after the page has loaded the last session is reopened. A folder or
 * file named on the command line arrives right after the load and goes first;
 * other windows say in this time which folder they show.
 */
export const RESTORE_DELAY_MS = 250

interface SavedSession {
  root: string
  /** Files on disk that were open, in tab order. */
  files: string[]
  active: string | null
  pinned: string[]
}

type WindowMessage = { type: 'which-folder' } | { type: 'folder'; root: string }

/** Untitled buffers and virtual documents (output://…) have no file to reopen. */
function isOnDisk(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\')
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [])

function loadSession(): SavedSession | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null') as Partial<SavedSession> | null
    if (!parsed || typeof parsed.root !== 'string' || !parsed.root) return null
    return {
      root: parsed.root,
      files: strings(parsed.files).filter(isOnDisk),
      active: typeof parsed.active === 'string' ? parsed.active : null,
      pinned: strings(parsed.pinned),
    }
  } catch {
    return null
  }
}

function restoreEnabled(): boolean {
  try {
    return localStorage.getItem(RESTORE_SESSION_KEY) !== 'false'
  } catch {
    return false
  }
}

/**
 * Save the folder and its tabs whenever they change, and with `now` also as
 * they are. Returns a function that stops it.
 */
function recordSession(now: boolean): () => void {
  let last = ''
  const save = () => {
    const root = useFileStore.getState().rootPath
    // A window that only shows single files leaves the last folder's session alone.
    if (!root) return
    const { openFiles, activeFilePath, pinnedTabs } = useEditorStore.getState()
    const files = openFiles.map((f) => f.path).filter(isOnDisk)
    const session: SavedSession = { root, files, active: activeFilePath, pinned: pinnedTabs.filter((p) => files.includes(p)) }
    const text = JSON.stringify(session)
    if (text === last) return
    last = text
    try {
      localStorage.setItem(SESSION_KEY, text)
    } catch {
      // Storage full or unavailable: the next start shows an older session or none.
    }
  }
  if (now) save()
  const stopFiles = useFileStore.subscribe((state, prev) => {
    if (state.rootPath !== prev.rootPath) save()
  })
  const stopEditor = useEditorStore.subscribe((state, prev) => {
    if (state.openFiles !== prev.openFiles || state.activeFilePath !== prev.activeFilePath || state.pinnedTabs !== prev.pinnedTabs) save()
  })
  return () => {
    stopFiles()
    stopEditor()
  }
}

/**
 * The folder all unsaved edits of the last session were made in, when that is
 * not the last folder. Restoring them reads their files, which works only in
 * the open folder. Asked for once, at the start after the crash: with the
 * question left unanswered, every later start would show that folder again.
 */
function crashedFolder(lastRoot: string | undefined): string | null {
  const roots = getLastSessionEntries()
    .filter((entry) => entry.root && entry.path.startsWith(entry.root))
    .map((entry) => entry.root as string)
  return roots.length > 0 && !roots.includes(lastRoot ?? '') ? roots[0] : null
}

const MAX_NAMED = 3

function reportNotReopened(paths: string[]) {
  if (paths.length === 0) return
  const named = paths.slice(0, MAX_NAMED).join(', ') + (paths.length > MAX_NAMED ? ` and ${paths.length - MAX_NAMED} more` : '')
  useToastStore.getState().addToast({
    type: 'warning',
    message: `Not reopened, because they are outside this folder or cannot be read: ${named}`,
  })
}

async function reopenTabs(session: SavedSession, folderChanged: () => boolean): Promise<void> {
  const refused: string[] = []
  const read = await Promise.all(session.files.map(async (path) => {
    try {
      const { content, language } = await window.api.readFile(path)
      return { path, name: path.split(/[\\/]/).pop() || path, content, language, isModified: false, aiModified: false }
    } catch (err) {
      // Deleted or moved since: leave it out. Any other file is still there.
      if (!/\b(ENOENT|ENOTDIR)\b/.test(ipcErrorMessage(err))) refused.push(path)
      return null
    }
  }))
  if (folderChanged()) return
  const { openFilesInBackground, pinTab, setActiveFile, activeFilePath, openFiles } = useEditorStore.getState()
  const added = read.filter((file) => file !== null && !openFiles.some((f) => f.path === file.path)) as OpenFile[]
  // Not openFile: that lists each one as just used in the recent files.
  openFilesInBackground(added)
  for (const { path } of added) if (session.pinned.includes(path)) pinTab(path)
  // A file the user opened meanwhile stays in front, with any edits it has.
  if (!activeFilePath && added.length > 0) {
    setActiveFile((added.find((f) => f.path === session.active) ?? added[added.length - 1]).path)
  }
  reportNotReopened(refused)
}

/**
 * At startup, reopen the folder and tabs the app was last used with, unless
 * something else is opened first; then keep the record of them up to date.
 *
 * `openFolder` opens a folder as the workspace and says whether it did.
 * Call `markOpened` when anything else asks for a folder or a file.
 */
export function useSessionRestore(openFolder: (path: string) => Promise<boolean>): {
  markOpened: (what: 'folder' | 'file') => void
} {
  const openedRef = useRef({ folder: false, file: false })
  const openFolderRef = useRef(openFolder)
  openFolderRef.current = openFolder

  const markOpened = useCallback((what: 'folder' | 'file') => {
    openedRef.current[what] = true
  }, [])

  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let stopRecording: (() => void) | null = null
    let reopening: string | null = null
    /** The crashed folder, when it was opened in place of the last one. */
    let standIn: string | null = null

    // Two windows on one folder would save over each other's tabs.
    const shownElsewhere = new Set<string>()
    let channel: BroadcastChannel | null = null
    try {
      channel = new BroadcastChannel('orion-windows')
      channel.onmessage = (event: MessageEvent<WindowMessage>) => {
        if (event.data?.type === 'folder') shownElsewhere.add(event.data.root)
        else if (event.data?.type === 'which-folder') {
          const root = useFileStore.getState().rootPath ?? reopening
          if (root) channel?.postMessage({ type: 'folder', root } satisfies WindowMessage)
        }
      }
      channel.postMessage({ type: 'which-folder' } satisfies WindowMessage)
    } catch {
      // Without it there is no telling; the app opens one window as a rule.
    }

    const restore = async () => {
      const opened = openedRef.current
      if (!restoreEnabled() || opened.folder || opened.file) return
      if (useFileStore.getState().rootPath || useEditorStore.getState().openFiles.length > 0) return
      const session = loadSession()
      const crashed = crashedFolder(session?.root)
      if (crashed) {
        if (shownElsewhere.has(crashed)) return
        reopening = crashed
        if (await openFolderRef.current(crashed)) {
          standIn = crashed
          return
        }
        // It is gone: the last folder after all, unless the user chose one meanwhile.
        if (stopped || opened.folder || useFileStore.getState().rootPath) return
      }
      if (!session || shownElsewhere.has(session.root)) return
      const { root } = session
      reopening = root
      if (!(await openFolderRef.current(root)) || stopped) return
      await reopenTabs(session, () => stopped || opened.folder || useFileStore.getState().rootPath !== root)
    }

    const start = () => {
      timer = setTimeout(() => {
        void restore().catch(() => {}).finally(() => {
          reopening = null
          // Not before: a session half reopened must not replace the whole one.
          if (stopped) return
          // Nor may a folder the user did not choose, until they open something.
          const untouched = standIn !== null && standIn === useFileStore.getState().rootPath
            && useEditorStore.getState().openFiles.length === 0
          stopRecording = recordSession(!untouched)
        })
      }, RESTORE_DELAY_MS)
    }
    if (document.readyState === 'complete') start()
    else window.addEventListener('load', start, { once: true })

    return () => {
      stopped = true
      window.removeEventListener('load', start)
      if (timer) clearTimeout(timer)
      stopRecording?.()
      channel?.close()
    }
  }, [])

  return { markOpened }
}
