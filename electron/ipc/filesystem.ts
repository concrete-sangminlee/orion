import type { BrowserWindow, WebContents } from 'electron'
import { shell, clipboard } from 'electron'
import fs from 'fs/promises'
import path from 'path'
import { IPC } from '../../shared/ipc-channels'
import {
  readFileForEditor,
  encodeFileContent,
  writeFileBytes,
  deleteItem,
  renameItem,
  createNewFile,
  createNewDirectory,
  buildFileTree,
  detectLanguage,
} from '../filesystem/operations'
import {
  startWatching,
  stopWatching,
  recordKnownContent,
  moveKnownContent,
  forgetKnownContent,
  differsFromKnownContent,
  readSettled,
  takeUnseenChange,
  trackSave,
} from '../filesystem/watcher'
import { createRegexMatcher, matchLines, type RegexMatcher } from './search-matcher'
import { setProjectPath } from '../workspace/project-path'
import { resolveActiveWorkspacePath, resolveWorkspaceRootPath, WorkspacePathAccessError } from './workspace-path-guard'
import { grantFileAccess, isGrantedFile, isMissingGrantedFile } from '../workspace/granted-files'
import { grantWorkspaceRoot, isGrantedWorkspaceRoot } from '../workspace/granted-roots'
import { rememberSessionFile, resolveSessionFile } from '../workspace/session-files'
import { isSafeRevealPath } from '../../shared/path-safety'
import { emit, handle, listen } from './typed-ipc'

/** Workspace search skips files larger than this, and binaries (a NUL byte in the first 8 KB). */
export const SEARCH_MAX_FILE_BYTES = 2 * 1024 * 1024
const SEARCH_BINARY_SNIFF_BYTES = 8 * 1024

/** A file's text for workspace search, or null when it is too large or binary. */
async function readSearchableText(filePath: string): Promise<string | null> {
  const file = await fs.open(filePath, 'r')
  try {
    if ((await file.stat()).size > SEARCH_MAX_FILE_BYTES) return null
    const bytes = await file.readFile()
    if (bytes.subarray(0, SEARCH_BINARY_SNIFF_BYTES).includes(0)) return null
    return bytes.toString('utf-8')
  } finally {
    await file.close()
  }
}

/**
 * The running fs:search of each window. The search panel searches again 500 ms
 * after typing pauses and drops outdated answers, so a new search from the same
 * window aborts the one before it instead of letting full workspace walks pile
 * up. The search panel is the only caller, so nothing else is aborted by it.
 */
const runningSearches = new Map<number, AbortController>()

/** Aborts `sender`'s previous search and returns the signal of its new one. */
function startSearchFor(sender: WebContents | undefined): AbortSignal {
  const controller = new AbortController()
  // Tests and other callers without a webContents get an unshared signal.
  if (!sender || typeof sender.id !== 'number') return controller.signal
  const id = sender.id
  const previous = runningSearches.get(id)
  if (previous) {
    previous.abort()
  } else {
    sender.once('destroyed', () => {
      runningSearches.get(id)?.abort()
      runningSearches.delete(id)
    })
  }
  runningSearches.set(id, controller)
  return controller.signal
}

/**
 * Resolve a path the editor may read or save: anything inside the active
 * workspace, a single file the user explicitly opened from the OS, or a file
 * the editor had open from a workspace earlier in this session.
 */
async function resolveEditableFilePath(filePath: unknown): Promise<string> {
  try {
    const safe = await resolveActiveWorkspacePath(filePath, 'file path')
    rememberSessionFile(safe)
    return safe
  } catch (err) {
    if (err instanceof WorkspacePathAccessError && isGrantedFile(filePath)) {
      return path.resolve(filePath)
    }
    // A tab from a folder the user had open before switching to this one.
    const fromEarlierWorkspace = err instanceof WorkspacePathAccessError ? resolveSessionFile(filePath) : null
    if (fromEarlierWorkspace) return fromEarlierWorkspace
    // A file opened from outside the workspace that has since been deleted:
    // say so, so the recent-files list can drop it, rather than "refused".
    if (err instanceof WorkspacePathAccessError && isMissingGrantedFile(filePath)) {
      throw Object.assign(new Error(`ENOENT: no such file or directory, open '${path.resolve(filePath as string)}'`), { code: 'ENOENT' })
    }
    throw err
  }
}

export function registerFilesystemHandlers(getWindow: () => BrowserWindow | null) {
  // Rejects on failure. It used to resolve with `{ content: '' }`, and since
  // every caller handles errors with try/catch, an unreadable file was opened
  // as an empty buffer that a subsequent save could write back.
  handle(IPC.FS_READ_FILE, async (event, filePath: unknown) => {
    const safeFilePath = await resolveEditableFilePath(filePath)
    // Also rejects for binary files and text that is not UTF-8/UTF-16: showing
    // those as mangled text let a save destroy the original bytes.
    const { content, binary, bytes } = await readSettled(safeFilePath, () => readFileForEditor(safeFilePath))
    if (bytes) {
      // Changed since the editor last had it, outside what the watcher covers.
      // The reader may not be the file's tab (an AI prompt quoting it, say),
      // and this version now counts as known, so the tab has to be told here.
      if (differsFromKnownContent(safeFilePath, bytes)) {
        emit(event.sender, IPC.FS_EXTERNAL_CHANGE, { path: (filePath as string).replace(/\\/g, '/'), type: 'change' })
      }
      recordKnownContent(safeFilePath, bytes)
    }
    return binary
      ? { content, language: 'plaintext', binary: true }
      : { content, language: detectLanguage(safeFilePath) }
  })

  handle(IPC.FS_WRITE_FILE, async (_event, filePath: unknown, content: unknown, encodingFrom?: unknown, force?: unknown) => {
    try {
      if (typeof content !== 'string') {
        return { success: false, error: 'Invalid file content: expected a string' }
      }
      const safeFilePath = await resolveEditableFilePath(filePath)
      // Save As: a new file takes the encoding of the file the buffer came
      // from. Only a path the editor may read lends its encoding.
      const safeEncodingFrom = encodingFrom === undefined
        ? undefined
        : await resolveEditableFilePath(encodingFrom).catch(() => undefined)
      // Written in the encoding the file was opened in (BOM, UTF-16).
      const bytes = encodeFileContent(safeFilePath, content, safeEncodingFrom)
      // Never over a version the user has not seen, unless they said so.
      if (force !== true && (await takeUnseenChange(safeFilePath, bytes))) {
        return { success: false, conflict: true, error: `"${path.basename(safeFilePath)}" was changed on disk after it was opened` }
      }
      await trackSave(safeFilePath, bytes, () => writeFileBytes(safeFilePath, bytes))
      return { success: true }
    } catch (err: any) {
      console.error('Failed to write file:', err.message)
      return { success: false, error: err.message }
    }
  })

  handle(IPC.FS_DELETE, async (_event, itemPath: string) => {
    try {
      const safeItemPath = await resolveActiveWorkspacePath(itemPath, 'item path')
      await deleteItem(safeItemPath)
      forgetKnownContent(safeItemPath)
      return { success: true }
    } catch (err: any) {
      return { success: false, error: err.message }
    }
  })

  handle(IPC.FS_RENAME, async (_event, oldPath: string, newPath: string) => {
    try {
      const safeOldPath = await resolveActiveWorkspacePath(oldPath, 'old path')
      const safeNewPath = await resolveActiveWorkspacePath(newPath, 'new path')
      await renameItem(safeOldPath, safeNewPath)
      await moveKnownContent(safeOldPath, safeNewPath)
      // The renamed file's language, so the renderer can retarget its tabs at
      // once instead of awaiting a read (a save meanwhile recreated the old path).
      return { success: true, language: detectLanguage(safeNewPath) }
    } catch (err: any) {
      return { success: false, error: err.message }
    }
  })

  // Opens or switches the active workspace root. All ordinary directory reads
  // below are then constrained to this root.
  //
  // Both listing handlers reject on failure. They used to resolve with `[]`,
  // which the renderer cannot tell from an empty folder: a dropped file was
  // accepted as a workspace, and a failed refresh emptied the explorer.
  let opens = 0
  let openedLast = 0
  handle(IPC.FS_OPEN_WORKSPACE, async (_event, rootPath: string) => {
    const turn = ++opens
    // Only folders the user chose through the main process (dialog, menu,
    // command line, drop, earlier sessions): otherwise the renderer could make
    // any folder, e.g. ~/.ssh, "the workspace" and then read and write in it.
    if (!isGrantedWorkspaceRoot(rootPath)) {
      throw new WorkspacePathAccessError('Open this folder with File > Open Folder first')
    }
    const safeRootPath = await resolveWorkspaceRootPath(rootPath)
    const tree = await buildFileTree(safeRootPath)
    // A folder that lists slowly must not replace one opened after it.
    if (turn < openedLast) return null
    openedLast = turn
    setProjectPath(safeRootPath)
    return tree
  })

  // Reads a directory inside the active workspace without changing the root.
  handle(IPC.FS_READ_DIR, async (_event, dirPath: string) => {
    const safeDirPath = await resolveActiveWorkspacePath(dirPath, 'directory path')
    return buildFileTree(safeDirPath)
  })

  handle(IPC.FS_CREATE_FILE, async (_event, filePath: string, content: string = '') => {
    try {
      if (typeof content !== 'string') {
        return { success: false, error: 'Invalid file content: expected a string' }
      }
      const safeFilePath = await resolveActiveWorkspacePath(filePath, 'file path')
      // Fails if the file exists: creating must never empty an existing file.
      await createNewFile(safeFilePath, content)
      recordKnownContent(safeFilePath, content)
      return { success: true }
    } catch (err: any) {
      return { success: false, error: err.message }
    }
  })

  handle(IPC.FS_CREATE_DIR, async (_event, dirPath: string) => {
    try {
      const safeDirPath = await resolveActiveWorkspacePath(dirPath, 'directory path')
      await createNewDirectory(safeDirPath)
      return { success: true }
    } catch (err: any) {
      return { success: false, error: err.message }
    }
  })

  // Lists matching lines, which Replace in Files then edits by line number.
  // The line pattern, line splitting, listed text and path filters must stay
  // identical to src/utils/searchReplace.ts (the renderer cannot share this
  // module), or a replace would change lines other than the listed ones.
  handle(IPC.FS_SEARCH, async (event, rootPath: unknown, query: unknown, options?: unknown) => {
    const matches: { file: string; line: number; content: string }[] = []
    let truncated = false
    // Taken before any await, so a newer search aborts this one at once. An
    // aborted search resolves with what it found so far, marked truncated:
    // the renderer ignores answers to outdated searches anyway.
    const signal = startSearchFor(event.sender)
    const ignore = new Set(['node_modules', '.git', 'dist', 'dist-electron', '.next', '__pycache__', '.venv'])
    const maxResults = 200

    if (typeof query !== 'string' || !query) return { matches, truncated }
    const opts = parseSearchOptions(options)

    let safeRootPath: string
    try {
      safeRootPath = await resolveActiveWorkspacePath(rootPath, 'search root')
    } catch (err: any) {
      console.warn('Refused fs:search root:', err.message)
      return { matches, truncated }
    }

    // Built once; `.test()` without the `g` flag keeps no state between lines.
    let source = opts.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (opts.wholeWord) source = `\\b(?:${source})\\b`
    const pattern = new RegExp(source, opts.caseSensitive ? '' : 'i')
    const include = opts.include.map(searchPathGlob).filter((m) => m !== null)
    const exclude = opts.exclude.map(searchPathGlob).filter((m) => m !== null)
    const excluded = (relPath: string) => exclude.some((matches) => matches(relPath))

    // Started with the first file searched; literal queries need no worker.
    let matcher: RegexMatcher | null = null
    const matchesIn = async (text: string, limit: number) => {
      if (!opts.regex) return matchLines(pattern, text, limit)
      matcher ??= createRegexMatcher(pattern, signal)
      return matcher.match(text, limit)
    }

    async function searchDir(dir: string) {
      if (signal.aborted) return
      const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
      for (const entry of entries) {
        if (truncated) return
        if (signal.aborted) {
          truncated = true
          return
        }
        if (ignore.has(entry.name) || entry.name.startsWith('.')) continue
        const fullPath = path.join(dir, entry.name)
        const relPath = path.relative(safeRootPath, fullPath).split(path.sep).join('/')
        // Filters apply before the limit: filtering the first 200 hits
        // afterwards found nothing when they all came from other files.
        if (excluded(relPath)) continue
        if (entry.isDirectory()) {
          await searchDir(fullPath)
          continue
        }
        if (include.length > 0 && !include.some((matches) => matches(relPath))) continue
        if (opts.extensions.length > 0 && !opts.extensions.some((ext) => entry.name.endsWith(ext))) continue
        const text = await readSearchableText(fullPath).catch(() => null)
        if (text === null) continue
        // One more than fits, to tell a full list from a cut-off one.
        const room = maxResults - matches.length
        const found = await matchesIn(text, room + 1)
        if (found === null) {
          truncated = true
          return
        }
        for (const match of found.slice(0, room)) matches.push({ file: fullPath, ...match })
        if (found.length > room) {
          truncated = true
          return
        }
      }
    }

    try {
      await searchDir(safeRootPath)
    } finally {
      // (TypeScript does not see the assignment made inside matchesIn.)
      ;(matcher as RegexMatcher | null)?.dispose()
    }
    if (signal.aborted) truncated = true
    return { matches, truncated }
  })

  // Trash. Never falls back to deleting: that lost the item for good behind
  // the same "Deleted" message, or half of a folder when one of its files was
  // in use. The renderer asks before deleting permanently (fs:delete).
  handle(IPC.FS_TRASH, async (_event, itemPath: string) => {
    try {
      const safeItemPath = await resolveActiveWorkspacePath(itemPath, 'item path')
      await fs.lstat(safeItemPath) // A missing item is an error, not a trash problem.
      try {
        await shell.trashItem(safeItemPath)
      } catch (err: any) {
        return { success: false, trashFailed: true, error: err?.message || 'the item could not be moved to the trash' }
      }
      forgetKnownContent(safeItemPath)
      return { success: true }
    } catch (err: any) {
      return { success: false, error: err.message }
    }
  })

  // Copy path to clipboard – the path is never touched on disk, but we still
  // reject NUL / control characters so a compromised renderer can't smuggle
  // weird payloads into the user clipboard.
  handle(IPC.FS_COPY_PATH, async (_event, itemPath: string) => {
    try {
      if (!isSafeRevealPath(itemPath)) {
        return { success: false, error: 'Refused to copy path: empty or contains control characters' }
      }
      await clipboard.writeText(itemPath)
      return { success: true }
    } catch (err: any) {
      return { success: false, error: err.message }
    }
  })

  // Duplicate a file – creates "<name> (copy).<ext>" next to original
  handle(IPC.FS_DUPLICATE, async (_event, srcPath: string) => {
    try {
      const safeSrcPath = await resolveActiveWorkspacePath(srcPath, 'source path')
      const dir = path.dirname(safeSrcPath)
      const ext = path.extname(safeSrcPath)
      const base = path.basename(safeSrcPath, ext)
      const copyPath = await copyToFreeName(safeSrcPath, (n) => path.join(dir, `${base} (copy${n > 1 ? ` ${n}` : ''})${ext}`))
      return { success: true, newPath: copyPath }
    } catch (err: any) {
      return { success: false, error: err.message }
    }
  })

  // Reveal item in system file manager. showItemInFolder doesn't execute the
  // target, so a lighter NUL/control-character check (mirroring shell.ts) is
  // sufficient — applying full workspace containment would break the legit
  // case of revealing a recently-opened file that's outside the project.
  handle(IPC.FS_SHOW_ITEM, async (_event, itemPath: string) => {
    if (!isSafeRevealPath(itemPath)) {
      return { success: false, error: 'Refused to reveal path: empty or contains control characters' }
    }
    try {
      shell.showItemInFolder(itemPath)
      return { success: true }
    } catch (err: any) {
      return { success: false, error: err.message }
    }
  })

  // Copy a file from source to destination directory
  handle(IPC.FS_COPY_FILE, async (_event, srcPath: string, destDir: string) => {
    try {
      // The source is in the workspace, or an item the user dropped from
      // outside it: a file grant, or a dropped folder (granted as a root).
      const safeSrcPath = isGrantedWorkspaceRoot(srcPath) ? path.resolve(srcPath) : await resolveEditableFilePath(srcPath)
      const safeDestDir = await resolveActiveWorkspacePath(destDir, 'destination directory')
      const fileName = path.basename(safeSrcPath)
      const ext = path.extname(fileName)
      const base = path.basename(fileName, ext)
      const stat = await fs.stat(safeSrcPath)
      if (stat.isDirectory()) {
        // A folder copied into itself would find each new copy while reading
        // the source and copy that too, until the path or the disk ran out.
        const realSrc = await fs.realpath(safeSrcPath)
        const realDestDir = await fs.realpath(safeDestDir)
        const rel = path.relative(realSrc, realDestDir)
        if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
          return { success: false, error: `Cannot copy "${fileName}" into itself` }
        }
      }
      await fs.mkdir(safeDestDir, { recursive: true })
      // Never overwrites: a name that is taken gets a suffix.
      const destPath = await copyToFreeName(safeSrcPath, (n) => path.join(safeDestDir, n > 1 ? `${base} (${n})${ext}` : fileName))
      return { success: true, newPath: destPath }
    } catch (err: any) {
      return { success: false, error: err.message }
    }
  })

  listen(IPC.FS_WATCH_START, async (_event, dirPath: string) => {
    try {
      const safeDirPath = await resolveActiveWorkspacePath(dirPath, 'watch path')
      startWatching(safeDirPath, getWindow)
    } catch (err: any) {
      console.warn('Refused fs:watch-start:', err.message)
    }
  })

  listen(IPC.FS_WATCH_STOP, () => {
    stopWatching()
  })

  // Only the preload sends this, with a path Electron itself resolved from a
  // dropped File. It grants that one item, like the Open File / Open Folder
  // dialogs do: a folder may become the workspace, a file may be opened.
  listen('fs:grant-dropped-path', (_event, itemPath: unknown) => {
    if (typeof itemPath === 'string' && !grantWorkspaceRoot(itemPath)) grantFileAccess(itemPath)
  })
}

/**
 * Copy a file or folder to the first of `nameFor(1)`, `nameFor(2)`, … that is
 * free, and return it. A dangling symlink takes its name too: it looks missing
 * to `fs.access`, and the copy written through it landed wherever the link
 * points, outside the workspace (a cloned repository can hold such a link).
 */
async function copyToFreeName(src: string, nameFor: (n: number) => string): Promise<string> {
  const isFolder = (await fs.stat(src)).isDirectory()
  for (let n = 1; ; n++) {
    const dest = nameFor(n)
    const taken = await fs.lstat(dest).then(() => true, (err) => (err.code === 'ENOENT' ? false : Promise.reject(err)))
    if (taken) continue
    try {
      if (isFolder) await copyDir(src, dest)
      else await fs.copyFile(src, dest, fs.constants.COPYFILE_EXCL)
      return dest
    } catch (err: any) {
      // Taken since the check; `path` tells it from a clash inside the folder.
      if (err?.code !== 'EEXIST' || (err.dest ?? err.path) !== dest) throw err
    }
  }
}

/** Recursively copy a directory to a path that does not exist yet. */
async function copyDir(src: string, dest: string) {
  await fs.mkdir(dest)
  const entries = await fs.readdir(src, { withFileTypes: true })
  for (const entry of entries) {
    const srcChild = path.join(src, entry.name)
    const destChild = path.join(dest, entry.name)
    if (entry.isDirectory()) {
      await copyDir(srcChild, destChild)
    } else if (entry.isSymbolicLink()) {
      // Copied as a link, like `cp -R`: following it failed on links to
      // folders (EISDIR) and could copy what lies outside the folder.
      const target = await fs.readlink(srcChild)
      const toFolder = await fs.stat(srcChild).then((st) => st.isDirectory(), () => false)
      // Windows makes folder links as junctions, which need no privilege but an absolute target.
      if (toFolder && process.platform === 'win32') await fs.symlink(path.resolve(src, target), destChild, 'junction')
      else await fs.symlink(target, destChild, toFolder ? 'dir' : 'file')
    } else {
      await fs.copyFile(srcChild, destChild, fs.constants.COPYFILE_EXCL)
    }
  }
}

// ─── fs:search helpers ───────────────────────────────────────────────────────

interface SearchOptions {
  caseSensitive: boolean
  regex: boolean
  wholeWord: boolean
  include: string[]
  exclude: string[]
  extensions: string[]
}

/** fs:search options as sent by the renderer, which can send anything. */
function parseSearchOptions(options: unknown): SearchOptions {
  if (options !== undefined && (typeof options !== 'object' || options === null)) {
    throw new Error('Invalid search options')
  }
  const raw = (options ?? {}) as Record<string, unknown>
  const flag = (key: string): boolean => {
    const value = raw[key]
    if (value === undefined) return false
    if (typeof value !== 'boolean') throw new Error(`Invalid search option ${key}`)
    return value
  }
  const list = (key: string): string[] => {
    const value = raw[key]
    if (value === undefined) return []
    if (!Array.isArray(value) || value.length > 100 || !value.every((s) => typeof s === 'string' && s.length <= 1000)) {
      throw new Error(`Invalid search option ${key}`)
    }
    return value
  }
  return {
    caseSensitive: flag('caseSensitive'),
    regex: flag('regex'),
    wholeWord: flag('wholeWord'),
    include: list('include'),
    exclude: list('exclude'),
    extensions: list('extensions'),
  }
}

const SEARCH_GLOB_TOKENS = new Map([
  ['**/', '(?:.*/)?'],
  ['**', '.*'],
  ['*', '[^/]*'],
  ['?', '[^/]'],
])

/**
 * One include/exclude pattern. Without a slash it matches any single path
 * segment (`*.ts`, `node_modules`); with one it matches from the workspace
 * root, and a matched folder covers everything inside it (`src/**`, `./lib`).
 */
function searchPathGlob(pattern: string): ((relPath: string) => boolean) | null {
  let glob = pattern.trim().replace(/\\/g, '/').replace(/\/+$/, '')
  const anchored = glob.includes('/')
  glob = glob.replace(/^\.?\//, '')
  if (!glob) return null
  const source = glob
    .split(/(\*\*\/|\*\*|\*|\?)/)
    .map((part) => SEARCH_GLOB_TOKENS.get(part) ?? part.replace(/[.+^${}()|[\]\\]/g, '\\$&'))
    .join('')
  if (!anchored) {
    const segment = new RegExp(`^${source}$`)
    return (relPath) => relPath.split('/').some((name) => segment.test(name))
  }
  const fromRoot = new RegExp(`^${source}(?:/|$)`)
  return (relPath) => fromRoot.test(relPath)
}
