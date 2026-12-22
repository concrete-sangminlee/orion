import { randomBytes } from 'crypto'
import { constants, type Dirent } from 'fs'
import fs from 'fs/promises'
import path from 'path'
import type { FileNode } from '../../shared/types'
import { decodeText, encodeText, MAX_EDITABLE_FILE_BYTES, UnsupportedTextFileError, type TextEncoding } from './text-encoding'
import { isSaveTempFile, SAVE_TEMP_PREFIX, SAVE_TEMP_SUFFIX } from './watch-rules'

// Hidden at every depth. Build output (dist, out, …) is listed like any
// folder: hiding it made a folder the user created named "dist" vanish.
const IGNORED = new Set(['node_modules', '.git', '.DS_Store'])

/**
 * The encoding each opened file was read in, so a save writes it back the same
 * way. `binary` marks an image opened as a preview: the editor holds no text
 * for it, so nothing may be written over it.
 */
const fileEncodings = new Map<string, TextEncoding | 'binary'>()

/** Binary images the editor shows as a preview instead of text. (SVG is text.) */
const PREVIEW_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp'])

function encodingKey(filePath: string): string {
  return path.resolve(filePath)
}

/**
 * Read a file for the editor. Rejects (never returns mangled text) when the
 * file is binary, in an encoding that cannot be written back unchanged, or too
 * large to edit.
 */
export async function readFileContent(filePath: string): Promise<string> {
  return (await readTextFile(filePath)).text
}

/** {@link readFileContent}, also returning the bytes that were decoded. */
export async function readTextFile(filePath: string): Promise<{ text: string; bytes: Buffer }> {
  await assertEditableSize(filePath)
  try {
    const bytes = await fs.readFile(filePath)
    const { text, encoding } = decodeText(bytes)
    fileEncodings.set(encodingKey(filePath), encoding)
    return { text, bytes }
  } catch (err) {
    if (err instanceof UnsupportedTextFileError) {
      // Phrased to follow "Failed to open <name>: " in the UI.
      throw new UnsupportedTextFileError(
        err.reason,
        err.reason === 'binary'
          ? 'it is a binary file and cannot be edited as text'
          : 'its encoding is not UTF-8 or UTF-16, so it cannot be edited without damaging it',
      )
    }
    throw err
  }
}

async function assertRegularFile(filePath: string) {
  const stat = await fs.stat(filePath)
  if (!stat.isFile()) throw new UnsupportedTextFileError('not-a-file', 'it is not a regular file')
  return stat
}

async function assertEditableSize(filePath: string): Promise<void> {
  const stat = await assertRegularFile(filePath)
  if (stat.size > MAX_EDITABLE_FILE_BYTES) {
    const megabytes = Math.round(stat.size / (1024 * 1024))
    throw new UnsupportedTextFileError('too-large', `it is too large to edit (${megabytes} MB)`)
  }
}

/**
 * What `fs:read-file` returns for `filePath`: its text, or an empty
 * placeholder for an image, which the editor renders from the file itself.
 */
export async function readFileForEditor(filePath: string): Promise<{ content: string; binary: boolean; bytes?: Buffer }> {
  if (PREVIEW_IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase())) {
    await assertRegularFile(filePath)
    fileEncodings.set(encodingKey(filePath), 'binary')
    return { content: '', binary: true }
  }
  const { text, bytes } = await readTextFile(filePath)
  return { content: text, binary: false, bytes }
}

/**
 * The bytes a save of `content` to `filePath` writes (same encoding the file
 * was opened in). For a file the editor has not read (Save As to a new name),
 * `encodingFrom` lends its encoding (the buffer's original file), which is
 * then remembered for `filePath`; otherwise UTF-8.
 */
export function encodeFileContent(filePath: string, content: string, encodingFrom?: string): Buffer {
  const key = encodingKey(filePath)
  let encoding = fileEncodings.get(key)
  if (encoding === undefined && encodingFrom !== undefined) {
    const borrowed = fileEncodings.get(encodingKey(encodingFrom))
    if (borrowed !== undefined && borrowed !== 'binary') {
      encoding = borrowed
      fileEncodings.set(key, borrowed)
    }
  }
  encoding ??= 'utf8'
  if (encoding === 'binary') {
    throw new UnsupportedTextFileError('binary', `Refusing to overwrite "${path.basename(filePath)}": it is not a text file`)
  }
  return encodeText(content, encoding)
}

/**
 * Save `bytes` to `filePath`. An existing file is replaced in one step: writing
 * in place empties it first, so a crash, power loss or full disk during a save
 * lost the old text along with the new.
 */
export async function writeFileBytes(filePath: string, bytes: Buffer): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  if (await replaceFile(filePath, bytes)) return
  await fs.writeFile(filePath, bytes)
}

/** The disk cannot take the new bytes: writing in place would then lose the old ones too. */
const DISK_WRITE_ERRORS = new Set(['ENOSPC', 'EDQUOT', 'EIO', 'EFBIG'])

/**
 * Write `bytes` to a temporary file beside `filePath` and rename it over the
 * file. False, with the file untouched, when that is not possible or would
 * change more than the content, so the caller writes in place.
 */
async function replaceFile(filePath: string, bytes: Buffer): Promise<boolean> {
  let target: string
  let original: Awaited<ReturnType<typeof fs.stat>>
  try {
    // Through a symlink: the rename must replace the file, not the link.
    target = await fs.realpath(filePath)
    original = await fs.stat(target)
    // A rename would also replace a read-only file, which a save must refuse.
    await fs.access(target, constants.W_OK)
  } catch {
    return false // Not there yet, or not writable: the in-place write creates it or reports why.
  }
  // Other names of a hard-linked file would keep the old content.
  if (!original.isFile() || original.nlink > 1) return false

  const temp = path.join(path.dirname(target), `${SAVE_TEMP_PREFIX}${randomBytes(6).toString('hex')}${SAVE_TEMP_SUFFIX}`)
  let created = false
  try {
    // Private until it has the original's mode.
    const file = await fs.open(temp, 'wx', 0o600)
    created = true
    try {
      const own = await file.stat()
      if (own.uid !== original.uid || own.gid !== original.gid) await file.chown(original.uid, original.gid)
      await file.chmod(original.mode & 0o7777)
      await file.writeFile(bytes)
      // On disk before the rename, or a power loss could leave the new name empty.
      await file.sync()
    } finally {
      await file.close()
    }
    await fs.rename(temp, target)
    return true
  } catch (err) {
    if (created) await fs.rm(temp, { force: true }).catch(() => {})
    if (DISK_WRITE_ERRORS.has((err as NodeJS.ErrnoException).code ?? '')) throw err
    // No rights in the folder, the owner cannot be kept, another program holds
    // the file open (Windows), a bind mount, ...
    return false
  }
}

export async function writeFileContent(filePath: string, content: string): Promise<void> {
  await writeFileBytes(filePath, encodeFileContent(filePath, content))
}

/** Carry remembered encodings over when a file or folder is renamed or moved. */
function moveFileEncodings(oldPath: string, newPath: string): void {
  const from = encodingKey(oldPath)
  const to = encodingKey(newPath)
  for (const [key, encoding] of [...fileEncodings]) {
    if (key === from || key.startsWith(from + path.sep)) {
      fileEncodings.delete(key)
      fileEncodings.set(to + key.slice(from.length), encoding)
    }
  }
}

function forgetFileEncodings(itemPath: string): void {
  const target = encodingKey(itemPath)
  for (const key of [...fileEncodings.keys()]) {
    if (key === target || key.startsWith(target + path.sep)) fileEncodings.delete(key)
  }
}

/** Thrown instead of replacing something that already exists. */
export class DestinationExistsError extends Error {
  readonly code = 'EEXIST'
  constructor(destination: string) {
    super(`"${path.basename(destination)}" already exists`)
    this.name = 'DestinationExistsError'
  }
}

async function lstatOrNull(target: string) {
  try {
    return await fs.lstat(target, { bigint: true })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/**
 * Create a file that does not exist yet. "New File" used to write with the
 * default flag, so typing the name of an existing file emptied it.
 */
export async function createNewFile(filePath: string, content = ''): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  try {
    await fs.writeFile(filePath, content, { encoding: 'utf-8', flag: 'wx' })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new DestinationExistsError(filePath)
    throw err
  }
  forgetFileEncodings(filePath)
}

/** Create a folder that does not exist yet (parents are created as needed). */
export async function createNewDirectory(dirPath: string): Promise<void> {
  if (await lstatOrNull(dirPath)) throw new DestinationExistsError(dirPath)
  await fs.mkdir(dirPath, { recursive: true })
}

/**
 * Throws when `destination` exists and is not `source` itself. The two are the
 * same entry for a case-only rename on a case-insensitive file system.
 */
async function assertDestinationFree(source: string, destination: string): Promise<void> {
  const existing = await lstatOrNull(destination)
  if (!existing) return
  const origin = await lstatOrNull(source)
  const sameEntry = origin !== null && origin.dev === existing.dev && origin.ino === existing.ino && origin.ino !== 0n
  if (!sameEntry) throw new DestinationExistsError(destination)
}

export async function deleteItem(itemPath: string): Promise<void> {
  await fs.rm(itemPath, { recursive: true })
  forgetFileEncodings(itemPath)
}

/**
 * Rename or move without replacing anything. `fs.rename` silently replaces an
 * existing file (and an empty directory), so renaming `a.ts` to the name of a
 * sibling used to destroy the sibling.
 */
export async function renameItem(oldPath: string, newPath: string): Promise<void> {
  if (path.resolve(oldPath) === path.resolve(newPath)) return
  await assertDestinationFree(oldPath, newPath)
  await fs.mkdir(path.dirname(newPath), { recursive: true })
  await fs.rename(oldPath, newPath)
  moveFileEncodings(oldPath, newPath)
}

/** Copy a file or folder to a path that does not exist yet. */
export async function copyItem(sourcePath: string, destPath: string): Promise<void> {
  if (await lstatOrNull(destPath)) throw new DestinationExistsError(destPath)
  await fs.mkdir(path.dirname(destPath), { recursive: true })
  await fs.cp(sourcePath, destPath, { recursive: true, force: false, errorOnExist: true })
}

/** How many sibling entries buildFileTree reads at once. */
const TREE_SIBLING_CONCURRENCY = 16

/**
 * List a directory tree. A folder that cannot be read (permissions, a broken
 * mount, removed while listing) is shown empty instead of failing the whole
 * workspace; only an unreadable root is an error.
 */
export async function buildFileTree(dirPath: string, isRoot = true, ancestors: ReadonlySet<string> = new Set()): Promise<FileNode[]> {
  let entries: Dirent[]
  let realDir: string
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true })
    realDir = await fs.realpath(dirPath)
  } catch (err) {
    if (isRoot) throw err
    return []
  }
  // Real paths of the folders above this one: a symlink back up the tree is
  // listed, but not followed again.
  const above = new Set(ancestors).add(realDir)
  const nodes: FileNode[] = []

  const toNode = async (entry: Dirent): Promise<FileNode> => {
    const fullPath = path.join(dirPath, entry.name)
    if (entry.isDirectory()) {
      const children = await buildFileTree(fullPath, false, above)
      return { name: entry.name, path: fullPath, type: 'directory', children }
    } else if (entry.isSymbolicLink() && (await isDirectory(fullPath))) {
      // Dirent.isDirectory() is false for a link to a folder.
      const target = await fs.realpath(fullPath).catch(() => null)
      const children = target && !above.has(target) ? await buildFileTree(fullPath, false, above) : []
      return { name: entry.name, path: fullPath, type: 'directory', children }
    }
    return { name: entry.name, path: fullPath, type: 'file' }
  }

  // Siblings are read a few at a time rather than one by one.
  const listed = entries.filter((entry) => !IGNORED.has(entry.name) && !isSaveTempFile(entry.name))
  for (let i = 0; i < listed.length; i += TREE_SIBLING_CONCURRENCY) {
    nodes.push(...await Promise.all(listed.slice(i, i + TREE_SIBLING_CONCURRENCY).map(toNode)))
  }

  return nodes.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'directory' ? -1 : 1
    return a.name.localeCompare(b.name)
  })
}

async function isDirectory(p: string): Promise<boolean> {
  try {
    return (await fs.stat(p)).isDirectory()
  } catch {
    return false // A broken link is listed as a file.
  }
}

/**
 * Monaco language id for a file. The renderer hands it straight to Monaco, so
 * .tsx/.jsx map to 'typescript'/'javascript': Monaco has no '*react' ids and
 * would show such files as plain text. The TS worker still parses JSX because
 * it picks the script kind from the model URI's extension.
 */
export function detectLanguage(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase()
  const map: Record<string, string> = {
    '.ts': 'typescript', '.tsx': 'typescript',
    '.js': 'javascript', '.jsx': 'javascript',
    '.json': 'json', '.md': 'markdown', '.html': 'html',
    '.css': 'css', '.scss': 'scss', '.py': 'python',
    '.rs': 'rust', '.go': 'go', '.java': 'java',
    '.c': 'c', '.cpp': 'cpp', '.h': 'c',
    '.yaml': 'yaml', '.yml': 'yaml', '.toml': 'toml',
    '.sh': 'shell', '.bash': 'shell', '.zsh': 'shell',
    '.sql': 'sql', '.graphql': 'graphql', '.xml': 'xml',
    '.svg': 'xml', '.vue': 'vue', '.svelte': 'svelte',
  }
  return map[ext] || 'plaintext'
}
