import { useEditorStore } from '@/store/editor'
import { confirmOverwriteIfChangedOnDisk } from './saveGuards'

export interface IpcResult {
  success: boolean
  error?: string
}

type WriteQueueEntry = Promise<void>
const writeQueues = new Map<string, WriteQueueEntry>()

/**
 * Normalize a file path into a write-queue key so equivalent spellings
 * (`a/./b`, `a//b`, `a/x/../b`, `C:\\a\\b`) share one queue.
 *
 * This runs in the renderer, which has no Node built-ins: importing
 * `node:path` here crashed the whole renderer at startup in the packaged app
 * ("require is not defined"), while the Node-based unit tests still passed.
 */
export function normalizeQueueKey(filePath: string): string {
  let rest = filePath.replace(/\\/g, '/')
  let prefix = ''
  const drive = /^([A-Za-z]):/.exec(rest)
  if (drive) {
    prefix = `${drive[1].toLowerCase()}:`
    rest = rest.slice(2)
  }
  if (rest.startsWith('//') && !drive) {
    prefix += '//'
    rest = rest.slice(2)
  } else if (rest.startsWith('/')) {
    prefix += '/'
  }
  const absolute = prefix.endsWith('/')

  const segments: string[] = []
  for (const segment of rest.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      if (segments.length > 0 && segments[segments.length - 1] !== '..') segments.pop()
      else if (!absolute) segments.push('..')
      continue
    }
    segments.push(segment)
  }
  return prefix + segments.join('/') || '.'
}

/**
 * The reason inside a rejected IPC call. Electron prefixes it with
 * "Error invoking remote method '<channel>': Error: ", which means nothing to
 * a user reading a toast.
 */
export function ipcErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '')
}

export class IpcOperationError extends Error {
  public readonly operation: string

  constructor(operation: string, message: string) {
    super(message)
    this.operation = operation
    this.name = 'IpcOperationError'
  }
}

/** Nothing was written: the file changed on disk and the user has not agreed to overwrite that version. */
export class FileChangedOnDiskError extends IpcOperationError {
  constructor(operation: string) {
    super(operation, 'it was changed on disk after it was opened')
    this.name = 'FileChangedOnDiskError'
  }
}

function formatIpcError(operation: string, error?: string): string {
  return error || `${operation} failed`
}

export function assertIpcSuccess(result: IpcResult | null | undefined, operation: string): void {
  if (!result || result.success !== true) {
    throw new IpcOperationError(operation, formatIpcError(operation, result?.error))
  }
}

export interface WriteFileOptions {
  /** Save As: write in the encoding of this file (UTF-16, BOM) rather than UTF-8. */
  encodingFrom?: string
  /** The user has agreed to overwrite whatever the file holds. */
  force?: boolean
  /** When the file changed on disk: ask whether to overwrite it, or just fail (a write nobody asked for). */
  onConflict?: 'ask' | 'fail'
}

/**
 * Write a file, one write at a time per file. Rejects when it was not written.
 * The main process refuses when the file changed on disk since the editor last
 * read or saved it; an open tab is then flagged, so that auto-save stops and its
 * banner shows, and the user is asked. Without their consent it rejects with
 * {@link FileChangedOnDiskError}.
 */
export async function writeFileChecked(
  filePath: string,
  content: string,
  operation = 'Save file',
  { encodingFrom, force = false, onConflict = 'ask' }: WriteFileOptions = {},
): Promise<void> {
  const queueKey = normalizeQueueKey(filePath)

  const runWrite = async () => {
    const api = (globalThis as { api?: { writeFile?: (filePath: string, content: string, encodingFrom?: string, force?: boolean) => Promise<IpcResult & { conflict?: boolean }> } }).api
    if (!api?.writeFile) {
      throw new IpcOperationError(operation, 'IPC API is unavailable')
    }

    let result = force
      ? await api.writeFile(filePath, content, encodingFrom, true)
      : encodingFrom === undefined
        ? await api.writeFile(filePath, content)
        : await api.writeFile(filePath, content, encodingFrom)
    if (result?.conflict) {
      useEditorStore.getState().markExternalChange(filePath)
      const name = filePath.split(/[\\/]/).pop() || filePath
      if (onConflict === 'fail' || !confirmOverwriteIfChangedOnDisk({ name, isModified: true, hasExternalChange: true })) {
        throw new FileChangedOnDiskError(operation)
      }
      result = await api.writeFile(filePath, content, encodingFrom, true)
    }
    assertIpcSuccess(result, operation)
  }

  const previous = writeQueues.get(queueKey) ?? Promise.resolve()
  const current = previous.catch(() => {}).then(() => runWrite())
  const queued = current.catch(() => {}).finally(() => {
    if (writeQueues.get(queueKey) === queued) {
      writeQueues.delete(queueKey)
    }
  })
  writeQueues.set(queueKey, queued)
  await current
}
